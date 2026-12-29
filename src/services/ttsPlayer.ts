import { AudioEngineMode, TeacherStyle, TeacherVoice } from '../types';
import {
  generateAudio,
  GeneratedAudio,
  getVoiceConfig,
  isTtsQuotaCooldownActive,
  resolveBcp47Lang,
  SpeechSegment,
} from './gemini';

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

export class UnifiedTtsPlayer {
  private audioContext: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private audioSource: AudioBufferSourceNode | null = null;
  private sourceEnvelope: GainNode | null = null;
  private playId = 0;
  private currentVolume = 100;
  private voicesListener: (() => void) | null = null;

  constructor() {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.getVoices();
      this.voicesListener = () => {
        window.speechSynthesis.getVoices();
      };
      window.speechSynthesis.addEventListener?.('voiceschanged', this.voicesListener);
    }
  }

  setVolume(volume: number) {
    this.currentVolume = Math.max(0, Math.min(100, volume));
    if (this.gainNode) {
      this.gainNode.gain.value = this.currentVolume / 100;
    }
  }

  stop() {
    this.playId += 1;
    const source = this.audioSource;
    const envelope = this.sourceEnvelope;
    const ctx = this.audioContext;
    this.audioSource = null;
    this.sourceEnvelope = null;

    if (source) {
      source.onended = null;
      try {
        if (envelope && ctx && ctx.state === 'running') {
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
    if (this.audioContext && this.audioContext.state !== 'closed') {
      this.audioContext.close().catch(() => {});
    }
    this.audioContext = null;
    this.gainNode = null;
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

      utterance.onstart = () => {
        if (this.playId === currentPlayId) {
          options.onLoadingChange?.(false);
          options.onPlayingChange?.(true);
        }
      };
      utterance.onend = () => {
        if (this.playId === currentPlayId) {
          speakNext(index + 1);
        }
      };
      utterance.onerror = () => {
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
      if (!generatedAudio?.data) return false;

      if (!this.audioContext || this.audioContext.state === 'closed') {
        this.audioContext = new (window.AudioContext || (window as any).webkitAudioContext)();
        const mainGainNode = this.audioContext.createGain();
        mainGainNode.gain.value = this.currentVolume / 100;
        mainGainNode.connect(this.audioContext.destination);
        this.gainNode = mainGainNode;
      }
      const audioContext = this.audioContext;
      if (audioContext.state === 'suspended') {
        await audioContext.resume();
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

      source.onended = () => {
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

      this.audioSource = source;
      this.sourceEnvelope = envelopeGain;
      options.onFallbackToBrowser?.(false);
      options.onLoadingChange?.(false);
      options.onPlayingChange?.(true);
      source.start(now);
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
