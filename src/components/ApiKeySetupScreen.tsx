import React, { useState, useEffect, useRef } from 'react';
import {
  Key,
  ExternalLink,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Calendar,
  HardDrive,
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
  Square,
  ArrowLeft,
  ShieldCheck,
  RefreshCw,
  LogOut,
  Cpu,
  Trash2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  AppConfig,
  ApiKeyStorageMode,
  AudioEngineMode,
  TeacherStyle,
  TeacherVoice,
  TEACHER_VOICES,
  getDefaultVoiceForStyle,
} from '../types';
import {
  AUTO_MODEL,
  validateGeminiApiKey,
  ModelListResult,
  ClassifiedGeminiError,
} from '../services/gemini';
import { resolveEffectiveCalendarName } from '../i18n/defaults';
import { VersionBadge } from './VersionBadge';
import { ApiErrorBanner } from './ApiErrorBanner';

export type { AppConfig };

export interface GoogleConnectionState {
  isConnected: boolean;
  hasDriveScope: boolean;
  hasCalendarScope: boolean;
  isAuthorizing: boolean;
  authError: string | null;
}

interface Props {
  onSave: (config: AppConfig) => Promise<void>;
  onCancel?: () => void;
  onClearApiKey?: () => void;
  initialConfig?: Partial<AppConfig>;
  googleState: GoogleConnectionState;
  onRequestGoogleScope: (scope: 'drive' | 'calendar') => void;
  onDisconnectGoogle: () => void;
}

