/**
 * Frontend client for `gcp-speech-gateway`:
 * - POST /api/asr/evaluate      (Groq whisper-large-v3 + fallback chain -> blind heardWord/heardLetters)
 * - POST /api/asr/pronunciation (Azure Pronunciation Assessment -> 0-100 overall + syllable/phoneme scores)
 * - POST /api/tts               (Azure Neural 7-language MP3 with mixed-language SSML & LRU cache)
 * - GET  /healthz               (gateway readiness probe)
 */

import { SpeakingEngineMode, TeacherStyle } from '../types';
import { SpeechSegment } from './gemini';
import { beginApiActivity } from './apiActivity';
import { debugLog } from './debugLog';

const DEFAULT_ASR_TIMEOUT_MS = 14_000;
const DEFAULT_PRON_TIMEOUT_MS = 12_000;
const DEFAULT_TTS_TIMEOUT_MS = 12_000;

export interface CloudAsrEvaluateResponse {
  heardWord: string;
  heardLetters: string;
  rawTranscript: string;
  providerUsed: string;
  fallbackTriggered: boolean;
  latencyMs: number;
}

export interface SyllableDiagnostic {
  syllable: string;
  grapheme?: string;
  accuracyScore: number;
}

export interface PhonemeDiagnostic {
  phoneme: string;
  accuracyScore: number;
}

export interface PronunciationDiagnosticResult {
  word: string;
  recognizedText: string;
  overallScore: number;
  accuracyScore: number;
  fluencyScore: number;
  completenessScore: number;
  syllables: SyllableDiagnostic[];
  phonemes: PhonemeDiagnostic[];
  providerUsed: string;
  latencyMs: number;
}

export interface SpeechGatewayHealth {
  ok: boolean;
  service?: string;
  providers?: { groq?: boolean; azure?: boolean };
  asrPrimaryModel?: string;
  asrFallbackEnabled?: boolean;
}

/**
 * Resolves the speech gateway base URL:
 * - Production builds can set `VITE_SPEECH_GATEWAY_URL=https://your-cloud-run-url.run.app`
 * - Local dev & Tailscale iPad testing default to `""` (same-origin `/api/*` proxied by Vite to 127.0.0.1:8080)
 */
export function getSpeechGatewayBaseUrl(): string {
  const envUrl =
    typeof (import.meta as any).env !== 'undefined'
      ? String((import.meta as any).env.VITE_SPEECH_GATEWAY_URL || '').trim()
      : '';
  return envUrl.replace(/\/+$/, '');
}

/**
 * Resolves the active speaking engine with URL query-param override support for rapid A/B testing:
 *   ?speakingEngine=cloud-proxy  or  ?speakingEngine=gemini
 */
export function resolveEffectiveSpeakingEngine(
  configured?: SpeakingEngineMode,
  search?: string
): SpeakingEngineMode {
  const rawSearch =
    search !== undefined
      ? search
      : typeof window !== 'undefined'
        ? window.location.search
        : '';

  if (rawSearch) {
    try {
      const params = new URLSearchParams(rawSearch);
      const override = (params.get('speakingEngine') || params.get('engine') || '').trim().toLowerCase();
      if (override === 'cloud-proxy' || override === 'gemini') {
        return override;
      }
    } catch {
      // ignore malformed query string
    }
  }

  return configured === 'cloud-proxy' ? 'cloud-proxy' : 'gemini';
}

function resolveStaticLangFolder(lang: string): string {
  const code = (lang || '').toLowerCase();
  if (code.startsWith('ko')) return 'ko';
  if (code.startsWith('ja')) return 'ja';
  if (code.startsWith('zh-cn') || code.startsWith('zh-hans')) return 'zh-Hans';
  if (code.startsWith('es')) return 'es';
  if (code.startsWith('fr')) return 'fr';
  if (code.startsWith('de')) return 'de';
  return 'zh-Hant';
}

/**
 * Maps parameter-free static verdicts to pre-synthesized MP3 assets under `public/audio/`.
 * Returns null for dynamic prompts (which use `/api/tts` with LRU cache).
 */
