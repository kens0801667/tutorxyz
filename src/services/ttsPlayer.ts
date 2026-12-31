import { AudioEngineMode, TeacherStyle, TeacherVoice } from '../types';
import {
  generateAudio,
  GeneratedAudio,
  getVoiceConfig,
  isTtsQuotaCooldownActive,
  resolveBcp47Lang,
  SpeechSegment,
} from './gemini';
import { synthesizeCloudTts } from './speechBackend';
import { debugLog } from './debugLog';

/**
 * Safely attempts to resume an AudioContext (handling both standard `suspended`
 * and iPadOS/iOS WebKit-specific `interrupted` states) with a strict timeout.
 * On iOS/iPadOS WebKit, calling `await audioCtx.resume()` outside a synchronous
 * user gesture can hang indefinitely (never resolving nor rejecting).
 */
export async function resumeAudioContextSafely(
  audioCtx: AudioContext,
  timeoutMs = 1500
): Promise<boolean> {
  if (!audioCtx) return false;
  const state = audioCtx.state as string;
  if (state === 'closed') return false;
  if (state === 'running') return true;

  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const resumed = await Promise.race<boolean>([
      audioCtx
        .resume()
        .then(() => (audioCtx.state as string) === 'running')
        .catch(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve((audioCtx.state as string) === 'running'), timeoutMs);
      }),
    ]);
    return resumed;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface MinimalVoiceInfo {
  lang: string;
  name: string;
}

/**
 * Decodes Gemini TTS audio (WAV/MP3/etc. or raw 16-bit PCM) and applies
 * anti-pop conditioning: cosine fade-in/fade-out, trailing spike suppression,
 * and zero-padded silence tail so browser resamplers never click/pop at EOF.
 */
export async function decodeAndSmoothAudio(
  audioContext: AudioContext,
  generated: GeneratedAudio
): Promise<AudioBuffer> {
  const binaryString = window.atob(generated.data);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }

  const mime = (generated.mimeType || '').toLowerCase();
  const isRiffWav =
    len >= 4 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
  const isContainerAudio =
    isRiffWav ||
    mime.includes('wav') ||
    mime.includes('mpeg') ||
    mime.includes('mp3') ||
    mime.includes('ogg') ||
    mime.includes('mp4') ||
    mime.includes('webm');

  let rawChannels: Float32Array[];
  let sampleRate: number;

  if (isContainerAudio) {
    const decoded = await audioContext.decodeAudioData(bytes.buffer.slice(0));
    sampleRate = decoded.sampleRate;
    rawChannels = [];
    for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
      rawChannels.push(new Float32Array(decoded.getChannelData(ch)));
    }
  } else {
    const rateMatch = mime.match(/rate=(\d+)/);
    sampleRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
    const sampleCount = Math.floor(len / 2);
    const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
    const pcm = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      pcm[i] = view.getInt16(i * 2, true) / 32768.0;
    }
    rawChannels = [pcm];
  }

  const numSamples = rawChannels[0]?.length || 0;
  const trimTailSamples =
    !isContainerAudio && numSamples > Math.floor(sampleRate * 0.25) ? Math.floor(sampleRate * 0.015) : 0;
  const effectiveLen = Math.max(0, numSamples - trimTailSamples);

  const fadeInSamples = Math.min(Math.floor(sampleRate * 0.01), Math.floor(effectiveLen / 4));
  const fadeOutSamples = Math.min(Math.floor(sampleRate * 0.05), Math.floor(effectiveLen / 3));
  const silencePadSamples = Math.floor(sampleRate * 0.06);

  const totalLen = Math.max(1, effectiveLen + silencePadSamples);
  const smoothedBuffer = audioContext.createBuffer(rawChannels.length, totalLen, sampleRate);

  for (let ch = 0; ch < rawChannels.length; ch++) {
    const src = rawChannels[ch];
    const dst = smoothedBuffer.getChannelData(ch);

    for (let i = 0; i < effectiveLen; i++) {
      dst[i] = src[i];
    }

    for (let i = 0; i < fadeInSamples; i++) {
      const gain = 0.5 * (1 - Math.cos((Math.PI * i) / fadeInSamples));
      dst[i] *= gain;
    }

    const fadeOutStart = effectiveLen - fadeOutSamples;
    for (let i = 0; i < fadeOutSamples; i++) {
      const gain = 0.5 * (1 + Math.cos((Math.PI * i) / fadeOutSamples));
      dst[fadeOutStart + i] *= gain;
    }
  }

  return smoothedBuffer;
}

