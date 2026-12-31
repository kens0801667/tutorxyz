import express, { type Request, type Response } from 'express';
import { config } from './config.js';
import {
  ipRateLimitMiddleware,
  safeLog,
  strictCorsMiddleware,
  validateWavBuffer,
} from './security.js';
import { evaluateAsr } from './asrService.js';
import { assessPronunciation } from './pronunciationService.js';
import { getTtsCacheEntryCount, synthesizeTts, type TtsRequestParams } from './ttsService.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

// Global security guardrails: strict Origin/CORS + IP Rate Limiting
app.use(strictCorsMiddleware);
app.use(ipRateLimitMiddleware);

// Allow slightly over 500KB in parser so validateWavBuffer returns clean 413 JSON instead of raw Express text
const rawAudioParser = express.raw({
  type: ['audio/wav', 'audio/x-wav', 'application/octet-stream'],
  limit: '700kb',
});

const jsonParser = express.json({ limit: '750kb' });

function extractWavFromRequest(req: Request): Buffer | null {
  if (Buffer.isBuffer(req.body)) {
    return req.body;
  }
  if (req.body && typeof req.body === 'object' && typeof (req.body as any).audioBase64 === 'string') {
    try {
      return Buffer.from((req.body as any).audioBase64, 'base64');
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Health check endpoint for Cloud Run & local Vite/Tailscale verification.
 */
app.get('/healthz', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    service: 'tutorxyz-speech-gateway',
    providers: {
      groq: Boolean(config.groqApiKey),
      azure: Boolean(config.azureSpeechKey && config.azureSpeechRegion),
    },
    asrPrimaryModel: config.groqAsrModel,
    asrFallbackEnabled: config.enableAsrFallback,
    ttsCacheEntries: getTtsCacheEntryCount(),
    limits: {
      maxAudioBytes: config.maxAudioBytes,
      maxAudioSeconds: config.maxAudioSeconds,
      maxTtsChars: config.maxTtsChars,
    },
  });
});

/**
 * POST /api/asr/evaluate
 * Accepts 16kHz 16-bit Mono WAV (raw audio/wav or JSON { audioBase64 }).
 * Runs blind ASR (Groq whisper-large-v3 + optional 429 fallback chain) + Letter Normalizer.
 */
app.post('/api/asr/evaluate', rawAudioParser, jsonParser, async (req: Request, res: Response) => {
  const wavBuffer = extractWavFromRequest(req);
  if (!wavBuffer) {
    res.status(400).json({ error: 'MISSING_AUDIO', message: 'Expected audio/wav body or JSON { audioBase64 }.' });
    return;
  }

  const validation = validateWavBuffer(wavBuffer);
  if (!validation.valid) {
    res.status(validation.statusCode || 400).json({
      error: validation.errorCode,
      message: validation.errorMessage,
    });
    return;
  }

  try {
    const result = await evaluateAsr(wavBuffer);
    res.setHeader('X-Speech-Provider', result.providerUsed);
    res.setHeader('X-Speech-Fallback', result.fallbackTriggered ? 'true' : 'false');
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      heardWord: result.heardWord,
      heardLetters: result.heardLetters,
      rawTranscript: result.rawTranscript,
      providerUsed: result.providerUsed,
      fallbackTriggered: result.fallbackTriggered,
      latencyMs: result.latencyMs,
    });
  } catch (err: any) {
    const status = typeof err?.status === 'number' && err.status >= 400 && err.status < 600 ? err.status : 502;
    safeLog('error', 'asr_evaluate_error', { status });
    res.status(status).json({
      error: status === 429 ? 'UPSTREAM_RATE_LIMITED' : 'ASR_EVALUATION_FAILED',
      message: 'Speech recognition temporarily unavailable.',
    });
  }
});

/**
 * POST /api/asr/pronunciation
 * Accepts 16kHz 16-bit Mono WAV (raw audio/wav with ?word=... or X-Target-Word header, or JSON { audioBase64, word }).
 * Runs Azure AI Speech Pronunciation Assessment and returns 0-100 overall + syllable/phoneme scores.
 */
