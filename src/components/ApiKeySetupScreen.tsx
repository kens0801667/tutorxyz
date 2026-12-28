import React, { useState, useEffect } from 'react';
import {
  Key,
  ExternalLink,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Calendar,
  FileJson,
  Mic2,
  X,
  Volume2,
  Settings,
  Sparkles,
  Zap,
  Eye,
  EyeOff,
  ChevronDown,
  ChevronUp,
  Play,
  ArrowLeft,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { TeacherStyle } from '../types';
import { AUTO_MODEL, listAvailableModels, ModelListResult, getVoiceConfig } from '../services/gemini';
import { AudioEngineMode } from './LearningScreen';
import { VersionBadge } from './VersionBadge';

export interface AppConfig {
  geminiApiKey: string;
  calendarName: string;
  configFileName: string;
  teacherStyle: TeacherStyle;
  geminiModel?: string;
  geminiLiveModel?: string;
  volume?: number;
  audioEngine?: AudioEngineMode;
}

interface Props {
  onSave: (config: AppConfig) => Promise<void>;
  onCancel?: () => void;
  initialConfig?: Partial<AppConfig>;
}

const PREVIEW_SAMPLE_TEXT: Record<TeacherStyle, string> = {
  enthusiastic: 'Awesome job! Let us learn English vocabulary together!',
  strict: 'Focus carefully. Repeat after me and spell each letter clearly.',
  socratic: 'Great try! Can you guess what this word means in a sentence?',
  humorous: 'Woohoo! Ready to turn these words into superpowers today?',
};

export function ApiKeySetupScreen({ onSave, onCancel, initialConfig }: Props) {
  const { t } = useTranslation();
  const [apiKey, setApiKey] = useState(initialConfig?.geminiApiKey || '');
  const [showApiKey, setShowApiKey] = useState(false);
  const [calendarName, setCalendarName] = useState(
    () => initialConfig?.calendarName || t('settings.calendar_default_name')
  );
  const [configFileName, setConfigFileName] = useState(initialConfig?.configFileName || 'tutorxyz_config.json');
  const [teacherStyle, setTeacherStyle] = useState<TeacherStyle>(initialConfig?.teacherStyle || 'enthusiastic');

  const [geminiModel, setGeminiModel] = useState(initialConfig?.geminiModel || AUTO_MODEL);
  const [geminiLiveModel, setGeminiLiveModel] = useState(initialConfig?.geminiLiveModel || AUTO_MODEL);
  const [audioEngine, setAudioEngine] = useState<AudioEngineMode>(initialConfig?.audioEngine || 'ai');
  const [volume, setVolume] = useState(initialConfig?.volume ?? 100);

  const [showAdvanced, setShowAdvanced] = useState(false);
  const [modelResult, setModelResult] = useState<ModelListResult | null>(null);
  const [isLoadingModels, setIsLoadingModels] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let active = true;
    const fetchModels = async () => {
      if (apiKey.trim().length > 20) {
        setIsLoadingModels(true);
        try {
          const models = await listAvailableModels(apiKey.trim());
          if (active) {
            setModelResult(models);
          }
        } catch (error) {
          console.error('Error fetching models:', error);
        }
        if (active) {
          setIsLoadingModels(false);
        }
      }
    };
    fetchModels();
    return () => {
      active = false;
    };
  }, [apiKey]);

  const handleResetCalendarName = () => {
    setCalendarName(t('settings.calendar_default_name'));
  };

  const previewTeacherVoice = (style: TeacherStyle, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const voiceConfig = getVoiceConfig(style);
    const utterance = new SpeechSynthesisUtterance(PREVIEW_SAMPLE_TEXT[style]);
    utterance.lang = voiceConfig.lang;
    utterance.pitch = voiceConfig.pitch;
    utterance.rate = voiceConfig.rate;
    utterance.volume = Math.max(0.05, volume / 100);
    window.speechSynthesis.speak(utterance);
  };

  const handleSave = async () => {
    if (!apiKey.trim() || !calendarName.trim() || !configFileName.trim()) return;
    setIsSaving(true);
    await onSave({
      geminiApiKey: apiKey.trim(),
      calendarName: calendarName.trim(),
      configFileName: configFileName.trim(),
      teacherStyle,
      geminiModel,
      geminiLiveModel,
      audioEngine,
      volume,
    });
    setIsSaving(false);
  };

  const availableModels = modelResult?.standard || [];
  const availableLiveModels = modelResult?.live || [];
  const recommended = modelResult?.recommended;
  const isKeyPresent = apiKey.trim().length > 20;

  return (
    <div className="min-h-screen bg-[#FCF8FF] text-[#1B1B24] flex flex-col">
      {/* Top Bar */}
      <header className="bg-white/95 backdrop-blur-md border-b border-[#E3E0F4] sticky top-0 z-20">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="w-10 h-10 rounded-full bg-[#F5F2FF] text-[#3525CD] hover:bg-[#E7E1FF] flex items-center justify-center transition-colors shrink-0 cursor-pointer"
                aria-label={t('settings.cancel')}
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
            )}
            <div className="min-w-0">
              <h1 className="font-display text-lg sm:text-xl font-extrabold text-[#1B1B24] truncate">
                {t('settings.title')}
              </h1>
              <p className="hidden sm:block text-xs text-[#464555] truncate">{t('settings.description')}</p>
            </div>
          </div>

          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="p-2 text-[#464555] hover:text-[#1B1B24] hover:bg-[#F5F2FF] rounded-full transition-colors cursor-pointer"
              aria-label={t('settings.cancel')}
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>
      </header>

      {/* Main Progressive-Disclosure Form */}
      <form
        id="settings-form"
        onSubmit={(e) => {
          e.preventDefault();
          handleSave();
        }}
        className="flex-1 w-full max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-8 pb-28 space-y-5"
      >
        {/* TIER 1: Essential API Key (Parent Onboarding) */}
        <section className="card-edtech rounded-3xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="px-2.5 py-1 rounded-full bg-[#F2EFFF] text-[#3525CD] text-xs font-bold">
                {t('settings.tier1_badge')}
              </span>
              <h2 className="font-display font-bold text-base sm:text-lg text-[#1B1B24] flex items-center gap-2">
                <Key className="w-4 h-4 text-[#3525CD]" />
                {t('settings.api_key_title')}
              </h2>
            </div>
            {isKeyPresent && (
              <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[#BEFFDC] text-[#003825] text-xs font-bold">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {t('settings.verified_badge')}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            <div className="lg:col-span-7 space-y-2">
              <div className="relative">
                <input
                  type={showApiKey ? 'text' : 'password'}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={t('settings.api_key_placeholder')}
                  className="w-full pl-4 pr-12 py-3.5 rounded-2xl border-2 border-[#D8D4EB] bg-[#FCF8FF] focus:bg-white focus:border-[#4F46E5] focus:ring-4 focus:ring-[#4F46E5]/15 transition-all outline-none font-code text-sm sm:text-base text-[#1B1B24]"
                />
                <button
                  type="button"
                  onClick={() => setShowApiKey((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 w-9 h-9 rounded-xl text-[#464555] hover:bg-[#F0ECF9] flex items-center justify-center transition-colors cursor-pointer"
                  aria-label={showApiKey ? t('settings.hide_key') : t('settings.show_key')}
                  title={showApiKey ? t('settings.hide_key') : t('settings.show_key')}
                >
                  {showApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <p className="text-[#464555] text-xs sm:text-sm">
                {t('settings.no_key')}
                <a
                  href="https://aistudio.google.com/app/apikey"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[#3525CD] hover:underline font-bold ml-1.5"
                >
                  {t('settings.get_key')}
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </p>
            </div>

            <div className="lg:col-span-5 flex items-start gap-2.5 text-[#6E3900] bg-[#FFF4EC] p-3.5 rounded-2xl border border-[#FFD7B8] text-xs leading-relaxed">
              <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-bold">{t('settings.cost_alert.title')}</p>
                <p>{t('settings.cost_alert.content')}</p>
                <p className="opacity-90">{t('settings.cost_alert.quota_note')}</p>
              </div>
            </div>
          </div>
        </section>

        {/* TIER 2: Everyday Teacher Persona & Voice Experience */}
        <section className="card-edtech rounded-3xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="px-2.5 py-1 rounded-full bg-[#FFEDE3] text-[#6E3900] text-xs font-bold">
                {t('settings.tier2_badge')}
              </span>
              <h2 className="font-display font-bold text-base sm:text-lg text-[#1B1B24] flex items-center gap-2">
                <Mic2 className="w-4 h-4 text-[#3525CD]" />
                {t('settings.tier2_title')}
              </h2>
            </div>

            {/* Compact Voice Engine Toggle */}
            <div
              className="inline-flex bg-[#F0ECF9] p-1 rounded-full border border-[#DFDCF0] text-xs font-bold"
              role="group"
              aria-label={t('settings.model_config.flashcard_voice_label')}
            >
              <button
                type="button"
                onClick={() => setAudioEngine('ai')}
                className={`px-3 py-1.5 rounded-full flex items-center gap-1.5 transition-all cursor-pointer ${
                  audioEngine === 'ai'
                    ? 'bg-[#3525CD] text-white shadow-sm'
                    : 'text-[#464555] hover:text-[#1B1B24]'
                }`}
                title={t('learning.voice_ai_hint')}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{t('learning.voice_ai')}</span>
              </button>
              <button
                type="button"
                onClick={() => setAudioEngine('browser')}
                className={`px-3 py-1.5 rounded-full flex items-center gap-1.5 transition-all cursor-pointer ${
                  audioEngine === 'browser'
                    ? 'bg-[#006E4C] text-white shadow-sm'
                    : 'text-[#464555] hover:text-[#1B1B24]'
                }`}
                title={t('learning.voice_fast_hint')}
              >
                <Zap className="w-3.5 h-3.5" />
                <span>{t('learning.voice_fast')}</span>
              </button>
            </div>
          </div>

          {/* 4 Teacher Persona Cards with Voice Preview */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {(['enthusiastic', 'strict', 'socratic', 'humorous'] as TeacherStyle[]).map((style) => {
              const selected = teacherStyle === style;
              return (
                <div
                  key={style}
                  onClick={() => setTeacherStyle(style)}
                  role="radio"
                  aria-checked={selected}
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setTeacherStyle(style);
                    }
                  }}
                  className={`p-4 rounded-2xl border-2 text-left transition-all cursor-pointer flex flex-col justify-between gap-3 ${
                    selected
                      ? 'border-[#4F46E5] bg-[#F5F2FF] shadow-sm ring-2 ring-[#4F46E5]/15'
                      : 'border-[#E3E0F4] bg-white hover:border-[#C7C4D8]'
                  }`}
                >
                  <div>
                    <div className="flex items-center gap-2 mb-1">
                      <span className="text-xl" aria-hidden="true">
                        {t(`settings.styles.${style}.icon`)}
                      </span>
                      <span className={`font-bold text-sm ${selected ? 'text-[#3525CD]' : 'text-[#1B1B24]'}`}>
                        {t(`settings.styles.${style}.name`)}
                      </span>
                    </div>
                    <p className="text-xs text-[#464555] leading-snug">{t(`settings.styles.${style}.desc`)}</p>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => previewTeacherVoice(style, e)}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#D5CEFF] text-[#3525CD] hover:bg-[#F2EFFF] text-xs font-bold transition-colors w-fit cursor-pointer"
                  >
                    <Play className="w-3 h-3 fill-current" />
                    <span>{t('settings.preview_voice')}</span>
                  </button>
                </div>
              );
            })}
          </div>

          {/* Clean Accessible Volume Slider with Test Button */}
          <div className="bg-[#F5F2FF] rounded-2xl p-4 border border-[#E3E0F4] flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-4">
            <div className="flex items-center justify-between sm:justify-start gap-2 sm:min-w-[130px]">
              <span className="text-sm font-bold text-[#1B1B24] flex items-center gap-1.5">
                <Volume2 className="w-4 h-4 text-[#3525CD]" />
                {t('settings.model_config.volume_label')}
              </span>
              <span className="font-code text-sm font-bold text-[#3525CD] sm:hidden">{volume}%</span>
            </div>

            <div className="flex-1 flex items-center gap-3">
              <input
                type="range"
                min="0"
                max="100"
                value={volume}
                onChange={(e) => setVolume(parseInt(e.target.value, 10))}
                aria-label={t('settings.model_config.volume_label')}
                className="w-full h-2.5 bg-[#DFDCF0] rounded-full appearance-none cursor-pointer accent-[#3525CD]"
              />
              <span className="hidden sm:inline-block font-code text-sm font-bold text-[#3525CD] min-w-[44px] text-right">
                {volume}%
              </span>
            </div>

            <button
              type="button"
              onClick={() => previewTeacherVoice(teacherStyle)}
              className="btn-tactile-outline inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs sm:text-sm font-bold shrink-0 cursor-pointer"
            >
              <Volume2 className="w-4 h-4" />
              <span>{t('settings.test_volume')}</span>
            </button>
          </div>
        </section>

        {/* TIER 3: Collapsible Advanced Model & Cloud Sync Accordion */}
        <section className="card-edtech rounded-3xl overflow-hidden">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            aria-expanded={showAdvanced}
            className="w-full p-5 sm:px-6 flex flex-wrap items-center justify-between gap-3 text-left hover:bg-[#FAF7FF] transition-colors cursor-pointer"
          >
            <div className="flex flex-wrap items-center gap-2.5 min-w-0">
              <Settings className="w-5 h-5 text-[#464555] shrink-0" />
              <span className="font-display font-bold text-base text-[#1B1B24]">{t('settings.tier3_title')}</span>
              <span className="text-xs font-medium px-3 py-1 rounded-full bg-[#F0ECF9] text-[#464555] truncate max-w-full">
                {geminiModel === AUTO_MODEL ? t('settings.auto_summary_short') : geminiModel} · {calendarName}
              </span>
            </div>
            <span className="inline-flex items-center gap-1 text-xs sm:text-sm font-bold text-[#3525CD] shrink-0">
              <span>{showAdvanced ? t('settings.tier3_collapse') : t('settings.tier3_expand')}</span>
              {showAdvanced ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </span>
          </button>

          {showAdvanced && (
            <div className="px-5 sm:px-6 pb-6 pt-2 border-t border-[#E3E0F4] space-y-5 bg-[#FCF8FF]/60">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs sm:text-sm font-bold text-[#464555]">
                    {t('settings.model_config.standard_label')}
                  </label>
                  <div className="relative">
                    <select
                      value={geminiModel}
                      onChange={(e) => setGeminiModel(e.target.value)}
                      disabled={isLoadingModels}
                      className="w-full px-3.5 py-3 rounded-xl border border-[#C7C4D8] focus:border-[#4F46E5] outline-none bg-white text-sm text-[#1B1B24] disabled:bg-slate-100"
                    >
                      <option value={AUTO_MODEL}>✨ {t('settings.model_config.auto_option')}</option>
                      {availableModels.map((m) => (
                        <option key={m} value={m}>
                          {m}
                          {recommended?.standard === m ? ' ★' : ''}
                        </option>
                      ))}
                      {geminiModel !== AUTO_MODEL && !availableModels.includes(geminiModel) && (
                        <option value={geminiModel}>{geminiModel}</option>
                      )}
                    </select>
                    {isLoadingModels && (
                      <Loader2 className="w-4 h-4 animate-spin text-[#4F46E5] absolute right-8 top-1/2 -translate-y-1/2" />
                    )}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs sm:text-sm font-bold text-[#464555]">
                    {t('settings.model_config.live_label')}
                  </label>
                  <select
                    value={geminiLiveModel}
                    onChange={(e) => setGeminiLiveModel(e.target.value)}
                    disabled={isLoadingModels}
                    className="w-full px-3.5 py-3 rounded-xl border border-[#C7C4D8] focus:border-[#4F46E5] outline-none bg-white text-sm text-[#1B1B24] disabled:bg-slate-100"
                  >
                    <option value={AUTO_MODEL}>✨ {t('settings.model_config.auto_option')}</option>
                    {availableLiveModels.map((m) => (
                      <option key={m} value={m}>
                        {m}
                        {recommended?.live === m ? ' ★' : ''}
                      </option>
                    ))}
                    {geminiLiveModel !== AUTO_MODEL && !availableLiveModels.includes(geminiLiveModel) && (
                      <option value={geminiLiveModel}>{geminiLiveModel}</option>
                    )}
                  </select>
                </div>
              </div>

              {recommended && (
                <div className="text-xs text-[#3525CD] bg-[#F2EFFF] border border-[#D5CEFF] rounded-xl px-3.5 py-2.5 space-y-1">
                  <p className="font-bold flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5" />
                    {t('settings.model_config.auto_summary_title')}
                  </p>
                  <p className="font-code text-[11px] break-all text-[#464555]">
                    Standard: {geminiModel === AUTO_MODEL ? recommended.standard : geminiModel} · Live:{' '}
                    {geminiLiveModel === AUTO_MODEL ? recommended.live : geminiLiveModel} · TTS: {recommended.tts}
                  </p>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                <div className="space-y-1.5">
                  <label className="text-xs sm:text-sm font-bold text-[#464555] flex items-center gap-1.5">
                    <Calendar className="w-4 h-4 text-[#3525CD]" />
                    {t('settings.calendar_title')}
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={calendarName}
                      onChange={(e) => setCalendarName(e.target.value)}
                      placeholder={t('settings.calendar_placeholder')}
                      className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl border border-[#C7C4D8] focus:border-[#4F46E5] outline-none bg-white text-sm text-[#1B1B24]"
                    />
                    <button
                      type="button"
                      onClick={handleResetCalendarName}
                      className="px-3 py-2 text-xs font-bold text-[#3525CD] bg-[#F2EFFF] hover:bg-[#E7E1FF] rounded-xl transition-colors shrink-0 cursor-pointer"
                    >
                      {t('settings.reset_to_default')}
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs sm:text-sm font-bold text-[#464555] flex items-center gap-1.5">
                    <FileJson className="w-4 h-4 text-[#464555]" />
                    {t('settings.config_file_title')}
                  </label>
                  <input
                    type="text"
                    value={configFileName}
                    onChange={(e) => setConfigFileName(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-[#DFDCF0] bg-[#F0ECF9] text-[#464555] outline-none font-code text-sm"
                    readOnly
                  />
                </div>
              </div>

              <div className="pt-2 flex justify-end">
                <VersionBadge showBuildTime />
              </div>
            </div>
          )}
        </section>
      </form>

      {/* Sticky Bottom Action Bar */}
      <div className="fixed bottom-0 inset-x-0 bg-white/95 backdrop-blur-md border-t border-[#E3E0F4] py-3.5 px-4 sm:px-6 z-20">
        <div className="max-w-4xl mx-auto flex items-center justify-end gap-3">
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              disabled={isSaving}
              className="btn-tactile-outline flex-1 sm:flex-none px-6 py-3 rounded-xl font-bold text-sm sm:text-base disabled:opacity-50 cursor-pointer"
            >
              {t('settings.cancel')}
            </button>
          )}
          <button
            type="submit"
            form="settings-form"
            disabled={!apiKey.trim() || !calendarName.trim() || !configFileName.trim() || isSaving}
            className="btn-tactile-primary flex-1 sm:flex-none px-8 py-3 rounded-xl font-bold text-sm sm:text-base disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
          >
            {isSaving ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>{t('settings.saving')}</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="w-4 h-4" />
                <span>{t('settings.save')}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
