import React, { useState } from 'react';
import {
  BookOpen,
  LogIn,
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
  onRestoreFromGoogle: () => void;
  onOpenInfoGuide?: (section: InfoGuideSection) => void;
  isLoggingIn?: boolean;
  loginError?: string | null;
  initialApiKey?: string;
  initialStorageMode?: ApiKeyStorageMode;
}

export function LoginScreen({
  onStartWithApiKey,
  onRestoreFromGoogle,
  onOpenInfoGuide,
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

      {/* Main Content: Single-Viewport Focused Feature Showcase + Guided Start Card */}
      <main className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-6 py-6 sm:py-10 flex items-center">
        <div className="w-full grid grid-cols-1 lg:grid-cols-12 gap-7 lg:gap-10 items-center">
          {/* Left Column: App Feature Value Prop + Compact Flashcard Preview */}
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

            {/* Desktop: Clean Compact Teacher Gemini Flashcard Preview */}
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

          {/* Right Column: Guided Start Card (Step 1 Google Sync -> Divider -> Step 2 Direct API Key) */}
          <section className="lg:col-span-6">
            <div className="card-edtech rounded-3xl p-5 sm:p-7 space-y-5">
              {/* Path 1: Gently Guided Google Sign-In First */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-display font-bold text-sm sm:text-base text-[#1B1B24]">
                    {t('landing.step1_title')}
                  </h2>
                  {onOpenInfoGuide && (
                    <button
                      type="button"
                      data-testid="why-google-link"
                      onClick={() => onOpenInfoGuide('google')}
                      className="inline-flex items-center gap-1 text-xs font-bold text-[#3525CD] hover:underline cursor-pointer"
                    >
                      <HelpCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{t('landing.why_google_link')}</span>
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  data-testid="google-restore-btn"
                  onClick={onRestoreFromGoogle}
                  disabled={isLoggingIn}
                  className="btn-tactile-soft-indigo w-full py-3.5 px-5 rounded-2xl font-bold text-sm sm:text-base inline-flex items-center justify-center gap-2.5 disabled:opacity-60 cursor-pointer"
                >
                  {isLoggingIn ? (
                    <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                  ) : (
                    <LogIn className="w-5 h-5 shrink-0" />
                  )}
                  <span>{isLoggingIn ? t('login.logging_in') : t('landing.step1_button')}</span>
                </button>

                <p className="text-center text-xs font-medium text-[#464555]">{t('landing.step1_hint')}</p>

                {loginError && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 text-left px-3.5 py-2.5 rounded-xl bg-[#FFF4EC] border border-[#FFD7B8] text-[#6E3900] text-xs sm:text-sm font-medium"
                  >
                    <AlertCircle className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
                    <span>{loginError}</span>
                  </div>
                )}
              </div>

              {/* Clean Divider */}
              <div className="relative flex items-center py-0.5">
                <div className="flex-1 border-t border-[#E3E0F4]" />
                <span className="px-3 text-xs font-semibold text-[#646278] text-center">
                  {t('landing.or_divider')}
                </span>
                <div className="flex-1 border-t border-[#E3E0F4]" />
              </div>

              {/* Path 2: Local-First Direct API Key */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="onboarding-api-key"
                    className="font-display font-bold text-sm sm:text-base text-[#1B1B24] flex items-center gap-1.5"
                  >
                    <Key className="w-4 h-4 text-[#3525CD] shrink-0" />
                    <span>{t('landing.step2_title')}</span>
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
                    data-testid="onboarding-toggle-key-visibility"
                    onClick={() => setShowApiKey((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 w-9 h-9 rounded-xl text-[#464555] hover:bg-[#F0ECF9] flex items-center justify-center transition-colors cursor-pointer"
                    aria-label={showApiKey ? t('settings.hide_key') : t('settings.show_key')}
                  >
                    {showApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>

                <label className="inline-flex items-center gap-2 cursor-pointer select-none text-xs sm:text-sm text-[#464555] font-medium">
                  <input
                    type="checkbox"
                    data-testid="onboarding-session-only"
                    checked={sessionOnly}
                    onChange={(e) => setSessionOnly(e.target.checked)}
                    className="w-4 h-4 rounded accent-[#3525CD] cursor-pointer shrink-0"
                  />
                  <span>{t('landing.session_short')}</span>
                </label>

                {validationError && (
                  <ApiErrorBanner error={validationError} onDismiss={() => setValidationError(null)} compact />
                )}

                <button
                  type="button"
                  data-testid="onboarding-start-btn"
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
                      <span>{t('landing.start_cta')}</span>
                      <ArrowRight className="w-5 h-5 shrink-0" />
                    </>
                  )}
                </button>
              </div>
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