/**
 * Strictly picks a browser voice that matches `targetLang` (BCP-47 or primary subtag).
 * NEVER falls back to an unrelated language (e.g. never picks zh-TW for ja-JP).
 */
export function pickBrowserVoiceForLang<T extends MinimalVoiceInfo>(
  voices: readonly T[],
  targetLang: string
): T | undefined {
  if (!voices || voices.length === 0) return undefined;

  const normalizedTarget = resolveBcp47Lang(targetLang).toLowerCase().replace('_', '-');
  const prefix = normalizedTarget.split('-')[0];

  const exactMatches = voices.filter(
    (v) => (v.lang || '').toLowerCase().replace('_', '-') === normalizedTarget
  );
  const prefixMatches = voices.filter((v) => {
    const vLang = (v.lang || '').toLowerCase().replace('_', '-');
    return vLang === prefix || vLang.startsWith(`${prefix}-`);
  });

  // For zh-TW vs zh-CN, prefer exact region match before falling back to generic zh
  const pool = exactMatches.length > 0 ? exactMatches : prefixMatches;
  if (pool.length === 0) return undefined;

  return (
    pool.find((v) => /google|natural|online|neural/i.test(v.name || '')) ||
    pool[0]
  );
}

/**
 * Formats a written test question for natural TTS playback in the active UI language,
 * replacing `___` blanks with the localized spoken cue instead of English "blank".
 */
export function formatQuestionForTts(
  question: string,
  uiLang: string
): { text: string; lang: string } {
  const raw = (question || '').trim();
  const uiBcp47 = resolveBcp47Lang(uiLang);
  const uiCode = uiBcp47.toLowerCase();
  const isCjkUi = uiCode.startsWith('zh') || uiCode.startsWith('ja') || uiCode.startsWith('ko');
  const hasCjkOrKanaOrHangul = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(raw);
  // For CJK UI languages, a purely ASCII question is an English fill-in-the-blank sentence;
  // for Latin-script UI languages (es/fr/de), keep the UI language so unaccented sentences are not misclassified as English.
  const effectiveLang = isCjkUi && !hasCjkOrKanaOrHangul ? 'en-US' : uiBcp47;
  const code = effectiveLang.toLowerCase();

  let blankWord = ' blank ';
  if (code.startsWith('ja')) blankWord = ' 空欄 ';
  else if (code.startsWith('ko')) blankWord = ' 빈칸 ';
  else if (code.startsWith('zh')) blankWord = ' 空格 ';
  else if (code.startsWith('es')) blankWord = ' espacio en blanco ';
  else if (code.startsWith('fr')) blankWord = ' blanc ';
  else if (code.startsWith('de')) blankWord = ' Lücke ';

  const cleaned = raw.replace(/_{2,}/g, blankWord).replace(/\s+/g, ' ').trim();
  return { text: cleaned, lang: effectiveLang };
}

export interface PlayTtsOptions {
  text: string;
  lang: string;
  audioEngine: AudioEngineMode;
  teacherStyle: TeacherStyle;
  teacherVoice?: TeacherVoice;
  volume: number;
  isScript?: boolean;
  browserSegments?: SpeechSegment[];
  onLoadingChange?: (loading: boolean) => void;
  onPlayingChange?: (playing: boolean) => void;
  onFallbackToBrowser?: (usedFallback: boolean) => void;
  onNoBrowserVoice?: (missingLang: string) => void;
}