export function resolveStaticPromptAudioUrl(verdict: string, lang: string): string | null {
  if (verdict === 'need_pronunciation') {
    return `/audio/${resolveStaticLangFolder(lang)}/need_pronunciation.mp3`;
  }
  return null;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      const timeoutErr = new Error('REQUEST_TIMEOUT');
      timeoutErr.name = 'TimeoutError';
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkSpeechGatewayHealth(timeoutMs = 3500): Promise<SpeechGatewayHealth> {
  const url = `${getSpeechGatewayBaseUrl()}/healthz`;
  try {
    const res = await fetchWithTimeout(url, { method: 'GET' }, timeoutMs);
    if (!res.ok) return { ok: false };
    return (await res.json()) as SpeechGatewayHealth;
  } catch {
    return { ok: false };
  }
}

/**
 * Sends a 16kHz 16-bit Mono WAV turn to `/api/asr/evaluate`.
 */
export async function evaluateSpeechTurn(
  wavBytes: Uint8Array,
  timeoutMs = DEFAULT_ASR_TIMEOUT_MS
): Promise<CloudAsrEvaluateResponse> {
  const url = `${getSpeechGatewayBaseUrl()}/api/asr/evaluate`;
  const finishActivity = beginApiActivity('asr', 'cloudAsrEvaluate', 'speech-gateway');

  try {
    const bodyCopy = new Uint8Array(wavBytes.byteLength);
    bodyCopy.set(wavBytes);

    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'audio/wav',
        },
        body: bodyCopy,
      },
      timeoutMs
    );

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      const err = Object.assign(
        new Error(errBody?.message || `Speech ASR gateway HTTP ${res.status}`),
        { status: res.status, code: errBody?.error }
      );
      finishActivity(res.status === 429 ? 'rate_limited' : 'error', 'speech-gateway');
      throw err;
    }

    const data = (await res.json()) as CloudAsrEvaluateResponse;
    finishActivity('success', data.providerUsed || 'speech-gateway');
    debugLog('CloudSpeech', 'ASR evaluated', {
      provider: data.providerUsed,
      fallback: data.fallbackTriggered,
      latencyMs: data.latencyMs,
      audioBytes: wavBytes.byteLength,
    });
    return data;
  } catch (err) {
    finishActivity('error', 'speech-gateway');
    throw err;
  }
}

/**
 * Sends a 16kHz 16-bit Mono WAV recording + target word to `/api/asr/pronunciation`
 * for on-demand syllable/phoneme diagnostics.
 */
export async function assessWordPronunciation(
  wavBytes: Uint8Array,
  targetWord: string,
  timeoutMs = DEFAULT_PRON_TIMEOUT_MS
): Promise<PronunciationDiagnosticResult> {
  const url = `${getSpeechGatewayBaseUrl()}/api/asr/pronunciation?word=${encodeURIComponent(targetWord)}`;
  const finishActivity = beginApiActivity('asr', 'pronunciationAssessment', 'azure:pronunciation');

  try {
    const bodyCopy = new Uint8Array(wavBytes.byteLength);
    bodyCopy.set(wavBytes);

    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'audio/wav',
        },
        body: bodyCopy,
      },
      timeoutMs
    );

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      const err = Object.assign(
        new Error(errBody?.message || `Pronunciation assessment HTTP ${res.status}`),
        { status: res.status, code: errBody?.error }
      );
      finishActivity(res.status === 429 ? 'rate_limited' : 'error', 'azure:pronunciation');
      throw err;
    }

    const data = (await res.json()) as PronunciationDiagnosticResult;
    finishActivity('success', data.providerUsed || 'azure:pronunciation');
    debugLog('CloudSpeech', 'Pronunciation diagnosed', {
      overallScore: data.overallScore,
      syllables: data.syllables?.length || 0,
      latencyMs: data.latencyMs,
    });
    return data;
  } catch (err) {
    finishActivity('error', 'azure:pronunciation');
    throw err;
  }
}

// Client-side MP3 cache to avoid redundant network fetches for repeated prompts/demos
const MAX_CLIENT_MP3_CACHE = 40;
const clientMp3Cache = new Map<string, ArrayBuffer>();

function setClientMp3Cache(key: string, buf: ArrayBuffer) {
  if (clientMp3Cache.size >= MAX_CLIENT_MP3_CACHE) {
    const oldest = clientMp3Cache.keys().next().value;
    if (oldest) clientMp3Cache.delete(oldest);
  }
  clientMp3Cache.set(key, buf);
}

