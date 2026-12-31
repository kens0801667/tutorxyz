import type { Request, Response, NextFunction } from 'express';
import { config, isOriginAllowed } from './config.js';

/**
 * Privacy-safe structured logger:
 * NEVER logs audio payloads, raw student transcripts, or API keys.
 */
export function safeLog(
  level: 'info' | 'warn' | 'error',
  event: string,
  meta?: Record<string, string | number | boolean | undefined>
): void {
  const entry = {
    ts: new Date().toISOString(),
    level,
    event,
    ...(meta || {}),
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

/**
 * Strict Origin / CORS enforcement middleware.
 * Rejects cross-origin requests from non-whitelisted domains with 403.
 */
export function strictCorsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const origin = req.headers.origin;

  if (origin) {
    if (!isOriginAllowed(origin)) {
      safeLog('warn', 'cors_rejected', { path: req.path });
      res.status(403).json({ error: 'ORIGIN_NOT_ALLOWED' });
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Target-Word');
    res.setHeader(
      'Access-Control-Expose-Headers',
      'X-Speech-Provider, X-Speech-Fallback, X-TTS-Cache, X-RateLimit-Remaining'
    );
    res.setHeader('Access-Control-Max-Age', '600');
  }

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  next();
}

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

const ipBuckets = new Map<string, RateLimitBucket>();

function extractClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

/**
 * Lightweight in-memory sliding-window IP rate limiter.
 * Periodically prunes expired entries to keep Cloud Run memory flat.
 */
export function ipRateLimitMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.path === '/healthz') {
    next();
    return;
  }

  const now = Date.now();
  const ip = extractClientIp(req);

  // Lazy prune if map grows large
  if (ipBuckets.size > 2000) {
    for (const [key, bucket] of ipBuckets.entries()) {
      if (bucket.resetAt <= now) ipBuckets.delete(key);
    }
  }

  let bucket = ipBuckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + config.rateLimitWindowMs };
    ipBuckets.set(ip, bucket);
  }

  bucket.count += 1;
  const remaining = Math.max(0, config.rateLimitMaxRequests - bucket.count);
  res.setHeader('X-RateLimit-Remaining', String(remaining));

  if (bucket.count > config.rateLimitMaxRequests) {
    const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retryAfterSec));
    safeLog('warn', 'rate_limit_exceeded', { path: req.path, retryAfterSec });
    res.status(429).json({
      error: 'RATE_LIMIT_EXCEEDED',
      retryAfterSec,
    });
    return;
  }

  next();
}

export interface WavValidationResult {
  valid: boolean;
  errorCode?: string;
  errorMessage?: string;
  statusCode?: number;
  sampleRate?: number;
  channels?: number;
  bitsPerSample?: number;
  durationSec?: number;
}

/**
 * Validates that an uploaded buffer is a standard PCM WAV file within the
 * configured byte size (<= 500KB) and duration (<= 12s) hard limits.
 * Operates strictly in memory.
 */
export function validateWavBuffer(buf: Buffer): WavValidationResult {
  if (!buf || buf.byteLength < 44) {
    return {
      valid: false,
      statusCode: 400,
      errorCode: 'INVALID_WAV',
      errorMessage: 'Audio payload must be a valid WAV file (>= 44 bytes).',
    };
  }

  if (buf.byteLength > config.maxAudioBytes) {
    return {
      valid: false,
      statusCode: 413,
      errorCode: 'AUDIO_TOO_LARGE',
      errorMessage: `Audio payload exceeds maximum allowed size (${config.maxAudioBytes} bytes).`,
    };
  }

  const riff = buf.toString('ascii', 0, 4);
  const wave = buf.toString('ascii', 8, 12);
  if (riff !== 'RIFF' || wave !== 'WAVE') {
    return {
      valid: false,
      statusCode: 400,
      errorCode: 'UNSUPPORTED_AUDIO_FORMAT',
      errorMessage: 'Only standard RIFF/WAVE PCM audio/wav uploads are accepted.',
    };
  }

  // Parse RIFF chunks safely (handles standard 44-byte WAV and optional metadata chunks)
  let offset = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataSize = 0;

  while (offset + 8 <= buf.byteLength) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const chunkDataStart = offset + 8;

    if (chunkId === 'fmt ' && chunkSize >= 16 && chunkDataStart + 16 <= buf.byteLength) {
      audioFormat = buf.readUInt16LE(chunkDataStart);
      channels = buf.readUInt16LE(chunkDataStart + 2);
      sampleRate = buf.readUInt32LE(chunkDataStart + 4);
      bitsPerSample = buf.readUInt16LE(chunkDataStart + 14);
    } else if (chunkId === 'data') {
      dataSize = Math.min(chunkSize, buf.byteLength - chunkDataStart);
    }

    offset = chunkDataStart + chunkSize + (chunkSize % 2);
  }

  if (audioFormat !== 1 || channels < 1 || sampleRate < 8000 || bitsPerSample !== 16 || dataSize <= 0) {
    return {
      valid: false,
      statusCode: 400,
      errorCode: 'INVALID_WAV_PARAMS',
      errorMessage: 'Expected 16-bit PCM WAV (recommended 16kHz Mono).',
    };
  }

  const bytesPerSecond = sampleRate * channels * (bitsPerSample / 8);
  const durationSec = dataSize / bytesPerSecond;

  if (durationSec > config.maxAudioSeconds + 0.25) {
    return {
      valid: false,
      statusCode: 413,
      errorCode: 'AUDIO_TOO_LONG',
      errorMessage: `Audio duration (${durationSec.toFixed(1)}s) exceeds ${config.maxAudioSeconds}s limit.`,
    };
  }

  return {
    valid: true,
    sampleRate,
    channels,
    bitsPerSample,
    durationSec: Number(durationSec.toFixed(2)),
  };
}
