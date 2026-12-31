import path from 'node:path';
import dotenv from 'dotenv';

// Load local env files for development (Cloud Run injects env vars natively)
dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });
dotenv.config({ path: path.resolve(process.cwd(), '.env') });
// Also allow falling back to parent repo .env.local when run from gcp-speech-gateway/
dotenv.config({ path: path.resolve(process.cwd(), '..', '.env.local') });

function parseIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseBoolEnv(name: string, fallback: boolean): boolean {
  const raw = (process.env[name] || '').trim().toLowerCase();
  if (!raw) return fallback;
  return raw === 'true' || raw === '1' || raw === 'yes';
}

const DEFAULT_ORIGINS = ['http://localhost:3000', 'https://tutorxyz.ken7.me'];

function parseAllowedOrigins(): Set<string> {
  const raw = process.env.ALLOWED_ORIGINS || '';
  const origins = new Set<string>(DEFAULT_ORIGINS);
  for (const part of raw.split(',')) {
    const trimmed = part.trim().replace(/\/+$/, '');
    if (trimmed) origins.add(trimmed);
  }
  return origins;
}

export interface GatewayConfig {
  port: number;
  nodeEnv: string;
  groqApiKey: string;
  groqAsrModel: string;
  groqAsrFallbackModel: string;
  azureSpeechKey: string;
  azureSpeechRegion: string;
  enableAsrFallback: boolean;
  allowedOrigins: Set<string>;
  allowTailscaleOrigins: boolean;
  rateLimitWindowMs: number;
  rateLimitMaxRequests: number;
  maxAudioBytes: number;
  maxAudioSeconds: number;
  maxTtsChars: number;
  ttsLruMaxEntries: number;
  ttsLruMaxBytes: number;
  gcsCacheBucket: string;
}

export const config: GatewayConfig = {
  port: parseIntEnv('PORT', 8080),
  nodeEnv: process.env.NODE_ENV || 'development',
  groqApiKey: (process.env.GROQ_API_KEY || '').trim(),
  groqAsrModel: (process.env.GROQ_ASR_MODEL || 'whisper-large-v3').trim(),
  groqAsrFallbackModel: (process.env.GROQ_ASR_FALLBACK_MODEL || 'whisper-large-v3-turbo').trim(),
  azureSpeechKey: (process.env.AZURE_SPEECH_KEY || '').trim(),
  azureSpeechRegion: (process.env.AZURE_SPEECH_REGION || '').trim(),
  enableAsrFallback: parseBoolEnv('ENABLE_ASR_FALLBACK', true),
  allowedOrigins: parseAllowedOrigins(),
  allowTailscaleOrigins: parseBoolEnv('ALLOW_TAILSCALE_ORIGINS', process.env.NODE_ENV !== 'production'),
  rateLimitWindowMs: parseIntEnv('RATE_LIMIT_WINDOW_MS', 60_000),
  rateLimitMaxRequests: parseIntEnv('RATE_LIMIT_MAX_REQUESTS', 60),
  maxAudioBytes: parseIntEnv('MAX_AUDIO_BYTES', 500 * 1024), // 500 KB hard cap
  maxAudioSeconds: parseIntEnv('MAX_AUDIO_SECONDS', 12), // 12 seconds hard cap
  maxTtsChars: parseIntEnv('MAX_TTS_CHARS', 300), // 300 chars hard cap
  ttsLruMaxEntries: parseIntEnv('TTS_LRU_MAX_ENTRIES', 250),
  ttsLruMaxBytes: parseIntEnv('TTS_LRU_MAX_BYTES', 25 * 1024 * 1024), // 25 MB
  gcsCacheBucket: (process.env.GCS_CACHE_BUCKET || '').trim(),
};

export function isOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true; // Non-browser / same-origin proxy / health checks without Origin header
  const normalized = origin.trim().replace(/\/+$/, '');
  if (config.allowedOrigins.has(normalized)) return true;

  if (config.allowTailscaleOrigins) {
    try {
      const url = new URL(normalized);
      if ((url.protocol === 'https:' || url.protocol === 'http:') && url.hostname.endsWith('.ts.net')) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}
