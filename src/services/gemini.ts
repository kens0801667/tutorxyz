import {
  GoogleGenAI,
  Type,
  Modality,
  LiveServerMessage,
  Session,
  ThinkingConfig,
  ThinkingLevel,
} from "@google/genai";
import {
  Word,
  TestQuestion,
  MultipleChoiceQuestion,
  FillInTheBlankQuestion,
  TeacherStyle,
  TeacherVoice,
  getDefaultVoiceForStyle,
} from "../types";
import { logApiError } from "./logger";
import { debugLog } from "./debugLog";
import {
  beginApiActivity,
  setLiveActivityState,
  pulseLiveActivity,
  ApiActivityKind,
} from "./apiActivity";
import {
  LiveWordInput,
  LiveWordResult,
  LiveWordStateMachine,
  StudentSpeechReport,
  BlindGraderOutcome,
  HintSnapshot,
  SafeHeardFeedback,
  buildSafeHeardFeedback,
  analyzeIncompleteSpellingInTranscript,
  detectAnswerLeakInOutput,
  detectUnambiguousPartialSpellingInTranscript,
  isPronunciationMatch,
} from "./liveGrader";

export {
  LiveWordStateMachine,
  buildSafeHeardFeedback,
  analyzeIncompleteSpellingInTranscript,
  detectAnswerLeakInOutput,
  detectUnambiguousPartialSpellingInTranscript,
  isPronunciationMatch,
};
export type {
  LiveWordInput,
  LiveWordResult,
  StudentSpeechReport,
  BlindGraderOutcome,
  HintSnapshot,
  SafeHeardFeedback,
};

export const AUTO_MODEL = "auto";

const FALLBACK_STANDARD_MODELS = [
  "gemini-2.5-flash",
  "gemini-3.1-flash-lite",
  "gemini-3-flash-preview",
  "gemini-2.5-flash-lite",
  "gemini-2.0-flash",
];

const FALLBACK_LIVE_MODELS = [
  "gemini-live-1",
  "gemini-2.5-flash-native-audio-preview-12-2025",
  "gemini-2.5-flash-native-audio-preview-09-2025",
  "gemini-2.0-flash-exp",
];

const FALLBACK_TTS_MODELS = [
  "gemini-3.8-flash-tts",
  "gemini-3.1-flash-tts",
  "gemini-2.5-flash-preview-tts",
];

let userApiKey: string | null = null;
let userModelPreference: string = AUTO_MODEL;
let userLiveModelPreference: string = AUTO_MODEL;

let resolvedStandardModel: string = FALLBACK_STANDARD_MODELS[0];
let resolvedLiveModel: string = FALLBACK_LIVE_MODELS[1];
let resolvedTtsModel: string = FALLBACK_TTS_MODELS[FALLBACK_TTS_MODELS.length - 1];

export interface ModelListResult {
  standard: string[];
  live: string[];
  tts: string[];
  recommended: {
    standard: string;
    live: string;
    tts: string;
  };
}

interface ModelCacheEntry {
  apiKey: string;
  fetchedAt: number;
  result: ModelListResult;
}

const MODEL_CACHE_TTL_MS = 10 * 60 * 1000;
const MODEL_LIST_TIMEOUT_MS = 8_000;
const AUTO_PRIMARY_TIMEOUT_MS = 10_000;
const STANDARD_REQUEST_TIMEOUT_MS = 20_000;
const IMAGE_REQUEST_TIMEOUT_MS = 30_000;
let modelListCache: ModelCacheEntry | null = null;

export interface GeneratedAudio {
  data: string;
  mimeType?: string;
}

// In-memory audio cache and request deduplication for fast flashcard playback
const MAX_AUDIO_CACHE_SIZE = 100;
const audioCache = new Map<string, GeneratedAudio>();
const inFlightAudio = new Map<string, Promise<GeneratedAudio | undefined>>();

export function setGeminiApiKey(key: string) {
  if (userApiKey !== key) {
    userApiKey = key;
    modelListCache = null;
  }
}

export function setGeminiModel(model: string) {
  userModelPreference = model || AUTO_MODEL;
  if (userModelPreference !== AUTO_MODEL) {
    resolvedStandardModel = userModelPreference;
  } else if (modelListCache?.result.recommended.standard) {
    resolvedStandardModel = modelListCache.result.recommended.standard;
  }
}

export function setGeminiLiveModel(model: string) {
  userLiveModelPreference = model || AUTO_MODEL;
  if (userLiveModelPreference !== AUTO_MODEL) {
    resolvedLiveModel = userLiveModelPreference;
  } else if (modelListCache?.result.recommended.live) {
    resolvedLiveModel = modelListCache.result.recommended.live;
  }
}

export function getSelectedModel() {
  return resolvedStandardModel;
}

export function getSelectedLiveModel() {
  return resolvedLiveModel;
}

export function getSelectedTtsModel() {
  return resolvedTtsModel;
}

export function getModelPreferences() {
  return {
    standardPreference: userModelPreference,
    livePreference: userLiveModelPreference,
    resolvedStandard: resolvedStandardModel,
    resolvedLive: resolvedLiveModel,
    resolvedTts: resolvedTtsModel,
  };
}

function getEffectiveApiKey(apiKey?: string): string | undefined {
  return (
    apiKey ||
    userApiKey ||
    (typeof (import.meta as any).env !== "undefined"
      ? (import.meta as any).env.VITE_GEMINI_API_KEY
      : (globalThis as any).process?.env?.VITE_GEMINI_API_KEY)
  );
}

function parseVersionScore(name: string): number {
  const lower = name.toLowerCase();
  // Handle newer GA naming like gemini-live-1
  if (/^gemini-live-(\d+)/.test(lower)) {
    const m = lower.match(/^gemini-live-(\d+)(?:\.(\d+))?/);
    const major = m ? parseInt(m[1], 10) : 1;
    const minor = m && m[2] ? parseInt(m[2], 10) : 0;
    return 350 + major * 50 + minor * 5;
  }
  const match = lower.match(/gemini-(\d+)(?:\.(\d+))?/);
  if (!match) return 0;
  const major = parseInt(match[1], 10);
  const minor = match[2] ? parseInt(match[2], 10) : 0;
  return major * 100 + minor * 10;
}

function parseDateTieBreaker(name: string): number {
  // Matches MM-YYYY (e.g., 12-2025) or YYYY-MM
  const mmYyyy = name.match(/(?:^|-)(\d{2})-(20\d{2})(?:$|-)/);
  if (mmYyyy) {
    const month = parseInt(mmYyyy[1], 10);
    const year = parseInt(mmYyyy[2], 10);
    return (year - 2024) * 12 + month;
  }
  const yyyyMm = name.match(/(?:^|-)(20\d{2})-(\d{2})(?:$|-)/);
  if (yyyyMm) {
    const year = parseInt(yyyyMm[1], 10);
    const month = parseInt(yyyyMm[2], 10);
    return (year - 2024) * 12 + month;
  }
  return 0;
}

function scoreStandardModel(name: string): number {
  const lower = name.toLowerCase();
  let score = parseVersionScore(lower);

  if (score < 200) {
    score -= 120; // Strongly deprioritize legacy 1.x models
  }

  // Prefer Flash (best balance of intelligence, multimodal OCR, speed, free-tier availability, and cost for a tutor app)
  if (lower.includes("flash") && !lower.includes("lite") && !lower.includes("8b")) {
    score += 45;
  } else if (lower.includes("flash-lite") || lower.includes("lite")) {
    score += 28;
  } else if (lower.includes("pro")) {
    score += 15;
  }

  // Stability preference: GA > latest alias > preview > exp
  const isExp = lower.includes("exp") || lower.includes("experimental");
  const isPreview = lower.includes("preview") || lower.includes("beta");
  const isLatest = lower.endsWith("-latest");
  const isDatedSnapshot = /-\d{3}$/.test(lower) || /-\d{2}-\d{4}/.test(lower);

  if (!isExp && !isPreview && !isDatedSnapshot) {
    score += 22;
  } else if (isLatest) {
    score += 18;
  } else if (isPreview) {
    score += 8;
  } else if (isExp) {
    score -= 5;
  }

  if (lower.includes("thinking-exp")) {
    score -= 30;
  }

  score += parseDateTieBreaker(lower) * 0.1;
  return score;
}

function scoreLiveModel(name: string, supportsBidi: boolean): number {
  const lower = name.toLowerCase();
  let score = supportsBidi ? 300 : 0;
  score += parseVersionScore(lower);

  if (lower.includes("native-audio") || lower.includes("-live")) {
    score += 120;
  }
  if (lower.includes("duplex")) {
    // Full-duplex models may require the newer Live Interactions API rather than BidiGenerateContent
    score -= 40;
  }

  const isExp = lower.includes("exp") || lower.includes("experimental");
  const isPreview = lower.includes("preview") || lower.includes("beta");
  if (!isExp && !isPreview) {
    score += 25;
  } else if (isPreview) {
    score += 10;
  }

  score += parseDateTieBreaker(lower) * 0.5;
  return score;
}

function scoreTtsModel(name: string): number {
  const lower = name.toLowerCase();
  let score = parseVersionScore(lower);

  // For flashcards, Flash TTS models provide much lower latency than Pro TTS
  if (lower.includes("flash-lite")) {
    score += 32;
  } else if (lower.includes("flash")) {
    score += 35;
  } else if (lower.includes("pro")) {
    score += 15;
  }

  const isPreview = lower.includes("preview") || lower.includes("exp");
  if (!isPreview) {
    score += 25;
  } else {
    score += 10;
  }

  score += parseDateTieBreaker(lower) * 0.5;
  return score;
}

