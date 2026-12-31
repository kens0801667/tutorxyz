import { config } from './config.js';
import { normalizeSpelledTranscript, NormalizedSpellingResult } from './letterNormalizer.js';
import { safeLog } from './security.js';

// Concise blind style-conditioning prompt for Whisper (ZERO target words).
const GROQ_BLIND_SPELLING_PROMPT = 'cat. C. A. T. apple. A. P. P. L. E.';
const UPSTREAM_TIMEOUT_MS = 10_000;

export interface AsrEvaluateResult extends NormalizedSpellingResult {
  providerUsed: string;
  fallbackTriggered: boolean;
  latencyMs: number;
}

class UpstreamHttpError extends Error {
  readonly status: number;
  readonly provider: string;
  constructor(provider: string, status: number, message: string) {
    super(message);
    this.provider = provider;
    this.status = status;
  }
}

function isFallbackEligibleError(err: unknown): boolean {
  if (err instanceof UpstreamHttpError) {
    return err.status === 429 || err.status >= 500 || err.status === 408;
  }
  if (err instanceof Error && (err.name === 'AbortError' || err.message.includes('fetch failed'))) {
    return true;
  }
  return false;
}

async function callGroqWhisper(wavBuffer: Buffer, model: string): Promise<string> {
  if (!config.groqApiKey) {
    throw new UpstreamHttpError(`groq:${model}`, 503, 'GROQ_API_KEY not configured');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  try {
    const form = new FormData();
    const blob = new Blob([new Uint8Array(wavBuffer)], { type: 'audio/wav' });
    form.append('file', blob, 'speech.wav');
    form.append('model', model);
    form.append('language', 'en');
    form.append('temperature', '0');
    form.append('response_format', 'json');
    form.append('prompt', GROQ_BLIND_SPELLING_PROMPT);

    const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.groqApiKey}`,
      },
      body: form,
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new UpstreamHttpError(`groq:${model}`, res.status, `Groq ASR failed with HTTP ${res.status}`);
    }

    const data = (await res.json()) as { text?: string };
    return (data.text || '').trim();
  } finally {
    clearTimeout(timer);
  }
}

async function callAzureSpeechSttLexical(wavBuffer: Buffer): Promise<string> {
  if (!config.azureSpeechKey || !config.azureSpeechRegion) {
    throw new UpstreamHttpError('azure:stt', 503, 'Azure Speech credentials not configured');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  try {
    const url = `https://${encodeURIComponent(config.azureSpeechRegion)}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=en-US&format=detailed`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': config.azureSpeechKey,
        'Content-Type': 'audio/wav; codecs=audio/pcm; samplerate=16000',
        Accept: 'application/json',
      },
      body: new Uint8Array(wavBuffer),
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new UpstreamHttpError('azure:stt', res.status, `Azure STT failed with HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      DisplayText?: string;
      NBest?: Array<{ Lexical?: string; Display?: string }>;
    };

    const best = data.NBest?.[0];
    return (best?.Lexical || best?.Display || data.DisplayText || '').trim();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Evaluates a student WAV turn using the configured primary ASR engine
 * (default: Groq whisper-large-v3) with optional automatic 429/5xx fallback chain:
 *   Groq primary -> Groq fallback model (whisper-large-v3-turbo) -> Azure STT (NBest[0].Lexical)
 *
 * Audio stays strictly in memory and is never written to disk or logged.
 */
export async function evaluateAsr(wavBuffer: Buffer): Promise<AsrEvaluateResult> {
  const t0 = performance.now();

  const attempts: Array<{ id: string; run: () => Promise<string> }> = [];

  if (config.groqApiKey) {
    attempts.push({
      id: `groq:${config.groqAsrModel}`,
      run: () => callGroqWhisper(wavBuffer, config.groqAsrModel),
    });

    if (
      config.enableAsrFallback &&
      config.groqAsrFallbackModel &&
      config.groqAsrFallbackModel !== config.groqAsrModel
    ) {
      attempts.push({
        id: `groq:${config.groqAsrFallbackModel}`,
        run: () => callGroqWhisper(wavBuffer, config.groqAsrFallbackModel),
      });
    }
  }

  if (config.azureSpeechKey && config.azureSpeechRegion) {
    if (attempts.length === 0 || config.enableAsrFallback) {
      attempts.push({
        id: 'azure:stt-lexical',
        run: () => callAzureSpeechSttLexical(wavBuffer),
      });
    }
  }

  if (attempts.length === 0) {
    throw new UpstreamHttpError('none', 503, 'No ASR provider credentials configured');
  }

  let lastError: unknown = null;
  for (let i = 0; i < attempts.length; i++) {
    const attempt = attempts[i];
    try {
      const rawTranscript = await attempt.run();
      const normalized = normalizeSpelledTranscript(rawTranscript);
      const latencyMs = Math.round(performance.now() - t0);

      safeLog('info', 'asr_evaluate_ok', {
        providerUsed: attempt.id,
        fallbackTriggered: i > 0,
        latencyMs,
        audioBytes: wavBuffer.byteLength,
      });

      return {
        ...normalized,
        providerUsed: attempt.id,
        fallbackTriggered: i > 0,
        latencyMs,
      };
    } catch (err) {
      lastError = err;
      const status = err instanceof UpstreamHttpError ? err.status : 500;
      safeLog('warn', 'asr_attempt_failed', {
        provider: attempt.id,
        status,
        willFallback: i + 1 < attempts.length && isFallbackEligibleError(err),
      });

      if (!isFallbackEligibleError(err) || i + 1 >= attempts.length) {
        throw err;
      }
    }
  }

  throw lastError || new Error('ASR evaluation failed');
}
