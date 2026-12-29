import React, { useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Loader2,
  ChevronRight,
  CheckCircle2,
  XCircle,
  AlertCircle,
  RotateCcw,
  Volume2,
  Square,
  Lightbulb,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Word, TestQuestion, TestResult, TeacherStyle, TeacherVoice, AudioEngineMode } from '../types';
import { generateWrittenTest, classifyGeminiError, ClassifiedGeminiError } from '../services/gemini';
import { UnifiedTtsPlayer, formatQuestionForTts } from '../services/ttsPlayer';
import { trackWrittenQuestion, trackEvent } from '../services/analytics';
import { ApiErrorBanner } from './ApiErrorBanner';

interface Props {
  words: Word[];
  onComplete: (results: Partial<TestResult>[]) => void;
  onRestart: () => void;
  onOpenSettings?: () => void;
  teacherStyle?: TeacherStyle;
  teacherVoice?: TeacherVoice;
  volume?: number;
  audioEngine?: AudioEngineMode;
}

export function WrittenScreen({
  words,
  onComplete,
  onRestart,
  onOpenSettings,
  teacherStyle = 'enthusiastic',
  teacherVoice,
  volume = 100,
  audioEngine = 'ai',
}: Props) {
  const { t, i18n } = useTranslation();
  const [questions, setQuestions] = useState<TestQuestion[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<ClassifiedGeminiError | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  const [selectedAnswer, setSelectedAnswer] = useState<number | null>(null);
  const [textAnswer, setTextAnswer] = useState<string>('');
  const [isTextAnswerSubmitted, setIsTextAnswerSubmitted] = useState(false);
  const [isTextAnswerCorrect, setIsTextAnswerCorrect] = useState(false);

  const [results, setResults] = useState<Partial<TestResult>[]>([]);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const [ttsNotice, setTtsNotice] = useState<string | null>(null);
  const ttsPlayerRef = React.useRef<UnifiedTtsPlayer | null>(null);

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
    ttsPlayerRef.current?.setVolume(volume);
  }, [volume]);

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    setLoadError(null);
    setCurrentIndex(0);
    setSelectedAnswer(null);
    setTextAnswer('');
    setIsTextAnswerSubmitted(false);
    setIsTextAnswerCorrect(false);
    setResults([]);

    const loadQuestions = async () => {
      try {
        const generated = await generateWrittenTest(words, i18n.language);
        if (active) {
          setQuestions(generated);
          if (generated.length === 0) {
            setLoadError(classifyGeminiError(new Error('EMPTY_WRITTEN_TEST')));
          }
        }
      } catch (error) {
        console.error(error);
        if (active) {
          setQuestions([]);
          setLoadError(classifyGeminiError(error));
        }
      } finally {
        if (active) {
          setIsLoading(false);
        }
      }
    };
    loadQuestions();
    return () => {
      active = false;
    };
  }, [words, i18n.language, retryCount]);

  const handleSelect = useCallback(
    (index: number) => {
      if (selectedAnswer !== null) return;
      const question = questions[currentIndex];
      if (!question || question.type !== 'multiple_choice') return;

      setSelectedAnswer(index);
      const isCorrect = index === question.correctAnswerIndex;
      trackWrittenQuestion({
        questionType: 'multiple_choice',
        isCorrect,
        questionIndex: currentIndex,
        totalQuestions: questions.length,
      });

      setResults((prev) => {
        const newResults = [...prev];
        newResults[currentIndex] = {
          word: question.word,
          writtenCorrect: isCorrect,
        };
        return newResults;
      });
    },
    [selectedAnswer, questions, currentIndex]
  );

  const handleSubmitTextAnswer = () => {
    if (isTextAnswerSubmitted || !textAnswer.trim()) return;

    const question = questions[currentIndex];
    if (question.type === 'fill_in_the_blank') {
      const isCorrect = textAnswer.trim().toLowerCase() === question.answer.trim().toLowerCase();
      setIsTextAnswerCorrect(isCorrect);
      setIsTextAnswerSubmitted(true);
      trackWrittenQuestion({
        questionType: 'fill_in_the_blank',
        isCorrect,
        questionIndex: currentIndex,
        totalQuestions: questions.length,
      });

      setResults((prev) => {
        const newResults = [...prev];
        newResults[currentIndex] = {
          word: question.word,
          writtenCorrect: isCorrect,
        };
        return newResults;
      });
    }
  };

  const handleNext = useCallback(() => {
    ttsPlayerRef.current?.stop();
    setIsPlayingAudio(false);
    setIsLoadingAudio(false);
    setTtsNotice(null);
    if (currentIndex < questions.length - 1) {
      setCurrentIndex((prev) => prev + 1);
      setSelectedAnswer(null);
      setTextAnswer('');
      setIsTextAnswerSubmitted(false);
      setIsTextAnswerCorrect(false);
    } else {
      onComplete(results);
    }
  }, [currentIndex, questions.length, onComplete, results]);

  const speakQuestion = async (text: string) => {
    const player = ttsPlayerRef.current;
    if (!player) return;
    if (isPlayingAudio) {
      player.stop();
      setIsPlayingAudio(false);
      setIsLoadingAudio(false);
      return;
    }
    setTtsNotice(null);
    const formatted = formatQuestionForTts(text, i18n.language);
    await player.play({
      text: formatted.text,
      lang: formatted.lang,
      audioEngine,
      teacherStyle,
      teacherVoice,
      volume,
      onLoadingChange: setIsLoadingAudio,
      onPlayingChange: setIsPlayingAudio,
      onFallbackToBrowser: (used) => {
        if (used) setTtsNotice(t('learning.tts_fallback_notice'));
      },
      onNoBrowserVoice: () => {
        setTtsNotice(t('learning.tts_no_voice_notice'));
      },
    });
  };

  // Keyboard shortcuts: 1-4 for MC, Enter for Next when answered
  useEffect(() => {
    const question = questions[currentIndex];
    if (!question) return;
    const isAnswered = question.type === 'multiple_choice' ? selectedAnswer !== null : isTextAnswerSubmitted;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const isInput = target?.tagName?.toLowerCase() === 'input';

      if (question.type === 'multiple_choice' && !isAnswered && !isInput) {
        const idx = parseInt(e.key, 10) - 1;
        if (idx >= 0 && idx < question.options.length) {
          e.preventDefault();
          handleSelect(idx);
        }
      } else if (e.key === 'Enter' && isAnswered) {
        e.preventDefault();
        handleNext();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [questions, currentIndex, selectedAnswer, isTextAnswerSubmitted, handleSelect, handleNext]);

  if (isLoading) {
    return (
      <div className="flex flex-col items-center justify-center h-full min-h-[60vh] gap-4 p-6">
        <Loader2 className="w-12 h-12 text-[#3525CD] animate-spin" />
        <p className="text-lg sm:text-xl font-bold text-[#1B1B24]">{t('written.loading')}</p>
      </div>
    );
  }

  if (questions.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full min-h-[60vh] max-w-lg mx-auto p-6 text-center">
        <div className="card-edtech rounded-3xl p-6 sm:p-8 w-full space-y-5">
          <div className="w-14 h-14 bg-[#FFF4EC] border border-[#FFD7B8] rounded-full flex items-center justify-center mx-auto">
            <AlertCircle className="w-7 h-7 text-[#D97706]" />
          </div>
          <p className="text-lg font-bold text-[#1B1B24]">{t('written.load_failed')}</p>
          {loadError && (
            <ApiErrorBanner error={loadError} onOpenSettings={onOpenSettings} compact />
          )}
          <div className="flex flex-col gap-3">
            <button
              type="button"
              data-testid="written-retry-btn"
              onClick={() => setRetryCount((c) => c + 1)}
              className="btn-tactile-primary w-full py-3 rounded-2xl font-bold flex items-center justify-center gap-2 cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              <span>{t('written.retry')}</span>
            </button>
            <button
              type="button"
              data-testid="written-cancel-btn"
              onClick={onRestart}
              className="btn-tactile-outline w-full py-3 rounded-2xl font-bold cursor-pointer"
            >
              {t('written.cancel')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const question = questions[currentIndex];
  const isAnswered = question.type === 'multiple_choice' ? selectedAnswer !== null : isTextAnswerSubmitted;

  return (
    <div className="flex flex-col h-full max-w-3xl mx-auto px-4 sm:px-6 py-5 sm:py-8 gap-5">
      {/* Sub-header with Segmented Progress, Type Badge, and Safe Exit */}
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div className="flex items-center gap-2.5 flex-wrap">
          <span className="font-code px-3 py-1 rounded-full bg-[#F2EFFF] text-[#3525CD] border border-[#DFD8FF] font-bold text-xs sm:text-sm">
            {currentIndex + 1} / {questions.length}
          </span>
          <span className="px-3 py-1 rounded-full bg-[#FFEDE3] text-[#6E3900] text-xs font-bold border border-[#FFD7B8]">
            {question.type === 'multiple_choice' ? t('written.type_mc') : t('written.type_fill')}
          </span>
          <div className="hidden sm:flex items-center gap-1.5" aria-hidden="true">
            {questions.slice(0, 12).map((_, idx) => {
              const res = results[idx];
              return (
                <div
                  key={idx}
                  className={`h-2 rounded-full transition-all ${
                    idx === currentIndex
                      ? 'w-7 bg-[#3525CD]'
                      : res?.writtenCorrect
                        ? 'w-4 bg-[#006E4C]'
                        : res && !res.writtenCorrect
                          ? 'w-4 bg-[#FE932C]'
                          : 'w-4 bg-[#DFDCF0]'
                  }`}
                />
              );
            })}
          </div>
        </div>

        <button
          type="button"
          data-testid="written-exit-btn"
          onClick={() => {
            trackEvent('written_abandoned', {
              question_number: currentIndex + 1,
              total_questions: questions.length,
            });
            onRestart();
          }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-bold text-[#464555] hover:text-[#BA1A1A] hover:bg-red-50 bg-white border border-[#DFDCF0] rounded-full transition-colors cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
          <span>{t('written.cancel')}</span>
        </button>
      </div>

      {/* Question Card */}
      <div className="flex-1 flex flex-col gap-5">
        <div className="card-edtech rounded-3xl p-6 sm:p-8 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-[#3525CD]">{t('written.title')}</span>
            <button
              type="button"
              data-testid="written-read-aloud-btn"
              onClick={() => void speakQuestion(question.question)}
              disabled={isLoadingAudio}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#F5F2FF] hover:bg-[#EAE4FF] text-[#3525CD] border border-[#DFD8FF] text-xs font-bold transition-colors disabled:opacity-60 cursor-pointer"
            >
              {isLoadingAudio ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : isPlayingAudio ? (
                <Square className="w-3 h-3 fill-current" />
              ) : (
                <Volume2 className="w-3.5 h-3.5" />
              )}
              <span>{isPlayingAudio ? t('learning.shortcuts.stop') : t('written.read_aloud')}</span>
            </button>
          </div>
          {ttsNotice && (
            <p role="status" className="text-xs font-medium text-[#6E3900] bg-[#FFF4EC] border border-[#FFD7B8] rounded-xl px-3 py-2">
              {ttsNotice}
            </p>
          )}

          <h3 className="font-display text-xl sm:text-3xl text-[#1B1B24] font-bold leading-relaxed">
            {question.question}
          </h3>

          {question.type === 'fill_in_the_blank' && (
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#FFF4EC] text-[#6E3900] border border-[#FFD7B8] text-xs font-bold">
              <Lightbulb className="w-3.5 h-3.5 text-[#D97706]" />
              <span>{t('written.letters_hint', { count: question.answer.trim().length })}</span>
            </div>
          )}
        </div>

        {/* Options or Fill-in-the-Blank Input */}
        {question.type === 'multiple_choice' ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 sm:gap-4">
            {question.options.map((option, index) => {
              const isSelected = selectedAnswer === index;
              const isCorrect = index === question.correctAnswerIndex;
              const showCorrect = selectedAnswer !== null && isCorrect;
              const showWrong = selectedAnswer !== null && isSelected && !isCorrect;

              let cardClass =
                'p-4 sm:p-5 rounded-2xl text-left transition-all border-2 flex items-center justify-between gap-3 min-h-[68px] ';
              if (selectedAnswer === null) {
                cardClass +=
                  'bg-white border-[#E3E0F4] border-b-4 border-b-[#D5D0EA] hover:border-[#4F46E5] hover:bg-[#F5F2FF] text-[#1B1B24] cursor-pointer active:translate-y-[1px]';
              } else if (showCorrect) {
                cardClass += 'bg-[#E6FBF0] border-[#006E4C] text-[#003825] shadow-sm';
              } else if (showWrong) {
                cardClass += 'bg-red-50 border-[#BA1A1A] text-[#93000A] shadow-sm';
              } else {
                cardClass += 'bg-[#F5F2FF]/60 border-[#E3E0F4] text-[#646278] opacity-60';
              }

              return (
                <button
                  type="button"
                  data-testid={`written-option-${index}`}
                  key={`${currentIndex}-${index}`}
                  onClick={() => handleSelect(index)}
                  disabled={selectedAnswer !== null}
                  className={cardClass}
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <span
                      className={`font-code w-9 h-9 rounded-xl flex items-center justify-center font-bold text-sm shrink-0 ${
                        showCorrect
                          ? 'bg-[#006E4C] text-white'
                          : showWrong
                            ? 'bg-[#BA1A1A] text-white'
                            : 'bg-[#F2EFFF] text-[#3525CD] border border-[#DFD8FF]'
                      }`}
                    >
                      {String.fromCharCode(65 + index)}
                    </span>
                    <span className="font-display text-lg sm:text-xl font-bold break-words">{option}</span>
                  </div>
                  {showCorrect && <CheckCircle2 className="w-6 h-6 text-[#006E4C] shrink-0" />}
                  {showWrong && <XCircle className="w-6 h-6 text-[#BA1A1A] shrink-0" />}
                </button>
              );
            })}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-4 w-full">
            <input
              type="text"
              data-testid="written-fill-input"
              value={textAnswer}
              onChange={(e) => setTextAnswer(e.target.value)}
              disabled={isTextAnswerSubmitted}
              placeholder={t('written.placeholder')}
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              className={`w-full text-xl sm:text-2xl font-display font-bold p-4 sm:p-5 rounded-2xl border-2 outline-none transition-all ${
                !isTextAnswerSubmitted
                  ? 'border-[#C7C4D8] focus:border-[#4F46E5] focus:ring-4 focus:ring-[#4F46E5]/15 bg-white text-[#1B1B24]'
                  : isTextAnswerCorrect
                    ? 'border-[#006E4C] bg-[#E6FBF0] text-[#003825]'
                    : 'border-[#BA1A1A] bg-red-50 text-[#93000A]'
              }`}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && textAnswer.trim() && !isTextAnswerSubmitted) {
                  e.preventDefault();
                  handleSubmitTextAnswer();
                }
              }}
            />

            {!isTextAnswerSubmitted ? (
              <button
                type="button"
                data-testid="written-fill-submit-btn"
                onClick={handleSubmitTextAnswer}
                disabled={!textAnswer.trim()}
                className="btn-tactile-primary w-full sm:w-auto sm:min-w-[220px] px-8 py-4 text-base sm:text-lg font-bold rounded-2xl disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              >
                {t('written.submit')}
              </button>
            ) : (
              <div
                className={`w-full rounded-2xl p-4 sm:p-5 border flex flex-col sm:flex-row items-center justify-between gap-3 ${
                  isTextAnswerCorrect
                    ? 'bg-[#E6FBF0] border-[#8AEBB8] text-[#003825]'
                    : 'bg-[#FFF4EC] border-[#FFD7B8] text-[#6E3900]'
                }`}
              >
                <div className="flex items-center gap-2.5">
                  {isTextAnswerCorrect ? (
                    <CheckCircle2 className="w-7 h-7 text-[#006E4C] shrink-0" />
                  ) : (
                    <XCircle className="w-7 h-7 text-[#BA1A1A] shrink-0" />
                  )}
                  <span className="font-display text-lg sm:text-xl font-extrabold">
                    {isTextAnswerCorrect ? t('written.correct') : t('written.wrong')}
                  </span>
                </div>
                {!isTextAnswerCorrect && (
                  <p className="text-sm sm:text-base font-medium">
                    {t('written.correct_is')}
                    <span className="font-display font-extrabold text-[#006E4C] ml-1">{question.answer}</span>
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {/* Keyboard hint (desktop) & Next Button */}
        <div className="mt-auto pt-3 flex flex-col sm:flex-row items-center justify-between gap-3">
          <p className="hidden sm:block text-xs text-[#464555] font-medium">{t('written.keyboard_hint')}</p>

          <AnimatePresence>
            {isAnswered && (
              <motion.div
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                className="w-full sm:w-auto flex justify-end"
              >
                <button
                  type="button"
                  data-testid="written-next-btn"
                  onClick={handleNext}
                  className="btn-tactile-primary w-full sm:w-auto px-8 py-4 text-base sm:text-lg font-bold rounded-2xl flex items-center justify-center gap-2 cursor-pointer"
                >
                  <span>{currentIndex === questions.length - 1 ? t('written.view_report') : t('written.next')}</span>
                  <ChevronRight className="w-5 h-5" />
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}
