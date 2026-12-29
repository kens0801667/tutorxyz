import React, { useState, useEffect } from 'react';
import {
  BookOpen,
  Globe,
  Loader2,
  AlertCircle,
  Sparkles,
  Volume2,
  Mic,
  Key,
  Eye,
  EyeOff,
  ArrowRight,
  Camera,
  PenTool,
  HelpCircle,
  Check,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ApiKeyStorageMode } from '../types';
import { validateGeminiApiKey, ClassifiedGeminiError } from '../services/gemini';
import { trackLanguageChange } from '../services/analytics';
import { VersionBadge } from './VersionBadge';
import { ApiErrorBanner } from './ApiErrorBanner';
import type { InfoGuideSection } from './InfoGuideScreen';

interface Props {
  onStartWithApiKey: (apiKey: string, storageMode: ApiKeyStorageMode) => Promise<void> | void;
  onStartWithGoogleSync: (optionalApiKey: string) => void;
  onOpenInfoGuide?: (section: InfoGuideSection) => void;
  isLoggingIn?: boolean;
  loginError?: string | null;
  googleFallbackToken?: number;
  initialApiKey?: string;
  initialStorageMode?: ApiKeyStorageMode;
}

export function LoginScreen({
  onStartWithApiKey,
  onStartWithGoogleSync,
  onOpenInfoGuide,
  isLoggingIn = false,
  loginError = null,
  googleFallbackToken = 0,
  initialApiKey = '',
  initialStorageMode = 'local',
}: Props) {
  const { t, i18n } = useTranslation();
  const [apiKey, setApiKey] = useState(initialApiKey);
  const [showApiKey, setShowApiKey] = useState(false);
  const [sessionOnly, setSessionOnly] = useState(initialStorageMode === 'session');
  const [syncGoogle, setSyncGoogle] = useState(initialStorageMode !== 'session');
  const [isValidating, setIsValidating] = useState(false);
  const [validationError, setValidationError] = useState<ClassifiedGeminiError | null>(null);

  // Automatically uncheck Google Sync when OAuth popup is cancelled / closed / blocked
  useEffect(() => {
    if (googleFallbackToken > 0) {
      setSyncGoogle(false);
    }
  }, [googleFallbackToken]);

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

  const handleToggleSyncGoogle = (checked: boolean) => {
    setSyncGoogle(checked);
    if (checked) {
      setSessionOnly(false);
    }
  };

  const handleToggleSessionOnly = (checked: boolean) => {
    setSessionOnly(checked);
    if (checked) {
      setSyncGoogle(false);
    }
  };

  const handlePrimaryAction = async () => {
    const trimmed = apiKey.trim();

    if (syncGoogle) {
      if (isLoggingIn || isValidating) return;
      setValidationError(null);
      // Must be called synchronously inside user click handler so browser popup blockers allow OAuth
      onStartWithGoogleSync(trimmed);
      return;
    }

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

  const isPrimaryDisabled = syncGoogle ? isLoggingIn || isValidating : !apiKey.trim() || isValidating;

  const features = [
    {
      icon: Camera,
      text: t('landing.feature_1'),
      short: t('landing.feature_1_short'),
      chipColor: 'bg-[#F2EFFF] text-[#3525CD] border-[#DFD8FF]',
    },
    {
      icon: Mic,
      text: t('landing.feature_2'),
      short: t('landing.feature_2_short'),
      chipColor: 'bg-[#E6FBF0] text-[#003825] border-[#BEFFDC]',
    },
    {
      icon: PenTool,
      text: t('landing.feature_3'),
      short: t('landing.feature_3_short'),
      chipColor: 'bg-[#FFF4EC] text-[#6E3900] border-[#FFD7B8]',
    },
  ];

  return (
    <div className="min-h-screen bg-[#FCF8FF] text-[#1B1B24] flex flex-col">
      {/* Unified Minimal Top Bar */}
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

      {/* Main Content: Single-Viewport Feature Showcase + Unified-CTA Start Card (V5 Option A) */}
      <main className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-6 py-6 sm:py-10 flex items-center">
        <div className="w-full grid grid-cols-1 lg:grid-cols-12 gap-7 lg:gap-10 items-center">
          {/* Left Column: App Feature Showcase */}
          <section className="lg:col-span-6 space-y-5 text-left">
            <div className="space-y-3">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F2EFFF] text-[#3525CD] text-xs font-bold border border-[#DFD8FF]">
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span>{t('login.badge_audience')}</span>
              </span>

              <h1 className="font-display text-3xl sm:text-4xl lg:text-[42px] font-extrabold text-[#1B1B24] tracking-tight leading-[1.15]">
                {t('login.subtitle')}
              </h1>
              <p className="text-[#464555] text-sm sm:text-base leading-relaxed max-w-lg">
                {t('landing.subtitle_short')}
              </p>
            </div>

            {/* Mobile: Compact Feature Pills */}
            <div className="flex flex-wrap gap-2 lg:hidden">
              {features.map(({ icon: Icon, short, chipColor }, idx) => (
                <span
                  key={idx}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-bold ${chipColor}`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{short}</span>
                </span>
              ))}
            </div>

            {/* Desktop: 3 Scannable App Feature Highlights */}
            <ul className="hidden lg:block space-y-2.5">
              {features.map(({ icon: Icon, text, chipColor }, idx) => (
                <li key={idx} className="flex items-center gap-3 text-sm font-bold text-[#1B1B24]">
                  <span className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 ${chipColor}`}>
                    <Icon className="w-4 h-4" />
                  </span>
                  <span>{text}</span>
                </li>
              ))}
            </ul>

            {/* Desktop: Compact Teacher Gemini Preview */}
            <div className="hidden lg:block card-edtech rounded-3xl p-4 bg-gradient-to-br from-[#F7F4FF] via-white to-[#FCF8FF]">
              <div className="bg-white rounded-2xl border border-[#E3E0F4] p-4 flex items-center justify-between gap-4">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#4F46E5] to-[#7C3AED] text-white flex items-center justify-center shadow-sm shrink-0">
                    <Mic className="w-6 h-6" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-baseline gap-2">
                      <span className="font-display text-2xl font-extrabold text-[#1B1B24]">library</span>
                      <span className="text-sm font-bold text-[#3525CD]">{t('login.preview_word_meaning')}</span>
                    </div>
                    <div className="font-code text-xs text-[#464555]">li · bra · ry · /ˈlaɪ.brer.i/</div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#F2EFFF] text-[#3525CD] border border-[#D5CEFF] text-xs font-bold">
                    <Volume2 className="w-3.5 h-3.5" />
                    <span>{t('learning.pronounce')}</span>
                  </span>
                  <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#FFF4EC] text-[#6E3900] border border-[#FFD7B8] text-xs font-bold">
                    <Sparkles className="w-3.5 h-3.5 text-[#FE932C]" />
                    <span>{t('learning.explanation')}</span>
                  </span>
                </div>
              </div>
            </div>
          </section>

          {/* Right Column: V5 Option A — Single Primary CTA + Default-Checked Google Sync Toggle */}
          <section className="lg:col-span-6">
            <div className="card-edtech rounded-3xl p-5 sm:p-7 space-y-4">
              {/* 1. Gemini API Key Input */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="onboarding-api-key"
                    className="font-display font-bold text-sm sm:text-base text-[#1B1B24] flex items-center gap-1.5"
                  >
                    <Key className="w-4 h-4 text-[#3525CD] shrink-0" />
                    <span>{t('settings.api_key_title')}</span>
                  </label>
                  {onOpenInfoGuide && (
                    <button
                      type="button"
                      data-testid="why-key-link"
                      onClick={() => onOpenInfoGuide('key')}
                      className="inline-flex items-center gap-1 text-xs font-bold text-[#3525CD] hover:underline cursor-pointer"
                    >
                      <HelpCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{t('landing.why_key_link')}</span>
                    </button>
                  )}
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
                      if (e.key === 'Enter' && !isPrimaryDisabled) {
                        e.preventDefault();
                        void handlePrimaryAction();
                      }
                    }}
                    placeholder={t('settings.api_key_placeholder')}
                    autoComplete="off"
                    className="w-full pl-4 pr-12 py-3.5 rounded-2xl border-2 border-[#D8D4EB] bg-[#FCF8FF] focus:bg-white focus:border-[#4F46E5] focus:ring-4 focus:ring-[#4F46E5]/15 transition-all outline-none font-code text-sm sm:text-base text-[#1B1B24]"
                  />
                  <button
                    type="button"
                    data-testid="onboarding-toggle-key-visibility"
                    onClick={() => setShowApiKey((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 w-9 h-9 rounded-xl text-[#464555] hover:bg-[#F0ECF9] flex items-center justify-center transition-colors cursor-pointer"
                    aria-label={showApiKey ? t('settings.hide_key') : t('settings.show_key')}
                  >
                    {showApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>

                {syncGoogle && (
                  <p className="text-xs text-[#646278] font-medium pl-1">{t('landing.key_optional_drive_hint')}</p>
                )}
              </div>

              {/* 2. Highlighted Default-Checked Google Sync Option Card */}
              <div
                className={`rounded-2xl border-2 p-3.5 sm:p-4 transition-all ${
                  syncGoogle
                    ? 'border-[#4F46E5] bg-[#F5F2FF] shadow-xs'
                    : 'border-[#E3E0F4] bg-[#FCF8FF] hover:border-[#C7C4D8]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <label className="flex items-start gap-3 cursor-pointer flex-1 min-w-0 select-none">
                    <span
                      className={`mt-0.5 w-5 h-5 rounded-full flex items-center justify-center border-2 transition-colors shrink-0 ${
                        syncGoogle
                          ? 'bg-[#3525CD] border-[#3525CD] text-white'
                          : 'bg-white border-[#C7C4D8] text-transparent'
                      }`}
                    >
                      <Check className="w-3.5 h-3.5 stroke-[3]" />
                    </span>
                    <input
                      type="checkbox"
                      data-testid="sync-google-checkbox"
                      checked={syncGoogle}
                      onChange={(e) => handleToggleSyncGoogle(e.target.checked)}
                      className="sr-only"
                    />
                    <span className="min-w-0 space-y-0.5">
                      <span
                        className={`block font-display font-bold text-sm sm:text-base ${
                          syncGoogle ? 'text-[#3525CD]' : 'text-[#1B1B24]'
                        }`}
                      >
                        {t('landing.sync_google_title')}
                      </span>
                      <span className="block text-xs text-[#464555] leading-snug">
                        {t('landing.sync_google_desc')}
                      </span>
                    </span>
                  </label>

                  {onOpenInfoGuide && (
                    <button
                      type="button"
                      data-testid="why-google-link"
                      onClick={() => onOpenInfoGuide('google')}
                      className="hidden sm:inline-flex items-center gap-1 text-xs font-bold text-[#3525CD] hover:underline shrink-0 pt-0.5 cursor-pointer"
                    >
                      <HelpCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{t('landing.why_google_link')}</span>
                    </button>
                  )}
                </div>

                {onOpenInfoGuide && (
                  <div className="sm:hidden pl-8 pt-2">
                    <button
                      type="button"
                      onClick={() => onOpenInfoGuide('google')}
                      className="inline-flex items-center gap-1 text-xs font-bold text-[#3525CD] hover:underline cursor-pointer"
                    >
                      <HelpCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{t('landing.why_google_link')}</span>
                    </button>
                  </div>
                )}
              </div>

              {/* 3. Subtle Secondary Session-Only Checkbox */}
              <label className="inline-flex items-center gap-2 cursor-pointer select-none text-xs sm:text-sm text-[#464555] font-medium pl-1">
                <input
                  type="checkbox"
                  data-testid="onboarding-session-only"
                  checked={sessionOnly}
                  onChange={(e) => handleToggleSessionOnly(e.target.checked)}
                  className="w-4 h-4 rounded accent-[#3525CD] cursor-pointer shrink-0"
                />
                <span>{t('landing.session_short')}</span>
              </label>

              {/* Inline Fallback / Validation Feedback */}
              {loginError && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 text-left px-3.5 py-2.5 rounded-xl bg-[#FFF4EC] border border-[#FFD7B8] text-[#6E3900] text-xs sm:text-sm font-medium leading-relaxed"
                >
                  <AlertCircle className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
                  <span>{loginError}</span>
                </div>
              )}

              {validationError && (
                <ApiErrorBanner error={validationError} onDismiss={() => setValidationError(null)} compact />
              )}

              {/* 4. ONE Single Primary Tactile CTA (dynamically reflects Google sync checkbox) */}
              <button
                type="button"
                data-testid="onboarding-start-btn"
                onClick={handlePrimaryAction}
                disabled={isPrimaryDisabled}
                className="btn-tactile-primary w-full py-4 px-6 rounded-2xl font-bold text-base sm:text-lg disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                {isLoggingIn ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                    <span>{t('login.logging_in')}</span>
                  </>
                ) : isValidating ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                    <span>{t('onboarding.verifying_key')}</span>
                  </>
                ) : (
                  <>
                    <span>{syncGoogle ? t('landing.cta_with_google') : t('landing.cta_without_google')}</span>
                    <ArrowRight className="w-5 h-5 shrink-0" />
                  </>
                )}
              </button>
            </div>
          </section>
        </div>
      </main>

      {/* Clean Minimal Footer */}
      <footer className="w-full bg-white border-t border-[#E3E0F4] py-4 px-4">
        <div className="max-w-5xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3 text-xs sm:text-sm">
          <div className="flex flex-wrap items-center justify-center gap-5 font-medium">
            {onOpenInfoGuide && (
              <button
                type="button"
                data-testid="landing-info-footer-link"
                onClick={() => onOpenInfoGuide('google')}
                className="text-[#3525CD] hover:underline font-bold cursor-pointer"
              >
                {t('landing.info_footer_link')}
              </button>
            )}
            <a href="/privacy.html" className="text-[#464555] hover:text-[#3525CD]">
              {t('login.privacy')}
            </a>
            <a href="/terms.html" className="text-[#464555] hover:text-[#3525CD]">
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
