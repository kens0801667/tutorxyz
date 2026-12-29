import React, { useState } from 'react';
import {
  BookOpen,
  LogIn,
  Calendar,
  HardDrive,
  Globe,
  Loader2,
  AlertCircle,
  Sparkles,
  Volume2,
  ShieldCheck,
  Star,
  Mic,
  Key,
  Eye,
  EyeOff,
  ExternalLink,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ArrowRight,
  Lock,
  Cpu,
  Camera,
  PenTool,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ApiKeyStorageMode } from '../types';
import { validateGeminiApiKey, ClassifiedGeminiError } from '../services/gemini';
import { trackLanguageChange } from '../services/analytics';
import { VersionBadge } from './VersionBadge';
import { ApiErrorBanner } from './ApiErrorBanner';

interface Props {
  onStartWithApiKey: (apiKey: string, storageMode: ApiKeyStorageMode) => Promise<void> | void;
  onRestoreFromGoogle: () => void;
  isLoggingIn?: boolean;
  loginError?: string | null;
  initialApiKey?: string;
  initialStorageMode?: ApiKeyStorageMode;
}

export function LoginScreen({
  onStartWithApiKey,
  onRestoreFromGoogle,
  isLoggingIn = false,
  loginError = null,
  initialApiKey = '',
  initialStorageMode = 'local',
}: Props) {
  const { t, i18n } = useTranslation();
  const [apiKey, setApiKey] = useState(initialApiKey);
  const [showApiKey, setShowApiKey] = useState(false);
  const [sessionOnly, setSessionOnly] = useState(initialStorageMode === 'session');
  const [isValidating, setIsValidating] = useState(false);
  const [validationError, setValidationError] = useState<ClassifiedGeminiError | null>(null);
  const [showGuide, setShowGuide] = useState(false);

  const languages = [
    { code: 'zh-Hant', name: '繁體中文' },
    { code: 'zh-Hans', name: '简体中文' },
    { code: 'ko', name: '한국어' },
    { code: 'ja', name: '日本語' },
    { code: 'es', name: 'Español' },
    { code: 'fr', name: 'Français' },
    { code: 'de', name: 'Deutsch' },
  ];

  const activeLanguage = languages.some((lang) => lang.code === (i18n.resolvedLanguage || i18n.language))
    ? i18n.resolvedLanguage || i18n.language
    : 'zh-Hant';

  const handleLanguageChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newLang = e.target.value;
    i18n.changeLanguage(newLang);
    trackLanguageChange(newLang, 'login');
  };

  const handleContinue = async () => {
    const trimmed = apiKey.trim();
    if (!trimmed || isValidating) return;

    setValidationError(null);
    setIsValidating(true);
    try {
      const result = await validateGeminiApiKey(trimmed);
      if (!result.valid) {
        setValidationError(
          result.error || {
            category: 'invalid_api_key',
            isExternalLimit: true,
            rawMessage: 'Invalid API key',
          }
        );
        return;
      }
      await onStartWithApiKey(trimmed, sessionOnly ? 'session' : 'local');
    } finally {
      setIsValidating(false);
    }
  };

  const apiUsageItems = [
    { icon: Sparkles, key: 'vocab', color: 'text-[#3525CD] bg-[#F2EFFF] border-[#DFD8FF]' },
    { icon: Camera, key: 'ocr', color: 'text-[#7C3AED] bg-[#F5F3FF] border-[#DDD6FE]' },
    { icon: Volume2, key: 'tts', color: 'text-[#D97706] bg-[#FFF4EC] border-[#FFD7B8]' },
    { icon: Mic, key: 'speaking', color: 'text-[#006E4C] bg-[#E6FBF0] border-[#BEFFDC]' },
    { icon: PenTool, key: 'written', color: 'text-[#2563EB] bg-[#EFF6FF] border-[#BFDBFE]' },
  ];

  return (
    <div className="min-h-screen bg-[#FCF8FF] text-[#1B1B24] flex flex-col">
      {/* Unified Top Bar */}
      <header className="w-full bg-white/90 backdrop-blur-md border-b border-[#E3E0F4] sticky top-0 z-20">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#4F46E5] to-[#3525CD] text-white flex items-center justify-center shadow-sm shrink-0">
              <BookOpen className="w-5 h-5" />
            </div>
            <div className="flex items-baseline gap-2 min-w-0">
              <span className="font-display font-extrabold text-lg sm:text-xl text-[#1B1B24] tracking-tight">
                {t('login.title')}
              </span>
              <span className="hidden sm:inline text-sm font-medium text-[#464555] truncate">
                · {t('login.subtitle')}
              </span>
            </div>
          </div>

          <div className="relative inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#F5F2FF] rounded-full border border-[#D5CEFF] text-[#1B1B24] hover:border-[#4F46E5] transition-colors text-xs sm:text-sm font-semibold shrink-0">
            <Globe className="w-4 h-4 text-[#3525CD] shrink-0" />
            <select
              id="language-selector"
              aria-label={t('login.language_label')}
              value={activeLanguage}
              onChange={handleLanguageChange}
              className="bg-transparent border-none outline-none cursor-pointer pr-1 py-0.5 text-[#1B1B24] max-w-[120px]"
            >
              {languages.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-10 flex flex-col justify-center gap-8 sm:gap-10">
        {/* Hero Grid: API Key Direct Start Left + Teacher Gemini Preview Right */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-7 lg:gap-9 items-start">
          <div className="lg:col-span-7 space-y-5 text-left">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F2EFFF] text-[#3525CD] text-xs font-bold border border-[#DFD8FF]">
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span>{t('login.badge_audience')}</span>
              </span>
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#E6FBF0] text-[#003825] text-xs font-bold border border-[#BEFFDC]">
                <ShieldCheck className="w-3.5 h-3.5 text-[#006E4C] shrink-0" />
                <span>{t('onboarding.no_login_badge')}</span>
              </span>
            </div>

            <div className="space-y-2">
              <h1 className="font-display text-3xl sm:text-4xl lg:text-5xl font-extrabold text-[#1B1B24] tracking-tight leading-[1.18]">
                {t('login.subtitle')}
              </h1>
              <p className="text-[#464555] text-sm sm:text-base leading-relaxed max-w-xl">
                {t('login.description')}
              </p>
            </div>

            {/* Direct API Key Entry Card */}
            <div className="card-edtech rounded-3xl p-5 sm:p-6 space-y-4">
              {/* Free Key Reassurance Callout */}
              <div className="flex items-start gap-2.5 px-3.5 py-3 rounded-2xl bg-[#E6FBF0] border border-[#A7F3D0] text-[#003825] text-xs sm:text-sm leading-relaxed">
                <CheckCircle2 className="w-4 h-4 text-[#006E4C] shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <p className="font-bold">{t('onboarding.free_key_title')}</p>
                  <p className="text-xs opacity-90">{t('onboarding.free_key_desc')}</p>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="onboarding-api-key" className="text-sm font-bold text-[#1B1B24] flex items-center gap-1.5">
                    <Key className="w-4 h-4 text-[#3525CD]" />
                    <span>{t('settings.api_key_title')}</span>
                  </label>
                  <a
                    href="https://aistudio.google.com/app/apikey"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-bold text-[#3525CD] hover:underline"
                  >
                    <span>{t('onboarding.get_free_key_link')}</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>

                <div className="relative">
                  <input
                    id="onboarding-api-key"
                    type={showApiKey ? 'text' : 'password'}
                    value={apiKey}
                    onChange={(e) => {
                      setApiKey(e.target.value);
                      if (validationError) setValidationError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && apiKey.trim() && !isValidating) {
                        e.preventDefault();
                        void handleContinue();
                      }
                    }}
                    placeholder={t('settings.api_key_placeholder')}
                    autoComplete="off"
                    className="w-full pl-4 pr-12 py-3.5 rounded-2xl border-2 border-[#D8D4EB] bg-[#FCF8FF] focus:bg-white focus:border-[#4F46E5] focus:ring-4 focus:ring-[#4F46E5]/15 transition-all outline-none font-code text-sm sm:text-base text-[#1B1B24]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowApiKey((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 w-9 h-9 rounded-xl text-[#464555] hover:bg-[#F0ECF9] flex items-center justify-center transition-colors cursor-pointer"
                    aria-label={showApiKey ? t('settings.hide_key') : t('settings.show_key')}
                  >
                    {showApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>

                {/* Session-only storage checkbox */}
                <label className="flex items-start gap-2.5 pt-1 cursor-pointer select-none text-xs sm:text-sm text-[#464555]">
                  <input
                    type="checkbox"
                    checked={sessionOnly}
                    onChange={(e) => setSessionOnly(e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded accent-[#3525CD] cursor-pointer shrink-0"
                  />
                  <span>
                    <strong className="text-[#1B1B24] font-semibold">{t('onboarding.session_only_label')}</strong>
                    <span className="block text-xs text-[#646278] mt-0.5">
                      {sessionOnly ? t('onboarding.session_only_active_hint') : t('onboarding.local_storage_hint')}
                    </span>
                  </span>
                </label>
              </div>

              {validationError && (
                <ApiErrorBanner error={validationError} onDismiss={() => setValidationError(null)} compact />
              )}

              {/* Primary CTA */}
              <button
                type="button"
                onClick={handleContinue}
                disabled={!apiKey.trim() || isValidating}
                className="btn-tactile-primary w-full py-3.5 px-6 rounded-2xl font-bold text-base sm:text-lg disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                {isValidating ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                    <span>{t('onboarding.verifying_key')}</span>
                  </>
                ) : (
                  <>
                    <span>{t('onboarding.start_button')}</span>
                    <ArrowRight className="w-5 h-5 shrink-0" />
                  </>
                )}
              </button>

              {/* Collapsible 3-step Free Key Guide */}
              <div className="border-t border-[#ECE8F8] pt-3">
                <button
                  type="button"
                  onClick={() => setShowGuide((v) => !v)}
                  aria-expanded={showGuide}
                  className="w-full flex items-center justify-between gap-2 text-xs sm:text-sm font-bold text-[#3525CD] hover:text-[#2A1CB3] cursor-pointer"
                >
                  <span>{t('onboarding.how_to_get_key_title')}</span>
                  {showGuide ? <ChevronUp className="w-4 h-4 shrink-0" /> : <ChevronDown className="w-4 h-4 shrink-0" />}
                </button>
                {showGuide && (
                  <ol className="mt-2.5 space-y-1.5 text-xs text-[#464555] list-decimal list-inside bg-[#F8F6FF] p-3.5 rounded-xl border border-[#E3E0F4] leading-relaxed">
                    <li>{t('onboarding.guide_step_1')}</li>
                    <li>{t('onboarding.guide_step_2')}</li>
                    <li>{t('onboarding.guide_step_3')}</li>
                  </ol>
                )}
              </div>

              {/* Optional Google Restore Divider */}
              <div className="border-t border-[#ECE8F8] pt-3.5 space-y-2.5">
                {loginError && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 text-left px-3.5 py-2.5 rounded-xl bg-[#FFF4EC] border border-[#FFD7B8] text-[#6E3900] text-xs sm:text-sm font-medium"
                  >
                    <AlertCircle className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
                    <span>{loginError}</span>
                  </div>
                )}

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <span className="text-xs text-[#646278] flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 shrink-0" />
                    <span>{t('onboarding.google_optional_prompt')}</span>
                  </span>
                  <button
                    type="button"
                    data-testid="google-restore-btn"
                    onClick={onRestoreFromGoogle}
                    disabled={isLoggingIn}
                    className="btn-tactile-outline inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-bold disabled:opacity-60 cursor-pointer shrink-0"
                  >
                    {isLoggingIn ? (
                      <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                    ) : (
                      <LogIn className="w-4 h-4 shrink-0" />
                    )}
                    <span>{isLoggingIn ? t('login.logging_in') : t('onboarding.google_restore_button')}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Right Column: Teacher Gemini Preview + Privacy Trust */}
          <div className="lg:col-span-5 space-y-4">
            <div className="card-edtech rounded-3xl p-5 sm:p-6 bg-gradient-to-br from-[#F7F4FF] via-white to-[#FCF8FF] space-y-4">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-full bg-gradient-to-br from-[#4F46E5] to-[#7C3AED] text-white flex items-center justify-center shadow-sm">
                    <Mic className="w-4 h-4" />
                  </div>
                  <span className="font-bold text-sm text-[#1B1B24]">{t('login.preview_title')}</span>
                </div>
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FFEDE3] text-[#6E3900] text-xs font-bold">
                  <Star className="w-3 h-3 fill-[#FE932C] text-[#FE932C]" />
                  {t('login.preview_streak')}
                </span>
              </div>

              <div className="bg-white rounded-2xl border border-[#E3E0F4] p-5 shadow-sm space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="px-2.5 py-0.5 rounded-full bg-[#F2EFFF] text-[#3525CD] text-xs font-bold">n.</span>
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#BEFFDC] text-[#003825] text-xs font-bold">
                    <Volume2 className="w-3 h-3" />
                    {t('login.preview_ai_badge')}
                  </span>
                </div>

                <div>
                  <div className="font-display text-3xl font-extrabold text-[#1B1B24] tracking-tight">library</div>
                  <div className="font-code text-xs text-[#464555] mt-0.5">li · bra · ry · /ˈlaɪ.brer.i/</div>
                  <div className="text-lg font-bold text-[#3525CD] mt-1">{t('login.preview_word_meaning')}</div>
                </div>

                <div className="flex flex-wrap gap-2 pt-1">
                  <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#F2EFFF] text-[#3525CD] border border-[#D5CEFF] text-xs font-bold">
                    <Volume2 className="w-3.5 h-3.5" />
                    {t('learning.pronounce')}
                  </span>
                  <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#FFF4EC] text-[#6E3900] border border-[#FFD7B8] text-xs font-bold">
                    <Sparkles className="w-3.5 h-3.5 text-[#FE932C]" />
                    {t('learning.explanation')}
                  </span>
                </div>
              </div>

              <p className="text-xs text-[#464555] leading-relaxed">{t('onboarding.local_privacy_note')}</p>
            </div>

            {/* Optional Google Enhancements Preview */}
            <div className="card-edtech rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex items-center gap-2 text-xs sm:text-sm font-bold text-[#1B1B24]">
                <ShieldCheck className="w-4 h-4 text-[#3525CD] shrink-0" />
                <span>{t('onboarding.google_optional_section_title')}</span>
              </div>
              <div className="space-y-2.5 text-xs text-[#464555]">
                <div className="flex items-start gap-2.5">
                  <HardDrive className="w-4 h-4 text-[#006E4C] shrink-0 mt-0.5" />
                  <p>
                    <strong className="text-[#1B1B24]">{t('onboarding.google_drive_short')}：</strong>
                    {t('onboarding.google_drive_short_desc')}
                  </p>
                </div>
                <div className="flex items-start gap-2.5">
                  <Calendar className="w-4 h-4 text-[#3525CD] shrink-0 mt-0.5" />
                  <p>
                    <strong className="text-[#1B1B24]">{t('onboarding.google_calendar_short')}：</strong>
                    {t('onboarding.google_calendar_short_desc')}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Transparent API Usage Breakdown */}
        <section className="space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[#1B1B24]">
              <Cpu className="w-5 h-5 text-[#3525CD] shrink-0" />
              <h2 className="font-display font-bold text-base sm:text-lg">{t('onboarding.api_usage_title')}</h2>
            </div>
            <span className="text-xs font-semibold text-[#464555]">{t('onboarding.api_usage_led_hint')}</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            {apiUsageItems.map(({ icon: Icon, key, color }) => (
              <div key={key} className="card-edtech rounded-2xl p-4 space-y-2">
                <div className={`w-8 h-8 rounded-xl border flex items-center justify-center ${color}`}>
                  <Icon className="w-4 h-4" />
                </div>
                <h3 className="font-bold text-xs sm:text-sm text-[#1B1B24]">
                  {t(`onboarding.api_usage.${key}.title`)}
                </h3>
                <p className="text-xs text-[#464555] leading-relaxed">{t(`onboarding.api_usage.${key}.desc`)}</p>
              </div>
            ))}
          </div>
        </section>
      </main>

      {/* Clean Footer */}
      <footer className="w-full bg-white border-t border-[#E3E0F4] py-5 px-4">
        <div className="max-w-5xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3 text-xs sm:text-sm">
          <div className="flex flex-wrap items-center justify-center gap-5 font-medium">
            <a href="/privacy.html" className="text-[#3525CD] hover:underline">
              {t('login.privacy')}
            </a>
            <a href="/terms.html" className="text-[#3525CD] hover:underline">
              {t('login.terms')}
            </a>
            <a href="mailto:support@tutorxyz.ken7.me" className="text-[#464555] hover:text-[#1B1B24]">
              {t('login.contact')}
            </a>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 text-[#464555] text-xs">
            <span>{t('login.copyright')}</span>
            <VersionBadge />
          </div>
        </div>
      </footer>
    </div>
  );
}