/**
 * Fetches synthesized MP3 audio from `/api/tts` with client-side memory caching.
 */
export async function synthesizeCloudTts(params: {
  text?: string;
  segments?: SpeechSegment[];
  lang: string;
  teacherStyle: TeacherStyle;
  timeoutMs?: number;
}): Promise<ArrayBuffer> {
  const cacheKey = JSON.stringify({
    text: params.text || '',
    segments: params.segments || [],
    lang: params.lang,
    style: params.teacherStyle,
  });
  const cached = clientMp3Cache.get(cacheKey);
  if (cached) {
    return cached.slice(0);
  }

  const url = `${getSpeechGatewayBaseUrl()}/api/tts`;
  const finishActivity = beginApiActivity('tts', 'cloudTts', 'azure:tts');

  try {
    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          text: params.text,
          segments: params.segments,
          lang: params.lang,
          teacherStyle: params.teacherStyle,
        }),
      },
      params.timeoutMs ?? DEFAULT_TTS_TIMEOUT_MS
    );

    if (!res.ok) {
      const err = Object.assign(new Error(`Cloud TTS HTTP ${res.status}`), { status: res.status });
      finishActivity(res.status === 429 ? 'rate_limited' : 'error', 'azure:tts');
      throw err;
    }

    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0) {
      throw new Error('Empty MP3 response from TTS gateway');
    }

    setClientMp3Cache(cacheKey, buf);
    finishActivity('success', res.headers.get('x-speech-provider') || 'azure:tts');
    debugLog('CloudSpeech', 'TTS fetched', {
      cache: res.headers.get('x-tts-cache') || 'unknown',
      bytes: buf.byteLength,
    });
    return buf.slice(0);
  } catch (err) {
    finishActivity('error', 'azure:tts');
    throw err;
  }
}

/**
 * Evaluates whether Azure Pronunciation Assessment confirms recognizable pronunciation
 * when blind Whisper ASR had an accent/homophone mismatch.
 * Empirically calibrated:
 * - Genuine ESL/child pronunciation (including word+spelling clips): overall 60-100, acc 60-100, comp 100
 * - Unrelated wrong word or letters-only clip: overall 0-10, acc 0-20, comp 0
 */
export function isAcousticPronunciationPass(
  diagnostic: Pick<PronunciationDiagnosticResult, 'overallScore' | 'accuracyScore' | 'completenessScore'>
): boolean {
  return (
    diagnostic.completenessScore >= 50 &&
    diagnostic.accuracyScore >= 55 &&
    diagnostic.overallScore >= 50
  );
}

/**
 * Computes spoiler-free syllable traffic-light dots from Azure Pronunciation Assessment results.
 * CRITICAL ANTI-SPOILER GUARD: Never exposes syllable text or graphemes before spelling is complete!
 */
export interface SpoilerFreeSyllableDot {
  index: number;
  score: number;
  level: 'good' | 'fair' | 'needs_work';
}

export function buildSpoilerFreePronunciationLights(
  diagnostic: Pick<PronunciationDiagnosticResult, 'overallScore' | 'syllables' | 'phonemes'>
): { overallScore: number; dots: SpoilerFreeSyllableDot[] } {
  const sourceScores =
    diagnostic.syllables && diagnostic.syllables.length > 0
      ? diagnostic.syllables.map((s) => s.accuracyScore)
      : diagnostic.phonemes && diagnostic.phonemes.length > 0
        ? diagnostic.phonemes.slice(0, 6).map((p) => p.accuracyScore)
        : [diagnostic.overallScore];

  const dots: SpoilerFreeSyllableDot[] = sourceScores.map((rawScore, idx) => {
    const score = Math.max(0, Math.min(100, Math.round(rawScore)));
    const level: 'good' | 'fair' | 'needs_work' =
      score >= 80 ? 'good' : score >= 60 ? 'fair' : 'needs_work';
    return { index: idx + 1, score, level };
  });

  return {
    overallScore: Math.max(0, Math.min(100, Math.round(diagnostic.overallScore))),
    dots,
  };
}