const STANDARD_EXCLUDED_KEYWORDS = [
  "embedding",
  "aqa",
  "imagen",
  "veo",
  "lyria",
  "tts",
  "robotics",
  "computer-use",
  "deep-research",
  "transcribe",
  "translate",
  "native-audio",
  "-audio",
  "audio-",
  "-live",
  "live-",
  "-image",
  "image-",
  "image-generation",
  "-video",
  "duplex",
  "realtime",
  "vision",
  "customtools",
];

const LIVE_EXCLUDED_KEYWORDS = [
  "embedding",
  "aqa",
  "imagen",
  "veo",
  "lyria",
  "tts",
  "transcribe",
  "translate",
  "robotics",
  "-image",
  "image-",
  "computer-use",
  "deep-research",
  "customtools",
];

export interface RawModelInfo {
  name: string;
  supportedActions: string[];
}

export function classifyAndRankModels(allModels: RawModelInfo[]): ModelListResult {
  const fallbacks: ModelListResult = {
    standard: [...FALLBACK_STANDARD_MODELS],
    live: [...FALLBACK_LIVE_MODELS],
    tts: [...FALLBACK_TTS_MODELS],
    recommended: {
      standard: FALLBACK_STANDARD_MODELS[0],
      live: FALLBACK_LIVE_MODELS[1],
      tts: FALLBACK_TTS_MODELS[FALLBACK_TTS_MODELS.length - 1],
    },
  };

  const geminiModels = allModels
    .map((m) => ({
      name: m.name.replace(/^models\//, ""),
      supportedActions: m.supportedActions || [],
    }))
    .filter((m) => m.name.toLowerCase().startsWith("gemini-"));

  const standardCandidates = geminiModels
    .filter((m) => {
      const lower = m.name.toLowerCase();
      const supportsGenerate = m.supportedActions.some(
        (a) => a.toLowerCase() === "generatecontent"
      );
      if (!supportsGenerate) return false;
      if (STANDARD_EXCLUDED_KEYWORDS.some((kw) => lower.includes(kw))) return false;
      return true;
    })
    .sort((a, b) => scoreStandardModel(b.name) - scoreStandardModel(a.name))
    .map((m) => m.name);

  const liveCandidates = geminiModels
    .filter((m) => {
      const lower = m.name.toLowerCase();
      if (LIVE_EXCLUDED_KEYWORDS.some((kw) => lower.includes(kw))) return false;
      const supportsBidi = m.supportedActions.some((a) =>
        a.toLowerCase().includes("bidigeneratecontent")
      );
      const looksLikeLive =
        lower.includes("native-audio") || lower.includes("-live") || lower.includes("live-");
      return supportsBidi || looksLikeLive;
    })
    .sort((a, b) => {
      const aBidi = a.supportedActions.some((act) =>
        act.toLowerCase().includes("bidigeneratecontent")
      );
      const bBidi = b.supportedActions.some((act) =>
        act.toLowerCase().includes("bidigeneratecontent")
      );
      return scoreLiveModel(b.name, bBidi) - scoreLiveModel(a.name, aBidi);
    })
    .map((m) => m.name);

  const ttsCandidates = geminiModels
    .filter((m) => {
      const lower = m.name.toLowerCase();
      const supportsGenerate = m.supportedActions.some(
        (a) => a.toLowerCase() === "generatecontent"
      );
      return supportsGenerate && lower.includes("tts") && !lower.includes("-image");
    })
    .sort((a, b) => scoreTtsModel(b.name) - scoreTtsModel(a.name))
    .map((m) => m.name);

  const standard = standardCandidates.length > 0 ? standardCandidates : fallbacks.standard;
  const live = liveCandidates.length > 0 ? liveCandidates : fallbacks.live;
  const tts = ttsCandidates.length > 0 ? ttsCandidates : fallbacks.tts;

  return {
    standard,
    live,
    tts,
    recommended: {
      standard: standard[0],
      live: live[0],
      tts: tts[0],
    },
  };
}

export async function listAvailableModels(
  apiKey?: string,
  forceRefresh = false
): Promise<ModelListResult> {
  const key = getEffectiveApiKey(apiKey);

  const fallbacks: ModelListResult = {
    standard: [...FALLBACK_STANDARD_MODELS],
    live: [...FALLBACK_LIVE_MODELS],
    tts: [...FALLBACK_TTS_MODELS],
    recommended: {
      standard: FALLBACK_STANDARD_MODELS[0],
      live: FALLBACK_LIVE_MODELS[1],
      tts: FALLBACK_TTS_MODELS[FALLBACK_TTS_MODELS.length - 1],
    },
  };

  if (!key) return fallbacks;

  if (
    !forceRefresh &&
    modelListCache &&
    modelListCache.apiKey === key &&
    Date.now() - modelListCache.fetchedAt < MODEL_CACHE_TTL_MS
  ) {
    return modelListCache.result;
  }

  const finishActivity = beginApiActivity("models", "listAvailableModels");
  try {
    const ai = new GoogleGenAI({ apiKey: key });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), MODEL_LIST_TIMEOUT_MS);

    const allModels: RawModelInfo[] = [];
    try {
      const pager = await ai.models.list({
        config: {
          pageSize: 100,
          abortSignal: controller.signal,
        },
      });
      for await (const m of pager) {
        if (!m.name) continue;
        allModels.push({
          name: m.name.replace(/^models\//, ""),
          supportedActions: m.supportedActions || [],
        });
        if (allModels.length >= 250) break;
      }
    } finally {
      clearTimeout(timer);
    }

    const result = classifyAndRankModels(allModels);

    modelListCache = {
      apiKey: key,
      fetchedAt: Date.now(),
      result,
    };

    finishActivity("success", result.recommended.standard);
    return result;
  } catch (error) {
    finishActivity(isQuotaExceededError(error) ? "rate_limited" : "error");
    console.error("Failed to list models:", error);
    return fallbacks;
  }
}

export interface ApiKeyValidationResult {
  valid: boolean;
  models?: ModelListResult;
  error?: ClassifiedGeminiError;
}

/**
 * Actively validates a Gemini API key against Google's models.list endpoint.
 * Unlike listAvailableModels (which silently falls back), this surfaces real auth/network/quota failures.
 */