export interface PlayCloudTtsOptions {
  text?: string;
  segments?: SpeechSegment[];
  lang: string;
  teacherStyle: TeacherStyle;
  volume: number;
  staticUrl?: string | null;
  playbackRate?: number;
  onLoadingChange?: (loading: boolean) => void;
  onPlayingChange?: (playing: boolean) => void;
  onAudioBlocked?: () => void;
}

const staticUrlAudioCache = new Map<string, ArrayBuffer>();

export class UnifiedTtsPlayer {
  private audioContext: AudioContext | null = null;
  private ownsAudioContext = true;
  private gainNode: GainNode | null = null;
  private audioSource: AudioBufferSourceNode | null = null;
  private sourceEnvelope: GainNode | null = null;
  private speechWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private playbackEndTimer: ReturnType<typeof setTimeout> | null = null;
  private playId = 0;
  private currentVolume = 100;
  private voicesListener: (() => void) | null = null;

  constructor(sharedContext?: { audioContext: AudioContext; gainNode?: GainNode | null }) {
    if (sharedContext?.audioContext) {
      this.audioContext = sharedContext.audioContext;
      this.gainNode = sharedContext.gainNode || null;
      this.ownsAudioContext = false;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.getVoices();
      this.voicesListener = () => {
        window.speechSynthesis.getVoices();
      };
      window.speechSynthesis.addEventListener?.('voiceschanged', this.voicesListener);
    }
  }

  /**
   * Attaches a shared AudioContext (e.g. from SpeakingScreen) so we never spawn
   * competing AudioContexts on iPadOS WebKit.
   */
  attachSharedContext(audioContext: AudioContext, gainNode?: GainNode | null) {
    if (this.ownsAudioContext && this.audioContext && this.audioContext !== audioContext && this.audioContext.state !== 'closed') {
      this.audioContext.close().catch(() => {});
    }
    this.audioContext = audioContext;
    this.gainNode = gainNode || null;
    this.ownsAudioContext = false;
    this.setVolume(this.currentVolume);
  }

  /**
   * Synchronously creates/resumes the AudioContext inside a user tap/click handler
   * (handles both `suspended` and iPadOS `interrupted` states).
   */
  unlockInUserGesture(): AudioContext | null {
    return this.ensureAudioContextUnlocked();
  }

  getAudioContext(): AudioContext | null {
    return this.audioContext;
  }

  setVolume(volume: number) {
    this.currentVolume = Math.max(0, Math.min(100, volume));
    if (this.gainNode) {
      this.gainNode.gain.value = this.currentVolume / 100;
    }
  }

  private clearTimers() {
    if (this.speechWatchdogTimer) {
      clearTimeout(this.speechWatchdogTimer);
      this.speechWatchdogTimer = null;
    }
    if (this.playbackEndTimer) {
      clearTimeout(this.playbackEndTimer);
      this.playbackEndTimer = null;
    }
  }

  /**
   * Synchronously creates and kicks off AudioContext.resume() during the active
   * tap/click handler BEFORE any async network awaits so iPadOS/iOS WebKit
   * unlocks WebAudio inside the user gesture window.
   */
  private ensureAudioContextUnlocked(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    try {
      if (!this.audioContext || (this.audioContext.state as string) === 'closed') {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (!AudioCtx) return null;
        this.audioContext = new AudioCtx();
        this.ownsAudioContext = true;
        const mainGainNode = this.audioContext.createGain();
        mainGainNode.gain.value = this.currentVolume / 100;
        mainGainNode.connect(this.audioContext.destination);
        this.gainNode = mainGainNode;
      }
      if ((this.audioContext.state as string) !== 'running') {
        this.audioContext.resume().catch(() => {});
      }
      return this.audioContext;
    } catch {
      return null;
    }
  }

