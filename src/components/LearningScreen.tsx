import React, { useState, useRef, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Volume2, ChevronRight, ChevronLeft, Loader2, Play, Zap, Sparkles, Square } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Word, TeacherStyle } from '../types';
import {
  generateAudio,
  prefetchAudio,
  isTtsQuotaCooldownActive,
  buildLocalTeacherScript,
  getVoiceConfig,
  GeneratedAudio,
} from '../services/gemini';
import { trackLearningAction } from '../services/analytics';

/**
 * Decodes Gemini TTS audio (WAV/MP3/etc. or raw 16-bit PCM) and applies
 * anti-pop conditioning: cosine fade-in/fade-out, trailing spike suppression,
 * and zero-padded silence tail so browser resamplers never click/pop at EOF.
 */
async function decodeAndSmoothAudio(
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
  // Trim the final 15ms of raw TTS stream if long enough (Gemini TTS often leaves a tiny click at the very last frame)
  const trimTailSamples = !isContainerAudio && numSamples > Math.floor(sampleRate * 0.25)
    ? Math.floor(sampleRate * 0.015)
    : 0;
  const effectiveLen = Math.max(0, numSamples - trimTailSamples);

  const fadeInSamples = Math.min(Math.floor(sampleRate * 0.01), Math.floor(effectiveLen / 4)); // 10ms fade-in
  const fadeOutSamples = Math.min(Math.floor(sampleRate * 0.05), Math.floor(effectiveLen / 3)); // 50ms cosine fade-out
  const silencePadSamples = Math.floor(sampleRate * 0.06); // 60ms zero-padding to flush browser resampler FIR filter

  const totalLen = Math.max(1, effectiveLen + silencePadSamples);
  const smoothedBuffer = audioContext.createBuffer(rawChannels.length, totalLen, sampleRate);

  for (let ch = 0; ch < rawChannels.length; ch++) {
    const src = rawChannels[ch];
    const dst = smoothedBuffer.getChannelData(ch);

    // Copy active audio (remaining silencePadSamples stay exact 0.0)
    for (let i = 0; i < effectiveLen; i++) {
      dst[i] = src[i];
    }

    // Cosine fade-in (smooth zero-slope start)
    for (let i = 0; i < fadeInSamples; i++) {
      const gain = 0.5 * (1 - Math.cos((Math.PI * i) / fadeInSamples));
      dst[i] *= gain;
    }

    // Cosine fade-out (smooth zero-slope landing to exact 0.0)
    const fadeOutStart = effectiveLen - fadeOutSamples;
    for (let i = 0; i < fadeOutSamples; i++) {
      const gain = 0.5 * (1 + Math.cos((Math.PI * i) / fadeOutSamples));
      dst[fadeOutStart + i] *= gain;
    }
  }

  return smoothedBuffer;
}

export type AudioEngineMode = 'ai' | 'browser';

interface Props {
  words: Word[];
  onComplete: () => void;
  onRestart: () => void;
  teacherStyle: TeacherStyle;
  volume: number;
  audioEngine?: AudioEngineMode;
  onAudioEngineChange?: (mode: AudioEngineMode) => void;
}