export async function validateGeminiApiKey(apiKey: string): Promise<ApiKeyValidationResult> {
  const key = apiKey.trim();
  if (!key) {
    return {
      valid: false,
      error: classifyGeminiError(new Error("API Key is missing")),
    };
  }

  const finishActivity = beginApiActivity("models", "validateApiKey");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MODEL_LIST_TIMEOUT_MS);

  try {
    const ai = new GoogleGenAI({ apiKey: key });
    const allModels: RawModelInfo[] = [];
    const pager = await ai.models.list({
      config: {
        pageSize: 100,
        abortSignal: controller.signal,
      },
    });
    for await (const m of pager) {
      if (!m.name) continue;
      allModels.push({
        name: m.name.replace(/^models\//, ""),
        supportedActions: m.supportedActions || [],
      });
      if (allModels.length >= 250) break;
    }

    const result = classifyAndRankModels(allModels);
    modelListCache = {
      apiKey: key,
      fetchedAt: Date.now(),
      result,
    };
    finishActivity("success", result.recommended.standard);
    return { valid: true, models: result };
  } catch (error: any) {
    const isTimeout = controller.signal.aborted;
    const classified = isTimeout
      ? classifyGeminiError(new Error("REQUEST_TIMEOUT"))
      : classifyGeminiError(error);
    finishActivity(classified.category === "quota_exceeded" ? "rate_limited" : "error");
    return { valid: false, error: classified };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolves the active standard, live, and TTS models based on user preferences
 * and the live available models from the Gemini API.
 * If the user selects "auto" (or their previously saved model is no longer available),
 * automatically picks the highest-ranked available model.
 */
export async function resolveBestModels(
  apiKey?: string,
  standardPref?: string,
  livePref?: string
): Promise<{ standard: string; live: string; tts: string; available: ModelListResult }> {
  if (standardPref !== undefined) userModelPreference = standardPref || AUTO_MODEL;
  if (livePref !== undefined) userLiveModelPreference = livePref || AUTO_MODEL;

  const available = await listAvailableModels(apiKey);

  if (
    userModelPreference === AUTO_MODEL ||
    !available.standard.includes(userModelPreference)
  ) {
    resolvedStandardModel = available.recommended.standard;
  } else {
    resolvedStandardModel = userModelPreference;
  }

  if (
    userLiveModelPreference === AUTO_MODEL ||
    !available.live.includes(userLiveModelPreference)
  ) {
    resolvedLiveModel = available.recommended.live;
  } else {
    resolvedLiveModel = userLiveModelPreference;
  }

  resolvedTtsModel = available.recommended.tts;

  return {
    standard: resolvedStandardModel,
    live: resolvedLiveModel,
    tts: resolvedTtsModel,
    available,
  };
}

function getAI() {
  const key = getEffectiveApiKey();
  if (!key) {
    throw new Error("Gemini API Key is missing. Please set it up first.");
  }
  return new GoogleGenAI({ apiKey: key });
}

export type GeminiErrorCategory =
  | "quota_exceeded"
  | "invalid_api_key"
  | "service_overloaded"
  | "timeout"
  | "network_error"
  | "no_words_detected"
  | "unknown";

export interface ClassifiedGeminiError {
  category: GeminiErrorCategory;
  isExternalLimit: boolean;
  rawMessage: string;
}

export function classifyGeminiError(error: any): ClassifiedGeminiError {
  const status = error?.status ?? error?.code;
  const rawMessage = String(error?.message || error?.reason || error || "");
  const lower = rawMessage.toLowerCase();

  if (rawMessage === "NO_WORDS_DETECTED") {
    return { category: "no_words_detected", isExternalLimit: false, rawMessage };
  }
  if (
    status === 401 ||
    lower.includes("api_key_invalid") ||
    lower.includes("api key not valid") ||
    lower.includes("api key is missing") ||
    lower.includes("invalid api key")
  ) {
    return { category: "invalid_api_key", isExternalLimit: true, rawMessage };
  }
  if (
    status === 429 ||
    status === 402 ||
    lower.includes("resource_exhausted") ||
    lower.includes("quota") ||
    lower.includes("rate limit") ||
    lower.includes("too many requests") ||
    lower.includes("credits are depleted") ||
    lower.includes("billing")
  ) {
    return { category: "quota_exceeded", isExternalLimit: true, rawMessage };
  }
  if (
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    lower.includes("unavailable") ||
    lower.includes("overloaded") ||
    lower.includes("high demand") ||
    lower.includes("service unavailable")
  ) {
    return { category: "service_overloaded", isExternalLimit: true, rawMessage };
  }
  if (rawMessage === "REQUEST_TIMEOUT" || error?.name === "TimeoutError" || lower.includes("timeout")) {
    return { category: "timeout", isExternalLimit: true, rawMessage };
  }
  if (
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("enotfound") ||
    lower.includes("err_internet_disconnected") ||
    lower.includes("fetch failed")
  ) {
    return { category: "network_error", isExternalLimit: true, rawMessage };
  }
  return { category: "unknown", isExternalLimit: false, rawMessage };
}

export function isUserAbortedError(error: any): boolean {
  return error?.message === "USER_ABORTED" || error?.name === "UserAbortError";
}

function isRequestTimeoutError(error: any): boolean {
  return error?.message === "REQUEST_TIMEOUT" || error?.name === "TimeoutError";
}

function isThinkingConfigError(error: any): boolean {
  const status = error?.status;
  const msg = String(error?.message || "").toLowerCase();
  return (
    status === 400 &&
    (msg.includes("thinking") || msg.includes("thinking_level") || msg.includes("thinking_budget"))
  );
}

/**
 * Returns a low-latency thinking configuration tailored to the model generation.
 * Without this, Gemini 3 models default to HIGH thinking and Gemini 2.5 models run
 * dynamic thinking, which can add 15–60s of unnecessary latency to simple JSON tasks.
 */
export function getFastThinkingConfig(model: string): ThinkingConfig | undefined {
  const lower = model.toLowerCase();
  if (/^gemini-([3-9]|\d{2,})/.test(lower)) {
    // LOW is universally supported across Gemini 3+ Flash/Pro models (MINIMAL throws 400 on some models like gemini-3.8-flash)
    return { thinkingLevel: ThinkingLevel.LOW };
  }
  if (lower.startsWith("gemini-2.5")) {
    if (lower.includes("pro")) {
      return { thinkingBudget: 128 };
    }
    return { thinkingBudget: 0 };
  }
  return undefined;
}

function isInvalidApiKeyError(error: any): boolean {
  const status = error?.status;
  const msg = String(error?.message || "").toLowerCase();
  return (
    status === 401 ||
    msg.includes("api_key_invalid") ||
    msg.includes("api key not valid") ||
    msg.includes("api key is missing")
  );
}

function isModelNotFoundError(error: any): boolean {
  const status = error?.status;
  const msg = String(error?.message || "").toLowerCase();
  return (
    status === 404 ||
    msg.includes("not found") ||
    msg.includes("not_found") ||
    msg.includes("deprecated") ||
    msg.includes("is not supported for generatecontent")
  );
}

function isModelCompatibilityError(error: any): boolean {
  if (isInvalidApiKeyError(error)) return false;
  const status = error?.status;
  const msg = String(error?.message || "").toLowerCase();
  return (
    status === 400 ||
    status === 403 ||
    msg.includes("json mode") ||
    msg.includes("response_mime_type") ||
    msg.includes("response_schema") ||
    msg.includes("not supported") ||
    msg.includes("unsupported")
  );
}

function isTransientUnavailableError(error: any): boolean {
  const status = error?.status;
  const msg = String(error?.message || "").toLowerCase();
  return (
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    msg.includes("unavailable") ||
    msg.includes("overloaded") ||
    msg.includes("high demand") ||
    msg.includes("internal error")
  );
}

function isQuotaExceededError(error: any): boolean {
  const status = error?.status;
  const msg = String(error?.message || "").toLowerCase();
  return (
    status === 429 ||
    status === 402 ||
    msg.includes("resource_exhausted") ||
    msg.includes("quota") ||
    msg.includes("rate limit")
  );
}

function extractResponseText(response: any): string {
  if (typeof response?.text === "string" && response.text.trim()) {
    return response.text;
  }
  const parts = response?.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    const nonThoughtText = parts
      .filter((p: any) => !p?.thought && typeof p?.text === "string")
      .map((p: any) => p.text)
      .join("");
    if (nonThoughtText.trim()) return nonThoughtText;
    const anyText = parts
      .filter((p: any) => typeof p?.text === "string")
      .map((p: any) => p.text)
      .join("");
    if (anyText.trim()) return anyText;
  }
  return "";
}

function parseJsonResponse<T>(response: any, fallbackValue: T): T {
  const raw = extractResponseText(response).trim();
  if (!raw) return fallbackValue;
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  return JSON.parse(cleaned) as T;
}

async function callGenerateContentWithTimeout(
  ai: GoogleGenAI,
  request: Parameters<GoogleGenAI["models"]["generateContent"]>[0],
  timeoutMs: number,
  externalSignal?: AbortSignal
) {
  if (externalSignal?.aborted) {
    const err = new Error("USER_ABORTED");
    err.name = "UserAbortError";
    throw err;
  }

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    return await ai.models.generateContent({
      ...request,
      config: {
        ...request.config,
        abortSignal: controller.signal,
      },
    });
  } catch (error) {
    if (externalSignal?.aborted) {
      const abortErr = new Error("USER_ABORTED");
      abortErr.name = "UserAbortError";
      throw abortErr;
    }
    if (timedOut) {
      const timeoutErr = new Error("REQUEST_TIMEOUT");
      timeoutErr.name = "TimeoutError";
      throw timeoutErr;
    }
    throw error;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
}

interface StandardContentOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  fastThinking?: boolean;
  activityKind?: ApiActivityKind;
  activityOp?: string;
}

async function generateStandardContent(
  buildRequest: (model: string) => Parameters<GoogleGenAI["models"]["generateContent"]>[0],
  options: StandardContentOptions = {}
) {
  const {
    timeoutMs = STANDARD_REQUEST_TIMEOUT_MS,
    signal,
    fastThinking = true,
    activityKind = "text",
    activityOp = "generateContent",
  } = options;

  const ai = getAI();
  // Ensure auto model is resolved before first call
  if (userModelPreference === AUTO_MODEL && !modelListCache) {
    await resolveBestModels();
  }

  const finishActivity = beginApiActivity(activityKind, activityOp, resolvedStandardModel);

  const invokeModel = async (model: string, attemptTimeoutMs = timeoutMs) => {
    const baseRequest = buildRequest(model);
    const thinkingConfig =
      fastThinking && !baseRequest.config?.thinkingConfig
        ? getFastThinkingConfig(model)
        : undefined;

    if (!thinkingConfig) {
      return await callGenerateContentWithTimeout(ai, baseRequest, attemptTimeoutMs, signal);
    }

    try {
      return await callGenerateContentWithTimeout(
        ai,
        {
          ...baseRequest,
          config: {
            ...baseRequest.config,
            thinkingConfig,
          },
        },
        attemptTimeoutMs,
        signal
      );
    } catch (err) {
      if (isThinkingConfigError(err)) {
        console.warn(`Model "${model}" rejected thinkingConfig, retrying without it...`);
        return await callGenerateContentWithTimeout(ai, baseRequest, attemptTimeoutMs, signal);
      }
      throw err;
    }
  };

  const triedModels = new Set<string>();
  const primaryModel = resolvedStandardModel;
  triedModels.add(primaryModel);

  const getFallbackQueue = async (forceRefresh: boolean): Promise<string[]> => {
    const refreshed = await listAvailableModels(undefined, forceRefresh);
    // Prioritize known-fast GA / Flash-Lite models that exist in available list (or fallback list)
    // so recovery happens in 1-2s instead of chaining into another slow 30s+ model.
    const availableSet = new Set(refreshed.standard);
    const preferredFast = FALLBACK_STANDARD_MODELS.filter((m) => availableSet.has(m));
    const candidates = [...preferredFast, ...refreshed.standard, ...FALLBACK_STANDARD_MODELS];
    const seen = new Set<string>(triedModels);
    const unique: string[] = [];
    for (const candidate of candidates) {
      if (candidate && !seen.has(candidate)) {
        seen.add(candidate);
        unique.push(candidate);
      }
    }
    return unique.slice(0, 3);
  };

  // In AUTO mode for standard text calls, fail over quickly (10s) if a sluggish model stalls
  const primaryTimeoutMs =
    userModelPreference === AUTO_MODEL &&
    timeoutMs === STANDARD_REQUEST_TIMEOUT_MS &&
    primaryModel !== FALLBACK_STANDARD_MODELS[0]
      ? AUTO_PRIMARY_TIMEOUT_MS
      : timeoutMs;

  let activeError: any;
  try {
    const res = await invokeModel(primaryModel, primaryTimeoutMs);
    finishActivity("success", primaryModel);
    return res;
  } catch (error) {
    activeError = error;
    if (isUserAbortedError(activeError) || isInvalidApiKeyError(activeError)) {
      finishActivity("error", primaryModel);
      throw activeError;
    }

    const isPrimaryPreview =
      primaryModel.toLowerCase().includes("preview") || primaryModel.toLowerCase().includes("exp");

    // Retry same model once on transient 503 ONLY when not an overloaded preview model in auto mode
    if (isTransientUnavailableError(activeError) && !(userModelPreference === AUTO_MODEL && isPrimaryPreview)) {
      console.warn(`Model "${primaryModel}" temporarily unavailable. Retrying once...`);
      await new Promise((r) => setTimeout(r, 1000));
      try {
        const retryRes = await invokeModel(primaryModel);
        finishActivity("success", primaryModel);
        return retryRes;
      } catch (retryError) {
        activeError = retryError;
        if (isUserAbortedError(activeError) || isInvalidApiKeyError(activeError)) {
          finishActivity("error", primaryModel);
          throw activeError;
        }
      }
    }

    const canFallback =
      isModelNotFoundError(activeError) ||
      isModelCompatibilityError(activeError) ||
      (userModelPreference === AUTO_MODEL &&
        (isRequestTimeoutError(activeError) ||
          isTransientUnavailableError(activeError) ||
          isQuotaExceededError(activeError)));

    if (!canFallback) {
      finishActivity(isQuotaExceededError(activeError) ? "rate_limited" : "error", primaryModel);
      throw activeError;
    }

    console.warn(
      `Model "${primaryModel}" failed (${activeError?.status || activeError?.message || "error"}). Falling back to next available standard model...`
    );

    const fallbackQueue = await getFallbackQueue(isModelNotFoundError(activeError) || !modelListCache);
    let lastError = activeError;

    for (const fallbackModel of fallbackQueue) {
      triedModels.add(fallbackModel);
      try {
        const result = await invokeModel(fallbackModel);
        resolvedStandardModel = fallbackModel;
        console.info(`Switched active standard model to working fallback: "${fallbackModel}"`);
        finishActivity("success", fallbackModel);
        return result;
      } catch (fallbackError) {
        lastError = fallbackError;
        if (isUserAbortedError(fallbackError) || isInvalidApiKeyError(fallbackError)) {
          finishActivity("error", fallbackModel);
          throw fallbackError;
        }
        console.warn(`Fallback model "${fallbackModel}" failed:`, fallbackError);
      }
    }

    finishActivity(isQuotaExceededError(lastError) ? "rate_limited" : "error", primaryModel);
    throw lastError;
  }
}