  stop() {
    this.playId += 1;
    this.clearTimers();
    const source = this.audioSource;
    const envelope = this.sourceEnvelope;
    const ctx = this.audioContext;
    this.audioSource = null;
    this.sourceEnvelope = null;

    if (source) {
      source.onended = null;
      try {
        if (envelope && ctx && (ctx.state as string) === 'running') {
          const now = ctx.currentTime;
          envelope.gain.cancelScheduledValues(now);
          envelope.gain.setValueAtTime(envelope.gain.value, now);
          envelope.gain.linearRampToValueAtTime(0, now + 0.015);
          source.stop(now + 0.02);
        } else {
          source.stop();
        }
      } catch {
        // ignore
      }
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  dispose() {
    this.stop();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window && this.voicesListener) {
      window.speechSynthesis.removeEventListener?.('voiceschanged', this.voicesListener);
      this.voicesListener = null;
    }
    if (this.ownsAudioContext && this.audioContext && (this.audioContext.state as string) !== 'closed') {
      this.audioContext.close().catch(() => {});
    }
    this.audioContext = null;
    this.gainNode = null;
  }

  /**
   * Decodes and plays a standard MP3/WAV ArrayBuffer through the unified WebAudio pipeline.
   * Resolves true once playback finishes cleanly, or false if blocked/cancelled/failed.
   */
  async playAudioArrayBuffer(
    audioData: ArrayBuffer,
    options?: {
      volume?: number;
      playbackRate?: number;
      onPlayingChange?: (playing: boolean) => void;
      onAudioBlocked?: () => void;
    },
    existingPlayId?: number
  ): Promise<boolean> {
    const currentPlayId = existingPlayId ?? (() => {
      this.stop();
      if (options?.volume !== undefined) this.setVolume(options.volume);
      this.ensureAudioContextUnlocked();
      return this.playId;
    })();

    const audioContext = this.ensureAudioContextUnlocked();
    if (!audioContext) return false;

    const resumed = await resumeAudioContextSafely(audioContext, 1500);
    if (this.playId !== currentPlayId) return false;
    if (!resumed) {
      debugLog('TTS', 'AudioContext blocked/interrupted before MP3 playback', {
        ctxState: audioContext.state,
      }, 'warn');
      options?.onAudioBlocked?.();
      return false;
    }

    try {
      const audioBuffer = await audioContext.decodeAudioData(audioData.slice(0));
      if (this.playId !== currentPlayId) return false;

      return await new Promise<boolean>((resolve) => {
        const source = audioContext.createBufferSource();
        source.buffer = audioBuffer;
        const rate = options?.playbackRate && options.playbackRate > 0.4 && options.playbackRate <= 1.5
          ? options.playbackRate
          : 1.0;
        source.playbackRate.value = rate;

        const envelopeGain = audioContext.createGain();
        const now = audioContext.currentTime;
        envelopeGain.gain.setValueAtTime(0.0001, now);
        envelopeGain.gain.linearRampToValueAtTime(1.0, now + 0.008);

        source.connect(envelopeGain);
        if (this.gainNode) {
          envelopeGain.connect(this.gainNode);
        } else {
          envelopeGain.connect(audioContext.destination);
        }

        let settled = false;
        const finishPlayback = () => {
          if (settled) return;
          settled = true;
          this.clearTimers();
          try {
            source.disconnect();
            envelopeGain.disconnect();
          } catch {
            // ignore
          }
          if (this.playId === currentPlayId) {
            this.audioSource = null;
            this.sourceEnvelope = null;
            options?.onPlayingChange?.(false);
          }
          resolve(this.playId === currentPlayId);
        };

        source.onended = finishPlayback;
        this.audioSource = source;
        this.sourceEnvelope = envelopeGain;
        options?.onPlayingChange?.(true);
        source.start(now);

        const effectiveDurationMs = Math.ceil((audioBuffer.duration / rate) * 1000);
        this.clearTimers();
        this.playbackEndTimer = setTimeout(() => {
          if (this.playId === currentPlayId && this.audioSource === source) {
            debugLog('TTS', 'MP3 playback safety timer triggered (onended missed)', {
              durationMs: effectiveDurationMs,
            }, 'warn');
            finishPlayback();
          }
        }, effectiveDurationMs + 1500);
      });
    } catch (err) {
      debugLog('TTS', 'decodeAudioData / MP3 playback failed', {
        error: err instanceof Error ? err.message : String(err),
      }, 'warn');
      return false;
    }
  }

  /**
   * Fetches (with memory cache) and plays a static MP3 asset under `public/audio/`.
   */
  async playAudioUrl(
    url: string,
    options?: {
      volume?: number;
      playbackRate?: number;
      onPlayingChange?: (playing: boolean) => void;
      onAudioBlocked?: () => void;
    },
    existingPlayId?: number
  ): Promise<boolean> {
    const currentPlayId = existingPlayId ?? (() => {
      this.stop();
      if (options?.volume !== undefined) this.setVolume(options.volume);
      this.ensureAudioContextUnlocked();
      return this.playId;
    })();

    try {
      let buf = staticUrlAudioCache.get(url);
      if (!buf) {
        const res = await fetch(url);
        if (!res.ok) return false;
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('text/html')) return false; // Vite SPA fallback guard
        buf = await res.arrayBuffer();
        if (buf.byteLength < 256) return false;
        staticUrlAudioCache.set(url, buf);
      }
      if (this.playId !== currentPlayId) return false;
      return await this.playAudioArrayBuffer(buf, options, currentPlayId);
    } catch {
      return false;
    }
  }

