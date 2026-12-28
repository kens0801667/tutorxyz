import {
  GoogleGenAI,
  Type,
  Modality,
  LiveServerMessage,
  Session,
  ThinkingConfig,
  ThinkingLevel,
  EndSensitivity,
} from "@google/genai";
import { Word, TestQuestion, MultipleChoiceQuestion, FillInTheBlankQuestion, TeacherStyle } from "../types";
import { logApiError } from "./logger";
import {
  LiveWordInput,
  LiveWordResult,
  LiveWordStateMachine,
  StudentSpeechReport,
  BlindGraderOutcome,
  analyzeIncompleteSpellingInTranscript,
  detectUnambiguousPartialSpellingInTranscript,
  isPronunciationMatch,
} from "./liveGrader";

export {
  LiveWordStateMachine,
  analyzeIncompleteSpellingInTranscript,
  detectUnambiguousPartialSpellingInTranscript,
  isPronunciationMatch,
};
export type { LiveWordInput, LiveWordResult, StudentSpeechReport, BlindGraderOutcome };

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

    return result;
  } catch (error) {
    console.error("Failed to list models:", error);
    return fallbacks;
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
}

async function generateStandardContent(
  buildRequest: (model: string) => Parameters<GoogleGenAI["models"]["generateContent"]>[0],
  options: StandardContentOptions = {}
) {
  const {
    timeoutMs = STANDARD_REQUEST_TIMEOUT_MS,
    signal,
    fastThinking = true,
  } = options;

  const ai = getAI();
  // Ensure auto model is resolved before first call
  if (userModelPreference === AUTO_MODEL && !modelListCache) {
    await resolveBestModels();
  }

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
    return await invokeModel(primaryModel, primaryTimeoutMs);
  } catch (error) {
    activeError = error;
    if (isUserAbortedError(activeError) || isInvalidApiKeyError(activeError)) {
      throw activeError;
    }

    const isPrimaryPreview =
      primaryModel.toLowerCase().includes("preview") || primaryModel.toLowerCase().includes("exp");

    // Retry same model once on transient 503 ONLY when not an overloaded preview model in auto mode
    if (isTransientUnavailableError(activeError) && !(userModelPreference === AUTO_MODEL && isPrimaryPreview)) {
      console.warn(`Model "${primaryModel}" temporarily unavailable. Retrying once...`);
      await new Promise((r) => setTimeout(r, 1000));
      try {
        return await invokeModel(primaryModel);
      } catch (retryError) {
        activeError = retryError;
        if (isUserAbortedError(activeError) || isInvalidApiKeyError(activeError)) {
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
        return result;
      } catch (fallbackError) {
        lastError = fallbackError;
        if (isUserAbortedError(fallbackError) || isInvalidApiKeyError(fallbackError)) {
          throw fallbackError;
        }
        console.warn(`Fallback model "${fallbackModel}" failed:`, fallbackError);
      }
    }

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
      { signal }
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
      { timeoutMs: IMAGE_REQUEST_TIMEOUT_MS, signal }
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
      { signal }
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
    const response = await generateStandardContent((model) => ({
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
    }));

    const rawData = parseJsonResponse<any[]>(response, []);
    return normalizeWordList(rawData);
  } catch (error) {
    logApiError("Gemini", "fillWordDetails", error, { wordsCount: words.length, lang, model: resolvedStandardModel });
    throw error;
  }
}