function getLangName(lang: string) {
  const code = lang.toLowerCase();
  if (code.startsWith("ko")) return "한국어 (Korean)";
  if (code.startsWith("ja")) return "日本語 (Japanese)";
  if (code.startsWith("zh-cn") || code.startsWith("zh-hans")) return "简体中文 (Simplified Chinese)";
  if (code.startsWith("zh")) return "繁體中文 (Traditional Chinese)";
  if (code.startsWith("es")) return "Español (Spanish)";
  if (code.startsWith("fr")) return "Français (French)";
  if (code.startsWith("de")) return "Deutsch (German)";
  return "繁體中文 (Traditional Chinese)";
}

function normalizeWordList(rawData: any): Word[] {
  const list = Array.isArray(rawData)
    ? rawData
    : Array.isArray(rawData?.words)
      ? rawData.words
      : [];
  return list
    .filter((item: any) => item && typeof item.word === "string" && item.word.trim())
    .map((item: any) => ({
      word: item.word.trim(),
      translation: String(item.meaning || item.translation || "").trim(),
      partOfSpeech: String(item.pos || item.partOfSpeech || "").trim(),
      exampleSentence: String(item.exampleSentence || "").trim(),
      exampleTranslation: String(item.exampleTranslation || "").trim(),
    }));
}

export async function generateVocabulary(
  topic: string,
  level: string,
  count: number,
  lang: string,
  signal?: AbortSignal
): Promise<Word[]> {
  try {
    const langName = getLangName(lang);
    const response = await generateStandardContent(
      (model) => ({
        model,
        contents: `You are a professional English teacher. Please generate ${count} essential vocabulary words based on: level "${level}", topic "${topic}". Please respond in JSON format and set the translation and explanation to ${langName}. Include fields: word (English word), pos (part of speech), meaning (word translation), exampleSentence (English sentence), exampleTranslation (example translation).`,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                word: { type: Type.STRING },
                meaning: { type: Type.STRING },
                pos: { type: Type.STRING },
                exampleSentence: { type: Type.STRING },
                exampleTranslation: { type: Type.STRING },
              },
              required: ["word", "meaning", "pos", "exampleSentence", "exampleTranslation"],
            },
          },
        },
      }),
      { signal, activityKind: "text", activityOp: "generateVocabulary" }
    );

    const rawData = parseJsonResponse<any[]>(response, []);
    return normalizeWordList(rawData);
  } catch (error) {
    if (!isUserAbortedError(error)) {
      logApiError("Gemini", "generateVocabulary", error, { topic, level, count, lang, model: resolvedStandardModel });
    }
    throw error;
  }
}

export async function extractWordsFromImage(
  base64Data: string,
  mimeType: string,
  count: number,
  lang: string,
  signal?: AbortSignal
): Promise<Word[]> {
  try {
    const langName = getLangName(lang);
    const response = await generateStandardContent(
      (model) => ({
        model,
        contents: [
          {
            inlineData: {
              data: base64Data,
              mimeType: mimeType,
            },
          },
          `Please extract English vocabulary words from this image. Return a JSON array with a maximum of ${count} words. Use ${langName} for translations and explanations. 
        Each word object must include: 
        - word: English word
        - meaning: translation in ${langName}
        - pos: part of speech (e.g., n., v., adj.)
        - exampleSentence: a simple English example sentence
        - exampleTranslation: translation of the example sentence in ${langName}
        
        If there are not enough words in the image, extract as many as possible. If no words are found, return an empty array [].`,
        ],
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                word: { type: Type.STRING },
                meaning: { type: Type.STRING },
                pos: { type: Type.STRING },
                exampleSentence: { type: Type.STRING },
                exampleTranslation: { type: Type.STRING },
              },
              required: ["word", "meaning", "pos", "exampleSentence", "exampleTranslation"],
            },
          },
        },
      }),
      { timeoutMs: IMAGE_REQUEST_TIMEOUT_MS, signal, activityKind: "image", activityOp: "extractWordsFromImage" }
    );

    const rawData = parseJsonResponse<any[]>(response, []);
    return normalizeWordList(rawData);
  } catch (error) {
    if (!isUserAbortedError(error)) {
      logApiError("Gemini", "extractWordsFromImage", error, { mimeType, count, lang, model: resolvedStandardModel });
    }
    throw error;
  }
}

export async function extractWordsFromText(
  text: string,
  count: number,
  lang: string,
  signal?: AbortSignal
): Promise<Word[]> {
  try {
    const langName = getLangName(lang);
    const response = await generateStandardContent(
      (model) => ({
        model,
        contents: `Please extract English vocabulary words from the following text. Return a JSON array with a maximum of ${count} words. Use ${langName} for translations and explanations.
        Each word object must include:
        - word: English word
        - meaning: translation in ${langName}
        - pos: part of speech (e.g., n., v., adj.)
        - exampleSentence: a simple English example sentence
        - exampleTranslation: translation of the example sentence in ${langName}
        
        If there are not enough words in the text, extract as many as possible. If no words are found, return an empty array [].
        
        Text:
        ${text}`,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                word: { type: Type.STRING },
                meaning: { type: Type.STRING },
                pos: { type: Type.STRING },
                exampleSentence: { type: Type.STRING },
                exampleTranslation: { type: Type.STRING },
              },
              required: ["word", "meaning", "pos", "exampleSentence", "exampleTranslation"],
            },
          },
        },
      }),
      { signal, activityKind: "text", activityOp: "extractWordsFromText" }
    );

    const rawData = parseJsonResponse<any[]>(response, []);
    return normalizeWordList(rawData);
  } catch (error) {
    if (!isUserAbortedError(error)) {
      logApiError("Gemini", "extractWordsFromText", error, { textLen: text.length, count, lang, model: resolvedStandardModel });
    }
    throw error;
  }
}

export async function fillWordDetails(words: string[], lang: string): Promise<Word[]> {
  if (words.length === 0) return [];
  try {
    const langName = getLangName(lang);
    const response = await generateStandardContent(
      (model) => ({
        model,
        contents: `Please provide ${langName} translation, part of speech, a simple practical example sentence, and its ${langName} translation for the following English words.
        Respond in a JSON array where each object contains:
        - word: English word
        - meaning: translation in ${langName}
        - pos: part of speech (e.g., n., v., adj.)
        - exampleSentence: a simple English example sentence
        - exampleTranslation: translation of the example sentence in ${langName}
        
        Words:
        ${words.join("\n")}`,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                word: { type: Type.STRING },
                meaning: { type: Type.STRING },
                pos: { type: Type.STRING },
                exampleSentence: { type: Type.STRING },
                exampleTranslation: { type: Type.STRING },
              },
              required: ["word", "meaning", "pos", "exampleSentence", "exampleTranslation"],
            },
          },
        },
      }),
      { activityKind: "text", activityOp: "fillWordDetails" }
    );

    const rawData = parseJsonResponse<any[]>(response, []);
    return normalizeWordList(rawData);
  } catch (error) {
    logApiError("Gemini", "fillWordDetails", error, { wordsCount: words.length, lang, model: resolvedStandardModel });
    throw error;
  }
}

export function getVoiceConfig(style: TeacherStyle, voice?: TeacherVoice) {
  const voiceName: TeacherVoice = voice || getDefaultVoiceForStyle(style);
  switch (style) {
    case "enthusiastic":
      return { voiceName, lang: "en-US", pitch: 1.15, rate: 1.05 };
    case "strict":
      return { voiceName, lang: "en-GB", pitch: 0.85, rate: 0.95 };
    case "socratic":
      return { voiceName, lang: "en-US", pitch: 1.0, rate: 0.9 };
    case "humorous":
      return { voiceName, lang: "en-US", pitch: 1.1, rate: 1.02 };
    default:
      return { voiceName, lang: "en-US", pitch: 1.0, rate: 1.0 };
  }
}