export function LearningScreen({
  words,
  onComplete,
  onRestart,
  teacherStyle,
  volume,
  audioEngine = 'ai',
  onAudioEngineChange,
}: Props) {
  const { t, i18n } = useTranslation();
  const [currentIndex, setCurrentIndex] = useState(0);
  const [localAudioEngine, setLocalAudioEngine] = useState<AudioEngineMode>(audioEngine);
  const [isPlaying, setIsPlaying] = useState(false);
  const [loadingTarget, setLoadingTarget] = useState<'word' | 'script' | 'example' | null>(null);
  const [ttsFallbackNotice, setTtsFallbackNotice] = useState(false);

  const audioSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const sourceEnvelopeRef = useRef<GainNode | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const playIdRef = useRef<number>(0);

  useEffect(() => {
    setLocalAudioEngine(audioEngine);
  }, [audioEngine]);

  useEffect(() => {
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = volume / 100;
    }
  }, [volume]);

  const word = words[currentIndex];

  // Lightly preload only the current word to stay well within Gemini TTS free-tier RPM limits
  useEffect(() => {
    if (localAudioEngine !== 'ai' || !word || isTtsQuotaCooldownActive()) return;
    prefetchAudio(word.word, teacherStyle);
  }, [currentIndex, word, teacherStyle, localAudioEngine]);

  const stopCurrentAudio = useCallback(() => {
    playIdRef.current += 1;
    const source = audioSourceRef.current;
    const envelope = sourceEnvelopeRef.current;
    const ctx = audioContextRef.current;
    audioSourceRef.current = null;
    sourceEnvelopeRef.current = null;

    if (source) {
      source.onended = null;
      try {
        if (envelope && ctx && ctx.state === 'running') {
          // Smooth 15ms ramp down to prevent pop/click when interrupting playback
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
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setIsPlaying(false);
    setLoadingTarget(null);
  }, []);

  useEffect(() => {
    return () => {
      stopCurrentAudio();
      if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
        audioContextRef.current.close().catch(() => {});
      }
    };
  }, [stopCurrentAudio]);

  const speakWithBrowserTTS = useCallback(
    (text: string, currentPlayId: number, langOverride?: string) => {
      if (playIdRef.current !== currentPlayId) return;
      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);

        const voiceConfig = getVoiceConfig(teacherStyle);
        const targetLang = langOverride || voiceConfig.lang;
        utterance.lang = targetLang;
        utterance.pitch = voiceConfig.pitch;
        utterance.rate = voiceConfig.rate;
        utterance.volume = volume / 100;

        // Pick a matching voice when available for clearer pronunciation
        const voices = window.speechSynthesis.getVoices();
        if (voices.length > 0) {
          const prefix = targetLang.toLowerCase().split('-')[0];
          const preferred =
            voices.find((v) => v.lang.toLowerCase() === targetLang.toLowerCase()) ||
            voices.find((v) => v.lang.toLowerCase().startsWith(prefix));
          if (preferred) {
            utterance.voice = preferred;
          }
        }

        utterance.onstart = () => {
          if (playIdRef.current === currentPlayId) {
            setLoadingTarget(null);
            setIsPlaying(true);
          }
        };
        utterance.onend = () => {
          if (playIdRef.current === currentPlayId) {
            setIsPlaying(false);
            setLoadingTarget(null);
          }
        };
        utterance.onerror = () => {
          if (playIdRef.current === currentPlayId) {
            setIsPlaying(false);
            setLoadingTarget(null);
          }
        };

        setIsPlaying(true);
        setLoadingTarget(null);
        window.speechSynthesis.speak(utterance);
      } else {
        setIsPlaying(false);
        setLoadingTarget(null);
      }
    },
    [teacherStyle, volume]
  );

  const playAudio = async (
    text: string,
    target: 'word' | 'script' | 'example',
    langOverride?: string
  ) => {
    stopCurrentAudio();
    const currentPlayId = playIdRef.current;

    if (localAudioEngine === 'browser') {
      speakWithBrowserTTS(text, currentPlayId, langOverride);
      return;
    }

    setLoadingTarget(target);

    try {
      const generatedAudio = await generateAudio(text, teacherStyle);
      if (playIdRef.current !== currentPlayId) return;

      if (generatedAudio?.data) {
        if (!audioContextRef.current || audioContextRef.current.state === 'closed') {
          audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
          const mainGainNode = audioContextRef.current.createGain();
          mainGainNode.gain.value = volume / 100;
          mainGainNode.connect(audioContextRef.current.destination);
          gainNodeRef.current = mainGainNode;
        }
        const audioContext = audioContextRef.current;
        if (audioContext.state === 'suspended') {
          await audioContext.resume();
        }

        const audioBuffer = await decodeAndSmoothAudio(audioContext, generatedAudio);
        if (playIdRef.current !== currentPlayId) return;

        const source = audioContext.createBufferSource();
        source.buffer = audioBuffer;

        // Per-source gain envelope for click-free start and smooth interruption
        const envelopeGain = audioContext.createGain();
        const now = audioContext.currentTime;
        envelopeGain.gain.setValueAtTime(0.0001, now);
        envelopeGain.gain.linearRampToValueAtTime(1.0, now + 0.008);

        source.connect(envelopeGain);
        if (gainNodeRef.current) {
          envelopeGain.connect(gainNodeRef.current);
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
          if (playIdRef.current === currentPlayId) {
            setIsPlaying(false);
            audioSourceRef.current = null;
            sourceEnvelopeRef.current = null;
          }
        };

        audioSourceRef.current = source;
        sourceEnvelopeRef.current = envelopeGain;
        setTtsFallbackNotice(false);
        setLoadingTarget(null);
        setIsPlaying(true);
        source.start(now);
      } else {
        if (isTtsQuotaCooldownActive()) {
          setTtsFallbackNotice(true);
        }
        speakWithBrowserTTS(text, currentPlayId, langOverride);
      }
    } catch (error) {
      console.warn('Audio generation failed, using fallback:', error);
      if (isTtsQuotaCooldownActive()) {
        setTtsFallbackNotice(true);
      }
      speakWithBrowserTTS(text, currentPlayId, langOverride);
    } finally {
      if (playIdRef.current === currentPlayId) {
        setLoadingTarget(null);
      }
    }
  };

  const handlePronounceWord = () => {
    trackLearningAction({
      action: 'pronounce_word',
      wordIndex: currentIndex,
      totalWords: words.length,
      teacherStyle,
    });
    playAudio(word.word, 'word', getVoiceConfig(teacherStyle).lang);
  };

  const handlePlayExample = () => {
    trackLearningAction({
      action: 'play_example',
      wordIndex: currentIndex,
      totalWords: words.length,
      teacherStyle,
    });
    playAudio(word.exampleSentence, 'example', getVoiceConfig(teacherStyle).lang);
  };

  const playTeacherScript = async () => {
    trackLearningAction({
      action: 'play_teacher_script',
      wordIndex: currentIndex,
      totalWords: words.length,
      teacherStyle,
    });
    // Build the script locally in 0ms instead of making a slow extra LLM round-trip before TTS
    const script = buildLocalTeacherScript(word, i18n.language);
    const scriptLang =
      i18n.language === 'zh-Hant'
        ? 'zh-TW'
        : i18n.language === 'zh-Hans'
          ? 'zh-CN'
          : i18n.language;
    await playAudio(script, 'script', scriptLang);
  };

  const toggleAudioEngine = (nextMode: AudioEngineMode) => {
    stopCurrentAudio();
    setLocalAudioEngine(nextMode);
    if (nextMode === 'browser') {
      setTtsFallbackNotice(false);
    }
    onAudioEngineChange?.(nextMode);
  };

  const handleNext = () => {
    stopCurrentAudio();
    if (currentIndex < words.length - 1) {
      setCurrentIndex((prev) => prev + 1);
    } else {
      trackLearningAction({
        action: 'complete',
        wordIndex: currentIndex,
        totalWords: words.length,
        teacherStyle,
      });
      onComplete();
    }
  };

  const handlePrev = () => {
    stopCurrentAudio();
    if (currentIndex > 0) {
      setCurrentIndex((prev) => prev - 1);
    }
  };

  // Keyboard shortcuts for fast desktop study: ←/→ navigate, Space pronounce, E example, T explain, Esc stop
  const shortcutHandlersRef = useRef({
    handlePrev,
    handleNext,
    handlePronounceWord,
    handlePlayExample,
    playTeacherScript,
    stopCurrentAudio,
  });
  shortcutHandlersRef.current = {
    handlePrev,
    handleNext,
    handlePronounceWord,
    handlePlayExample,
    playTeacherScript,
    stopCurrentAudio,
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        shortcutHandlersRef.current.handlePrev();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        shortcutHandlersRef.current.handleNext();
      } else if (e.code === 'Space') {
        e.preventDefault();
        shortcutHandlersRef.current.handlePronounceWord();
      } else if (e.key.toLowerCase() === 'e') {
        e.preventDefault();
        shortcutHandlersRef.current.handlePlayExample();
      } else if (e.key.toLowerCase() === 't') {
        e.preventDefault();
        shortcutHandlersRef.current.playTeacherScript();
      } else if (e.key === 'Escape') {
        shortcutHandlersRef.current.stopCurrentAudio();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (!word) {
    return (
      <div className="flex flex-col items-center justify-center h-full max-w-xl mx-auto p-6 text-center gap-4">
        <p className="text-lg font-medium text-slate-600">{t('setup.errors.failed')}</p>
        <button
          type="button"
          onClick={onRestart}
          className="px-6 py-3 bg-indigo-600 text-white font-bold rounded-full hover:bg-indigo-700 transition-colors"
        >
          {t('learning.cancel')}
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full max-w-4xl mx-auto p-4 sm:p-6">
      <div className="flex flex-wrap justify-between items-center gap-3 mb-6 sm:mb-8">
        <h2 className="text-xl sm:text-2xl font-bold text-slate-700 whitespace-nowrap">{t('learning.title')}</h2>
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          {/* Quick voice engine switcher: AI Voice (cached/preloaded) vs Instant Browser TTS */}
          <div className="inline-flex bg-slate-100 p-0.5 rounded-full border border-slate-200 text-xs font-bold">
            <button
              type="button"
              onClick={() => toggleAudioEngine('ai')}
              className={`px-2.5 py-1.5 rounded-full flex items-center gap-1 transition-all ${
                localAudioEngine === 'ai'
                  ? 'bg-white text-indigo-600 shadow-sm'
                  : 'text-slate-500 hover:text-slate-700'
              }`}
              title={t('learning.voice_ai_hint')}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{t('learning.voice_ai')}</span>
            </button>
            <button
              type="button"
              onClick={() => toggleAudioEngine('browser')}
              className={`px-2.5 py-1.5 rounded-full flex items-center gap-1 transition-all ${
                localAudioEngine === 'browser'
                  ? 'bg-white text-emerald-600 shadow-sm'
                  : 'text-slate-500 hover:text-slate-700'
              }`}
              title={t('learning.voice_fast_hint')}
            >
              <Zap className="w-3.5 h-3.5" />
              <span>{t('learning.voice_fast')}</span>
            </button>
          </div>

          <button
            onClick={() => {
              trackLearningAction({
                action: 'abandon',
                wordIndex: currentIndex,
                totalWords: words.length,
                teacherStyle,
              });
              onRestart();
            }}
            className="px-3 py-2 sm:px-4 sm:py-2 text-xs sm:text-sm font-bold text-slate-500 hover:text-slate-700 hover:bg-slate-200 bg-slate-100 rounded-full transition-colors whitespace-nowrap"
          >
            {t('learning.cancel')}
          </button>
          <button
            onClick={() => {
              stopCurrentAudio();
              trackLearningAction({
                action: 'skip',
                wordIndex: currentIndex,
                totalWords: words.length,
                teacherStyle,
              });
              onComplete();
            }}
            className="px-3 py-2 sm:px-4 sm:py-2 text-xs sm:text-sm font-bold text-indigo-500 hover:text-indigo-700 hover:bg-indigo-100 bg-indigo-50 rounded-full transition-colors whitespace-nowrap"
          >
            {t('learning.skip')}
          </button>
          <div className="bg-indigo-100 text-indigo-700 px-3 py-2 sm:px-4 sm:py-2 rounded-full font-bold text-sm sm:text-lg whitespace-nowrap">
            {currentIndex + 1} / {words.length}
          </div>
        </div>
      </div>

      {ttsFallbackNotice && localAudioEngine === 'ai' && (
        <div
          role="status"
          className="mb-4 px-4 py-2.5 rounded-2xl bg-amber-50 border border-amber-200 text-amber-800 text-xs sm:text-sm font-medium text-center"
        >
          {t('learning.tts_fallback_notice')}
        </div>
      )}

      <div className="flex-1 flex items-center justify-center relative min-h-0">
        <AnimatePresence mode="wait">
          <motion.div
            key={currentIndex}
            initial={{ opacity: 0, x: 50 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -50 }}
            className="w-full max-w-2xl bg-white rounded-[2rem] sm:rounded-[3rem] shadow-2xl p-6 sm:p-12 flex flex-col items-center text-center max-h-full overflow-y-auto"
          >
            <div className="mb-4 sm:mb-6">
              <span className="inline-block px-3 py-1 sm:px-4 sm:py-1 bg-slate-100 text-slate-500 rounded-full text-sm sm:text-lg font-medium mb-3 sm:mb-4">
                {word.partOfSpeech}
              </span>
              <h1 className="text-5xl sm:text-7xl font-bold text-slate-900 mb-2 sm:mb-4 tracking-tight">{word.word}</h1>
              <p className="text-2xl sm:text-3xl text-indigo-600 font-medium">{word.translation}</p>
            </div>

            <div className="flex items-center gap-4 mb-6 sm:mb-10">
              <button
                onClick={handlePronounceWord}
                disabled={loadingTarget === 'word'}
                className="w-16 h-16 sm:w-20 sm:h-20 bg-indigo-50 text-indigo-600 rounded-full flex items-center justify-center hover:bg-indigo-100 transition-colors disabled:opacity-50 flex-shrink-0"
                title={t('learning.pronounce')}
                aria-label={t('learning.pronounce')}
              >
                {loadingTarget === 'word' ? (
                  <Loader2 className="w-8 h-8 sm:w-10 sm:h-10 animate-spin" />
                ) : (
                  <Volume2 className="w-8 h-8 sm:w-10 sm:h-10" />
                )}
              </button>
              <button
                onClick={playTeacherScript}
                disabled={loadingTarget === 'script'}
                className="w-16 h-16 sm:w-20 sm:h-20 bg-emerald-50 text-emerald-600 rounded-full flex items-center justify-center hover:bg-emerald-100 transition-colors disabled:opacity-50 flex-shrink-0"
                title={t('learning.explanation')}
                aria-label={t('learning.explanation')}
              >
                {loadingTarget === 'script' ? (
                  <Loader2 className="w-8 h-8 sm:w-10 sm:h-10 animate-spin" />
                ) : (
                  <Play className="w-8 h-8 sm:w-10 sm:h-10 ml-1" />
                )}
              </button>
              {isPlaying && (
                <button
                  type="button"
                  onClick={stopCurrentAudio}
                  className="w-12 h-12 sm:w-14 sm:h-14 bg-red-50 text-red-500 rounded-full flex items-center justify-center hover:bg-red-100 transition-colors flex-shrink-0"
                  title={t('learning.stop')}
                  aria-label={t('learning.stop')}
                >
                  <Square className="w-5 h-5 fill-current" />
                </button>
              )}
            </div>

            <div className="w-full bg-slate-50 rounded-2xl sm:rounded-3xl p-5 sm:p-8 text-left border border-slate-100">
              <div className="flex justify-between items-start mb-2 sm:mb-4">
                <h3 className="text-lg sm:text-xl font-bold text-slate-400 uppercase tracking-wider">{t('learning.example')}</h3>
                <button
                  onClick={handlePlayExample}
                  disabled={loadingTarget === 'example'}
                  className="text-indigo-500 hover:text-indigo-700 disabled:opacity-50 flex-shrink-0"
                  aria-label={t('learning.example_audio')}
                >
                  {loadingTarget === 'example' ? (
                    <Loader2 className="w-5 h-5 sm:w-6 sm:h-6 animate-spin" />
                  ) : (
                    <Volume2 className="w-5 h-5 sm:w-6 sm:h-6" />
                  )}
                </button>
              </div>
              <p className="text-xl sm:text-2xl text-slate-800 font-medium mb-2 sm:mb-3 leading-relaxed">{word.exampleSentence}</p>
              <p className="text-lg sm:text-xl text-slate-500">{word.exampleTranslation}</p>
            </div>
          </motion.div>
        </AnimatePresence>
      </div>

      <div className="flex justify-between items-center mt-4 sm:mt-8 gap-4">
        <button
          onClick={handlePrev}
          disabled={currentIndex === 0}
          className="p-4 sm:p-6 bg-white rounded-full shadow-md text-slate-600 hover:bg-slate-50 disabled:opacity-30 transition-all flex-shrink-0"
          aria-label={t('learning.prev')}
        >
          <ChevronLeft className="w-6 h-6 sm:w-8 h-8" />
        </button>
        <button
          onClick={handleNext}
          className="flex-1 sm:flex-none px-6 sm:px-10 py-4 sm:py-5 bg-indigo-600 text-white text-xl sm:text-2xl font-bold rounded-full shadow-lg shadow-indigo-200 hover:bg-indigo-700 transition-all flex items-center justify-center gap-2"
        >
          {currentIndex === words.length - 1 ? t('learning.complete') : t('learning.next')}
          <ChevronRight className="w-6 h-6 sm:w-8 h-8" />
        </button>
      </div>

      {/* Desktop keyboard shortcut hints */}
      <div className="hidden sm:flex flex-wrap items-center justify-center gap-4 mt-4 text-xs text-slate-400">
        <span className="inline-flex items-center gap-1">
          <kbd className="px-1.5 py-0.5 bg-white border border-slate-200 rounded font-mono text-slate-500">←</kbd>
          <kbd className="px-1.5 py-0.5 bg-white border border-slate-200 rounded font-mono text-slate-500">→</kbd>
          <span>{t('learning.shortcuts.nav')}</span>
        </span>
        <span className="inline-flex items-center gap-1">
          <kbd className="px-1.5 py-0.5 bg-white border border-slate-200 rounded font-mono text-slate-500">Space</kbd>
          <span>{t('learning.shortcuts.pronounce')}</span>
        </span>
        <span className="inline-flex items-center gap-1">
          <kbd className="px-1.5 py-0.5 bg-white border border-slate-200 rounded font-mono text-slate-500">E</kbd>
          <span>{t('learning.shortcuts.example')}</span>
        </span>
        <span className="inline-flex items-center gap-1">
          <kbd className="px-1.5 py-0.5 bg-white border border-slate-200 rounded font-mono text-slate-500">T</kbd>
          <span>{t('learning.shortcuts.explain')}</span>
        </span>
        <span className="inline-flex items-center gap-1">
          <kbd className="px-1.5 py-0.5 bg-white border border-slate-200 rounded font-mono text-slate-500">Esc</kbd>
          <span>{t('learning.shortcuts.stop')}</span>
        </span>
      </div>
    </div>
  );
}
