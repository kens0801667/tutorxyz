import React, { useState, useEffect, useRef } from 'react';
import {
  Key,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Calendar,
  HardDrive,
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
  RefreshCw,
  LogOut,
  Trash2,
  HelpCircle,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  AppConfig,
  ApiKeyStorageMode,
  AudioEngineMode,
  SpeakingEngineMode,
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
import type { InfoGuideSection } from './InfoGuideScreen';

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
  onOpenInfoGuide?: (section: InfoGuideSection) => void;
  initialConfig?: Partial<AppConfig>;
  googleState: GoogleConnectionState;
  onRequestGoogleScope: (scope: 'drive' | 'calendar') => void;
  onDisconnectGoogle: () => void;
}

export function ApiKeySetupScreen({
  onSave,
  onCancel,
  onClearApiKey,
  onOpenInfoGuide,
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

  const [teacherStyle] = useState<TeacherStyle>(initialConfig?.teacherStyle || 'enthusiastic');
  const [teacherVoice, setTeacherVoice] = useState<TeacherVoice>(
    initialConfig?.teacherVoice || getDefaultVoiceForStyle(initialConfig?.teacherStyle || 'enthusiastic')
  );

  const [geminiModel, setGeminiModel] = useState(initialConfig?.geminiModel || AUTO_MODEL);
  const [geminiLiveModel, setGeminiLiveModel] = useState(initialConfig?.geminiLiveModel || AUTO_MODEL);
  const [audioEngine, setAudioEngine] = useState<AudioEngineMode>(initialConfig?.audioEngine || 'ai');
  const [speakingEngine, setSpeakingEngine] = useState<SpeakingEngineMode>(
    initialConfig?.speakingEngine === 'cloud-proxy' ? 'cloud-proxy' : 'gemini'
  );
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
        speakingEngine,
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
      {/* Compact Header */}
      <header className="bg-white/95 backdrop-blur-md border-b border-[#E3E0F4] sticky top-0 z-20">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 h-15 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {onCancel && (
              <button
                type="button"
                data-testid="settings-back-btn"
                onClick={onCancel}
                className="w-9 h-9 rounded-full bg-[#F5F2FF] text-[#3525CD] hover:bg-[#E7E1FF] flex items-center justify-center transition-colors shrink-0 cursor-pointer"
                aria-label={t('settings.cancel')}
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            <h1 className="font-display text-lg sm:text-xl font-extrabold text-[#1B1B24] truncate">
              {t('settings.title')}
            </h1>
          </div>

          <div className="flex items-center gap-2">
            {onOpenInfoGuide && (
              <button
                type="button"
                data-testid="settings-help-btn"
                onClick={() => onOpenInfoGuide('key')}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-bold text-[#3525CD] bg-[#F5F2FF] hover:bg-[#EAE4FF] transition-colors cursor-pointer"
              >
                <HelpCircle className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">{t('settings.quota_help_link')}</span>
              </button>
            )}
            {onCancel && (
              <button
                type="button"
                data-testid="settings-close-btn"
                onClick={onCancel}
                className="p-2 text-[#464555] hover:text-[#1B1B24] hover:bg-[#F5F2FF] rounded-full transition-colors cursor-pointer"
                aria-label={t('settings.cancel')}
              >
                <X className="w-5 h-5" />
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Streamlined 3-Card Form (Zero Warning Walls, Zero Truncation) */}
      <form
        id="settings-form"
        onSubmit={(e) => {
          e.preventDefault();
          void handleSave();
        }}
        className="flex-1 w-full max-w-4xl mx-auto px-4 sm:px-6 py-5 sm:py-6 pb-24 space-y-4"
      >
        {/* CARD 1: Compact Gemini API Key + Segmented Storage Pill */}
        <section className="card-edtech rounded-3xl p-4 sm:p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 flex-wrap">
              <Key className="w-4 h-4 text-[#3525CD] shrink-0" />
              <h2 className="font-display font-bold text-sm sm:text-base text-[#1B1B24]">
                {t('settings.api_key_title')}
              </h2>
              {keyStatus === 'verifying' && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#F2EFFF] text-[#3525CD] text-xs font-bold">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>{t('onboarding.verifying_key')}</span>
                </span>
              )}
              {keyStatus === 'valid' && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#BEFFDC] text-[#003825] text-xs font-bold">
                  <CheckCircle2 className="w-3 h-3" />
                  <span>{t('settings.valid_short')}</span>
                </span>
              )}
              {keyStatus === 'invalid' && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-red-100 text-[#991B1B] text-xs font-bold">
                  <AlertTriangle className="w-3 h-3" />
                  <span>{t('settings.invalid_key_badge')}</span>
                </span>
              )}
            </div>

            {/* Compact Segmented Storage Toggle (keeps real name="apiKeyStorageMode" radios for a11y & E2E) */}
            <div className="inline-flex bg-[#F0ECF9] p-0.5 rounded-full border border-[#DFDCF0] text-xs font-bold">
              <label
                className={`px-3 py-1 rounded-full cursor-pointer transition-all ${
                  apiKeyStorageMode === 'local'
                    ? 'bg-[#3525CD] text-white shadow-xs'
                    : 'text-[#464555] hover:text-[#1B1B24]'
                }`}
              >
                <input
                  type="radio"
                  name="apiKeyStorageMode"
                  checked={apiKeyStorageMode === 'local'}
                  onChange={() => setApiKeyStorageMode('local')}
                  className="sr-only"
                />
                <span>{t('settings.storage_local_short')}</span>
              </label>
              <label
                className={`px-3 py-1 rounded-full cursor-pointer transition-all ${
                  apiKeyStorageMode === 'session'
                    ? 'bg-[#3525CD] text-white shadow-xs'
                    : 'text-[#464555] hover:text-[#1B1B24]'
                }`}
              >
                <input
                  type="radio"
                  name="apiKeyStorageMode"
                  checked={apiKeyStorageMode === 'session'}
                  onChange={() => setApiKeyStorageMode('session')}
                  className="sr-only"
                />
                <span>{t('settings.storage_session_short')}</span>
              </label>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <div className="relative flex-1 min-w-0">
              <input
                data-testid="settings-api-key-input"
                type={showApiKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={t('settings.api_key_placeholder')}
                autoComplete="off"
                className="w-full pl-4 pr-11 py-3 rounded-2xl border-2 border-[#D8D4EB] bg-[#FCF8FF] focus:bg-white focus:border-[#4F46E5] focus:ring-4 focus:ring-[#4F46E5]/15 transition-all outline-none font-code text-sm text-[#1B1B24]"
              />
              <button
                type="button"
                data-testid="settings-toggle-key-visibility"
                onClick={() => setShowApiKey((v) => !v)}
                className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-xl text-[#464555] hover:bg-[#F0ECF9] flex items-center justify-center transition-colors cursor-pointer"
                aria-label={showApiKey ? t('settings.hide_key') : t('settings.show_key')}
              >
                {showApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                data-testid="settings-reverify-btn"
                onClick={handleManualVerify}
                disabled={!apiKey.trim() || keyStatus === 'verifying'}
                className="btn-tactile-outline flex-1 sm:flex-none px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-40 cursor-pointer"
                aria-label={t('settings.reverify_key')}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${keyStatus === 'verifying' ? 'animate-spin' : ''}`} />
                <span>{t('settings.reverify_short')}</span>
              </button>

              {onClearApiKey && initialConfig?.geminiApiKey && (
                <button
                  type="button"
                  data-testid="settings-clear-key-btn"
                  onClick={onClearApiKey}
                  className="p-2.5 rounded-xl text-[#BA1A1A] hover:bg-red-50 border border-red-200 transition-colors cursor-pointer"
                  title={t('settings.clear_local_key')}
                  aria-label={t('settings.clear_local_key')}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {keyError && <ApiErrorBanner error={keyError} compact />}
        </section>

        {/* CARD 2: Clean 6-Voice Selector (Zero Truncation) + Volume */}
        <section className="card-edtech rounded-3xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-baseline gap-2 flex-wrap">
              <h2 className="font-display font-bold text-sm sm:text-base text-[#1B1B24]">
                {t('settings.voice_section_title')}
              </h2>
              <span className="text-xs text-[#646278] font-medium">
                {t('settings.voice_free_preview_short')}
              </span>
            </div>

            <div
              className="inline-flex bg-[#F0ECF9] p-0.5 rounded-full border border-[#DFDCF0] text-xs font-bold"
              role="group"
              aria-label={t('settings.model_config.flashcard_voice_label')}
            >
              <button
                type="button"
                data-testid="settings-engine-ai"
                onClick={() => setAudioEngine('ai')}
                className={`px-3 py-1 rounded-full flex items-center gap-1 transition-all cursor-pointer ${
                  audioEngine === 'ai' ? 'bg-[#3525CD] text-white shadow-xs' : 'text-[#464555] hover:text-[#1B1B24]'
                }`}
                title={t('learning.voice_ai_hint')}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{t('learning.voice_ai')}</span>
              </button>
              <button
                type="button"
                data-testid="settings-engine-browser"
                onClick={() => setAudioEngine('browser')}
                className={`px-3 py-1 rounded-full flex items-center gap-1 transition-all cursor-pointer ${
                  audioEngine === 'browser' ? 'bg-[#006E4C] text-white shadow-xs' : 'text-[#464555] hover:text-[#1B1B24]'
                }`}
                title={t('learning.voice_fast_hint')}
              >
                <Zap className="w-3.5 h-3.5" />
                <span>{t('learning.voice_fast')}</span>
              </button>
            </div>
          </div>

          <div
            className="grid grid-cols-2 lg:grid-cols-3 gap-2.5"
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
                  className={`p-3 rounded-2xl border-2 text-left transition-all cursor-pointer flex items-center justify-between gap-2 ${
                    selected
                      ? 'border-[#4F46E5] bg-[#F5F2FF] shadow-xs ring-2 ring-[#4F46E5]/10'
                      : 'border-[#E3E0F4] bg-white hover:border-[#C7C4D8]'
                  }`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className={`font-display font-bold text-sm ${selected ? 'text-[#3525CD]' : 'text-[#1B1B24]'}`}>
                      {voice}
                    </div>
                    <p className="text-[11px] sm:text-xs text-[#464555] leading-snug">
                      {t(`settings.voices.${voice}.desc`)}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => playVoicePreview(voice, e)}
                    className={`inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-xl border text-xs font-bold transition-colors shrink-0 cursor-pointer ${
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
                    <span className="hidden sm:inline">
                      {isPlayingThis ? t('learning.shortcuts.stop') : t('settings.preview_voice')}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>

          {/* Slim Volume Bar */}
          <div className="bg-[#F5F2FF] rounded-2xl px-4 py-3 border border-[#E3E0F4] flex items-center gap-3">
            <Volume2 className="w-4 h-4 text-[#3525CD] shrink-0" />
            <input
              type="range"
              data-testid="settings-volume-slider"
              min="0"
              max="100"
              value={volume}
              onChange={(e) => setVolume(parseInt(e.target.value, 10))}
              aria-label={t('settings.model_config.volume_label')}
              className="flex-1 h-2 bg-[#DFDCF0] rounded-full appearance-none cursor-pointer accent-[#3525CD]"
            />
            <span className="font-code text-xs sm:text-sm font-bold text-[#3525CD] min-w-[38px] text-right">
              {volume}%
            </span>
            <button
              type="button"
              data-testid="settings-volume-test-btn"
              onClick={() => playVoicePreview(teacherVoice)}
              className="btn-tactile-outline px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 cursor-pointer"
            >
              {t('settings.test_short')}
            </button>
          </div>
        </section>

        {/* CARD 3: Slim Google Cloud Toggles + Collapsible Advanced Models */}
        <section className="card-edtech rounded-3xl p-4 sm:p-5 space-y-3.5">
          {googleState.authError && (
            <div
              role="alert"
              className="flex items-start gap-2 px-3.5 py-2.5 rounded-xl bg-[#FFF4EC] border border-[#FFD7B8] text-[#6E3900] text-xs font-medium"
            >
              <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
              <span>{googleState.authError}</span>
            </div>
          )}

          {/* 2 Slim Independent Google Checkboxes */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div
              className={`rounded-2xl border px-3.5 py-3 flex items-center justify-between gap-2 transition-colors ${
                googleDriveSyncEnabled ? 'border-[#006E4C] bg-[#F2FCF7]' : 'border-[#E3E0F4] bg-[#FCF8FF]'
              }`}
            >
              <label className="flex items-center gap-2.5 cursor-pointer min-w-0 flex-1">
                <input
                  type="checkbox"
                  data-testid="settings-drive-checkbox"
                  checked={googleDriveSyncEnabled}
                  onChange={(e) => handleToggleDrive(e.target.checked)}
                  className="w-4 h-4 rounded accent-[#006E4C] cursor-pointer shrink-0"
                />
                <HardDrive className="w-4 h-4 text-[#006E4C] shrink-0" />
                <span className="font-bold text-xs sm:text-sm text-[#1B1B24] truncate">
                  {t('settings.cloud_drive_short')}
                </span>
              </label>

              {googleState.hasDriveScope ? (
                <CheckCircle2 className="w-4 h-4 text-[#006E4C] shrink-0" />
              ) : googleDriveSyncEnabled ? (
                <button
                  type="button"
                  onClick={() => onRequestGoogleScope('drive')}
                  disabled={googleState.isAuthorizing}
                  className="px-2.5 py-1 rounded-lg bg-[#006E4C] text-white text-[11px] font-bold shrink-0 cursor-pointer"
                >
                  {t('settings.google_optional.connect_drive')}
                </button>
              ) : null}
            </div>

            <div
              className={`rounded-2xl border px-3.5 py-3 space-y-2.5 transition-colors ${
                googleCalendarSyncEnabled ? 'border-[#4F46E5] bg-[#F5F2FF]' : 'border-[#E3E0F4] bg-[#FCF8FF]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-2.5 cursor-pointer min-w-0 flex-1">
                  <input
                    type="checkbox"
                    data-testid="settings-calendar-checkbox"
                    checked={googleCalendarSyncEnabled}
                    onChange={(e) => handleToggleCalendar(e.target.checked)}
                    className="w-4 h-4 rounded accent-[#3525CD] cursor-pointer shrink-0"
                  />
                  <Calendar className="w-4 h-4 text-[#3525CD] shrink-0" />
                  <span className="font-bold text-xs sm:text-sm text-[#1B1B24] truncate">
                    {t('settings.cloud_calendar_short')}
                  </span>
                </label>

                {googleState.hasCalendarScope ? (
                  <CheckCircle2 className="w-4 h-4 text-[#3525CD] shrink-0" />
                ) : googleCalendarSyncEnabled ? (
                  <button
                    type="button"
                    onClick={() => onRequestGoogleScope('calendar')}
                    disabled={googleState.isAuthorizing}
                    className="px-2.5 py-1 rounded-lg bg-[#3525CD] text-white text-[11px] font-bold shrink-0 cursor-pointer"
                  >
                    {t('settings.google_optional.connect_calendar')}
                  </button>
                ) : null}
              </div>

              {googleCalendarSyncEnabled && (
                <div className="flex gap-1.5 pt-0.5">
                  <input
                    type="text"
                    data-testid="settings-calendar-name-input"
                    value={calendarName}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setCalendarName(nextVal);
                      setCalendarNameLocked(
                        Boolean(nextVal.trim()) && nextVal.trim() !== t('settings.calendar_default_name')
                      );
                    }}
                    placeholder={t('settings.calendar_placeholder')}
                    className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-[#C7C4D8] focus:border-[#4F46E5] outline-none bg-white text-xs text-[#1B1B24]"
                  />
                  <button
                    type="button"
                    data-testid="settings-calendar-reset-btn"
                    onClick={handleResetCalendarName}
                    className="px-2 py-1.5 text-[11px] font-bold text-[#3525CD] bg-white border border-[#D5CEFF] hover:bg-[#F2EFFF] rounded-lg shrink-0 cursor-pointer"
                  >
                    {t('settings.reset_to_default')}
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Slim Collapsible Advanced Row */}
          <div className="border-t border-[#ECE8F8] pt-3 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              data-testid="settings-advanced-toggle"
              onClick={() => setShowAdvanced((v) => !v)}
              aria-expanded={showAdvanced}
              className="flex items-center gap-2 text-xs sm:text-sm font-bold text-[#464555] hover:text-[#3525CD] transition-colors cursor-pointer"
            >
              <Settings className="w-4 h-4 shrink-0" />
              <span>
                {t('settings.advanced_short')}（
                {geminiModel === AUTO_MODEL ? t('settings.auto_summary_short') : geminiModel}）
              </span>
              <span className="text-[#3525CD] inline-flex items-center gap-0.5 ml-1">
                <span>{showAdvanced ? t('settings.collapse_short') : t('settings.expand_short')}</span>
                {showAdvanced ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </span>
            </button>

            {googleState.isConnected && (
              <button
                type="button"
                onClick={onDisconnectGoogle}
                className="inline-flex items-center gap-1 text-xs font-bold text-[#BA1A1A] hover:underline cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>{t('settings.google_optional.disconnect')}</span>
              </button>
            )}
          </div>

          {showAdvanced && (
            <div className="pt-2 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                <div className="space-y-1">
                  <label className="text-xs font-bold text-[#464555]">
                    {t('settings.model_config.standard_label')}
                  </label>
                  <select
                    value={geminiModel}
                    onChange={(e) => setGeminiModel(e.target.value)}
                    disabled={isLoadingModels}
                    className="w-full px-3 py-2.5 rounded-xl border border-[#C7C4D8] focus:border-[#4F46E5] outline-none bg-white text-xs sm:text-sm text-[#1B1B24] disabled:bg-slate-100"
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
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold text-[#464555]">
                    {t('settings.model_config.live_label')}
                  </label>
                  <select
                    value={geminiLiveModel}
                    onChange={(e) => setGeminiLiveModel(e.target.value)}
                    disabled={isLoadingModels}
                    className="w-full px-3 py-2.5 rounded-xl border border-[#C7C4D8] focus:border-[#4F46E5] outline-none bg-white text-xs sm:text-sm text-[#1B1B24] disabled:bg-slate-100"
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

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-[#464555]">
                  {t('settings.speaking_engine.label', '口說測驗語音引擎（A/B 切換）')}
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    data-testid="settings-speaking-engine-gemini"
                    onClick={() => setSpeakingEngine('gemini')}
                    className={`px-3.5 py-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      speakingEngine === 'gemini'
                        ? 'border-[#4F46E5] bg-[#F5F2FF] text-[#3525CD]'
                        : 'border-[#D8D4EB] bg-white text-[#464555] hover:border-[#C7C4D8]'
                    }`}
                  >
                    <div className="text-xs sm:text-sm font-bold">
                      {t('settings.speaking_engine.gemini', 'Gemini Live（原架構）')}
                    </div>
                    <p className="text-[11px] opacity-80">
                      {t('settings.speaking_engine.gemini_desc', '使用個人 Gemini API Key 進行即時語音廣播與辨識')}
                    </p>
                  </button>
                  <button
                    type="button"
                    data-testid="settings-speaking-engine-cloud-proxy"
                    onClick={() => setSpeakingEngine('cloud-proxy')}
                    className={`px-3.5 py-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      speakingEngine === 'cloud-proxy'
                        ? 'border-[#006E4C] bg-[#F2FCF7] text-[#003825]'
                        : 'border-[#D8D4EB] bg-white text-[#464555] hover:border-[#C7C4D8]'
                    }`}
                  >
                    <div className="text-xs sm:text-sm font-bold">
                      {t('settings.speaking_engine.cloud_proxy', 'Cloud Speech Gateway（iPad 強化）')}
                    </div>
                    <p className="text-[11px] opacity-80">
                      {t('settings.speaking_engine.cloud_proxy_desc', '半雙工 MP3 播報＋Groq 精準拼字＋Azure 發音診斷')}
                    </p>
                  </button>
                </div>
              </div>

              {recommended && (
                <p className="font-code text-[11px] break-all text-[#464555] bg-[#F5F2FF] border border-[#E3E0F4] rounded-xl px-3 py-2">
                  Standard: {geminiModel === AUTO_MODEL ? recommended.standard : geminiModel} · Live:{' '}
                  {geminiLiveModel === AUTO_MODEL ? recommended.live : geminiLiveModel} · TTS: {recommended.tts}
                </p>
              )}

              <div className="flex justify-end">
                <VersionBadge showBuildTime />
              </div>
            </div>
          )}
        </section>
      </form>

      {/* Sticky Bottom Action Bar */}
      <div className="fixed bottom-0 inset-x-0 bg-white/95 backdrop-blur-md border-t border-[#E3E0F4] py-3 px-4 sm:px-6 z-20">
        <div className="max-w-4xl mx-auto flex items-center justify-end gap-3">
          {onCancel && (
            <button
              type="button"
              data-testid="settings-cancel-btn"
              onClick={onCancel}
              disabled={isSaving}
              className="btn-tactile-outline flex-1 sm:flex-none px-6 py-2.5 rounded-xl font-bold text-sm sm:text-base disabled:opacity-50 cursor-pointer"
            >
              {t('settings.cancel')}
            </button>
          )}
          <button
            type="submit"
            data-testid="settings-save-btn"
            form="settings-form"
            disabled={!apiKey.trim() || isSaving || keyStatus === 'verifying'}
            className="btn-tactile-primary flex-1 sm:flex-none px-8 py-2.5 rounded-xl font-bold text-sm sm:text-base disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
          >
            {isSaving ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>{t('settings.saving')}</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="w-4 h-4" />
                <span>{t('settings.save_short')}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