export function resolveBcp47Lang(lang: string): string {
  const code = (lang || "").toLowerCase();
  if (code.startsWith("ko")) return "ko-KR";
  if (code.startsWith("ja")) return "ja-JP";
  if (code.startsWith("zh-cn") || code.startsWith("zh-hans")) return "zh-CN";
  if (code.startsWith("zh")) return "zh-TW";
  if (code.startsWith("es")) return "es-ES";
  if (code.startsWith("fr")) return "fr-FR";
  if (code.startsWith("de")) return "de-DE";
  if (code.startsWith("en-gb")) return "en-GB";
  if (code.startsWith("en")) return "en-US";
  return "zh-TW";
}

export interface SpeechSegment {
  text: string;
  lang: string;
}

/**
 * Splits a teacher explanation script into clean language-tagged segments so browser TTS
 * speaks English words/letters/examples in en-US and localized explanations in their exact native voice
 * (preventing Windows zh-TW voices from mispronouncing Japanese kanji as Chinese).
 */
export function buildLocalTeacherScriptSegments(
  word: Word,
  lang: string,
  englishLang = "en-US"
): SpeechSegment[] {
  const letters = word.word
    .split("")
    .filter((ch) => /[a-zA-Z]/.test(ch))
    .join(", ");
  const code = (lang || "").toLowerCase();
  const nativeLang = resolveBcp47Lang(lang);

  if (code.startsWith("ko")) {
    return [
      { text: `${word.word}. ${word.word}.`, lang: englishLang },
      { text: "철자는", lang: nativeLang },
      { text: `${letters}.`, lang: englishLang },
      { text: `입니다. 뜻은 ${word.translation} 입니다. 예문.`, lang: nativeLang },
      { text: `${word.exampleSentence}`, lang: englishLang },
      { text: `${word.exampleTranslation}`, lang: nativeLang },
    ].filter((s) => s.text.trim().length > 0);
  }
  if (code.startsWith("ja")) {
    return [
      { text: `${word.word}. ${word.word}.`, lang: englishLang },
      { text: "スペルは", lang: nativeLang },
      { text: `${letters}.`, lang: englishLang },
      { text: `です。意味は、${word.translation}、です。例文。`, lang: nativeLang },
      { text: `${word.exampleSentence}`, lang: englishLang },
      { text: `${word.exampleTranslation}`, lang: nativeLang },
    ].filter((s) => s.text.trim().length > 0);
  }
  if (code.startsWith("zh-cn") || code.startsWith("zh-hans")) {
    return [
      { text: `${word.word}. ${word.word}.`, lang: englishLang },
      { text: "拼写是", lang: nativeLang },
      { text: `${letters}.`, lang: englishLang },
      { text: `意思是${word.translation}。例句：`, lang: nativeLang },
      { text: `${word.exampleSentence}`, lang: englishLang },
      { text: `${word.exampleTranslation}`, lang: nativeLang },
    ].filter((s) => s.text.trim().length > 0);
  }
  if (code.startsWith("es")) {
    return [
      { text: `${word.word}. ${word.word}.`, lang: englishLang },
      { text: "Se deletrea", lang: nativeLang },
      { text: `${letters}.`, lang: englishLang },
      { text: `Significa ${word.translation}. Ejemplo:`, lang: nativeLang },
      { text: `${word.exampleSentence}`, lang: englishLang },
      { text: `${word.exampleTranslation}`, lang: nativeLang },
    ].filter((s) => s.text.trim().length > 0);
  }
  if (code.startsWith("fr")) {
    return [
      { text: `${word.word}. ${word.word}.`, lang: englishLang },
      { text: "Cela s'épelle", lang: nativeLang },
      { text: `${letters}.`, lang: englishLang },
      { text: `Cela signifie ${word.translation}. Exemple :`, lang: nativeLang },
      { text: `${word.exampleSentence}`, lang: englishLang },
      { text: `${word.exampleTranslation}`, lang: nativeLang },
    ].filter((s) => s.text.trim().length > 0);
  }
  if (code.startsWith("de")) {
    return [
      { text: `${word.word}. ${word.word}.`, lang: englishLang },
      { text: "Buchstabiert", lang: nativeLang },
      { text: `${letters}.`, lang: englishLang },
      { text: `Das bedeutet ${word.translation}. Beispiel:`, lang: nativeLang },
      { text: `${word.exampleSentence}`, lang: englishLang },
      { text: `${word.exampleTranslation}`, lang: nativeLang },
    ].filter((s) => s.text.trim().length > 0);
  }
  // Default: zh-Hant
  return [
    { text: `${word.word}. ${word.word}.`, lang: englishLang },
    { text: "拼法是", lang: nativeLang },
    { text: `${letters}.`, lang: englishLang },
    { text: `意思是${word.translation}。例句：`, lang: nativeLang },
    { text: `${word.exampleSentence}`, lang: englishLang },
    { text: `${word.exampleTranslation}`, lang: nativeLang },
  ].filter((s) => s.text.trim().length > 0);
}

function stripTrailingPunct(text: string): string {
  return (text || "").trim().replace(/[.。!！?？]+$/, "");
}

/**
 * Builds an instant, zero-latency teacher explanation script directly from the flashcard data.
 * Eliminates the slow 2-step serial LLM -> TTS round-trip (especially noticeable with thinking models)
 * and keeps the spoken example sentence 100% consistent with the card displayed on screen.
 */
export function buildLocalTeacherScript(word: Word, lang: string): string {
  const letters = word.word
    .split("")
    .filter((ch) => /[a-zA-Z]/.test(ch))
    .join(", ");
  const exEn = stripTrailingPunct(word.exampleSentence);
  const exTrans = stripTrailingPunct(word.exampleTranslation);
  const code = lang.toLowerCase();

  if (code.startsWith("ko")) {
    return `${word.word}. ${word.word}. 철자는 ${letters} 입니다. 뜻은 ${word.translation} 입니다. 예문: ${exEn}. ${exTrans}.`;
  }
  if (code.startsWith("ja")) {
    return `${word.word}. ${word.word}. スペルは ${letters} です。意味は、${word.translation}、です。例文：${exEn}. ${exTrans}。`;
  }
  if (code.startsWith("zh-cn") || code.startsWith("zh-hans")) {
    return `${word.word}，${word.word}。拼写是 ${letters}。意思是${word.translation}。例句：${exEn}. ${exTrans}。`;
  }
  if (code.startsWith("es")) {
    return `${word.word}. ${word.word}. Se deletrea ${letters}. Significa ${word.translation}. Ejemplo: ${exEn}. ${exTrans}.`;
  }
  if (code.startsWith("fr")) {
    return `${word.word}. ${word.word}. Cela s'épelle ${letters}. Cela signifie ${word.translation}. Exemple : ${exEn}. ${exTrans}.`;
  }
  if (code.startsWith("de")) {
    return `${word.word}. ${word.word}. Buchstabiert ${letters}. Das bedeutet ${word.translation}. Beispiel: ${exEn}. ${exTrans}.`;
  }
  // Default: zh-Hant
  return `${word.word}，${word.word}。拼法是 ${letters}。意思是${word.translation}。例句：${exEn}. ${exTrans}。`;
}

export async function generateTeacherScript(word: string, meaning: string, lang: string): Promise<string> {
  try {
    const langName = getLangName(lang);
    const response = await generateStandardContent((model) => ({
      model,
      contents: `You are a friendly English tutor. The word to teach now is '${word}' (translation: ${meaning}). Please generate a short teaching script in ${langName} that includes: 1. Pronouncing the word twice, 2. Spelling out the letters, 3. A simple explanation, and 4. Creating a real-life English example sentence with its ${langName} translation. Please reply in plain text only for the TTS system to read.`,
    }));
    return extractResponseText(response);
  } catch (error) {
    logApiError("Gemini", "generateTeacherScript", error, { word, meaning, lang, model: resolvedStandardModel });
    throw error;
  }
}

function getAudioCacheKey(text: string, voiceName: TeacherVoice, langTag = "en-US"): string {
  return `${resolvedTtsModel}|${voiceName}|${langTag}|${text}`;
}

function setAudioCache(key: string, audio: GeneratedAudio) {
  if (audioCache.size >= MAX_AUDIO_CACHE_SIZE) {
    const firstKey = audioCache.keys().next().value;
    if (firstKey) audioCache.delete(firstKey);
  }
  audioCache.set(key, audio);
}