export function getVoiceConfig(style: TeacherStyle) {
  switch (style) {
    case "enthusiastic":
      return { voiceName: "Kore", lang: "en-US", pitch: 1.15, rate: 1.05 };
    case "strict":
      return { voiceName: "Fenrir", lang: "en-GB", pitch: 0.85, rate: 0.95 };
    case "socratic":
      return { voiceName: "Charon", lang: "en-US", pitch: 1.0, rate: 0.9 };
    case "humorous":
      return { voiceName: "Puck", lang: "en-US", pitch: 1.1, rate: 1.02 };
    default:
      return { voiceName: "Kore", lang: "en-US", pitch: 1.0, rate: 1.0 };
  }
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
  const code = lang.toLowerCase();

  if (code.startsWith("ko")) {
    return `${word.word}. ${word.word}. 철자는 ${letters} 입니다. 뜻은 ${word.translation} 입니다. 예문: ${word.exampleSentence}. ${word.exampleTranslation}.`;
  }
  if (code.startsWith("ja")) {
    return `${word.word}。${word.word}。スペルは ${letters} です。意味は ${word.translation} です。例文：${word.exampleSentence}。${word.exampleTranslation}。`;
  }
  if (code.startsWith("zh-cn") || code.startsWith("zh-hans")) {
    return `${word.word}，${word.word}。拼写是 ${letters}。意思是${word.translation}。例句：${word.exampleSentence}。${word.exampleTranslation}。`;
  }
  if (code.startsWith("es")) {
    return `${word.word}. ${word.word}. Se deletrea ${letters}. Significa ${word.translation}. Ejemplo: ${word.exampleSentence}. ${word.exampleTranslation}.`;
  }
  if (code.startsWith("fr")) {
    return `${word.word}. ${word.word}. Cela s'épelle ${letters}. Cela signifie ${word.translation}. Exemple : ${word.exampleSentence}. ${word.exampleTranslation}.`;
  }
  if (code.startsWith("de")) {
    return `${word.word}. ${word.word}. Buchstabiert ${letters}. Das bedeutet ${word.translation}. Beispiel: ${word.exampleSentence}. ${word.exampleTranslation}.`;
  }
  // Default: zh-Hant
  return `${word.word}，${word.word}。拼法是 ${letters}。意思是${word.translation}。例句：${word.exampleSentence}。${word.exampleTranslation}。`;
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

function getAudioCacheKey(text: string, teacherStyle: TeacherStyle): string {
  return `${resolvedTtsModel}|${teacherStyle}|${text}`;
}

function setAudioCache(key: string, audio: GeneratedAudio) {
  if (audioCache.size >= MAX_AUDIO_CACHE_SIZE) {
    const firstKey = audioCache.keys().next().value;
    if (firstKey) audioCache.delete(firstKey);
  }
  audioCache.set(key, audio);
}

export function getCachedAudio(text: string, teacherStyle: TeacherStyle = "enthusiastic"): GeneratedAudio | undefined {
  const cleanText = text.replace(/[*_#`]/g, "").trim();
  if (!cleanText) return undefined;
  return audioCache.get(getAudioCacheKey(cleanText, teacherStyle));
}

const TTS_QUOTA_COOLDOWN_MS = 60_000;
let ttsQuotaCooldownUntil = 0;

export function isTtsQuotaCooldownActive(): boolean {
  return Date.now() < ttsQuotaCooldownUntil;
}

export async function generateAudio(
  text: string,
  teacherStyle: TeacherStyle = "enthusiastic"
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

  const cacheKey = getAudioCacheKey(cleanText, teacherStyle);
  const cached = audioCache.get(cacheKey);
  if (cached) return cached;

  if (isTtsQuotaCooldownActive()) {
    return undefined;
  }

  const existingRequest = inFlightAudio.get(cacheKey);
  if (existingRequest) return existingRequest;

  const voiceConfig = getVoiceConfig(teacherStyle);

  const requestPromise = (async () => {
    const callTts = async (model: string): Promise<GeneratedAudio | undefined> => {
      const response = await getAI().models.generateContent({
        model,
        contents: [{ parts: [{ text: `Read aloud clearly: ${cleanText}` }] }],
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: voiceConfig.voiceName },
            },
          },
        },
      });
      const inlineData = response.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
      if (!inlineData?.data) return undefined;
      return {
        data: inlineData.data,
        mimeType: inlineData.mimeType,
      };
    };

    try {
      const audio = await callTts(resolvedTtsModel);
      if (audio) setAudioCache(cacheKey, audio);
      return audio;
    } catch (error: any) {
      if (isQuotaExceededError(error)) {
        ttsQuotaCooldownUntil = Date.now() + TTS_QUOTA_COOLDOWN_MS;
      }
      if (isModelNotFoundError(error)) {
        const refreshed = await listAvailableModels(undefined, true);
        const fallback = refreshed.tts.find((m) => m !== resolvedTtsModel) || FALLBACK_TTS_MODELS[FALLBACK_TTS_MODELS.length - 1];
        if (fallback && fallback !== resolvedTtsModel) {
          try {
            resolvedTtsModel = fallback;
            const retryAudio = await callTts(resolvedTtsModel);
            if (retryAudio) setAudioCache(getAudioCacheKey(cleanText, teacherStyle), retryAudio);
            return retryAudio;
          } catch (retryErr) {
            if (isQuotaExceededError(retryErr)) {
              ttsQuotaCooldownUntil = Date.now() + TTS_QUOTA_COOLDOWN_MS;
            }
            logApiError("Gemini", "generateAudio::fallback", retryErr, { textLen: cleanText.length, teacherStyle, model: resolvedTtsModel });
          }
        }
      }
      logApiError("Gemini", "generateAudio", error, { textLen: cleanText.length, teacherStyle, model: resolvedTtsModel });
      console.warn("Gemini TTS API failed (likely quota exceeded or model unavailable), falling back to browser TTS.");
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
export function prefetchAudio(text: string, teacherStyle: TeacherStyle = "enthusiastic"): void {
  if (!text || !text.trim() || isTtsQuotaCooldownActive()) return;
  generateAudio(text, teacherStyle).catch(() => {});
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
  requestRepeat: () => void;
  requestHint: () => void;
  skipCurrentWord: (feedback?: string) => BlindGraderOutcome | null;
}

export interface LiveSpeakingCallbacks {
  onAudioData: (base64: string) => void;
  onInterrupted: () => void;
  onWordResult: (result: LiveWordResult, completedCount: number, totalCount: number) => void;
  onTestFinished: (score: number, feedback: string) => void;
  onOutputTranscript?: (text: string) => void;
  onInputTranscript?: (text: string) => void;
  onTurnComplete?: () => void;
  onError?: (error: any) => void;
  onClose?: (event?: any) => void;
}

function getLocalizedLiveCueExample(lang: string, firstCue: string): string {
  const cue = firstCue || "apple";
  const code = lang.toLowerCase();
  if (code.startsWith("ko")) return `첫 번째 단어는 '${cue}'입니다. 영어로 어떻게 발음하고 철자를 말하나요?`;
  if (code.startsWith("ja")) return `1問目は「${cue}」です。英語でどう発音して、どう綴りますか？`;
  if (code.startsWith("zh-cn") || code.startsWith("zh-hans")) return `第一题是「${cue}」，请问它的英文单词怎么读、怎么拼？`;
  if (code.startsWith("es")) return `La primera palabra es "${cue}". ¿Cómo se pronuncia y se deletrea en inglés?`;
  if (code.startsWith("fr")) return `Le premier mot est « ${cue} ». Comment se prononce-t-il et s'épelle-t-il en anglais ?`;
  if (code.startsWith("de")) return `Das erste Wort ist „${cue}“. Wie spricht man es auf Englisch aus und wie buchstabiert man es?`;
  return `第一題是『${cue}』，請問它的英文單字怎麼唸、怎麼拼？`;
}

export async function startLiveSpeakingSession(
  words: LiveWordInput[],
  teacherStyle: TeacherStyle,
  lang: string,
  callbacks: LiveSpeakingCallbacks
): Promise<LiveSpeakingSessionHandle> {
  if (userLiveModelPreference === AUTO_MODEL && !modelListCache) {
    await resolveBestModels();
  }

  const langName = getLangName(lang);
  const stateMachine = new LiveWordStateMachine(words, lang);
  const firstWord = stateMachine.getCurrentWord();
  let finishTriggered = false;
  // Prevent the Live model from looping submitStudentSpeech multiple times for a single student turn
  // before finishing its spoken response (which would double-count failedAttempts).
  let gradeLockedUntilTurnComplete = false;
  let lastGraderResponsePayload: Record<string, any> | null = null;

  let stylePrompt = "";
  switch (teacherStyle) {
    case "enthusiastic":
      stylePrompt = `【Your Voice Style: Enthusiastic & Warm】
Speak with warm, upbeat, encouraging energy in ${langName}.`;
      break;
    case "strict":
      stylePrompt = `【Your Voice Style: Clear & Focused】
Speak clearly, concisely, and steadily in ${langName}.`;
      break;
    case "socratic":
      stylePrompt = `【Your Voice Style: Patient & Gentle】
Speak warmly, patiently, and encouragingly in ${langName}.`;
      break;
    case "humorous":
      stylePrompt = `【Your Voice Style: Friendly & Playful】
Speak in a cheerful, lighthearted tone in ${langName}.`;
      break;
  }

  // BLIND-LIVE ARCHITECTURE:
  // The Live model NEVER sees the secret English target words!
  // It acts strictly as (1) a literal ear reporting what the student actually said via `submitStudentSpeech`,
  // and (2) a natural teacher voice speaking the exact `speakText` returned by our deterministic frontend grader.
  const systemInstruction = `You are the voice interface of "Teacher Gemini", an English vocabulary tutor speaking strictly in ${langName}.

CRITICAL ARCHITECTURE — BLIND VOICE INTERFACE (NO SELF-GRADING):
- You DO NOT know the secret English answers for ANY of the ${words.length} questions, and you DO NOT grade on your own!
- Our backend grading engine holds all secret answers, checks every single letter strictly, tracks progress, and gives you the exact response (\`speakText\`) to read aloud.
- NEVER guess, correct, auto-complete, or invent any English spelling or answer!

MANDATORY TURN PROTOCOL — FOLLOW EVERY SINGLE TIME:
1. **When the student finishes speaking (answering, pronouncing, spelling, or asking for repeat/hint/skip)**:
   - DO NOT speak your own verdict first!
   - IMMEDIATELY call \`submitStudentSpeech\` with:
     - \`heardWord\`: the exact English word the student pronounced (or "" if they only spelled letters).
     - \`heardLetters\`: the EXACT literal sequence of English letters you actually heard them spell aloud, separated by hyphens (e.g. "S-C-H-E" if they stopped after E, or "S-C-H-D-U-L-E" if they skipped a letter, or "" if they did not spell). **CRITICAL ANTI-AUTOCORRECT RULE: Even if the student pronounced the English word first (e.g. 'schedule'), NEVER infer, insert, or restore any skipped letter! Count every single letter actually spoken aloud and report ONLY those exact letters (e.g. if you hear 7 letters 'S-C-H-D-U-L-E', report 'S-C-H-D-U-L-E', NOT 8 letters)!**
     - \`studentIntent\`: "answer" (default), or "repeat" / "hint" / "skip" if the student asked for that.
2. **When you receive the tool response containing \`speakText\`**:
   - Read / speak \`speakText\` aloud naturally in ${langName} using your teacher voice style.
   - Stay 100% faithful to \`speakText\` — NEVER add, reveal, or guess any English letters that are not explicitly written inside \`speakText\`!
   - NEVER switch to any language other than ${langName} (except for English words/letters explicitly present in \`speakText\`).
3. **When the tool response has \`allCompleted: true\`**:
   - Speak \`speakText\` aloud warmly in ${langName}, and IMMEDIATELY call \`finishTest\` with the exact \`averageScore\` provided!
   - NEVER call \`finishTest\` before \`allCompleted: true\` is returned.

${stylePrompt}

SESSION START (Word #1 of ${words.length}):
- Word #1 meaning cue (${langName}): "${firstWord?.translation || ""}"
- Greet the student briefly in ${langName} (1 short sentence), then IMMEDIATELY ask Word #1 by saying ONLY its ${langName} cue ("${firstWord?.translation || ""}") — e.g., "${getLocalizedLiveCueExample(lang, firstWord?.translation || "")}" — and ask the student to pronounce the English word and spell EVERY letter one by one!`;

  try {
    const sessionPromise = getAI().live.connect({
      model: resolvedLiveModel,
      callbacks: {
        onopen: () => {
          console.log(`Live session opened (Blind-Live Grader) with model: ${resolvedLiveModel}`);
        },
        onmessage: async (message: LiveServerMessage) => {
          const parts = message.serverContent?.modelTurn?.parts;
          if (parts && parts.length > 0) {
            for (const part of parts) {
              const base64Audio = part.inlineData?.data;
              if (base64Audio) {
                callbacks.onAudioData(base64Audio);
              }
            }
          }

          if (message.serverContent?.outputTranscription?.text) {
            callbacks.onOutputTranscript?.(message.serverContent.outputTranscription.text);
          }

          if (message.serverContent?.inputTranscription?.text) {
            // Genuine new student speech arrived -> unlock grader for this turn
            gradeLockedUntilTurnComplete = false;
            stateMachine.appendInputTranscript(message.serverContent.inputTranscription.text);
            callbacks.onInputTranscript?.(message.serverContent.inputTranscription.text);
          }

          if (message.serverContent?.turnComplete) {
            gradeLockedUntilTurnComplete = false;
            callbacks.onTurnComplete?.();
          }

          if (message.serverContent?.interrupted) {
            gradeLockedUntilTurnComplete = false;
            callbacks.onInterrupted();
          }

          if (message.toolCall?.functionCalls?.length) {
            const responses: Array<{ id?: string; name?: string; response: Record<string, any> }> = [];
            let processedSpeechInBatch = false;

            for (const call of message.toolCall.functionCalls) {
              if (call.name === "submitStudentSpeech") {
                if (processedSpeechInBatch || (gradeLockedUntilTurnComplete && lastGraderResponsePayload)) {
                  responses.push({
                    id: call.id,
                    name: call.name,
                    response: lastGraderResponsePayload
                      ? {
                          ...lastGraderResponsePayload,
                          status: "ALREADY_EVALUATED_THIS_TURN",
                          instruction: `Already evaluated this turn! Do NOT call submitStudentSpeech again until the student speaks next. Speak this message aloud in ${langName}: "${lastGraderResponsePayload.speakText}" and then wait quietly.`,
                        }
                      : {
                          status: "IGNORED_DUPLICATE_IN_BATCH",
                          instruction: "Already evaluated this student turn. Wait for the student to speak again.",
                        },
                  });
                  continue;
                }
                processedSpeechInBatch = true;
                gradeLockedUntilTurnComplete = true;

                const args = (call.args || {}) as any;
                const outcome = stateMachine.submitStudentSpeech({
                  heardWord: args.heardWord,
                  heardLetters: args.heardLetters,
                  studentIntent: args.studentIntent,
                });

                // Advance UI synchronously BEFORE sending the spoken script back to Live!
                if (outcome.advancedWord && outcome.recordedResult) {
                  callbacks.onWordResult(
                    outcome.recordedResult,
                    outcome.completedCount,
                    outcome.totalCount
                  );
                }

                const payload = {
                  verdict: outcome.verdict,
                  completedCount: outcome.completedCount,
                  totalCount: outcome.totalCount,
                  allCompleted: outcome.allCompleted,
                  averageScore: outcome.averageScore,
                  speakText: outcome.speakText,
                  instruction: outcome.allCompleted
                    ? `All ${outcome.totalCount} words are complete! Speak this exact message aloud in ${langName}: "${outcome.speakText}" — and IMMEDIATELY call finishTest with score=${outcome.averageScore} and feedback="${outcome.speakText}".`
                    : `Speak this message aloud naturally in ${langName}: "${outcome.speakText}". Do NOT add or reveal any extra English letters! Then wait quietly for the student to speak.`,
                };
                lastGraderResponsePayload = payload;

                responses.push({
                  id: call.id,
                  name: call.name,
                  response: payload,
                });
              } else if (call.name === "finishTest") {
                const active = stateMachine.getCurrentWord();
                if (active) {
                  const repeatText = stateMachine.getRepeatSpeakText();
                  console.warn(
                    `Blocked premature finishTest call (${stateMachine.getCompletedCount()}/${words.length} completed).`
                  );
                  responses.push({
                    id: call.id,
                    name: call.name,
                    response: {
                      status: "REJECTED_INCOMPLETE",
                      completedCount: stateMachine.getCompletedCount(),
                      totalCount: words.length,
                      speakText: repeatText,
                      instruction: `REJECTED: Only ${stateMachine.getCompletedCount()}/${words.length} words completed! Speak this message in ${langName}: "${repeatText}" and wait for the student.`,
                    },
                  });
                } else {
                  const args = (call.args || {}) as any;
                  const stats = stateMachine.getSummaryStats();
                  if (!finishTriggered) {
                    finishTriggered = true;
                    callbacks.onTestFinished(
                      typeof args.score === "number"
                        ? Math.max(0, Math.min(100, Math.round(args.score)))
                        : stats.averageScore,
                      String(args.feedback || "測驗完成！")
                    );
                  }
                  responses.push({
                    id: call.id,
                    name: call.name,
                    response: { status: "finished" },
                  });
                }
              }
            }

            if (responses.length > 0) {
              sessionPromise
                .then((session) => {
                  session.sendToolResponse({ functionResponses: responses });
                })
                .catch((err) => console.error("Failed to send tool response:", err));
            }
          }
        },
        onclose: (event) => {
          console.log("Live session closed", {
            code: event?.code,
            reason: event?.reason,
            wasClean: event?.wasClean,
          });
          callbacks.onClose?.(event);
        },
        onerror: (error) => {
          logApiError("Gemini", "startLiveSpeakingSession::onerror", error, {
            wordsCount: words.length,
            model: resolvedLiveModel,
          });
          console.error("Live session error:", error);
          callbacks.onError?.(error);
        },
      },
      config: {
        responseModalities: [Modality.AUDIO],
        outputAudioTranscription: {},
        inputAudioTranscription: {},
        realtimeInputConfig: {
          automaticActivityDetection: {
            endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_LOW,
            silenceDurationMs: 1200,
          },
        },
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: getVoiceConfig(teacherStyle).voiceName } },
        },
        systemInstruction,
        tools: [
          {
            functionDeclarations: [
              {
                name: "submitStudentSpeech",
                description:
                  "MANDATORY: Call immediately after EVERY student utterance to report the exact literal English word and exact literal letters you heard. The grading engine evaluates the answer and returns `speakText` for you to say aloud.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    heardWord: {
                      type: Type.STRING,
                      description:
                        "The exact English word the student pronounced aloud (e.g. 'schedule', 'dog'), or '' if they only spelled letters without pronouncing a word.",
                    },
                    heardLetters: {
                      type: Type.STRING,
                      description:
                        "The EXACT literal English letters the student spelled aloud separated by hyphens (e.g. 'S-C-H-E', 'S-C-H-D-U-L-E', 'D-O-G'), or '' if they did not spell any letters. CRITICAL: Even if heardWord was spoken right before spelling, NEVER infer or insert a skipped letter — report ONLY the exact letters spoken aloud!",
                    },
                    studentIntent: {
                      type: Type.STRING,
                      description:
                        "One of 'answer' (default when student attempts the word/spelling), 'repeat', 'hint', or 'skip'.",
                    },
                  },
                  required: ["heardWord", "heardLetters"],
                },
              },
              {
                name: "finishTest",
                description:
                  "ONLY call after submitStudentSpeech returns allCompleted=true. Early calls will be rejected.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    score: {
                      type: Type.NUMBER,
                      description: "Final overall averageScore returned by submitStudentSpeech.",
                    },
                    feedback: {
                      type: Type.STRING,
                      description: `Final overall closing feedback in ${langName}.`,
                    },
                  },
                  required: ["score", "feedback"],
                },
              },
            ],
          },
        ],
      },
    });

    const rawSession = await sessionPromise;

    const speakDirective = (textToSpeak: string, isAllDone = false, avgScore = 0) => {
      rawSession.sendRealtimeInput({
        text: isAllDone
          ? `SYSTEM DIRECTIVE: All words are now completed! Speak this message aloud naturally in ${langName}: "${textToSpeak}" — and IMMEDIATELY call finishTest with score=${avgScore} and feedback="${textToSpeak}".`
          : `SYSTEM DIRECTIVE: Speak this exact message aloud naturally in ${langName} without adding any extra English letters: "${textToSpeak}" — then wait for the student.`,
      });
    };

    const handle: LiveSpeakingSessionHandle = {
      sendRealtimeInput: (params) => rawSession.sendRealtimeInput(params),
      sendClientContent: (params) => rawSession.sendClientContent(params),
      sendToolResponse: (params) => rawSession.sendToolResponse(params),
      close: () => rawSession.close(),
      getCurrentWord: () => stateMachine.getCurrentWord(),
      requestRepeat: () => {
        speakDirective(stateMachine.getRepeatSpeakText());
      },
      requestHint: () => {
        speakDirective(stateMachine.getHintSpeakText());
      },
      skipCurrentWord: (feedback?: string) => {
        const skippedOutcome = stateMachine.skipCurrentWord(feedback || "Skipped");
        if (!skippedOutcome) return null;

        if (skippedOutcome.recordedResult) {
          callbacks.onWordResult(
            skippedOutcome.recordedResult,
            skippedOutcome.completedCount,
            skippedOutcome.totalCount
          );
        }

        speakDirective(
          skippedOutcome.speakText,
          skippedOutcome.allCompleted,
          skippedOutcome.averageScore
        );

        return skippedOutcome;
      },
    };

    return handle;
  } catch (error) {
    logApiError("Gemini", "startLiveSpeakingSession", error, {
      wordsCount: words.length,
      model: resolvedLiveModel,
    });
    throw error;
  }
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
    const response = await generateStandardContent((model) => ({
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
    }));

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
