import { GoogleGenAI, Type, Modality, LiveServerMessage } from "@google/genai";
import { Word, TestQuestion, MultipleChoiceQuestion, FillInTheBlankQuestion, TeacherStyle } from "../types";
import { logApiError } from "./logger";

export const AUTO_MODEL = "auto";

const FALLBACK_STANDARD_MODELS = [
  "gemini-2.5-flash",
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
let modelListCache: ModelCacheEntry | null = null;

// In-memory audio cache and request deduplication for fast flashcard playback
const MAX_AUDIO_CACHE_SIZE = 100;
const audioCache = new Map<string, string>();
const inFlightAudio = new Map<string, Promise<string | undefined>>();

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

  // Prefer Flash (best balance of intelligence, multimodal OCR, speed, and cost for a tutor app)
  if (lower.includes("flash") && !lower.includes("lite") && !lower.includes("8b")) {
    score += 35;
  } else if (lower.includes("pro")) {
    score += 22;
  } else if (lower.includes("flash-lite") || lower.includes("lite")) {
    score += 18;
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
  "-live",
  "image-generation",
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
];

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
    const pager = await ai.models.list();

    const allModels: Array<{ name: string; supportedActions: string[] }> = [];
    for await (const m of pager) {
      if (!m.name) continue;
      allModels.push({
        name: m.name.replace(/^models\//, ""),
        supportedActions: m.supportedActions || [],
      });
      if (allModels.length >= 250) break;
    }

    const geminiModels = allModels.filter((m) => m.name.toLowerCase().startsWith("gemini-"));

    const standardCandidates = geminiModels
      .filter((m) => {
        const lower = m.name.toLowerCase();
        const supportsGenerate = m.supportedActions.some(
          (a) => a.toLowerCase() === "generatecontent"
        );
        if (!supportsGenerate) return false;
        if (STANDARD_EXCLUDED_KEYWORDS.some((kw) => lower.includes(kw))) return false;
        if (lower.includes("-image") && !lower.includes("flash")) return false;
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
        return supportsGenerate && lower.includes("tts");
      })
      .sort((a, b) => scoreTtsModel(b.name) - scoreTtsModel(a.name))
      .map((m) => m.name);

    const standard = standardCandidates.length > 0 ? standardCandidates : fallbacks.standard;
    const live = liveCandidates.length > 0 ? liveCandidates : fallbacks.live;
    const tts = ttsCandidates.length > 0 ? ttsCandidates : fallbacks.tts;

    const result: ModelListResult = {
      standard,
      live,
      tts,
      recommended: {
        standard: standard[0],
        live: live[0],
        tts: tts[0],
      },
    };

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

async function generateStandardContent(
  buildRequest: (model: string) => Parameters<GoogleGenAI["models"]["generateContent"]>[0]
) {
  const ai = getAI();
  // Ensure auto model is resolved before first call
  if (userModelPreference === AUTO_MODEL && !modelListCache) {
    await resolveBestModels();
  }

  try {
    return await ai.models.generateContent(buildRequest(resolvedStandardModel));
  } catch (error) {
    if (isModelNotFoundError(error)) {
      console.warn(`Model "${resolvedStandardModel}" failed (not found/deprecated). Re-resolving best available model...`);
      const refreshed = await listAvailableModels(undefined, true);
      const fallback = refreshed.standard.find((m) => m !== resolvedStandardModel) || refreshed.recommended.standard;
      if (fallback && fallback !== resolvedStandardModel) {
        resolvedStandardModel = fallback;
        return await ai.models.generateContent(buildRequest(resolvedStandardModel));
      }
    }
    throw error;
  }
}

function getLangName(lang: string) {
  const code = lang.toLowerCase();
  if (code.startsWith("en")) return "English";
  if (code.startsWith("ko")) return "한국어 (Korean)";
  if (code.startsWith("ja")) return "日本語 (Japanese)";
  if (code.startsWith("zh-cn") || code.startsWith("zh-hans")) return "简体中文 (Simplified Chinese)";
  if (code.startsWith("zh")) return "繁體中文 (Traditional Chinese)";
  if (code.startsWith("es")) return "Español (Spanish)";
  if (code.startsWith("fr")) return "Français (French)";
  if (code.startsWith("de")) return "Deutsch (German)";
  return "繁體中文 (Traditional Chinese)";
}

export async function generateVocabulary(topic: string, level: string, count: number, lang: string): Promise<Word[]> {
  try {
    const langName = getLangName(lang);
    const response = await generateStandardContent((model) => ({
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
    }));

    const responseText = response.text || response.candidates?.[0]?.content?.parts?.[0]?.text || "[]";
    const rawData = JSON.parse(responseText || "[]");
    return rawData.map((item: any) => ({
      word: item.word,
      translation: item.meaning,
      partOfSpeech: item.pos,
      exampleSentence: item.exampleSentence,
      exampleTranslation: item.exampleTranslation,
    }));
  } catch (error) {
    logApiError("Gemini", "generateVocabulary", error, { topic, level, count, lang, model: resolvedStandardModel });
    throw error;
  }
}

export async function extractWordsFromImage(base64Data: string, mimeType: string, count: number, lang: string): Promise<Word[]> {
  try {
    const langName = getLangName(lang);
    const response = await generateStandardContent((model) => ({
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
    }));

    const responseText = response.text || response.candidates?.[0]?.content?.parts?.[0]?.text || "[]";
    const rawData = JSON.parse(responseText || "[]");
    return rawData.map((item: any) => ({
      word: item.word,
      translation: item.meaning,
      partOfSpeech: item.pos,
      exampleSentence: item.exampleSentence,
      exampleTranslation: item.exampleTranslation,
    }));
  } catch (error) {
    logApiError("Gemini", "extractWordsFromImage", error, { mimeType, count, lang, model: resolvedStandardModel });
    throw error;
  }
}

export async function extractWordsFromText(text: string, count: number, lang: string): Promise<Word[]> {
  try {
    const langName = getLangName(lang);
    const response = await generateStandardContent((model) => ({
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
    }));

    const responseText = response.text || response.candidates?.[0]?.content?.parts?.[0]?.text || "[]";
    const rawData = JSON.parse(responseText || "[]");
    return rawData.map((item: any) => ({
      word: item.word,
      translation: item.meaning,
      partOfSpeech: item.pos,
      exampleSentence: item.exampleSentence,
      exampleTranslation: item.exampleTranslation,
    }));
  } catch (error) {
    logApiError("Gemini", "extractWordsFromText", error, { textLen: text.length, count, lang, model: resolvedStandardModel });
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

    const responseText = response.text || response.candidates?.[0]?.content?.parts?.[0]?.text || "[]";
    const rawData = JSON.parse(responseText || "[]");
    return rawData.map((item: any) => ({
      word: item.word,
      translation: item.meaning,
      partOfSpeech: item.pos,
      exampleSentence: item.exampleSentence,
      exampleTranslation: item.exampleTranslation,
    }));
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

  if (code.startsWith("en")) {
    return `${word.word}. ${word.word}. Spelled ${letters}. It means ${word.translation}. Example: ${word.exampleSentence}.`;
  }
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
    return response.text || response.candidates?.[0]?.content?.parts?.[0]?.text || "";
  } catch (error) {
    logApiError("Gemini", "generateTeacherScript", error, { word, meaning, lang, model: resolvedStandardModel });
    throw error;
  }
}

function getAudioCacheKey(text: string, teacherStyle: TeacherStyle): string {
  return `${resolvedTtsModel}|${teacherStyle}|${text}`;
}

function setAudioCache(key: string, base64: string) {
  if (audioCache.size >= MAX_AUDIO_CACHE_SIZE) {
    const firstKey = audioCache.keys().next().value;
    if (firstKey) audioCache.delete(firstKey);
  }
  audioCache.set(key, base64);
}

export function getCachedAudio(text: string, teacherStyle: TeacherStyle = "enthusiastic"): string | undefined {
  const cleanText = text.replace(/[*_#`]/g, "").trim();
  if (!cleanText) return undefined;
  return audioCache.get(getAudioCacheKey(cleanText, teacherStyle));
}

export async function generateAudio(
  text: string,
  teacherStyle: TeacherStyle = "enthusiastic"
): Promise<string | undefined> {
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

  const existingRequest = inFlightAudio.get(cacheKey);
  if (existingRequest) return existingRequest;

  const voiceConfig = getVoiceConfig(teacherStyle);

  const requestPromise = (async () => {
    const callTts = async (model: string) => {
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
      return response.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData?.data;
    };

    try {
      const data = await callTts(resolvedTtsModel);
      if (data) setAudioCache(cacheKey, data);
      return data;
    } catch (error: any) {
      if (isModelNotFoundError(error)) {
        const refreshed = await listAvailableModels(undefined, true);
        const fallback = refreshed.tts.find((m) => m !== resolvedTtsModel) || FALLBACK_TTS_MODELS[FALLBACK_TTS_MODELS.length - 1];
        if (fallback && fallback !== resolvedTtsModel) {
          try {
            resolvedTtsModel = fallback;
            const retryData = await callTts(resolvedTtsModel);
            if (retryData) setAudioCache(getAudioCacheKey(cleanText, teacherStyle), retryData);
            return retryData;
          } catch (retryErr) {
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
  if (!text || !text.trim()) return;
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

export interface LiveWordResult {
  word: string;
  passed: boolean;
  score: number;
  feedback: string;
}

export interface LiveSpeakingCallbacks {
  onAudioData: (base64: string) => void;
  onInterrupted: () => void;
  onWordResult: (result: LiveWordResult, completedCount: number, totalCount: number) => void;
  onTestFinished: (score: number, feedback: string) => void;
  onTranscript?: (role: "user" | "teacher", text: string) => void;
  onError?: (error: any) => void;
  onClose?: (event?: any) => void;
}

export async function startLiveSpeakingSession(
  words: { word: string; translation: string }[],
  teacherStyle: TeacherStyle,
  lang: string,
  callbacks: LiveSpeakingCallbacks
) {
  if (userLiveModelPreference === AUTO_MODEL && !modelListCache) {
    await resolveBestModels();
  }

  const numberedWordList = words.map((w, i) => `${i + 1}. ${w.word}`).join("\n");
  const langName = getLangName(lang);
  const completedMap = new Map<string, LiveWordResult>();
  let finishTriggered = false;

  let stylePrompt = "";
  switch (teacherStyle) {
    case "enthusiastic":
      stylePrompt = `【Your Style: The Enthusiastic Motivator】
Traits: High energy, encouraging, and warm. Use short praise like "Awesome!" or "Great job!". If they make a mistake, encourage gently and give a letter hint.`;
      break;
    case "strict":
      stylePrompt = `【Your Style: The Strict Academic】
Traits: Concise, focused on accurate English pronunciation and exact spelling. Point out pronunciation or letter errors immediately and clearly.`;
      break;
    case "socratic":
      stylePrompt = `【Your Style: The Socratic Guide】
Traits: Guiding and patient. Give phonics or syllable clues to help the student work out the spelling themselves.`;
      break;
    case "humorous":
      stylePrompt = `【Your Style: The Comedian】
Traits: Friendly, lighthearted, and fun. Keep the mood relaxed while staying focused on testing each English word.`;
      break;
  }

  const systemInstruction = `You are "Teacher Gemini", an English pronunciation and spelling tutor for a student whose support language is ${langName}.

CORE OBJECTIVE:
Conduct a structured "English Pronunciation & Spelling Test" for ALL ${words.length} English words listed below, strictly in order from #1 to #${words.length}.

CRITICAL RULES — READ CAREFULLY:
1. **TEST ENGLISH PRONUNCIATION & ENGLISH SPELLING ONLY**:
   - NEVER quiz the student on ${langName} translations!
   - NEVER ask "What is the English word for [translation]?" or "What does [word] mean in ${langName}?"
   - For EVERY word, you directly announce the target **English word** aloud clearly (e.g., "Word 1 is apple. Please say 'apple' and spell it in English letters.").
   - The student must repeat the English word aloud AND spell it letter-by-letter in English (e.g., "apple, A-P-P-L-E").
   - You may use brief ${langName} for instructions, encouragement, or hints, while always centering the question on the English word and its English spelling.
2. **EXACT SEQUENTIAL FLOW FOR EACH WORD (#1 to #${words.length})**:
   - Step A: Say the target English word clearly and ask the student to pronounce it and spell it in English.
   - Step B: Evaluate the student's pronunciation and English spelling:
     - If they only pronounce it correctly, briefly praise and ask them to spell the letters in English.
     - If they only spell it correctly, briefly praise and ask them to pronounce the English word.
     - If wrong, give a short hint (e.g., next letter or phonics sound). After at most 2 failed attempts, briefly share the right spelling and move on.
   - Step C: **MANDATORY TOOL CALL AFTER EVERY WORD** — As soon as the current word is passed OR skipped after 2 failed attempts, IMMEDIATELY call the \`recordWordResult\` tool for that word BEFORE introducing the next word!
3. **STRICT COMPLETION CONDITION (DO NOT STALL!)**:
   - When the ${words.length}th (LAST) word is completed and you have called \`recordWordResult\` for it, the test is OVER.
   - Immediately say a brief 1-sentence congratulation in ${langName} AND call the \`finishTest\` tool right away with the final overall score (0-100) and a short summary feedback in ${langName}.
   - NEVER continue chatting or wait for more input after all ${words.length} words are done — call \`finishTest\` immediately!
   - NEVER call \`finishTest\` before all ${words.length} words have been tested.
4. **CONCISE & RESPONSIVE**:
   - Keep every spoken response short (1–2 sentences).
   - Respond promptly as soon as the student pauses.

${stylePrompt}

WORD LIST TO TEST (${words.length} English words, in exact order):
${numberedWordList}

【Session Start】
Greet the student in one short sentence, then IMMEDIATELY announce Word #1 ("${words[0]?.word || ""}") in English and ask the student to pronounce it and spell it letter by letter in English.`;

  const matchTargetWord = (rawWord: string): string => {
    const cleaned = (rawWord || "").trim().toLowerCase();
    const exact = words.find((w) => w.word.toLowerCase() === cleaned);
    if (exact) return exact.word;
    const partial = words.find(
      (w) => cleaned.includes(w.word.toLowerCase()) || w.word.toLowerCase().includes(cleaned)
    );
    if (partial) return partial.word;
    // Fallback to the first uncompleted word so progress never stalls on a typo
    const nextUncompleted = words.find((w) => !completedMap.has(w.word.toLowerCase()));
    return nextUncompleted ? nextUncompleted.word : rawWord;
  };

  try {
    const sessionPromise = getAI().live.connect({
      model: resolvedLiveModel,
      callbacks: {
        onopen: () => {
          console.log(`Live session opened with model: ${resolvedLiveModel}`);
        },
        onmessage: async (message: LiveServerMessage) => {
          // Handle all audio parts in modelTurn (not just parts[0])
          const parts = message.serverContent?.modelTurn?.parts;
          if (parts && parts.length > 0) {
            for (const part of parts) {
              const base64Audio = part.inlineData?.data;
              if (base64Audio) {
                callbacks.onAudioData(base64Audio);
              }
            }
          }

          if (message.serverContent?.interrupted) {
            callbacks.onInterrupted();
          }

          // Optional live transcripts for UI visibility
          const userTranscript = message.serverContent?.inputTranscription?.text;
          if (userTranscript && callbacks.onTranscript) {
            callbacks.onTranscript("user", userTranscript);
          }
          const teacherTranscript = message.serverContent?.outputTranscription?.text;
          if (teacherTranscript && callbacks.onTranscript) {
            callbacks.onTranscript("teacher", teacherTranscript);
          }

          // Handle all tool calls
          if (message.toolCall?.functionCalls?.length) {
            const responses: Array<{ id?: string; name?: string; response: Record<string, any> }> = [];

            for (const call of message.toolCall.functionCalls) {
              if (call.name === "recordWordResult") {
                const args = (call.args || {}) as any;
                const matchedWord = matchTargetWord(String(args.word || ""));
                const result: LiveWordResult = {
                  word: matchedWord,
                  passed: Boolean(args.passed),
                  score: typeof args.score === "number" ? Math.max(0, Math.min(100, Math.round(args.score))) : (args.passed ? 100 : 60),
                  feedback: String(args.feedback || (args.passed ? "Good job!" : "Keep practicing!")),
                };

                completedMap.set(matchedWord.toLowerCase(), result);
                callbacks.onWordResult(result, completedMap.size, words.length);

                const remaining = words.filter((w) => !completedMap.has(w.word.toLowerCase()));
                if (remaining.length > 0) {
                  responses.push({
                    id: call.id,
                    name: call.name,
                    response: {
                      status: "recorded",
                      completedCount: completedMap.size,
                      totalCount: words.length,
                      nextWord: remaining[0].word,
                      remainingWords: remaining.map((w) => w.word),
                      instruction: `Word "${matchedWord}" recorded. Now IMMEDIATELY announce the next English word "${remaining[0].word}" and ask the student to pronounce and spell it in English.`,
                    },
                  });
                } else {
                  responses.push({
                    id: call.id,
                    name: call.name,
                    response: {
                      status: "ALL_WORDS_COMPLETED",
                      completedCount: words.length,
                      totalCount: words.length,
                      remainingWords: [],
                      instruction: `All ${words.length} words are now completed! Say a short 1-sentence congratulation in ${langName} and IMMEDIATELY call the finishTest tool now.`,
                    },
                  });
                }
              } else if (call.name === "finishTest") {
                const args = (call.args || {}) as any;
                if (!finishTriggered) {
                  finishTriggered = true;
                  callbacks.onTestFinished(
                    typeof args.score === "number" ? Math.max(0, Math.min(100, Math.round(args.score))) : 100,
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
          console.log("Live session closed", event);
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
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: getVoiceConfig(teacherStyle).voiceName } },
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        systemInstruction,
        tools: [
          {
            functionDeclarations: [
              {
                name: "recordWordResult",
                description:
                  "MUST be called immediately after each individual English word finishes (passed or after 2 failed attempts). Records the student's pronunciation and English spelling result for that word.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    word: {
                      type: Type.STRING,
                      description: "The exact English word from the word list that was just tested.",
                    },
                    passed: {
                      type: Type.BOOLEAN,
                      description: "True if the student pronounced and spelled the English word correctly.",
                    },
                    score: {
                      type: Type.NUMBER,
                      description: "Score for this word from 0 to 100.",
                    },
                    feedback: {
                      type: Type.STRING,
                      description: `Short feedback for this word in ${langName}.`,
                    },
                  },
                  required: ["word", "passed", "score", "feedback"],
                },
              },
              {
                name: "finishTest",
                description:
                  "MUST be called immediately after ALL words in the list have been recorded with recordWordResult. Ends the speaking test and returns the overall score and summary feedback.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    score: {
                      type: Type.NUMBER,
                      description: "Final overall score (0-100).",
                    },
                    feedback: {
                      type: Type.STRING,
                      description: `Final overall feedback for the student, written in ${langName}.`,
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

    return sessionPromise;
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

    const responseText = response.text || response.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    return JSON.parse(responseText || '{"score": 0, "feedback": "Evaluation failed."}');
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

    const responseText = response.text || response.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    const data = JSON.parse(responseText || '{"multiple_choice": [], "fill_in_the_blank": []}');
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
    return [];
  }
}