export function getCachedAudio(
  text: string,
  teacherStyle: TeacherStyle = "enthusiastic",
  teacherVoice?: TeacherVoice,
  langTag = "en-US"
): GeneratedAudio | undefined {
  const cleanText = text.replace(/[*_#`]/g, "").trim();
  if (!cleanText) return undefined;
  const voiceName = getVoiceConfig(teacherStyle, teacherVoice).voiceName;
  return audioCache.get(getAudioCacheKey(cleanText, voiceName, langTag));
}

const TTS_QUOTA_COOLDOWN_MS = 60_000;
const ttsModelCooldownUntil = new Map<string, number>();

function getOrderedTtsCandidates(): string[] {
  const fromCache = modelListCache?.result.tts || [];
  const all = [resolvedTtsModel, ...fromCache, ...FALLBACK_TTS_MODELS];
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const m of all) {
    if (m && !seen.has(m)) {
      seen.add(m);
      unique.push(m);
    }
  }
  return unique;
}

function isTtsModelCoolingDown(model: string): boolean {
  const until = ttsModelCooldownUntil.get(model) || 0;
  return Date.now() < until;
}

export function isTtsQuotaCooldownActive(): boolean {
  const candidates = getOrderedTtsCandidates();
  return candidates.length > 0 && candidates.every((m) => isTtsModelCoolingDown(m));
}

export async function generateAudio(
  text: string,
  teacherStyle: TeacherStyle = "enthusiastic",
  teacherVoice?: TeacherVoice,
  options?: { background?: boolean; lang?: string; isScript?: boolean }
): Promise<GeneratedAudio | undefined> {
  if (!text || text.trim() === "") return undefined;

  const cleanText = text.replace(/[*_#`]/g, "").trim();
  if (!cleanText) return undefined;

  if (!modelListCache) {
    try {
      await resolveBestModels();
    } catch {
      // Ignore and use fallback TTS model
    }
  }

  const voiceConfig = getVoiceConfig(teacherStyle, teacherVoice);
  const langTag = options?.lang ? resolveBcp47Lang(options.lang) : "en-US";
  const candidates = getOrderedTtsCandidates().filter((m) => !isTtsModelCoolingDown(m));
  if (candidates.length === 0) {
    return undefined;
  }

  const primaryTtsModel = candidates[0];
  const cacheKey = getAudioCacheKey(cleanText, voiceConfig.voiceName, langTag);
  const cached = audioCache.get(cacheKey);
  if (cached) return cached;

  const existingRequest = inFlightAudio.get(cacheKey);
  if (existingRequest) return existingRequest;

  const isBg = Boolean(options?.background);
  const finishActivity = beginApiActivity(
    "tts",
    isBg ? "prefetchAudio" : "generateAudio",
    primaryTtsModel,
    isBg
  );

  const ttsTimeoutMs = options?.isScript ? 15_000 : 12_000;

  const requestPromise = (async () => {
    const callTts = async (model: string): Promise<GeneratedAudio | undefined> => {
      // Send pure spoken text without English meta-instructions so TTS models never read prompts aloud.
      const response = await callGenerateContentWithTimeout(
        getAI(),
        {
          model,
          contents: [{ parts: [{ text: cleanText }] }],
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: voiceConfig.voiceName },
              },
            },
          },
        },
        ttsTimeoutMs
      );
      const inlineData = response.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
      if (!inlineData?.data) return undefined;
      return {
        data: inlineData.data,
        mimeType: inlineData.mimeType,
      };
    };

    let lastError: any = null;
    try {
      for (const candidateModel of candidates) {
        try {
          debugLog("GeminiTTS", `Calling ${candidateModel}`, {
            len: cleanText.length,
            isScript: Boolean(options?.isScript),
            timeoutMs: ttsTimeoutMs,
          });
          const audio = await callTts(candidateModel);
          if (audio) {
            resolvedTtsModel = candidateModel;
            setAudioCache(getAudioCacheKey(cleanText, voiceConfig.voiceName, langTag), audio);
            setAudioCache(cacheKey, audio);
            finishActivity("success", candidateModel);
            return audio;
          }
        } catch (error: any) {
          lastError = error;
          if (isInvalidApiKeyError(error)) {
            finishActivity("error", candidateModel);
            logApiError("Gemini", "generateAudio", error, { textLen: cleanText.length, teacherStyle, teacherVoice: voiceConfig.voiceName, model: candidateModel });
            return undefined;
          }
          if (isQuotaExceededError(error)) {
            ttsModelCooldownUntil.set(candidateModel, Date.now() + TTS_QUOTA_COOLDOWN_MS);
            console.warn(`TTS model "${candidateModel}" quota exceeded (429), trying next TTS model...`);
            continue;
          }
          if (
            isRequestTimeoutError(error) ||
            isModelNotFoundError(error) ||
            isTransientUnavailableError(error) ||
            isModelCompatibilityError(error)
          ) {
            if (!isRequestTimeoutError(error)) {
              ttsModelCooldownUntil.set(candidateModel, Date.now() + TTS_QUOTA_COOLDOWN_MS);
            }
            console.warn(`TTS model "${candidateModel}" unavailable (${error?.status || error?.message}), trying next TTS model...`);
            continue;
          }
          // Non-retriable error
          break;
        }
      }

      finishActivity(isQuotaExceededError(lastError) ? "rate_limited" : "error", primaryTtsModel);
      if (lastError) {
        logApiError("Gemini", "generateAudio", lastError, {
          textLen: cleanText.length,
          teacherStyle,
          teacherVoice: voiceConfig.voiceName,
          model: primaryTtsModel,
        });
      }
      console.warn("All Gemini TTS models unavailable or quota exceeded, falling back to browser TTS.");
      return undefined;
    } finally {
      inFlightAudio.delete(cacheKey);
    }
  })();

  inFlightAudio.set(cacheKey, requestPromise);
  return requestPromise;
}

/**
 * Silently preloads flashcard audio in the background so playback starts immediately on click.
 */
export function prefetchAudio(
  text: string,
  teacherStyle: TeacherStyle = "enthusiastic",
  teacherVoice?: TeacherVoice
): void {
  if (!text || !text.trim() || isTtsQuotaCooldownActive()) return;
  generateAudio(text, teacherStyle, teacherVoice, { background: true }).catch(() => {});
}

export async function evaluateSpeakingDialog(
  word: string,
  meaning: string,
  studentInput: string,
  history: any[],
  lang: string
): Promise<{ response: string; isCorrect: boolean }> {
  try {
    const langName = getLangName(lang);
    const systemInstruction = `You are an English speaking tutor. Test word: ${word} (Meaning: ${meaning}).
    Goal: Guide the student to complete "pronouncing the word" and "spelling out the letters".
    Rules:
    1. Students can complete "pronunciation" and "spelling" separately or together.
    2. Respond in ${langName}.
    3. If the student only pronounces it correctly, briefly praise them and ask them to spell it. If they only spell it correctly, briefly praise them and ask them to pronounce it.
    4. Only when the student has "pronounced correctly" AND "spelled correctly" in the conversation, append the "[CORRECT]" tag at the end of the response.
    5. If wrong, give very brief hints (e.g., first letter sound), do not give the answer directly.
    6. Responses must be extremely brief, direct, and never wasteful.
    7. Plain text only, no Markdown.`;

    const chat = getAI().chats.create({
      model: resolvedStandardModel,
      config: {
        systemInstruction,
      },
      history: history,
    });

    const response = await chat.sendMessage({ message: studentInput });
    const responseText = response.text || response.candidates?.[0]?.content?.parts?.[0]?.text || "";
    const isCorrect = responseText.includes("[CORRECT]");
    const cleanResponse = responseText.replace("[CORRECT]", "").trim();

    return { response: cleanResponse, isCorrect };
  } catch (error) {
    logApiError("Gemini", "evaluateSpeakingDialog", error, { word, meaning, lang, model: resolvedStandardModel });
    throw error;
  }
}

export interface LiveSpeakingSessionHandle {
  sendRealtimeInput: (params: Parameters<Session["sendRealtimeInput"]>[0]) => void;
  sendClientContent: (params: Parameters<Session["sendClientContent"]>[0]) => void;
  sendToolResponse: (params: Parameters<Session["sendToolResponse"]>[0]) => void;
  close: () => void;
  getCurrentWord: () => { index: number; word: string; translation: string } | null;
  startOpening: () => void;
  submitAudioTurn: (pcm16Bytes: Uint8Array, sampleRate?: number) => Promise<BlindGraderOutcome | null>;
  requestRepeat: () => void;
  requestHint: () => HintSnapshot | null;
  skipCurrentWord: (feedback?: string) => BlindGraderOutcome | null;
}

export interface LiveSpeakingCallbacks {
  onAudioData: (base64: string) => void;
  onInterrupted: () => void;
  onWordResult: (result: LiveWordResult, completedCount: number, totalCount: number) => void;
  onTestFinished: (score: number, feedback: string) => void;
  onTeacherPromptSent?: (info: { text: string; targetWord: string | null }) => void;
  onAnswerLeakBlocked?: (info: {
    expectedText: string;
    leakedTranscript: string;
    targetWord: string;
  }) => void;
  onSpeechGraded?: (outcome: BlindGraderOutcome) => void;
  onGradingStateChange?: (isGrading: boolean) => void;
  onOutputTranscript?: (text: string) => void;
  onInputTranscript?: (text: string) => void;
  onTurnComplete?: () => void;
  onError?: (error: any) => void;
  onClose?: (event?: any) => void;
}

export interface TranscribedStudentSpeech {
  heardWord: string;
  heardLetters: string[];
  studentIntent: "answer" | "repeat" | "hint" | "skip";
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  const chunkSize = 8192;
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function encodePcm16ToWavBase64(pcmBytes: Uint8Array, sampleRate = 16000): string {
  const wav = new Uint8Array(44 + pcmBytes.byteLength);
  const view = new DataView(wav.buffer);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) wav[offset + i] = s.charCodeAt(i);
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + pcmBytes.byteLength, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, pcmBytes.byteLength, true);
  wav.set(pcmBytes, 44);
  return uint8ArrayToBase64(wav);
}

const STATELESS_ASR_MODEL_PRIORITY = [
  "gemini-3.1-flash-lite",
  "gemini-3.1-flash-lite-preview",
  "gemini-2.5-flash",
  "gemini-3-flash-preview",
  "gemini-2.5-flash-lite",
];

/**
 * Stateless Blind Phonetic Audio Transcriber:
 * Has ZERO target-word knowledge and ZERO conversation history, eliminating LLM spelling auto-correction
 * (e.g., preserves literal ["S","U","B","S","U","B"] or ["S","C","H","D","U","L","E"] verbatim).
 */
