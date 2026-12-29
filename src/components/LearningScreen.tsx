import React, { useState, useRef, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Volume2, ChevronRight, ChevronLeft, Loader2, Play, Zap, Sparkles, Square, X, Mic } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Word, TeacherStyle, TeacherVoice, AudioEngineMode } from '../types';
import {
  buildLocalTeacherScript,
  buildLocalTeacherScriptSegments,
  resolveBcp47Lang,
  SpeechSegment,
  getVoiceConfig,
} from '../services/gemini';
import { UnifiedTtsPlayer } from '../services/ttsPlayer';
import { trackLearningAction } from '../services/analytics';

/** Light visual helper: splits simple English words into readable vowel-anchored chunks for young spellers without ever dropping trailing consonants */
export function formatLetterGuide(word: string): string {
  const clean = word.trim();
  if (!/^[a-zA-Z]+$/.test(clean) || clean.length <= 3) {
    return `${clean.length} letters`;
  }
  const chunks = clean.match(/[^aeiouy]*[aeiouy]+(?:[^aeiouy]+(?=$)|[^aeiouy](?![aeiouy]))?/gi);
  if (chunks && chunks.length > 1 && chunks.join('').length === clean.length) {
    return chunks.join(' · ');
  }
  return clean.split('').join(' · ');
}

export type { AudioEngineMode };

interface Props {
  words: Word[];
  onComplete: () => void;
  onRestart: () => void;
  teacherStyle: TeacherStyle;
  teacherVoice?: TeacherVoice;
  volume: number;
  audioEngine?: AudioEngineMode;
  onAudioEngineChange?: (mode: AudioEngineMode) => void;
}

