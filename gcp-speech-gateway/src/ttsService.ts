import crypto from 'node:crypto';
import { config } from './config.js';
import { safeLog } from './security.js';

const TTS_TIMEOUT_MS = 12_000;
const AZURE_MP3_FORMAT = 'audio-24khz-48kbitrate-mono-mp3';

export type SupportedTeacherStyle = 'enthusiastic' | 'strict' | 'socratic' | 'humorous';

export interface TtsSegment {
  text: string;
  lang: string;
}

export interface TtsRequestParams {
  text?: string;
  segments?: TtsSegment[];
  lang?: string;
  teacherStyle?: string;
  voice?: string;
}

export interface TtsResult {
  audioBuffer: Buffer;
  contentType: 'audio/mpeg';
  cacheStatus: 'HIT' | 'GCS-HIT' | 'MISS';
  cacheKey: string;
  voiceUsed: string;
  latencyMs: number;
}

interface VoiceSelection {
  bcp47: string;
  voiceName: string;
}

const VOICE_TABLE: Record<string, Record<SupportedTeacherStyle, string>> = {
  'zh-TW': {
    enthusiastic: 'zh-TW-HsiaoChenNeural',
    strict: 'zh-TW-YunJheNeural',
    socratic: 'zh-TW-HsiaoYuNeural',
    humorous: 'zh-TW-HsiaoChenNeural',
  },
  'zh-CN': {
    enthusiastic: 'zh-CN-XiaoxiaoNeural',
    strict: 'zh-CN-YunxiNeural',
    socratic: 'zh-CN-XiaoyiNeural',
    humorous: 'zh-CN-XiaoxiaoNeural',
  },
  'ko-KR': {
    enthusiastic: 'ko-KR-SunHiNeural',
    strict: 'ko-KR-InJoonNeural',
    socratic: 'ko-KR-SunHiNeural',
    humorous: 'ko-KR-SunHiNeural',
  },
  'ja-JP': {
    enthusiastic: 'ja-JP-NanamiNeural',
    strict: 'ja-JP-KeitaNeural',
    socratic: 'ja-JP-NanamiNeural',
    humorous: 'ja-JP-NanamiNeural',
  },
  'es-ES': {
    enthusiastic: 'es-ES-ElviraNeural',
    strict: 'es-ES-AlvaroNeural',
    socratic: 'es-ES-ElviraNeural',
    humorous: 'es-ES-ElviraNeural',
  },
  'fr-FR': {
    enthusiastic: 'fr-FR-DeniseNeural',
    strict: 'fr-FR-HenriNeural',
    socratic: 'fr-FR-DeniseNeural',
    humorous: 'fr-FR-DeniseNeural',
  },
  'de-DE': {
    enthusiastic: 'de-DE-KatjaNeural',
    strict: 'de-DE-ConradNeural',
    socratic: 'de-DE-KatjaNeural',
    humorous: 'de-DE-KatjaNeural',
  },
  'en-US': {
    enthusiastic: 'en-US-JennyNeural',
    strict: 'en-US-GuyNeural',
    socratic: 'en-US-JennyNeural',
    humorous: 'en-US-JennyNeural',
  },
  'en-GB': {
    enthusiastic: 'en-GB-SoniaNeural',
    strict: 'en-GB-RyanNeural',
    socratic: 'en-GB-SoniaNeural',
    humorous: 'en-GB-SoniaNeural',
  },
};

const STYLE_PROSODY: Record<SupportedTeacherStyle, { rate: string; pitch: string }> = {
  enthusiastic: { rate: '+4%', pitch: '+3%' },
  strict: { rate: '-4%', pitch: '-2%' },
  socratic: { rate: '-5%', pitch: '0%' },
  humorous: { rate: '+2%', pitch: '+4%' },
};

export function resolveBcp47Lang(lang?: string): string {
  const code = (lang || '').trim().toLowerCase();
  if (code.startsWith('ko')) return 'ko-KR';
  if (code.startsWith('ja')) return 'ja-JP';
  if (code.startsWith('zh-cn') || code.startsWith('zh-hans')) return 'zh-CN';
  if (code.startsWith('zh')) return 'zh-TW';
  if (code.startsWith('es')) return 'es-ES';
  if (code.startsWith('fr')) return 'fr-FR';
  if (code.startsWith('de')) return 'de-DE';
  if (code.startsWith('en-gb')) return 'en-GB';
  if (code.startsWith('en')) return 'en-US';
  return 'zh-TW';
}

function resolveTeacherStyle(style?: string): SupportedTeacherStyle {
  if (style === 'strict' || style === 'socratic' || style === 'humorous') return style;
  return 'enthusiastic';
}