export async function transcribeStudentSpeakingTurn(
  pcm16Bytes: Uint8Array,
  lang: string,
  sampleRate = 16000
): Promise<TranscribedStudentSpeech> {
  const ai = getAI();
  const available = await listAvailableModels();
  const availableSet = new Set(available.standard || []);
  const orderedCandidates: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (m?: string) => {
    if (m && !seen.has(m)) {
      seen.add(m);
      orderedCandidates.push(m);
    }
  };

  if (userModelPreference !== AUTO_MODEL) {
    pushUnique(resolvedStandardModel);
  }
  for (const preferred of STATELESS_ASR_MODEL_PRIORITY) {
    if (availableSet.size === 0 || availableSet.has(preferred)) {
      pushUnique(preferred);
    }
  }
  pushUnique(resolvedStandardModel);
  for (const fallback of FALLBACK_STANDARD_MODELS) {
    pushUnique(fallback);
  }

  const wavBase64 = encodePcm16ToWavBase64(pcm16Bytes, sampleRate);
  const langName = getLangName(lang);
  const prompt = `You are a strict forensic acoustic transcriber for an English vocabulary spelling exam.
Listen carefully ONLY to the exact spoken sounds in this short audio clip.

Return JSON with:
1. "heardWord": The English word the student pronounced as a whole word (e.g. "subject", "schedule", "dog"), or "" if they only spelled individual letters or spoke in ${langName}.
2. "heardLetters": An array of the EXACT individual English alphabet letters spoken aloud one by one, in exact acoustic order (e.g. ["S","U","B","S","U","B"], ["S","C","H","D","U","L","E"], ["S","C","H","E"], ["D","O","G"]), or [] if no individual letters were spelled.
3. "studentIntent":
   - "repeat" ONLY if the student explicitly asked to repeat the question (in ${langName} or English).
   - "hint" ONLY if the student explicitly asked for a hint.
   - "skip" ONLY if the student explicitly asked to skip this word.
   - "answer" in all other cases (including silence or unclear speech).

CRITICAL ANTI-CORRECTION RULES:
- Students frequently make spelling mistakes, repeat letters (like S-U-B-S-U-B), skip middle letters (like S-C-H-D-U-L-E), or stop early (like S-C-H-E).
- DO NOT auto-correct, DO NOT use English dictionary spelling knowledge, and DO NOT insert any letter you did not explicitly hear spoken!
- Even if heardWord is "subject" or "schedule", transcribe heardLetters purely from the audio phonemes — nonsense or incomplete sequences like ["S","U","B","S","U","B"] or ["S","C","H","D","U","L","E"] MUST be preserved verbatim!`;

  const finishActivity = beginApiActivity("asr", "transcribeStudentSpeakingTurn", orderedCandidates[0]);
  let lastError: any = null;
  for (const model of orderedCandidates.slice(0, 4)) {
    const baseRequest: Parameters<GoogleGenAI["models"]["generateContent"]>[0] = {
      model,
      contents: [
        {
          parts: [
            { inlineData: { data: wavBase64, mimeType: "audio/wav" } },
            { text: prompt },
          ],
        },
      ],
      config: {
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            heardWord: { type: Type.STRING },
            heardLetters: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            studentIntent: { type: Type.STRING },
          },
          required: ["heardWord", "heardLetters", "studentIntent"],
        },
      },
    };

    try {
      const thinkingConfig = getFastThinkingConfig(model);
      let response;
      if (thinkingConfig) {
        try {
          response = await callGenerateContentWithTimeout(
            ai,
            { ...baseRequest, config: { ...baseRequest.config, thinkingConfig } },
            12000
          );
        } catch (err) {
          if (isThinkingConfigError(err)) {
            response = await callGenerateContentWithTimeout(ai, baseRequest, 12000);
          } else {
            throw err;
          }
        }
      } else {
        response = await callGenerateContentWithTimeout(ai, baseRequest, 12000);
      }

      const parsed = parseJsonResponse<{
        heardWord?: string;
        heardLetters?: string[];
        studentIntent?: string;
      }>(response, { heardWord: "", heardLetters: [], studentIntent: "answer" });

      const intentRaw = String(parsed.studentIntent || "answer").toLowerCase();
      const studentIntent: "answer" | "repeat" | "hint" | "skip" =
        intentRaw === "repeat" || intentRaw === "hint" || intentRaw === "skip"
          ? intentRaw
          : "answer";

      const heardLetters = Array.isArray(parsed.heardLetters)
        ? parsed.heardLetters
            .map((ch) => String(ch || "").trim().toUpperCase())
            .filter(Boolean)
        : [];

      finishActivity("success", model);
      return {
        heardWord: String(parsed.heardWord || "").trim(),
        heardLetters,
        studentIntent,
      };
    } catch (error) {
      lastError = error;
      if (isInvalidApiKeyError(error)) {
        finishActivity("error", model);
        throw error;
      }
      console.warn(
        `Stateless ASR model "${model}" failed (${(error as any)?.status || (error as any)?.message || "error"}), trying next...`
      );
    }
  }

  finishActivity(isQuotaExceededError(lastError) ? "rate_limited" : "error");
  logApiError("Gemini", "transcribeStudentSpeakingTurn", lastError, { lang });
  throw lastError || new Error("Speech transcription failed");
}

