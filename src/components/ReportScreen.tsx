import React, { useEffect, useRef } from 'react';
import {
  Award,
  RotateCcw,
  CheckCircle2,
  XCircle,
  Target,
  CalendarCheck,
  AlertTriangle,
  RefreshCw,
  Loader2,
  Volume2,
  ExternalLink,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { TestResult, Word, TeacherStyle, TeacherVoice, AudioEngineMode } from '../types';
import { UnifiedTtsPlayer } from '../services/ttsPlayer';

export type CalendarSyncStatus =
  | 'idle'
  | 'not_connected'
  | 'saving'
  | 'success'
  | 'needs_reauth'
  | 'forbidden'
  | 'failed';

interface Props {
  words: Word[];
  speakingResults: Partial<TestResult>[];
  writtenResults: Partial<TestResult>[];
  onRestart: () => void;
  onPracticeMistakes?: (weakWords: Word[]) => void;
  calendarSyncStatus?: CalendarSyncStatus;
  onRetryCalendarSync?: (requireReauth: boolean) => void;
  teacherStyle?: TeacherStyle;
  teacherVoice?: TeacherVoice;
  volume?: number;
  audioEngine?: AudioEngineMode;
}

export function ReportScreen({
  words,
  speakingResults,
  writtenResults,
  onRestart,
  onPracticeMistakes,
  calendarSyncStatus = 'idle',
  onRetryCalendarSync,
  teacherStyle = 'enthusiastic',
  teacherVoice,
  volume = 100,
  audioEngine = 'ai',
}: Props) {
  const { t } = useTranslation();
  const totalWords = words.length;
  const writtenTotal = writtenResults.length || totalWords;
  const writtenCorrectCount = writtenResults.filter((r) => r.writtenCorrect).length;
  const writtenScore = writtenTotal > 0 ? Math.round((writtenCorrectCount / writtenTotal) * 100) : 0;

  const validSpeaking = speakingResults.filter((r) => r.speakingScore !== undefined);
  const avgSpeakingScore =
    validSpeaking.length > 0
      ? Math.round(validSpeaking.reduce((acc, curr) => acc + (curr.speakingScore || 0), 0) / validSpeaking.length)
      : 0;

  const weakWords = words.filter((word) => {
    const sResult = speakingResults.find((r) => r.word === word.word);
    const wResult = writtenResults.find((r) => r.word === word.word);
    const missedWritten = wResult ? !wResult.writtenCorrect : false;
    const weakSpeaking = sResult?.speakingScore !== undefined && sResult.speakingScore < 80;
    return missedWritten || weakSpeaking;
  });

  const masteredCount = Math.max(0, totalWords - weakWords.length);
  const masteryPercent = totalWords > 0 ? Math.round((masteredCount / totalWords) * 100) : 0;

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
    ttsPlayerRef.current?.setVolume(volume);
  }, [volume]);

  const pronounceWord = (text: string) => {
    void ttsPlayerRef.current?.play({
      text,
      lang: 'en-US',
      audioEngine,
      teacherStyle,
      teacherVoice,
      volume,
    });
  };

  return (
    <div className="flex flex-col h-full max-w-5xl mx-auto px-4 sm:px-6 py-6 sm:py-8 overflow-y-auto gap-5 sm:gap-6">
      {/* Celebratory Hero Summary Card + Parent Calendar Trust Pill */}
      <section className="card-edtech rounded-3xl p-5 sm:p-7 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start sm:items-center gap-4">
          <div className="w-14 h-14 sm:w-16 sm:h-16 bg-[#FFEDE3] border border-[#FFD7B8] rounded-2xl flex items-center justify-center shrink-0">
            <Award className="w-7 h-7 sm:w-8 sm:h-8 text-[#D97706]" />
          </div>
          <div className="space-y-1">
            <h1 className="font-display text-xl sm:text-2xl font-extrabold text-[#1B1B24]">
              {t('report.hero_congrats')}
            </h1>
            <p className="text-sm sm:text-base text-[#464555] font-medium">
              {weakWords.length > 0
                ? t('report.mastery_summary', {
                    mastered: masteredCount,
                    total: totalWords,
                    weak: weakWords.length,
                  })
                : t('report.mastery_all_clear', { total: totalWords })}
            </p>
          </div>
        </div>

        {/* Inline Calendar Sync Status */}
        {calendarSyncStatus === 'saving' && (
          <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#F2EFFF] border border-[#DFD8FF] text-[#3525CD] text-xs sm:text-sm font-bold self-start md:self-center shrink-0">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>{t('report.calendar_sync.saving')}</span>
          </div>
        )}
        {calendarSyncStatus === 'success' && (
          <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#BEFFDC] border border-[#8AEBB8] text-[#003825] text-xs sm:text-sm font-bold self-start md:self-center shrink-0">
            <CalendarCheck className="w-4 h-4 shrink-0" />
            <span>{t('report.calendar_sync.success')}</span>
          </div>
        )}
        {calendarSyncStatus === 'not_connected' && onRetryCalendarSync && (
          <button
            type="button"
            data-testid="report-calendar-connect-btn"
            onClick={() => onRetryCalendarSync(true)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#F5F2FF] hover:bg-[#EAE4FF] border border-[#D5CEFF] text-[#3525CD] text-xs sm:text-sm font-bold self-start md:self-center shrink-0 transition-colors cursor-pointer"
          >
            <CalendarCheck className="w-4 h-4 shrink-0" />
            <span>{t('report.calendar_sync.connect_and_save')}</span>
          </button>
        )}
      </section>

      {/* Calendar Error / Re-auth Banner (preserves report cleanly) */}
      {(calendarSyncStatus === 'needs_reauth' ||
        calendarSyncStatus === 'forbidden' ||
        calendarSyncStatus === 'failed') && (
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 px-5 py-4 rounded-2xl bg-[#FFF4EC] border border-[#FFD7B8] text-[#6E3900] text-sm">
          <div className="flex items-start gap-2.5 text-left">
            <AlertTriangle className="w-5 h-5 text-[#D97706] shrink-0 mt-0.5" />
            <span className="font-medium">
              {calendarSyncStatus === 'needs_reauth'
                ? t('report.calendar_sync.needs_reauth')
                : calendarSyncStatus === 'forbidden'
                  ? t('report.calendar_sync.forbidden')
                  : t('report.calendar_sync.failed')}
            </span>
          </div>
          {onRetryCalendarSync && (
            <button
              type="button"
              onClick={() =>
                onRetryCalendarSync(calendarSyncStatus === 'needs_reauth' || calendarSyncStatus === 'forbidden')
              }
              className="shrink-0 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#D97706] hover:bg-[#B45309] text-white font-bold text-xs sm:text-sm transition-colors cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              <span>
                {calendarSyncStatus === 'failed'
                  ? t('report.calendar_sync.retry_button')
                  : t('report.calendar_sync.reauth_button')}
              </span>
            </button>
          )}
        </div>
      )}

      {/* 3 Scannable KPI Cards with Visual Progress Bars */}
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 sm:gap-4">
        <div className="card-edtech rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2 text-xs sm:text-sm">
            <span className="font-bold text-[#464555]">{t('report.avg_speaking')}</span>
            <span className="font-bold text-[#006E4C]">
              {avgSpeakingScore >= 80 ? t('report.speaking_great') : t('report.speaking_good')}
            </span>
          </div>
          <div className="font-display text-3xl sm:text-4xl font-extrabold text-[#1B1B24]">
            {avgSpeakingScore} <span className="text-base font-bold text-[#464555]">{t('speaking.score_unit')}</span>
          </div>
          <div className="h-2 rounded-full bg-[#ECE8F8] overflow-hidden">
            <div
              className="h-full rounded-full bg-[#3525CD] transition-all"
              style={{ width: `${Math.min(100, Math.max(0, avgSpeakingScore))}%` }}
            />
          </div>
        </div>

        <div className="card-edtech rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2 text-xs sm:text-sm">
            <span className="font-bold text-[#464555]">{t('report.written_accuracy')}</span>
            <span className="font-code font-bold text-[#464555]">
              {writtenCorrectCount} / {writtenTotal} {t('report.questions_unit')}
            </span>
          </div>
          <div className="font-display text-3xl sm:text-4xl font-extrabold text-[#1B1B24]">{writtenScore}%</div>
          <div className="h-2 rounded-full bg-[#ECE8F8] overflow-hidden">
            <div
              className="h-full rounded-full bg-[#4F46E5] transition-all"
              style={{ width: `${Math.min(100, Math.max(0, writtenScore))}%` }}
            />
          </div>
        </div>

        <div className="card-edtech rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2 text-xs sm:text-sm">
            <span className="font-bold text-[#464555]">{t('report.mastery_label')}</span>
            <span
              className={`font-bold ${weakWords.length > 0 ? 'text-[#904D00]' : 'text-[#006E4C]'}`}
            >
              {weakWords.length > 0
                ? t('report.needs_review_count', { count: weakWords.length })
                : t('report.all_mastered_badge')}
            </span>
          </div>
          <div className="font-display text-3xl sm:text-4xl font-extrabold text-[#1B1B24]">
            {masteredCount} <span className="text-xl text-[#464555]">/ {totalWords}</span>
          </div>
          <div className="h-2 rounded-full bg-[#ECE8F8] overflow-hidden">
            <div
              className="h-full rounded-full bg-[#006E4C] transition-all"
              style={{ width: `${masteryPercent}%` }}
            />
          </div>
        </div>
      </section>

      {/* Prioritized "Next Review Focus" Warm Amber Callout Card */}
      {weakWords.length > 0 && (
        <section className="rounded-3xl bg-[#FFF4EC] border border-[#FFD7B8] p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-white border border-[#FFD7B8] text-[#904D00] flex items-center justify-center shrink-0 font-extrabold">
                <Target className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-extrabold uppercase tracking-wider text-[#904D00]">
                    {t('report.next_review_title')}
                  </span>
                  <span className="font-display font-extrabold text-base sm:text-lg text-[#1B1B24]">
                    {weakWords.map((w) => `${w.word} ${w.translation}`).join(' · ')}
                  </span>
                </div>
                {weakWords[0] && (
                  <p className="text-xs sm:text-sm text-[#6E3900] font-medium">
                    {speakingResults.find((r) => r.word === weakWords[0].word)?.speakingFeedback ||
                      `${weakWords[0].word} (${weakWords[0].translation})`}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                data-testid="report-weak-listen-btn"
                onClick={() => pronounceWord(weakWords[0].word)}
                className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-white border border-[#FFD7B8] text-[#3525CD] hover:bg-[#F5F2FF] font-bold text-xs sm:text-sm transition-colors cursor-pointer"
              >
                <Volume2 className="w-4 h-4" />
                <span>{t('report.listen_word')}</span>
              </button>
              {onPracticeMistakes && (
                <button
                  type="button"
                  data-testid="report-weak-practice-btn"
                  onClick={() => onPracticeMistakes(weakWords)}
                  className="btn-tactile-primary flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl font-bold text-xs sm:text-sm cursor-pointer"
                >
                  <RotateCcw className="w-4 h-4" />
                  <span>{t('report.next_review_action')}</span>
                </button>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Responsive Word Mastery List (Clean Cards on Mobile + Structured Rows on Desktop) */}
      <section className="card-edtech rounded-3xl overflow-hidden divide-y divide-[#ECE8F8]">
        {words.map((word, index) => {
          const sResult = speakingResults.find((r) => r.word === word.word);
          const wResult = writtenResults.find((r) => r.word === word.word);
          const isWeak = weakWords.some((w) => w.word === word.word);

          return (
            <div
              key={`${word.word}-${index}`}
              className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-5 hover:bg-[#FAF7FF] transition-colors"
            >
              <div className="flex items-start sm:items-center gap-3.5 min-w-0 flex-1">
                <button
                  type="button"
                  data-testid={`report-word-listen-${index}`}
                  onClick={() => pronounceWord(word.word)}
                  className="w-10 h-10 rounded-full bg-[#F2EFFF] text-[#3525CD] hover:bg-[#E4DDFF] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                  aria-label={`${t('report.listen_word')} ${word.word}`}
                  title={t('report.listen_word')}
                >
                  <Volume2 className="w-4 h-4" />
                </button>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-baseline gap-2">
                    <span className="font-display font-extrabold text-lg text-[#1B1B24]">{word.word}</span>
                    <span className="text-sm font-semibold text-[#464555]">{word.translation}</span>
                  </div>
                  <p className="text-xs sm:text-sm text-[#464555] leading-relaxed">
                    {sResult?.speakingFeedback || '-'}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-between sm:justify-end gap-3 pl-13 sm:pl-0 shrink-0">
                <div className="flex items-center gap-2 text-xs sm:text-sm font-bold text-[#464555]">
                  <span title={t('report.table.written')} className="inline-flex items-center gap-1">
                    {wResult?.writtenCorrect ? (
                      <CheckCircle2 className="w-5 h-5 text-[#006E4C]" />
                    ) : (
                      <XCircle className="w-5 h-5 text-[#BA1A1A]" />
                    )}
                  </span>
                  <span className="font-code text-sm sm:text-base text-[#1B1B24]">
                    {sResult?.speakingScore ?? '-'} {sResult?.speakingScore !== undefined ? t('speaking.score_unit') : ''}
                  </span>
                </div>

                <span
                  className={`inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-bold whitespace-nowrap ${
                    isWeak ? 'bg-[#FFEDE3] text-[#6E3900]' : 'bg-[#BEFFDC] text-[#003825]'
                  }`}
                >
                  {isWeak ? <RefreshCw className="w-3 h-3" /> : <CheckCircle2 className="w-3 h-3" />}
                  <span>{isWeak ? t('report.status_review') : t('report.status_mastered')}</span>
                </span>
              </div>
            </div>
          );
        })}
      </section>

      {/* Cohesive Bottom CTA Row (No jet-black button!) */}
      <section className="flex flex-col sm:flex-row items-center justify-between gap-4 pb-6">
        <div className="flex flex-col sm:flex-row items-center gap-3 w-full sm:w-auto">
          {weakWords.length > 0 && onPracticeMistakes && (
            <button
              type="button"
              data-testid="report-bottom-practice-btn"
              onClick={() => onPracticeMistakes(weakWords)}
              className="btn-tactile-primary w-full sm:w-auto px-7 py-3.5 rounded-2xl text-sm sm:text-base font-bold flex items-center justify-center gap-2 cursor-pointer"
            >
              <Target className="w-5 h-5" />
              <span>{t('report.practice_mistakes', { count: weakWords.length })}</span>
            </button>
          )}
          <button
            type="button"
            data-testid="report-restart-btn"
            onClick={onRestart}
            className="btn-tactile-outline w-full sm:w-auto px-7 py-3.5 rounded-2xl text-sm sm:text-base font-bold flex items-center justify-center gap-2 cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
            <span>{t('report.restart')}</span>
          </button>
        </div>

        {calendarSyncStatus === 'success' && (
          <a
            href="https://calendar.google.com/"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-[#3525CD] hover:underline font-bold text-sm"
          >
            <span>{t('report.calendar_link')}</span>
            <ExternalLink className="w-4 h-4" />
          </a>
        )}
      </section>
    </div>
  );
}