  /**
   * Cloud-proxy speaking playback:
   * 1) Synchronously unlocks WebAudio during active gesture (or resumes safely).
   * 2) Plays pre-synthesized static MP3 from `public/audio/` if `staticUrl` matches.
   * 3) Otherwise fetches MP3 from `/api/tts` (with client + gateway LRU cache) and plays via WebAudio.
   * Does NOT use `speechSynthesis` as the primary speaking path.
   */
  async playCloudTts(options: PlayCloudTtsOptions): Promise<boolean> {
    this.stop();
    this.setVolume(options.volume);
    this.ensureAudioContextUnlocked();
    const currentPlayId = this.playId;

    options.onLoadingChange?.(true);
    try {
      if (options.staticUrl) {
        const staticOk = await this.playAudioUrl(
          options.staticUrl,
          {
            volume: options.volume,
            playbackRate: options.playbackRate,
            onPlayingChange: (playing) => {
              if (playing) options.onLoadingChange?.(false);
              options.onPlayingChange?.(playing);
            },
            onAudioBlocked: options.onAudioBlocked,
          },
          currentPlayId
        );
        if (staticOk || this.playId !== currentPlayId) {
          return staticOk;
        }
      }

      const mp3Buf = await synthesizeCloudTts({
        text: options.text,
        segments: options.segments,
        lang: options.lang,
        teacherStyle: options.teacherStyle,
      });
      if (this.playId !== currentPlayId) return false;

      options.onLoadingChange?.(false);
      return await this.playAudioArrayBuffer(
        mp3Buf,
        {
          volume: options.volume,
          playbackRate: options.playbackRate,
          onPlayingChange: options.onPlayingChange,
          onAudioBlocked: options.onAudioBlocked,
        },
        currentPlayId
      );
    } catch (err) {
      debugLog('TTS', 'playCloudTts failed', {
        error: err instanceof Error ? err.message : String(err),
      }, 'warn');
      return false;
    } finally {
      if (this.playId === currentPlayId) {
        options.onLoadingChange?.(false);
      }
    }
  }

  private getBrowserVoices(): SpeechSynthesisVoice[] {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
    return window.speechSynthesis.getVoices();
  }

  private hasBrowserVoiceForSegments(segments: SpeechSegment[]): { ok: boolean; missingLang?: string } {
    const voices = this.getBrowserVoices();
    if (voices.length === 0) return { ok: false, missingLang: segments[0]?.lang };
    for (const seg of segments) {
      if (!pickBrowserVoiceForLang(voices, seg.lang)) {
        return { ok: false, missingLang: resolveBcp47Lang(seg.lang) };
      }
    }
    return { ok: true };
  }