export function LearningScreen({
  words,
  onComplete,
  onRestart,
  teacherStyle,
  teacherVoice,
  volume,
  audioEngine = 'ai',
  onAudioEngineChange,
}: Props) {
  const { t, i18n } = useTranslation();
  const [currentIndex, setCurrentIndex] = useState(0);
  const [localAudioEngine, setLocalAudioEngine] = useState<AudioEngineMode>(audioEngine);
  const [isPlaying, setIsPlaying] = useState(false);
  const [loadingTarget, setLoadingTarget] = useState<'word' | 'script' | 'example' | null>(null);
  const [ttsNotice, setTtsNotice] = useState<string | null>(null);
  const ttsPlayerRef = useRef<UnifiedTtsPlayer | null>(null);

  useEffect(() => {
    const player = new UnifiedTtsPlayer();
    player.setVolume(volume);
    ttsPlayerRef.current = player;
    return () => {
      player.dispose();
      ttsPlayerRef.current = null;
    };
  }, []);

  useEffect(() => {
    setLocalAudioEngine(audioEngine);
  }, [audioEngine]);

  useEffect(() => {
    ttsPlayerRef.current?.setVolume(volume);
  }, [volume]);

  const word = words[currentIndex];

  const stopCurrentAudio = useCallback(() => {
    ttsPlayerRef.current?.stop();
    setIsPlaying(false);
    setLoadingTarget(null);
  }, []);

  const playAudio = async (
    text: string,
    target: 'word' | 'script' | 'example',
    langOverride?: string,
    browserSegments?: SpeechSegment[]
  ) => {
    const player = ttsPlayerRef.current;
    if (!player) return;

    setTtsNotice(null);
    await player.play({
      text,
      lang: langOverride || getVoiceConfig(teacherStyle).lang,
      audioEngine: localAudioEngine,
      teacherStyle,
      teacherVoice,
      volume,
      isScript: target === 'script',
      browserSegments,
      onLoadingChange: (loading) => setLoadingTarget(loading ? target : null),
      onPlayingChange: setIsPlaying,
      onFallbackToBrowser: (used) => {
        if (used) setTtsNotice(t('learning.tts_fallback_notice'));
      },
      onNoBrowserVoice: () => {
        setTtsNotice(t('learning.tts_no_voice_notice'));
      },
    });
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
    const script = buildLocalTeacherScript(word, i18n.language);
    const scriptLang = resolveBcp47Lang(i18n.language);
    const segments = buildLocalTeacherScriptSegments(
      word,
      i18n.language,
      getVoiceConfig(teacherStyle).lang
    );
    await playAudio(script, 'script', scriptLang, segments);
  };

  const toggleAudioEngine = (nextMode: AudioEngineMode) => {
    stopCurrentAudio();
    setLocalAudioEngine(nextMode);
    setTtsNotice(null);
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
        <p className="text-lg font-medium text-[#464555]">{t('setup.errors.failed')}</p>
        <button
          type="button"
          onClick={onRestart}
          className="btn-tactile-primary px-6 py-3 font-bold rounded-2xl cursor-pointer"
        >
          {t('learning.cancel')}
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full max-w-3xl mx-auto px-4 sm:px-6 py-5 sm:py-7 gap-4 sm:gap-5">
      {/* Clean Sub-Header: Segmented Progress + Voice Mode + Safely Separated Skip & Exit */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="font-code px-3 py-1 rounded-full bg-[#F2EFFF] text-[#3525CD] border border-[#DFD8FF] font-bold text-xs sm:text-sm whitespace-nowrap">
            {currentIndex + 1} / {words.length}
          </span>
          <div className="hidden sm:flex items-center gap-1.5" aria-hidden="true">
            {words.slice(0, 12).map((_, idx) => (
              <div
                key={idx}
                className={`h-2 rounded-full transition-all ${
                  idx === currentIndex
                    ? 'w-7 bg-[#3525CD]'
                    : idx < currentIndex
                      ? 'w-4 bg-[#006E4C]'
                      : 'w-4 bg-[#DFDCF0]'
                }`}
              />
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex bg-[#F0ECF9] p-0.5 rounded-full border border-[#DFDCF0] text-xs font-bold">
            <button
              type="button"
              data-testid="learning-engine-ai"
              onClick={() => toggleAudioEngine('ai')}
              className={`px-2.5 py-1.5 rounded-full flex items-center gap-1 transition-all cursor-pointer ${
                localAudioEngine === 'ai'
                  ? 'bg-white text-[#3525CD] shadow-xs'
                  : 'text-[#464555] hover:text-[#1B1B24]'
              }`}
              title={t('learning.voice_ai_hint')}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{t('learning.voice_ai')}</span>
            </button>
            <button
              type="button"
              data-testid="learning-engine-browser"
              onClick={() => toggleAudioEngine('browser')}
              className={`px-2.5 py-1.5 rounded-full flex items-center gap-1 transition-all cursor-pointer ${
                localAudioEngine === 'browser'
                  ? 'bg-white text-[#006E4C] shadow-xs'
                  : 'text-[#464555] hover:text-[#1B1B24]'
              }`}
              title={t('learning.voice_fast_hint')}
            >
              <Zap className="w-3.5 h-3.5" />
              <span>{t('learning.voice_fast')}</span>
            </button>
          </div>

          <button
            type="button"
            data-testid="learning-skip-btn"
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
            className="px-3 py-1.5 text-xs sm:text-sm font-bold text-[#3525CD] hover:bg-[#F2EFFF] rounded-full transition-colors whitespace-nowrap cursor-pointer"
          >
            {t('learning.skip')}
          </button>

          <button
            type="button"
            data-testid="learning-exit-btn"
            onClick={() => {
              trackLearningAction({
                action: 'abandon',
                wordIndex: currentIndex,
                totalWords: words.length,
                teacherStyle,
              });
              onRestart();
            }}
            className="w-9 h-9 rounded-full bg-white border border-[#DFDCF0] text-[#464555] hover:text-[#BA1A1A] hover:bg-red-50 flex items-center justify-center transition-colors shrink-0 cursor-pointer"
            title={t('learning.cancel')}
            aria-label={t('learning.cancel')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Subtle Teacher Gemini Companion Tip Strip (A+B Hybrid signature touch) */}
      <div className="bg-white border border-[#E3E0F4] rounded-2xl px-4 py-2.5 flex items-center gap-3 shadow-xs">
        <div className="w-8 h-8 rounded-full bg-gradient-to-br from-[#4F46E5] to-[#7C3AED] text-white flex items-center justify-center shrink-0">
          <Mic className="w-4 h-4" />
        </div>
        <p className="text-xs sm:text-sm font-semibold text-[#1B1B24] leading-snug">
          <span className="text-[#3525CD] font-bold">Teacher Gemini：</span>
          {t('learning.teacher_tip', { word: word.word })}
        </p>
      </div>

      {ttsNotice && (
        <div
          role="status"
          className="px-4 py-2.5 rounded-2xl bg-[#FFF4EC] border border-[#FFD7B8] text-[#6E3900] text-xs sm:text-sm font-medium text-center"
        >
          {ttsNotice}
        </div>
      )}

      {/* Main Flashcard Stage */}
      <div className="flex-1 flex items-center justify-center relative min-h-0">
        <AnimatePresence mode="wait">
          <motion.div
            key={currentIndex}
            initial={{ opacity: 0, x: 36 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -36 }}
            transition={{ duration: 0.2 }}
            className="card-edtech w-full rounded-3xl p-6 sm:p-10 flex flex-col items-center text-center"
          >
            {/* Top Metadata Row: POS + Syllable/Letter Breakdown */}
            <div className="w-full flex items-center justify-between gap-2 mb-4">
              <span className="inline-block px-3.5 py-1 bg-[#F2EFFF] text-[#3525CD] rounded-full text-xs sm:text-sm font-bold">
                {word.partOfSpeech}
              </span>
              <span className="font-code text-xs sm:text-sm text-[#464555] font-medium">
                {formatLetterGuide(word.word)}
              </span>
            </div>

            <div className="mb-6 sm:mb-7 space-y-2">
              <h1 className="font-display text-4xl sm:text-6xl font-extrabold text-[#1B1B24] tracking-tight break-words">
                {word.word}
              </h1>
              <p className="text-xl sm:text-2xl text-[#3525CD] font-bold">{word.translation}</p>
            </div>

            {/* Explicitly LABELED Tactile Audio Controls (solves P0 unlabeled icon-only buttons) */}
            <div className="flex flex-wrap items-center justify-center gap-3 mb-6 sm:mb-8 w-full">
              <button
                type="button"
                data-testid="learning-pronounce-btn"
                onClick={handlePronounceWord}
                disabled={loadingTarget === 'word'}
                className="btn-tactile-soft-indigo inline-flex items-center justify-center gap-2 px-5 py-3 rounded-2xl font-bold text-sm sm:text-base disabled:opacity-50 min-w-[132px] cursor-pointer"
              >
                {loadingTarget === 'word' ? (
                  <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                ) : (
                  <Volume2 className="w-5 h-5 shrink-0" />
                )}
                <span>{t('learning.pronounce')}</span>
              </button>

              <button
                type="button"
                data-testid="learning-explain-btn"
                onClick={playTeacherScript}
                disabled={loadingTarget === 'script'}
                className="btn-tactile-soft-amber inline-flex items-center justify-center gap-2 px-5 py-3 rounded-2xl font-bold text-sm sm:text-base disabled:opacity-50 min-w-[132px] cursor-pointer"
              >
                {loadingTarget === 'script' ? (
                  <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                ) : (
                  <Sparkles className="w-5 h-5 text-[#FE932C] shrink-0" />
                )}
                <span>{t('learning.explanation')}</span>
              </button>

              {isPlaying && (
                <button
                  type="button"
                  data-testid="learning-stop-btn"
                  onClick={stopCurrentAudio}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-3 bg-red-50 text-[#BA1A1A] border border-red-200 rounded-2xl font-bold text-sm hover:bg-red-100 transition-colors cursor-pointer"
                  aria-label={t('learning.stop')}
                >
                  <Square className="w-4 h-4 fill-current" />
                  <span>{t('learning.shortcuts.stop')}</span>
                </button>
              )}
            </div>

            {/* Example Sentence Card */}
            <div className="w-full bg-[#F5F2FF] rounded-2xl p-4 sm:p-6 text-left border border-[#E3E0F4]">
              <div className="flex flex-wrap justify-between items-center gap-2 mb-2.5">
                <h3 className="text-xs sm:text-sm font-bold text-[#3525CD] uppercase tracking-wider">
                  {t('learning.example')}
                </h3>
                <button
                  type="button"
                  data-testid="learning-example-btn"
                  onClick={handlePlayExample}
                  disabled={loadingTarget === 'example'}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#D5CEFF] text-[#3525CD] hover:bg-[#F2EFFF] rounded-full text-xs font-bold transition-colors disabled:opacity-50 cursor-pointer"
                  aria-label={t('learning.example_audio')}
                >
                  {loadingTarget === 'example' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Play className="w-3.5 h-3.5 fill-current" />
                  )}
                  <span>{t('learning.listen_example')}</span>
                </button>
              </div>
              <p className="text-base sm:text-xl text-[#1B1B24] font-semibold mb-1.5 leading-relaxed">
                {word.exampleSentence}
              </p>
              <p className="text-sm sm:text-base text-[#464555]">{word.exampleTranslation}</p>
            </div>
          </motion.div>
        </AnimatePresence>
      </div>

      {/* Balanced Bottom Thumb Navigation */}
      <div className="flex items-center justify-between gap-3 pt-1">
        <button
          type="button"
          data-testid="learning-prev-btn"
          onClick={handlePrev}
          disabled={currentIndex === 0}
          className="btn-tactile-outline flex-1 sm:flex-none px-5 sm:px-7 py-3.5 rounded-2xl font-bold text-sm sm:text-base disabled:opacity-35 disabled:cursor-not-allowed flex items-center justify-center gap-1.5 cursor-pointer"
          aria-label={t('learning.prev')}
        >
          <ChevronLeft className="w-5 h-5" />
          <span>{t('learning.prev')}</span>
        </button>

        <button
          type="button"
          data-testid="learning-next-btn"
          onClick={handleNext}
          className="btn-tactile-primary flex-1 sm:flex-none px-6 sm:px-10 py-3.5 rounded-2xl text-base sm:text-lg font-bold flex items-center justify-center gap-2 cursor-pointer"
        >
          <span>{currentIndex === words.length - 1 ? t('learning.complete') : t('learning.next')}</span>
          <ChevronRight className="w-5 h-5" />
        </button>
      </div>

      {/* Readable WCAG AA+ Desktop Keyboard Shortcut Hints */}
      <div className="hidden sm:flex flex-wrap items-center justify-center gap-4 text-xs text-[#464555] font-medium">
        <span className="inline-flex items-center gap-1">
          <kbd className="font-code px-1.5 py-0.5 bg-white border border-[#C7C4D8] rounded text-[#1B1B24]">←</kbd>
          <kbd className="font-code px-1.5 py-0.5 bg-white border border-[#C7C4D8] rounded text-[#1B1B24]">→</kbd>
          <span>{t('learning.shortcuts.nav')}</span>
        </span>
        <span className="inline-flex items-center gap-1">
          <kbd className="font-code px-1.5 py-0.5 bg-white border border-[#C7C4D8] rounded text-[#1B1B24]">Space</kbd>
          <span>{t('learning.shortcuts.pronounce')}</span>
        </span>
        <span className="inline-flex items-center gap-1">
          <kbd className="font-code px-1.5 py-0.5 bg-white border border-[#C7C4D8] rounded text-[#1B1B24]">E</kbd>
          <span>{t('learning.shortcuts.example')}</span>
        </span>
        <span className="inline-flex items-center gap-1">
          <kbd className="font-code px-1.5 py-0.5 bg-white border border-[#C7C4D8] rounded text-[#1B1B24]">T</kbd>
          <span>{t('learning.shortcuts.explain')}</span>
        </span>
        <span className="inline-flex items-center gap-1">
          <kbd className="font-code px-1.5 py-0.5 bg-white border border-[#C7C4D8] rounded text-[#1B1B24]">Esc</kbd>
          <span>{t('learning.shortcuts.stop')}</span>
        </span>
      </div>
    </div>
  );
}