export async function startLiveSpeakingSession(
  words: LiveWordInput[],
  teacherStyle: TeacherStyle,
  lang: string,
  callbacks: LiveSpeakingCallbacks,
  teacherVoice?: TeacherVoice
): Promise<LiveSpeakingSessionHandle> {
  if (userLiveModelPreference === AUTO_MODEL && !modelListCache) {
    await resolveBestModels();
  }

  const langName = getLangName(lang);
  const stateMachine = new LiveWordStateMachine(words, lang);
  let finishTriggered = false;
  let isGradingTurn = false;
  let openingSent = false;

  let stylePrompt = "";
  switch (teacherStyle) {
    case "enthusiastic":
      stylePrompt = `【Voice Style: Enthusiastic & Warm】Speak with upbeat, warm, encouraging energy in ${langName}.`;
      break;
    case "strict":
      stylePrompt = `【Voice Style: Clear & Focused】Speak clearly, concisely, and steadily in ${langName}.`;
      break;
    case "socratic":
      stylePrompt = `【Voice Style: Patient & Gentle】Speak warmly, patiently, and encouragingly in ${langName}.`;
      break;
    case "humorous":
      stylePrompt = `【Voice Style: Friendly & Playful】Speak in a cheerful, lighthearted tone in ${langName}.`;
      break;
  }

  // DECOUPLED READ-ONLY LIVE VOICE ARCHITECTURE:
  // - Listening/Transcription is handled by stateless `transcribeStudentSpeakingTurn` (zero LLM spelling hallucination, zero mic echo).
  // - Grading & Progress are 100% deterministic in `LiveWordStateMachine`.
  // - Gemini Live acts STRICTLY as a low-latency verbatim voice announcer with ZERO tools and ZERO mic audio input.
  const systemInstruction = `You are a strictly read-only text-to-speech voice announcer for an English vocabulary exam conducted in ${langName}.
You are NOT a conversational AI assistant and NOT the student taking the exam.

STRICT VERBATIM ANNOUNCER RULES:
1. Every message you receive contains a script wrapped between [READ_ALOUD_ONLY] and [/READ_ALOUD_ONLY].
2. Read ONLY the exact words inside [READ_ALOUD_ONLY]...[/READ_ALOUD_ONLY] aloud naturally in ${langName}. NEVER pronounce the tags [READ_ALOUD_ONLY] or [/READ_ALOUD_ONLY].
3. CRITICAL ANTI-LEAK RULE: The script asks a student to translate, pronounce, or spell an English word. You MUST NEVER answer that question yourself! NEVER translate the cue word into English, NEVER say the English answer word, and NEVER spell out any English letters that are not explicitly written inside [READ_ALOUD_ONLY]...[/READ_ALOUD_ONLY].
4. NEVER add greetings, praise ("太棒了", "Great job"), extra sentences, XML tags, commentary, or explanations beyond what is written inside the tags.
5. NEVER repeat anything from a previous turn.
6. Once you finish reading the last word inside the tags, stop speaking immediately and remain silent until the next message arrives.
7. NEVER switch languages away from ${langName} (except for English words/letters explicitly written inside the tags).

${stylePrompt}`;

  let currentExpectedSpeakText = "";
  let currentProtectedTargetWord: string | null = null;
  let currentTurnOutputTranscript = "";
  let turnLeakBlocked = false;

  const liveCandidates: string[] = [];
  const seenLive = new Set<string>();
  const pushLive = (m?: string) => {
    if (m && !seenLive.has(m)) {
      seenLive.add(m);
      liveCandidates.push(m);
    }
  };
  pushLive(resolvedLiveModel);
  if (userLiveModelPreference === AUTO_MODEL) {
    for (const m of modelListCache?.result.live || []) pushLive(m);
    for (const m of FALLBACK_LIVE_MODELS) pushLive(m);
  }

  let rawSession: Session | null = null;
  let activeLiveModel = liveCandidates[0] || resolvedLiveModel;
  let lastConnectError: any = null;

  for (const candidateModel of liveCandidates.slice(0, 3)) {
    activeLiveModel = candidateModel;
    try {
      rawSession = await getAI().live.connect({
        model: candidateModel,
        callbacks: {
          onopen: () => {
            setLiveActivityState(true, candidateModel);
            console.log(`Live voice announcer opened with model: ${candidateModel}`);
          },
          onmessage: (message: LiveServerMessage) => {
            const transcriptChunk = message.serverContent?.outputTranscription?.text;
            if (transcriptChunk) {
              currentTurnOutputTranscript += transcriptChunk;
              callbacks.onOutputTranscript?.(transcriptChunk);

              if (
                !turnLeakBlocked &&
                currentProtectedTargetWord &&
                detectAnswerLeakInOutput(
                  currentTurnOutputTranscript,
                  currentProtectedTargetWord,
                  currentExpectedSpeakText
                )
              ) {
                turnLeakBlocked = true;
                console.warn(
                  `Blocked Live model answer leak for "${currentProtectedTargetWord}":`,
                  currentTurnOutputTranscript
                );
                callbacks.onInterrupted();
                callbacks.onAnswerLeakBlocked?.({
                  expectedText: currentExpectedSpeakText,
                  leakedTranscript: currentTurnOutputTranscript,
                  targetWord: currentProtectedTargetWord,
                });
                return;
              }
            }

            if (!turnLeakBlocked) {
              const parts = message.serverContent?.modelTurn?.parts;
              if (parts && parts.length > 0) {
                for (const part of parts) {
                  const base64Audio = part.inlineData?.data;
                  if (base64Audio) {
                    pulseLiveActivity();
                    callbacks.onAudioData(base64Audio);
                  }
                }
              }
            }

            if (message.serverContent?.turnComplete) {
              const wasLeakBlocked = turnLeakBlocked;
              turnLeakBlocked = false;
              currentTurnOutputTranscript = "";
              if (!wasLeakBlocked) {
                callbacks.onTurnComplete?.();
              }
            }

            if (message.serverContent?.interrupted) {
              callbacks.onInterrupted();
            }
          },
          onclose: (event) => {
            setLiveActivityState(false);
            console.log("Live session closed", {
              code: event?.code,
              reason: event?.reason,
              wasClean: event?.wasClean,
            });
            callbacks.onClose?.(event);
          },
          onerror: (error) => {
            setLiveActivityState(false);
            logApiError("Gemini", "startLiveSpeakingSession::onerror", error, {
              wordsCount: words.length,
              model: candidateModel,
            });
            console.error("Live session error:", error);
            callbacks.onError?.(error);
          },
        },
        config: {
          responseModalities: [Modality.AUDIO],
          outputAudioTranscription: {},
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: getVoiceConfig(teacherStyle, teacherVoice).voiceName },
            },
          },
          systemInstruction,
        },
      });

      resolvedLiveModel = candidateModel;
      break;
    } catch (error) {
      lastConnectError = error;
      if (isInvalidApiKeyError(error)) {
        logApiError("Gemini", "startLiveSpeakingSession", error, {
          wordsCount: words.length,
          model: candidateModel,
        });
        throw error;
      }
      console.warn(
        `Live model "${candidateModel}" failed to connect (${(error as any)?.status || (error as any)?.message || "error"}), trying next...`
      );
    }
  }

  if (!rawSession) {
    logApiError("Gemini", "startLiveSpeakingSession", lastConnectError, {
      wordsCount: words.length,
      model: activeLiveModel,
    });
    throw lastConnectError || new Error("Live speaking session connection failed");
  }

  const activeSession = rawSession;

  const speakVerbatim = (textToSpeak: string) => {
    currentExpectedSpeakText = textToSpeak;
    currentProtectedTargetWord = stateMachine.getCurrentWord()?.word || null;
    currentTurnOutputTranscript = "";
    turnLeakBlocked = false;
    callbacks.onTeacherPromptSent?.({
      text: textToSpeak,
      targetWord: currentProtectedTargetWord,
    });
    pulseLiveActivity();
    activeSession.sendClientContent({
      turns: [
        {
          role: "user",
          parts: [{ text: `[READ_ALOUD_ONLY]\n${textToSpeak}\n[/READ_ALOUD_ONLY]` }],
        },
      ],
      turnComplete: true,
    });
  };

  const handle: LiveSpeakingSessionHandle = {
    sendRealtimeInput: (params) => activeSession.sendRealtimeInput(params),
    sendClientContent: (params) => activeSession.sendClientContent(params),
    sendToolResponse: (params) => activeSession.sendToolResponse(params),
    close: () => {
      setLiveActivityState(false);
      activeSession.close();
    },
    getCurrentWord: () => stateMachine.getCurrentWord(),
    startOpening: () => {
      if (openingSent) return;
      openingSent = true;
      speakVerbatim(stateMachine.getOpeningSpeakText());
    },
    submitAudioTurn: async (pcm16Bytes: Uint8Array, sampleRate = 16000) => {
      if (isGradingTurn || finishTriggered || pcm16Bytes.byteLength < 3200) {
        return null;
      }
      isGradingTurn = true;
      callbacks.onGradingStateChange?.(true);

      try {
        const transcribed = await transcribeStudentSpeakingTurn(pcm16Bytes, lang, sampleRate);
        const joinedLetters = transcribed.heardLetters.join("-");
        const transcriptLine = [transcribed.heardWord, joinedLetters].filter(Boolean).join(" · ");
        if (transcriptLine) {
          callbacks.onInputTranscript?.(transcriptLine);
        }

        const outcome = stateMachine.submitStudentSpeech({
          heardWord: transcribed.heardWord,
          heardLetters: joinedLetters,
          studentIntent: transcribed.studentIntent,
        });

        callbacks.onSpeechGraded?.(outcome);

        if (outcome.advancedWord && outcome.recordedResult) {
          callbacks.onWordResult(
            outcome.recordedResult,
            outcome.completedCount,
            outcome.totalCount
          );
        }

        // Speak the exact verdict / next-question / closing message ONCE!
        speakVerbatim(outcome.speakText);

        // If all words are complete, trigger finish immediately while the SINGLE closing line plays out!
        if (outcome.allCompleted && !finishTriggered) {
          finishTriggered = true;
          callbacks.onTestFinished(outcome.averageScore, outcome.speakText);
        }

        return outcome;
      } finally {
        isGradingTurn = false;
        callbacks.onGradingStateChange?.(false);
      }
    },
    requestRepeat: () => {
      if (finishTriggered) return;
      speakVerbatim(stateMachine.getRepeatSpeakText());
    },
    requestHint: () => {
      if (finishTriggered) return null;
      const { speakText, hint } = stateMachine.getHintInfo();
      speakVerbatim(speakText);
      return hint;
    },
    skipCurrentWord: (feedback?: string) => {
      if (finishTriggered) return null;
      const skippedOutcome = stateMachine.skipCurrentWord(feedback || "Skipped");
      if (!skippedOutcome) return null;

      callbacks.onSpeechGraded?.(skippedOutcome);

      if (skippedOutcome.recordedResult) {
        callbacks.onWordResult(
          skippedOutcome.recordedResult,
          skippedOutcome.completedCount,
          skippedOutcome.totalCount
        );
      }

      speakVerbatim(skippedOutcome.speakText);

      if (skippedOutcome.allCompleted && !finishTriggered) {
        finishTriggered = true;
        callbacks.onTestFinished(skippedOutcome.averageScore, skippedOutcome.speakText);
      }

      return skippedOutcome;
    },
  };

  return handle;
}

export async function evaluatePronunciation(
  audioBase64: string,
  mimeType: string,
  word: string,
  lang: string
): Promise<{ score: number; feedback: string }> {
  try {
    const langName = getLangName(lang);
    const response = await generateStandardContent((model) => ({
      model,
      contents: [
        {
          parts: [
            {
              inlineData: {
                data: audioBase64,
                mimeType: mimeType,
              },
            },
            {
              text: `Evaluate the pronunciation of the English word "${word}" in the provided audio. 
              Return a JSON object with two fields: 
              "score" (number from 0 to 100), 
              "feedback" (short string in ${langName} explaining what was good or what needs improvement).`,
            },
          ],
        },
      ],
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            score: { type: Type.NUMBER },
            feedback: { type: Type.STRING },
          },
          required: ["score", "feedback"],
        },
      },
    }));

    return parseJsonResponse<{ score: number; feedback: string }>(response, {
      score: 0,
      feedback: "Evaluation failed.",
    });
  } catch (error) {
    logApiError("Gemini", "evaluatePronunciation", error, { word, mimeType, lang, model: resolvedStandardModel });
    throw error;
  }
}

export async function generateWrittenTest(words: Word[], lang: string): Promise<TestQuestion[]> {
  try {
    const wordList = words.map((w) => w.word).join(", ");
    const halfCount = Math.ceil(words.length / 2);
    const langName = getLangName(lang);
    const response = await generateStandardContent(
      (model) => ({
        model,
        contents: `Based on the following word list: [${wordList}], generate a written test with ${halfCount} multiple-choice questions and ${words.length - halfCount} fill-in-the-blank questions. Please use ${langName} for question explanations.
      Please strictly respond in the following JSON format:
      {
        "multiple_choice": [
          {"word": "apple", "question": "...", "options": ["A", "B", "C", "D"], "correctAnswerIndex": 0}
        ],
        "fill_in_the_blank": [
          {"word": "apple", "question": "This is an ___ (explanation).", "answer": "apple"}
        ]
      }`,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              multiple_choice: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    word: { type: Type.STRING },
                    question: { type: Type.STRING },
                    options: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    correctAnswerIndex: { type: Type.NUMBER },
                  },
                  required: ["word", "question", "options", "correctAnswerIndex"],
                },
              },
              fill_in_the_blank: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    word: { type: Type.STRING },
                    question: { type: Type.STRING },
                    answer: { type: Type.STRING },
                  },
                  required: ["word", "question", "answer"],
                },
              },
            },
            required: ["multiple_choice", "fill_in_the_blank"],
          },
        },
      }),
      { activityKind: "text", activityOp: "generateWrittenTest" }
    );

    const data = parseJsonResponse<{ multiple_choice?: any[]; fill_in_the_blank?: any[] }>(response, {
      multiple_choice: [],
      fill_in_the_blank: [],
    });
    const mcQuestions: MultipleChoiceQuestion[] = (data.multiple_choice || []).map((q: any) => ({
      ...q,
      type: "multiple_choice",
    }));
    const fitbQuestions: FillInTheBlankQuestion[] = (data.fill_in_the_blank || []).map((q: any) => ({
      ...q,
      type: "fill_in_the_blank",
    }));

    const combined = [...mcQuestions, ...fitbQuestions];
    return combined.sort(() => Math.random() - 0.5);
  } catch (error) {
    logApiError("Gemini", "generateWrittenTest", error, { wordsCount: words.length, lang, model: resolvedStandardModel });
    throw error;
  }
}