  private speakSegmentsWithBrowser(
    segments: SpeechSegment[],
    currentPlayId: number,
    options: PlayTtsOptions
  ): boolean {
    if (this.playId !== currentPlayId) return false;
    if (typeof window === 'undefined' || !('speechSynthesis' in window) || segments.length === 0) {
      options.onLoadingChange?.(false);
      options.onPlayingChange?.(false);
      return false;
    }

    const voices = this.getBrowserVoices();
    // Strictly refuse to feed non-matching language into default OS voice (prevents zh-TW voice from butchering ja-JP kanji)
    const availability = this.hasBrowserVoiceForSegments(segments);
    if (!availability.ok) {
      options.onLoadingChange?.(false);
      options.onPlayingChange?.(false);
      options.onNoBrowserVoice?.(availability.missingLang || resolveBcp47Lang(options.lang));
      return false;
    }

    window.speechSynthesis.cancel();
    const voiceConfig = getVoiceConfig(options.teacherStyle);

    const speakNext = (index: number) => {
      if (this.playId !== currentPlayId) return;
      if (index >= segments.length) {
        options.onPlayingChange?.(false);
        options.onLoadingChange?.(false);
        return;
      }

      const seg = segments[index];
      const targetLang = resolveBcp47Lang(seg.lang);
      const utterance = new SpeechSynthesisUtterance(seg.text);
      utterance.lang = targetLang;
      utterance.pitch = voiceConfig.pitch;
      utterance.rate = voiceConfig.rate;
      utterance.volume = this.currentVolume / 100;

      const preferred = pickBrowserVoiceForLang(voices, targetLang);
      if (preferred) {
        utterance.voice = preferred;
      }

      let started = false;
      this.clearTimers();
      // iPadOS WebKit may silently drop speechSynthesis.speak() when invoked asynchronously
      // without firing onstart/onend/onerror — guard with a 2.5s start watchdog.
      this.speechWatchdogTimer = setTimeout(() => {
        if (this.playId === currentPlayId && !started) {
          debugLog('TTS', 'Browser speechSynthesis did not start within 2.5s; unlocking', {
            lang: targetLang,
            len: seg.text.length,
          }, 'warn');
          window.speechSynthesis.cancel();
          options.onPlayingChange?.(false);
          options.onLoadingChange?.(false);
        }
      }, 2500);

      utterance.onstart = () => {
        started = true;
        this.clearTimers();
        if (this.playId === currentPlayId) {
          options.onLoadingChange?.(false);
          options.onPlayingChange?.(true);
        }
      };
      utterance.onend = () => {
        this.clearTimers();
        if (this.playId === currentPlayId) {
          speakNext(index + 1);
        }
      };
      utterance.onerror = () => {
        this.clearTimers();
        if (this.playId === currentPlayId) {
          options.onPlayingChange?.(false);
          options.onLoadingChange?.(false);
        }
      };

      window.speechSynthesis.speak(utterance);
    };

    options.onPlayingChange?.(true);
    options.onLoadingChange?.(false);
    speakNext(0);
    return true;
  }