export function ApiKeySetupScreen({
  onSave,
  onCancel,
  onClearApiKey,
  initialConfig,
  googleState,
  onRequestGoogleScope,
  onDisconnectGoogle,
}: Props) {
  const { t, i18n } = useTranslation();
  const [apiKey, setApiKey] = useState(initialConfig?.geminiApiKey || '');
  const [showApiKey, setShowApiKey] = useState(false);
  const [apiKeyStorageMode, setApiKeyStorageMode] = useState<ApiKeyStorageMode>(
    initialConfig?.apiKeyStorageMode || 'local'
  );

  const [teacherStyle] = useState<TeacherStyle>(
    initialConfig?.teacherStyle || 'enthusiastic'
  );
  const [teacherVoice, setTeacherVoice] = useState<TeacherVoice>(
    initialConfig?.teacherVoice || getDefaultVoiceForStyle(initialConfig?.teacherStyle || 'enthusiastic')
  );

  const [geminiModel, setGeminiModel] = useState(initialConfig?.geminiModel || AUTO_MODEL);
  const [geminiLiveModel, setGeminiLiveModel] = useState(initialConfig?.geminiLiveModel || AUTO_MODEL);
  const [audioEngine, setAudioEngine] = useState<AudioEngineMode>(initialConfig?.audioEngine || 'ai');
  const [volume, setVolume] = useState(initialConfig?.volume ?? 100);

  // Optional Google integrations (independent checkboxes)
  const [googleDriveSyncEnabled, setGoogleDriveSyncEnabled] = useState(
    Boolean(initialConfig?.googleDriveSyncEnabled)
  );
  const [googleCalendarSyncEnabled, setGoogleCalendarSyncEnabled] = useState(
    Boolean(initialConfig?.googleCalendarSyncEnabled)
  );
  const [calendarNameLocked, setCalendarNameLocked] = useState(
    Boolean(initialConfig?.calendarNameLocked)
  );
  const [calendarName, setCalendarName] = useState(() =>
    resolveEffectiveCalendarName(
      initialConfig?.calendarName,
      initialConfig?.calendarNameLocked,
      i18n.language
    )
  );
  const [configFileName] = useState(initialConfig?.configFileName || 'tutorxyz_config.json');

  useEffect(() => {
    if (!calendarNameLocked) {
      setCalendarName(t('settings.calendar_default_name'));
    }
  }, [i18n.language, calendarNameLocked, t]);

  const [showUsageDetails, setShowUsageDetails] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Real API key verification state
  const [modelResult, setModelResult] = useState<ModelListResult | null>(null);
  const [keyStatus, setKeyStatus] = useState<'idle' | 'verifying' | 'valid' | 'invalid'>('idle');
  const [keyError, setKeyError] = useState<ClassifiedGeminiError | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Pre-recorded Gemini voice preview audio player
  const [playingVoice, setPlayingVoice] = useState<TeacherVoice | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  const stopPreviewAudio = () => {
    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
      previewAudioRef.current.currentTime = 0;
      previewAudioRef.current = null;
    }
    setPlayingVoice(null);
  };

  useEffect(() => {
    return () => {
      stopPreviewAudio();
    };
  }, []);

  useEffect(() => {
    if (previewAudioRef.current) {
      previewAudioRef.current.volume = Math.max(0.05, Math.min(1, volume / 100));
    }
  }, [volume]);

  // Verify key when typing settles (debounced) or on initial mount if key exists
  useEffect(() => {
    const trimmed = apiKey.trim();
    if (trimmed.length < 20) {
      setKeyStatus('idle');
      setKeyError(null);
      setModelResult(null);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      setKeyStatus('verifying');
      setKeyError(null);
      const res = await validateGeminiApiKey(trimmed);
      if (cancelled) return;
      if (res.valid && res.models) {
        setModelResult(res.models);
        setKeyStatus('valid');
        setKeyError(null);
      } else {
        setModelResult(null);
        setKeyStatus('invalid');
        setKeyError(
          res.error || {
            category: 'invalid_api_key',
            isExternalLimit: true,
            rawMessage: 'Invalid API key',
          }
        );
      }
    }, 450);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [apiKey]);

  const handleManualVerify = async () => {
    const trimmed = apiKey.trim();
    if (!trimmed) return;
    setKeyStatus('verifying');
    setKeyError(null);
    const res = await validateGeminiApiKey(trimmed);
    if (res.valid && res.models) {
      setModelResult(res.models);
      setKeyStatus('valid');
    } else {
      setModelResult(null);
      setKeyStatus('invalid');
      setKeyError(
        res.error || {
          category: 'invalid_api_key',
          isExternalLimit: true,
          rawMessage: 'Invalid API key',
        }
      );
    }
  };

  const playVoicePreview = (voice: TeacherVoice, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (playingVoice === voice) {
      stopPreviewAudio();
      return;
    }
    stopPreviewAudio();

    const audio = new Audio(`/voices/${voice.toLowerCase()}.wav`);
    audio.volume = Math.max(0.05, Math.min(1, volume / 100));
    previewAudioRef.current = audio;
    setPlayingVoice(voice);

    audio.onended = () => {
      if (previewAudioRef.current === audio) {
        previewAudioRef.current = null;
        setPlayingVoice(null);
      }
    };
    audio.onerror = () => {
      if (previewAudioRef.current === audio) {
        previewAudioRef.current = null;
        setPlayingVoice(null);
      }
    };
    audio.play().catch(() => {
      if (previewAudioRef.current === audio) {
        previewAudioRef.current = null;
        setPlayingVoice(null);
      }
    });
  };

  const handleToggleDrive = (checked: boolean) => {
    setGoogleDriveSyncEnabled(checked);
    if (checked && !googleState.hasDriveScope) {
      onRequestGoogleScope('drive');
    }
  };

  const handleToggleCalendar = (checked: boolean) => {
    setGoogleCalendarSyncEnabled(checked);
    if (checked && !googleState.hasCalendarScope) {
      onRequestGoogleScope('calendar');
    }
  };

  const handleResetCalendarName = () => {
    setCalendarNameLocked(false);
    setCalendarName(t('settings.calendar_default_name'));
  };

  const handleSave = async () => {
    const trimmedKey = apiKey.trim();
    if (!trimmedKey) return;

    setIsSaving(true);
    try {
      // If not yet verified (or was invalid), validate before saving
      if (keyStatus !== 'valid') {
        const res = await validateGeminiApiKey(trimmedKey);
        if (!res.valid) {
          setKeyStatus('invalid');
          setKeyError(
            res.error || {
              category: 'invalid_api_key',
              isExternalLimit: true,
              rawMessage: 'Invalid API key',
            }
          );
          return;
        }
        setModelResult(res.models || null);
        setKeyStatus('valid');
      }

      const trimmedCalendar = calendarName.trim();
      const effectiveLocked = calendarNameLocked && Boolean(trimmedCalendar);
      await onSave({
        geminiApiKey: trimmedKey,
        apiKeyStorageMode,
        calendarName: effectiveLocked ? trimmedCalendar : '',
        calendarNameLocked: effectiveLocked,
        configFileName: configFileName.trim() || 'tutorxyz_config.json',
        teacherStyle,
        teacherVoice,
        geminiModel,
        geminiLiveModel,
        audioEngine,
        volume,
        googleDriveSyncEnabled,
        googleCalendarSyncEnabled,
      });
    } finally {
      setIsSaving(false);
    }
  };

  const availableModels = modelResult?.standard || [];
  const availableLiveModels = modelResult?.live || [];
  const recommended = modelResult?.recommended;
  const isLoadingModels = keyStatus === 'verifying';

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
              <p className="hidden sm:block text-xs text-[#464555] truncate">
                {googleDriveSyncEnabled
                  ? t('settings.description_cloud')
                  : t('settings.description_local')}
              </p>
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
          void handleSave();
        }}
        className="flex-1 w-full max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-8 pb-28 space-y-5"
      >
        {/* TIER 1: Required Gemini API Key + Free Key Guide + Storage Mode */}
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

            {keyStatus === 'verifying' && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F2EFFF] text-[#3525CD] text-xs font-bold">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>{t('onboarding.verifying_key')}</span>
              </span>
            )}
            {keyStatus === 'valid' && (
              <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[#BEFFDC] text-[#003825] text-xs font-bold">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{t('settings.verified_live_badge')}</span>
              </span>
            )}
            {keyStatus === 'invalid' && (
              <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-red-100 text-[#991B1B] text-xs font-bold">
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>{t('settings.invalid_key_badge')}</span>
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            <div className="lg:col-span-7 space-y-3">
              <div className="relative">
                <input
                  type={showApiKey ? 'text' : 'password'}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={t('settings.api_key_placeholder')}
                  autoComplete="off"
                  className="w-full pl-4 pr-20 py-3.5 rounded-2xl border-2 border-[#D8D4EB] bg-[#FCF8FF] focus:bg-white focus:border-[#4F46E5] focus:ring-4 focus:ring-[#4F46E5]/15 transition-all outline-none font-code text-sm sm:text-base text-[#1B1B24]"
                />
                <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setShowApiKey((v) => !v)}
                    className="w-8 h-8 rounded-xl text-[#464555] hover:bg-[#F0ECF9] flex items-center justify-center transition-colors cursor-pointer"
                    aria-label={showApiKey ? t('settings.hide_key') : t('settings.show_key')}
                    title={showApiKey ? t('settings.hide_key') : t('settings.show_key')}
                  >
                    {showApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={handleManualVerify}
                    disabled={!apiKey.trim() || keyStatus === 'verifying'}
                    className="w-8 h-8 rounded-xl text-[#3525CD] hover:bg-[#F2EFFF] flex items-center justify-center transition-colors disabled:opacity-40 cursor-pointer"
                    title={t('settings.reverify_key')}
                    aria-label={t('settings.reverify_key')}
                  >
                    <RefreshCw className={`w-4 h-4 ${keyStatus === 'verifying' ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>

              {/* Storage mode choice: Remember locally vs Session only */}
              <div className="rounded-2xl bg-[#F8F6FF] border border-[#E3E0F4] p-3.5 space-y-2">
                <p className="text-xs font-bold text-[#1B1B24]">{t('settings.storage_mode.title')}</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <label
                    className={`flex items-start gap-2.5 p-2.5 rounded-xl border cursor-pointer transition-all text-xs ${
                      apiKeyStorageMode === 'local'
                        ? 'bg-white border-[#4F46E5] text-[#1B1B24] shadow-xs'
                        : 'bg-transparent border-[#E3E0F4] text-[#464555]'
                    }`}
                  >
                    <input
                      type="radio"
                      name="apiKeyStorageMode"
                      checked={apiKeyStorageMode === 'local'}
                      onChange={() => setApiKeyStorageMode('local')}
                      className="mt-0.5 accent-[#3525CD] cursor-pointer"
                    />
                    <span>
                      <strong className="block font-bold">{t('settings.storage_mode.local_title')}</strong>
                      <span className="text-[11px] opacity-85">{t('settings.storage_mode.local_desc')}</span>
                    </span>
                  </label>
                  <label
                    className={`flex items-start gap-2.5 p-2.5 rounded-xl border cursor-pointer transition-all text-xs ${
                      apiKeyStorageMode === 'session'
                        ? 'bg-white border-[#4F46E5] text-[#1B1B24] shadow-xs'
                        : 'bg-transparent border-[#E3E0F4] text-[#464555]'
                    }`}
                  >
                    <input
                      type="radio"
                      name="apiKeyStorageMode"
                      checked={apiKeyStorageMode === 'session'}
                      onChange={() => setApiKeyStorageMode('session')}
                      className="mt-0.5 accent-[#3525CD] cursor-pointer"
                    />
                    <span>
                      <strong className="block font-bold">{t('settings.storage_mode.session_title')}</strong>
                      <span className="text-[11px] opacity-85">{t('settings.storage_mode.session_desc')}</span>
                    </span>
                  </label>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm">
                <p className="text-[#464555]">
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

                {onClearApiKey && initialConfig?.geminiApiKey && (
                  <button
                    type="button"
                    onClick={onClearApiKey}
                    className="inline-flex items-center gap-1 text-xs font-bold text-[#BA1A1A] hover:underline cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{t('settings.clear_local_key')}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="lg:col-span-5 space-y-2.5">
              {/* Free key assurance */}
              <div className="flex items-start gap-2.5 text-[#003825] bg-[#E6FBF0] p-3.5 rounded-2xl border border-[#A7F3D0] text-xs leading-relaxed">
                <ShieldCheck className="w-4 h-4 text-[#006E4C] shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-bold">{t('onboarding.free_key_title')}</p>
                  <p>{t('onboarding.free_key_desc')}</p>
                </div>
              </div>
              <div className="flex items-start gap-2.5 text-[#6E3900] bg-[#FFF4EC] p-3.5 rounded-2xl border border-[#FFD7B8] text-xs leading-relaxed">
                <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-bold">{t('settings.cost_alert.title')}</p>
                  <p className="opacity-90">{t('settings.cost_alert.quota_note')}</p>
                </div>
              </div>
            </div>
          </div>

          {keyError && <ApiErrorBanner error={keyError} compact />}

          {/* Collapsible API Usage Transparency Table */}
          <div className="border-t border-[#ECE8F8] pt-3">
            <button
              type="button"
              onClick={() => setShowUsageDetails((v) => !v)}
              aria-expanded={showUsageDetails}
              className="flex items-center gap-2 text-xs sm:text-sm font-bold text-[#3525CD] hover:text-[#2A1CB3] cursor-pointer"
            >
              <Cpu className="w-4 h-4" />
              <span>{t('onboarding.api_usage_title')}</span>
              {showUsageDetails ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            {showUsageDetails && (
              <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 text-xs">
                {(['vocab', 'ocr', 'tts', 'speaking', 'written'] as const).map((k) => (
                  <div key={k} className="rounded-xl bg-[#F8F6FF] border border-[#E3E0F4] p-3 space-y-1">
                    <p className="font-bold text-[#1B1B24]">{t(`onboarding.api_usage.${k}.title`)}</p>
                    <p className="text-[#464555] leading-relaxed">{t(`onboarding.api_usage.${k}.desc`)}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* TIER 2: Teacher Personality (kept as-is) + Independent Teacher Voice (6 pre-recorded voices) */}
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

          {/* 6 Independent Gemini Prebuilt Voices with Zero-Quota Real Audio Previews */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-bold text-[#1B1B24]">{t('settings.voice_title')}</h3>
              <span className="text-xs text-[#646278]">
                {audioEngine === 'browser' ? t('settings.voice_browser_note') : t('settings.voice_preview_note')}
              </span>
            </div>

            <div
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3"
              role="radiogroup"
              aria-label={t('settings.voice_title')}
            >
              {TEACHER_VOICES.map((voice) => {
                const selected = teacherVoice === voice;
                const isPlayingThis = playingVoice === voice;
                return (
                  <div
                    key={voice}
                    onClick={() => setTeacherVoice(voice)}
                    role="radio"
                    aria-checked={selected}
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setTeacherVoice(voice);
                      }
                    }}
                    className={`p-3.5 rounded-2xl border-2 text-left transition-all cursor-pointer flex items-center justify-between gap-3 ${
                      selected
                        ? 'border-[#4F46E5] bg-[#F5F2FF] shadow-sm ring-2 ring-[#4F46E5]/15'
                        : 'border-[#E3E0F4] bg-white hover:border-[#C7C4D8]'
                    }`}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className={`font-display font-bold text-sm ${selected ? 'text-[#3525CD]' : 'text-[#1B1B24]'}`}>
                          {voice}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-[#F0ECF9] text-[#464555] text-[10px] font-bold">
                          {t(`settings.voices.${voice}.tag`)}
                        </span>
                      </div>
                      <p className="text-xs text-[#464555] truncate">{t(`settings.voices.${voice}.desc`)}</p>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => playVoicePreview(voice, e)}
                      className={`inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-xl border text-xs font-bold transition-colors shrink-0 cursor-pointer ${
                        isPlayingThis
                          ? 'bg-[#3525CD] border-[#3525CD] text-white'
                          : 'bg-white border-[#D5CEFF] text-[#3525CD] hover:bg-[#F2EFFF]'
                      }`}
                      aria-label={`${t('settings.preview_voice')} ${voice}`}
                    >
                      {isPlayingThis ? (
                        <Square className="w-3 h-3 fill-current" />
                      ) : (
                        <Play className="w-3 h-3 fill-current" />
                      )}
                      <span>{isPlayingThis ? t('learning.shortcuts.stop') : t('settings.preview_voice')}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Volume Slider with Real Selected-Voice Test Button */}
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
              onClick={() => playVoicePreview(teacherVoice)}
              className="btn-tactile-outline inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs sm:text-sm font-bold shrink-0 cursor-pointer"
            >
              <Volume2 className="w-4 h-4" />
              <span>{t('settings.test_volume')}</span>
            </button>
          </div>
        </section>

        {/* TIER 3: Optional Google Cloud Integration (Independent Checkboxes for Drive & Calendar) */}
        <section className="card-edtech rounded-3xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="px-2.5 py-1 rounded-full bg-[#E6FBF0] text-[#003825] text-xs font-bold">
                {t('settings.google_optional.badge')}
              </span>
              <h2 className="font-display font-bold text-base sm:text-lg text-[#1B1B24]">
                {t('settings.google_optional.title')}
              </h2>
            </div>

            {googleState.isConnected && (
              <button
                type="button"
                onClick={onDisconnectGoogle}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold text-[#BA1A1A] bg-red-50 hover:bg-red-100 border border-red-200 transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>{t('settings.google_optional.disconnect')}</span>
              </button>
            )}
          </div>

          <p className="text-xs sm:text-sm text-[#464555] leading-relaxed">
            {t('settings.google_optional.subtitle')}
          </p>

          {googleState.authError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 px-4 py-3 rounded-2xl bg-[#FFF4EC] border border-[#FFD7B8] text-[#6E3900] text-xs sm:text-sm font-medium"
            >
              <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
              <span>{googleState.authError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {/* Option A: Google Drive Sync */}
            <div
              className={`rounded-2xl border-2 p-4 space-y-3 transition-all ${
                googleDriveSyncEnabled
                  ? 'border-[#006E4C] bg-[#F2FCF7]'
                  : 'border-[#E3E0F4] bg-[#FCF8FF]'
              }`}
            >
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={googleDriveSyncEnabled}
                  onChange={(e) => handleToggleDrive(e.target.checked)}
                  className="mt-1 w-4 h-4 rounded accent-[#006E4C] cursor-pointer shrink-0"
                />
                <div className="min-w-0 space-y-1 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <HardDrive className="w-4 h-4 text-[#006E4C] shrink-0" />
                    <span className="font-bold text-sm text-[#1B1B24]">
                      {t('settings.google_optional.drive_title')}
                    </span>
                  </div>
                  <p className="text-xs text-[#464555] leading-relaxed">
                    {t('settings.google_optional.drive_desc')}
                  </p>
                </div>
              </label>

              <div className="flex flex-wrap items-center justify-between gap-2 pl-7 text-xs">
                {googleState.hasDriveScope ? (
                  <span className="inline-flex items-center gap-1 font-bold text-[#006E4C]">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{t('settings.google_optional.status_authorized')}</span>
                  </span>
                ) : (
                  <span className="text-[#646278] font-medium">
                    {googleDriveSyncEnabled
                      ? t('settings.google_optional.status_needs_auth')
                      : t('settings.google_optional.status_not_connected')}
                  </span>
                )}

                {googleDriveSyncEnabled && !googleState.hasDriveScope && (
                  <button
                    type="button"
                    onClick={() => onRequestGoogleScope('drive')}
                    disabled={googleState.isAuthorizing}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#006E4C] hover:bg-[#00553B] text-white font-bold transition-colors disabled:opacity-60 cursor-pointer"
                  >
                    {googleState.isAuthorizing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{t('settings.google_optional.connect_drive')}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Option B: Google Calendar Learning Log */}
            <div
              className={`rounded-2xl border-2 p-4 space-y-3 transition-all ${
                googleCalendarSyncEnabled
                  ? 'border-[#4F46E5] bg-[#F5F2FF]'
                  : 'border-[#E3E0F4] bg-[#FCF8FF]'
              }`}
            >
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={googleCalendarSyncEnabled}
                  onChange={(e) => handleToggleCalendar(e.target.checked)}
                  className="mt-1 w-4 h-4 rounded accent-[#3525CD] cursor-pointer shrink-0"
                />
                <div className="min-w-0 space-y-1 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Calendar className="w-4 h-4 text-[#3525CD] shrink-0" />
                    <span className="font-bold text-sm text-[#1B1B24]">
                      {t('settings.google_optional.calendar_title')}
                    </span>
                  </div>
                  <p className="text-xs text-[#464555] leading-relaxed">
                    {t('settings.google_optional.calendar_desc')}
                  </p>
                </div>
              </label>

              <div className="flex flex-wrap items-center justify-between gap-2 pl-7 text-xs">
                {googleState.hasCalendarScope ? (
                  <span className="inline-flex items-center gap-1 font-bold text-[#3525CD]">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{t('settings.google_optional.status_authorized')}</span>
                  </span>
                ) : (
                  <span className="text-[#646278] font-medium">
                    {googleCalendarSyncEnabled
                      ? t('settings.google_optional.status_needs_auth')
                      : t('settings.google_optional.status_not_connected')}
                  </span>
                )}

                {googleCalendarSyncEnabled && !googleState.hasCalendarScope && (
                  <button
                    type="button"
                    onClick={() => onRequestGoogleScope('calendar')}
                    disabled={googleState.isAuthorizing}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#3525CD] hover:bg-[#2A1CB3] text-white font-bold transition-colors disabled:opacity-60 cursor-pointer"
                  >
                    {googleState.isAuthorizing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{t('settings.google_optional.connect_calendar')}</span>
                  </button>
                )}
              </div>

              {googleCalendarSyncEnabled && (
                <div className="pl-7 pt-1 space-y-1.5">
                  <label className="text-xs font-bold text-[#464555] block">{t('settings.calendar_title')}</label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={calendarName}
                      onChange={(e) => {
                        const nextVal = e.target.value;
                        setCalendarName(nextVal);
                        setCalendarNameLocked(
                          Boolean(nextVal.trim()) && nextVal.trim() !== t('settings.calendar_default_name')
                        );
                      }}
                      placeholder={t('settings.calendar_placeholder')}
                      className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-[#C7C4D8] focus:border-[#4F46E5] outline-none bg-white text-xs sm:text-sm text-[#1B1B24]"
                    />
                    <button
                      type="button"
                      onClick={handleResetCalendarName}
                      className="px-2.5 py-2 text-xs font-bold text-[#3525CD] bg-white border border-[#D5CEFF] hover:bg-[#F2EFFF] rounded-xl transition-colors shrink-0 cursor-pointer"
                    >
                      {t('settings.reset_to_default')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* TIER 4: Collapsible Advanced Model Settings */}
        <section className="card-edtech rounded-3xl overflow-hidden">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            aria-expanded={showAdvanced}
            className="w-full p-5 sm:px-6 flex flex-wrap items-center justify-between gap-3 text-left hover:bg-[#FAF7FF] transition-colors cursor-pointer"
          >
            <div className="flex flex-wrap items-center gap-2.5 min-w-0">
              <Settings className="w-5 h-5 text-[#464555] shrink-0" />
              <span className="font-display font-bold text-base text-[#1B1B24]">
                {t('settings.tier4_title')}
              </span>
              <span className="text-xs font-medium px-3 py-1 rounded-full bg-[#F0ECF9] text-[#464555] truncate max-w-full">
                {geminiModel === AUTO_MODEL ? t('settings.auto_summary_short') : geminiModel}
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
            disabled={!apiKey.trim() || isSaving || keyStatus === 'verifying'}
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