function selectVoice(lang: string, style: SupportedTeacherStyle, explicitVoice?: string): VoiceSelection {
  const bcp47 = resolveBcp47Lang(lang);
  if (explicitVoice && /^[a-z]{2}-[A-Z]{2}-[A-Za-z]+Neural$/.test(explicitVoice.trim())) {
    return { bcp47, voiceName: explicitVoice.trim() };
  }
  const table = VOICE_TABLE[bcp47] || VOICE_TABLE['zh-TW'];
  return { bcp47, voiceName: table[style] };
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Formats an English text fragment for natural SSML pronunciation:
 * Hyphenated letter sequences like "S-C" or "A-P-P-L-E" are read clearly letter-by-letter
 * with brief pauses instead of being mashed into an acronym.
 */
function formatEnglishFragmentForSsml(fragment: string): string {
  const trimmed = fragment.trim();
  if (/^[A-Za-z](?:-[A-Za-z])+$/.test(trimmed)) {
    const letters = trimmed.toUpperCase().split('-');
    return letters.map((ch) => escapeXml(ch)).join('<break time="130ms"/>');
  }
  return escapeXml(fragment);
}

/**
 * Splits a CJK/non-English sentence containing embedded English words or letter hints
 * (e.g. "小提示：「時間表」的第一個字母是 S 喔！" or "正確答案是 apple（A-P-P-L-E）")
 * into inline `<lang xml:lang="en-US">` spans so Azure Neural voices pronounce English cleanly.
 */
function renderAutoMixedTextToSsml(text: string, primaryLang: string): string {
  const isCjkPrimary =
    primaryLang.startsWith('zh') || primaryLang.startsWith('ja') || primaryLang.startsWith('ko');

  if (!isCjkPrimary) {
    // For Latin-script UI languages (es/fr/de/en), only isolate explicit hyphenated letter hints (S-C, A-P-P-L-E)
    return text.replace(/\b([A-Z](?:-[A-Z])+)\b/g, (_match, letters: string) => {
      return `<lang xml:lang="en-US">${formatEnglishFragmentForSsml(letters)}</lang>`;
    });
  }

  // Match English hyphenated letters (A-P-P-L-E), multi-word English phrases, or standalone English letters/words
  const englishRunRegex = /([A-Za-z]+(?:[-'\s][A-Za-z]+)*)/g;
  let result = '';
  let lastIndex = 0;

  for (const match of text.matchAll(englishRunRegex)) {
    const idx = match.index ?? 0;
    const token = match[0];
    if (idx > lastIndex) {
      result += escapeXml(text.slice(lastIndex, idx));
    }
    result += `<lang xml:lang="en-US">${formatEnglishFragmentForSsml(token)}</lang>`;
    lastIndex = idx + token.length;
  }

  if (lastIndex < text.length) {
    result += escapeXml(text.slice(lastIndex));
  }

  return result;
}

export function buildAzureSsml(params: {
  text?: string;
  segments?: TtsSegment[];
  lang: string;
  teacherStyle: SupportedTeacherStyle;
  voiceName: string;
}): string {
  const { text, segments, lang, teacherStyle, voiceName } = params;
  const prosody = STYLE_PROSODY[teacherStyle];

  let body = '';
  if (segments && segments.length > 0) {
    body = segments
      .map((seg) => {
        const segLang = resolveBcp47Lang(seg.lang || lang);
        const content = segLang.startsWith('en')
          ? formatEnglishFragmentForSsml(seg.text)
          : renderAutoMixedTextToSsml(seg.text, segLang);
        if (segLang === lang) {
          return content;
        }
        return `<lang xml:lang="${segLang}">${content}</lang>`;
      })
      .join('<break time="120ms"/>');
  } else {
    body = renderAutoMixedTextToSsml(text || '', lang);
  }

  return [
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${lang}">`,
    `  <voice name="${voiceName}">`,
    `    <prosody rate="${prosody.rate}" pitch="${prosody.pitch}">${body}</prosody>`,
    `  </voice>`,
    `</speak>`,
  ].join('\n');
}

/**
 * In-memory SHA-256 LRU cache for synthesized MP3 buffers.
 */
class MemoryLruAudioCache {
  private readonly map = new Map<string, Buffer>();
  private totalBytes = 0;

  get(key: string): Buffer | undefined {
    const val = this.map.get(key);
    if (!val) return undefined;
    // Refresh LRU recency
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: string, buf: Buffer): void {
    if (buf.byteLength > config.ttsLruMaxBytes) return;
    const existing = this.map.get(key);
    if (existing) {
      this.totalBytes -= existing.byteLength;
      this.map.delete(key);
    }
    while (
      this.map.size >= config.ttsLruMaxEntries ||
      this.totalBytes + buf.byteLength > config.ttsLruMaxBytes
    ) {
      const oldestKey = this.map.keys().next().value;
      if (!oldestKey) break;
      const oldest = this.map.get(oldestKey);
      this.map.delete(oldestKey);
      if (oldest) this.totalBytes -= oldest.byteLength;
    }
    this.map.set(key, buf);
    this.totalBytes += buf.byteLength;
  }

  get size(): number {
    return this.map.size;
  }
}

const memoryCache = new MemoryLruAudioCache();

export function getTtsCacheEntryCount(): number {
  return memoryCache.size;
}

/**
 * Optional zero-dependency GCS bucket cache for Cloud Run deployments (uses GCE metadata token).
 */
async function getGcpMetadataAccessToken(): Promise<string | null> {
  if (!config.gcsCacheBucket) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 800);
    try {
      const res = await fetch(
        'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
        {
          headers: { 'Metadata-Flavor': 'Google' },
          signal: controller.signal,
        }
      );
      if (!res.ok) return null;
      const data = (await res.json()) as { access_token?: string };
      return data.access_token || null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

async function readFromGcsCache(cacheKey: string): Promise<Buffer | null> {
  if (!config.gcsCacheBucket) return null;
  const token = await getGcpMetadataAccessToken();
  if (!token) return null;
  try {
    const objectName = encodeURIComponent(`tts-cache/${cacheKey}.mp3`);
    const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(config.gcsCacheBucket)}/o/${objectName}?alt=media`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch {
    return null;
  }
}

async function writeToGcsCache(cacheKey: string, audioBuffer: Buffer): Promise<void> {
  if (!config.gcsCacheBucket) return;
  const token = await getGcpMetadataAccessToken();
  if (!token) return;
  try {
    const objectName = encodeURIComponent(`tts-cache/${cacheKey}.mp3`);
    const url = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(config.gcsCacheBucket)}/o?uploadType=media&name=${objectName}`;
    await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'audio/mpeg',
      },
      body: new Uint8Array(audioBuffer),
    });
  } catch {
    // Non-fatal cache write failure
  }
}

export async function synthesizeTts(params: TtsRequestParams): Promise<TtsResult> {
  if (!config.azureSpeechKey || !config.azureSpeechRegion) {
    throw Object.assign(new Error('Azure Speech credentials not configured'), { status: 503 });
  }

  const segments = Array.isArray(params.segments)
    ? params.segments
        .map((s) => ({
          text: String(s?.text || '').trim(),
          lang: String(s?.lang || params.lang || 'zh-Hant').trim(),
        }))
        .filter((s) => s.text.length > 0)
    : undefined;

  const text = typeof params.text === 'string' ? params.text.trim() : '';
  const totalChars = segments
    ? segments.reduce((sum, s) => sum + s.text.length, 0)
    : text.length;

  if (totalChars === 0) {
    throw Object.assign(new Error('TTS text or segments must be non-empty'), { status: 400 });
  }

  if (totalChars > config.maxTtsChars) {
    throw Object.assign(
      new Error(`TTS text length (${totalChars}) exceeds ${config.maxTtsChars} character limit`),
      { status: 400 }
    );
  }

  const style = resolveTeacherStyle(params.teacherStyle);
  const { bcp47, voiceName } = selectVoice(params.lang || 'zh-Hant', style, params.voice);
  const ssml = buildAzureSsml({
    text: segments ? undefined : text,
    segments,
    lang: bcp47,
    teacherStyle: style,
    voiceName,
  });

  const cacheKey = crypto
    .createHash('sha256')
    .update(`${AZURE_MP3_FORMAT}|${voiceName}|${style}|${ssml}`)
    .digest('hex');

  const t0 = performance.now();

  // 1. Check in-memory LRU cache
  const memHit = memoryCache.get(cacheKey);
  if (memHit) {
    return {
      audioBuffer: memHit,
      contentType: 'audio/mpeg',
      cacheStatus: 'HIT',
      cacheKey,
      voiceUsed: voiceName,
      latencyMs: Math.round(performance.now() - t0),
    };
  }

  // 2. Check optional GCS bucket cache
  const gcsHit = await readFromGcsCache(cacheKey);
  if (gcsHit) {
    memoryCache.set(cacheKey, gcsHit);
    return {
      audioBuffer: gcsHit,
      contentType: 'audio/mpeg',
      cacheStatus: 'GCS-HIT',
      cacheKey,
      voiceUsed: voiceName,
      latencyMs: Math.round(performance.now() - t0),
    };
  }

  // 3. Call Azure Neural TTS REST API
  const url = `https://${encodeURIComponent(config.azureSpeechRegion)}.tts.speech.microsoft.com/cognitiveservices/v1`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TTS_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': config.azureSpeechKey,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': AZURE_MP3_FORMAT,
        'User-Agent': 'tutorxyz-speech-gateway',
      },
      body: ssml,
      signal: controller.signal,
    });

    const latencyMs = Math.round(performance.now() - t0);

    if (!res.ok) {
      safeLog('warn', 'tts_upstream_failed', { status: res.status, voiceName, latencyMs });
      throw Object.assign(new Error(`Azure TTS failed (HTTP ${res.status})`), { status: res.status });
    }

    const audioBuffer = Buffer.from(await res.arrayBuffer());
    memoryCache.set(cacheKey, audioBuffer);
    void writeToGcsCache(cacheKey, audioBuffer);

    safeLog('info', 'tts_synthesized', {
      voiceName,
      lang: bcp47,
      chars: totalChars,
      mp3Bytes: audioBuffer.byteLength,
      latencyMs,
    });

    return {
      audioBuffer,
      contentType: 'audio/mpeg',
      cacheStatus: 'MISS',
      cacheKey,
      voiceUsed: voiceName,
      latencyMs,
    };
  } finally {
    clearTimeout(timer);
  }
}