  private async playWithGeminiAi(currentPlayId: number, options: PlayTtsOptions): Promise<boolean> {
    options.onLoadingChange?.(true);
    const t0 = Date.now();
    debugLog('TTS', 'playWithGeminiAi start', {
      isScript: Boolean(options.isScript),
      lang: options.lang,
      textLen: options.text.length,
      ctxState: this.audioContext?.state || 'none',
    });
    try {
      const generatedAudio = await generateAudio(
        options.text,
        options.teacherStyle,
        options.teacherVoice,
        {
          lang: resolveBcp47Lang(options.lang),
          isScript: options.isScript,
        }
      );
      if (this.playId !== currentPlayId) return false;
      if (!generatedAudio?.data) {
        debugLog('TTS', 'generateAudio returned empty', { elapsedMs: Date.now() - t0 }, 'warn');
        return false;
      }

      const audioContext = this.ensureAudioContextUnlocked();
      if (!audioContext) return false;
      const resumed = await resumeAudioContextSafely(audioContext, 1500);
      debugLog('TTS', 'AudioContext ready for playback', {
        resumed,
        ctxState: audioContext.state,
        elapsedMs: Date.now() - t0,
      });
      if (!resumed || this.playId !== currentPlayId) {
        debugLog('TTS', 'AudioContext remained suspended; falling back', { ctxState: audioContext.state }, 'warn');
        return false;
      }

      const audioBuffer = await decodeAndSmoothAudio(audioContext, generatedAudio);
      if (this.playId !== currentPlayId) return false;

      const source = audioContext.createBufferSource();
      source.buffer = audioBuffer;

      const envelopeGain = audioContext.createGain();
      const now = audioContext.currentTime;
      envelopeGain.gain.setValueAtTime(0.0001, now);
      envelopeGain.gain.linearRampToValueAtTime(1.0, now + 0.008);

      source.connect(envelopeGain);
      if (this.gainNode) {
        envelopeGain.connect(this.gainNode);
      } else {
        envelopeGain.connect(audioContext.destination);
      }

      const finishPlayback = () => {
        this.clearTimers();
        try {
          source.disconnect();
          envelopeGain.disconnect();
        } catch {
          // ignore
        }
        if (this.playId === currentPlayId) {
          this.audioSource = null;
          this.sourceEnvelope = null;
          options.onPlayingChange?.(false);
        }
      };

      source.onended = finishPlayback;

      this.audioSource = source;
      this.sourceEnvelope = envelopeGain;
      options.onFallbackToBrowser?.(false);
      options.onLoadingChange?.(false);
      options.onPlayingChange?.(true);
      source.start(now);

      // Safety fallback in case iPadOS WebKit drops source.onended
      this.clearTimers();
      this.playbackEndTimer = setTimeout(() => {
        if (this.playId === currentPlayId && this.audioSource === source) {
          debugLog('TTS', 'Playback safety timer triggered (onended missed)', {
            durationSec: Number(audioBuffer.duration.toFixed(2)),
          }, 'warn');
          finishPlayback();
        }
      }, Math.ceil(audioBuffer.duration * 1000) + 1500);

      return true;
    } catch (error) {
      console.warn('Gemini AI TTS playback failed:', error);
      return false;
    } finally {
      if (this.playId === currentPlayId) {
        options.onLoadingChange?.(false);
      }
    }
  }

  async play(options: PlayTtsOptions): Promise<void> {
    this.stop();
    this.setVolume(options.volume);
    // Synchronously unlock WebAudio inside the click/tap gesture before any async fetch
    this.ensureAudioContextUnlocked();
    const currentPlayId = this.playId;
    const segments: SpeechSegment[] =
      options.browserSegments && options.browserSegments.length > 0
        ? options.browserSegments
        : [{ text: options.text, lang: resolveBcp47Lang(options.lang) }];

    if (options.audioEngine === 'browser') {
      // If device has native voice for all segments, use instant zero-quota browser TTS
      if (this.hasBrowserVoiceForSegments(segments).ok) {
        this.speakSegmentsWithBrowser(segments, currentPlayId, options);
        return;
      }
      // Otherwise (e.g. zh-TW Windows missing ja-JP/ko-KR voice), auto-upgrade to Gemini AI TTS instead of mispronouncing!
      if (!isTtsQuotaCooldownActive()) {
        const aiOk = await this.playWithGeminiAi(currentPlayId, options);
        if (aiOk || this.playId !== currentPlayId) return;
      }
      // Neither native OS voice nor AI TTS available -> notify user cleanly
      this.speakSegmentsWithBrowser(segments, currentPlayId, options);
      return;
    }

    // Default: AI Voice first
    const aiOk = await this.playWithGeminiAi(currentPlayId, options);
    if (aiOk || this.playId !== currentPlayId) return;

    // Fallback to browser TTS ONLY if a matching native voice exists for the language
    if (isTtsQuotaCooldownActive()) {
      options.onFallbackToBrowser?.(true);
    }
    this.speakSegmentsWithBrowser(segments, currentPlayId, options);
  }
}