app.post('/api/asr/pronunciation', rawAudioParser, jsonParser, async (req: Request, res: Response) => {
  const wavBuffer = extractWavFromRequest(req);
  if (!wavBuffer) {
    res.status(400).json({ error: 'MISSING_AUDIO', message: 'Expected audio/wav body or JSON { audioBase64, word }.' });
    return;
  }

  const validation = validateWavBuffer(wavBuffer);
  if (!validation.valid) {
    res.status(validation.statusCode || 400).json({
      error: validation.errorCode,
      message: validation.errorMessage,
    });
    return;
  }

  const targetWord =
    (typeof req.query.word === 'string' && req.query.word) ||
    (typeof req.headers['x-target-word'] === 'string' && req.headers['x-target-word']) ||
    (req.body && typeof req.body === 'object' && typeof (req.body as any).word === 'string'
      ? (req.body as any).word
      : '');

  if (!targetWord.trim()) {
    res.status(400).json({ error: 'MISSING_WORD', message: 'Target word is required (?word=..., X-Target-Word, or JSON word).' });
    return;
  }

  try {
    const result = await assessPronunciation(wavBuffer, targetWord);
    res.setHeader('X-Speech-Provider', result.providerUsed);
    res.setHeader('Cache-Control', 'no-store');
    res.json(result);
  } catch (err: any) {
    const status = typeof err?.status === 'number' && err.status >= 400 && err.status < 600 ? err.status : 502;
    safeLog('error', 'pronunciation_error', { status });
    res.status(status).json({
      error: status === 400 ? 'INVALID_REQUEST' : 'PRONUNCIATION_ASSESSMENT_FAILED',
      message: status === 400 ? String(err?.message || 'Invalid target word') : 'Pronunciation assessment temporarily unavailable.',
    });
  }
});

/**
 * POST /api/tts
 * Synthesizes 7-language teacher voice MP3 via Azure Neural TTS with mixed-language SSML
 * and SHA-256 in-memory LRU (+ optional GCS) cache.
 */
app.post('/api/tts', jsonParser, async (req: Request, res: Response) => {
  const body = (req.body || {}) as TtsRequestParams;

  try {
    const result = await synthesizeTts(body);
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Content-Length', String(result.audioBuffer.byteLength));
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    res.setHeader('X-TTS-Cache', result.cacheStatus);
    res.setHeader('X-Speech-Provider', `azure:tts:${result.voiceUsed}`);
    res.status(200).send(result.audioBuffer);
  } catch (err: any) {
    const status = typeof err?.status === 'number' && err.status >= 400 && err.status < 600 ? err.status : 502;
    safeLog('error', 'tts_error', { status });
    res.status(status).json({
      error: status === 400 ? 'INVALID_TTS_REQUEST' : 'TTS_SYNTHESIS_FAILED',
      message: status === 400 ? String(err?.message || 'Invalid TTS request') : 'TTS synthesis temporarily unavailable.',
    });
  }
});

// Payload too large handler
app.use((err: any, _req: Request, res: Response, _next: express.NextFunction) => {
  if (err?.type === 'entity.too.large') {
    res.status(413).json({
      error: 'PAYLOAD_TOO_LARGE',
      message: `Request exceeds maximum allowed size (${config.maxAudioBytes} bytes).`,
    });
    return;
  }
  safeLog('error', 'unhandled_middleware_error', { code: err?.code || 'unknown' });
  res.status(500).json({ error: 'INTERNAL_ERROR' });
});

const server = app.listen(config.port, '0.0.0.0', () => {
  safeLog('info', 'gateway_started', {
    port: config.port,
    groqConfigured: Boolean(config.groqApiKey),
    azureConfigured: Boolean(config.azureSpeechKey && config.azureSpeechRegion),
    asrPrimaryModel: config.groqAsrModel,
    asrFallbackEnabled: config.enableAsrFallback,
    allowTailscaleOrigins: config.allowTailscaleOrigins,
  });
});

function shutdown(signal: string) {
  safeLog('info', 'gateway_stopping', { signal });
  server.close(() => {
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
