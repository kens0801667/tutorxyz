import React from 'react';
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
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { trackLanguageChange } from '../services/analytics';
import { VersionBadge } from './VersionBadge';

interface Props {
  onLogin: () => void;
  isLoggingIn?: boolean;
  loginError?: string | null;
}

export function LoginScreen({ onLogin, isLoggingIn = false, loginError = null }: Props) {
  const { t, i18n } = useTranslation();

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
      <main className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-12 flex flex-col justify-center gap-8 sm:gap-10">
        {/* Hero Grid: Warm Editorial Left + Teacher Gemini Companion Preview Right */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
          <div className="lg:col-span-7 space-y-5 text-left">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F2EFFF] text-[#3525CD] text-xs font-bold border border-[#DFD8FF]">
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span>{t('login.badge_audience')}</span>
              </span>
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#FFEDE3] text-[#6E3900] text-xs font-bold border border-[#FFD7B8]">
                <Star className="w-3.5 h-3.5 fill-[#FE932C] text-[#FE932C] shrink-0" />
                <span>{t('login.badge_daily')}</span>
              </span>
            </div>

            <div className="space-y-2.5">
              <h1 className="font-display text-3xl sm:text-5xl font-extrabold text-[#1B1B24] tracking-tight leading-[1.2]">
                {t('login.subtitle')}
              </h1>
              <p className="text-[#464555] text-base sm:text-lg leading-relaxed max-w-xl">
                {t('login.description')}
              </p>
            </div>

            <div className="pt-2 space-y-3">
              {loginError && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 text-left px-4 py-3 rounded-2xl bg-[#FFF4EC] border border-[#FFD7B8] text-[#6E3900] text-sm font-medium"
                >
                  <AlertCircle className="w-5 h-5 text-[#D97706] shrink-0 mt-0.5" />
                  <span>{loginError}</span>
                </div>
              )}

              {/* Primary CTA — first button[type="button"] on page for clean keyboard focus & E2E */}
              <button
                type="button"
                onClick={onLogin}
                disabled={isLoggingIn}
                className="btn-tactile-primary inline-flex items-center justify-center gap-3 px-6 sm:px-8 py-4 rounded-2xl font-bold text-base sm:text-lg disabled:opacity-70 disabled:cursor-wait w-full sm:w-auto min-w-[240px] cursor-pointer whitespace-normal text-center leading-snug"
                aria-label={isLoggingIn ? t('login.logging_in') : t('login.cta_button')}
              >
                {isLoggingIn ? (
                  <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                ) : (
                  <LogIn className="w-5 h-5 shrink-0" />
                )}
                <span>{isLoggingIn ? t('login.logging_in') : t('login.cta_button')}</span>
              </button>

              <p className="text-[#464555] text-xs sm:text-sm font-medium">
                {t('login.no_signup_hint')}
              </p>
              <p className="text-[#646278] text-xs">{t('login.agreement')}</p>
            </div>
          </div>

          {/* Teacher Gemini Interactive-Feel Companion Preview Card (pure CSS/Lucide, zero external assets) */}
          <div className="lg:col-span-5">
            <div className="card-edtech rounded-3xl p-5 sm:p-6 bg-gradient-to-br from-[#F7F4FF] via-white to-[#FCF8FF] space-y-4">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-full bg-gradient-to-br from-[#4F46E5] to-[#7C3AED] text-white flex items-center justify-center shadow-sm">
                    <Mic className="w-4 h-4" />
                  </div>
                  <span className="font-bold text-sm text-[#1B1B24]">{t('login.preview_title')}</span>
                </div>
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FFEDE3] text-[#6E3900] text-xs font-bold">
                  <Sparkles className="w-3 h-3 text-[#FE932C]" />
                  {t('login.preview_streak')}
                </span>
              </div>

              <div className="bg-white rounded-2xl border border-[#E3E0F4] p-5 shadow-sm space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="px-2.5 py-0.5 rounded-full bg-[#F2EFFF] text-[#3525CD] text-xs font-bold">
                    n.
                  </span>
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#BEFFDC] text-[#003825] text-xs font-bold">
                    <Volume2 className="w-3 h-3" />
                    {t('login.preview_ai_badge')}
                  </span>
                </div>

                <div>
                  <div className="font-display text-3xl font-extrabold text-[#1B1B24] tracking-tight">
                    library
                  </div>
                  <div className="font-code text-xs text-[#464555] mt-0.5">
                    li · bra · ry · /ˈlaɪ.brer.i/
                  </div>
                  <div className="text-lg font-bold text-[#3525CD] mt-1">
                    {t('login.preview_word_meaning')}
                  </div>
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
            </div>
          </div>
        </section>

        {/* Parent Trust Section */}
        <section className="space-y-4">
          <div className="flex items-center gap-2 text-[#1B1B24]">
            <ShieldCheck className="w-5 h-5 text-[#3525CD] shrink-0" />
            <h2 className="font-display font-bold text-base sm:text-lg">{t('login.why_google_title')}</h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="card-edtech rounded-2xl p-5 flex gap-4 items-start">
              <div className="p-2.5 bg-[#F2EFFF] text-[#3525CD] rounded-xl shrink-0 border border-[#E0D9FF]">
                <Calendar className="w-5 h-5" />
              </div>
              <div className="space-y-1 min-w-0">
                <h3 className="font-bold text-[#1B1B24] text-sm sm:text-base">{t('login.calendar_title')}</h3>
                <p className="text-[#464555] text-xs sm:text-sm leading-relaxed">{t('login.calendar_desc')}</p>
              </div>
            </div>

            <div className="card-edtech rounded-2xl p-5 flex gap-4 items-start">
              <div className="p-2.5 bg-[#E6FBF0] text-[#006E4C] rounded-xl shrink-0 border border-[#BEFFDC]">
                <HardDrive className="w-5 h-5" />
              </div>
              <div className="space-y-1 min-w-0">
                <h3 className="font-bold text-[#1B1B24] text-sm sm:text-base">{t('login.drive_title')}</h3>
                <p className="text-[#464555] text-xs sm:text-sm leading-relaxed">{t('login.drive_desc')}</p>
              </div>
            </div>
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
