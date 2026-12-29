import React, { useEffect } from 'react';
import {
  ArrowLeft,
  Calendar,
  HardDrive,
  ShieldCheck,
  ExternalLink,
  Sparkles,
  Camera,
  Volume2,
  Mic,
  PenTool,
  Globe,
  AlertTriangle,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { trackLanguageChange } from '../services/analytics';

export type InfoGuideSection = 'google' | 'key' | 'usage';

interface Props {
  initialSection?: InfoGuideSection;
  returnTo?: 'login' | 'settings';
  onBack: () => void;
}

const LANGUAGES = [
  { code: 'zh-Hant', name: '繁體中文' },
  { code: 'zh-Hans', name: '简体中文' },
  { code: 'ko', name: '한국어' },
  { code: 'ja', name: '日本語' },
  { code: 'es', name: 'Español' },
  { code: 'fr', name: 'Français' },
  { code: 'de', name: 'Deutsch' },
];

export function InfoGuideScreen({ initialSection, returnTo = 'login', onBack }: Props) {
  const { t, i18n } = useTranslation();

  const activeLanguage = LANGUAGES.some((lang) => lang.code === (i18n.resolvedLanguage || i18n.language))
    ? i18n.resolvedLanguage || i18n.language
    : 'zh-Hant';

  const scrollToSection = (section: InfoGuideSection) => {
    const el = document.getElementById(`info-${section}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  useEffect(() => {
    if (!initialSection) {
      window.scrollTo({ top: 0 });
      return;
    }
    const timer = setTimeout(() => {
      scrollToSection(initialSection);
    }, 60);
    return () => clearTimeout(timer);
  }, [initialSection]);

  const apiUsageItems = [
    { icon: Sparkles, key: 'vocab', color: 'text-[#3525CD] bg-[#F2EFFF] border-[#DFD8FF]' },
    { icon: Camera, key: 'ocr', color: 'text-[#7C3AED] bg-[#F5F3FF] border-[#DDD6FE]' },
    { icon: Volume2, key: 'tts', color: 'text-[#D97706] bg-[#FFF4EC] border-[#FFD7B8]' },
    { icon: Mic, key: 'speaking', color: 'text-[#006E4C] bg-[#E6FBF0] border-[#BEFFDC]' },
    { icon: PenTool, key: 'written', color: 'text-[#2563EB] bg-[#EFF6FF] border-[#BFDBFE]' },
  ];

  const backLabel = returnTo === 'settings' ? t('info_page.back_settings') : t('info_page.back_home');

  return (
    <div className="min-h-screen bg-[#FCF8FF] text-[#1B1B24] flex flex-col">
      {/* Sticky Header with Back + Section Jump Pills */}
      <header className="w-full bg-white/95 backdrop-blur-md border-b border-[#E3E0F4] sticky top-0 z-20">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onBack}
              data-testid="info-guide-back-btn"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-[#F5F2FF] hover:bg-[#E7E1FF] text-[#3525CD] border border-[#D5CEFF] text-xs sm:text-sm font-bold transition-colors shrink-0 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4 shrink-0" />
              <span>{backLabel}</span>
            </button>
            <h1 className="font-display font-extrabold text-base sm:text-lg text-[#1B1B24] truncate">
              {t('info_page.title')}
            </h1>
          </div>

          <div className="flex items-center gap-2">
            {/* Desktop Jump Pills */}
            <nav className="hidden md:flex items-center gap-1.5" aria-label={t('info_page.title')}>
              <button
                type="button"
                data-testid="info-nav-google"
                onClick={() => scrollToSection('google')}
                className={`px-3 py-1.5 rounded-full text-xs font-bold transition-colors cursor-pointer ${
                  initialSection === 'google'
                    ? 'bg-[#F2EFFF] text-[#3525CD] border border-[#D5CEFF]'
                    : 'text-[#464555] hover:bg-[#F5F2FF] hover:text-[#3525CD]'
                }`}
              >
                {t('info_page.nav_google')}
              </button>
              <button
                type="button"
                data-testid="info-nav-key"
                onClick={() => scrollToSection('key')}
                className={`px-3 py-1.5 rounded-full text-xs font-bold transition-colors cursor-pointer ${
                  initialSection === 'key'
                    ? 'bg-[#F2EFFF] text-[#3525CD] border border-[#D5CEFF]'
                    : 'text-[#464555] hover:bg-[#F5F2FF] hover:text-[#3525CD]'
                }`}
              >
                {t('info_page.nav_key')}
              </button>
              <button
                type="button"
                data-testid="info-nav-usage"
                onClick={() => scrollToSection('usage')}
                className={`px-3 py-1.5 rounded-full text-xs font-bold transition-colors cursor-pointer ${
                  initialSection === 'usage'
                    ? 'bg-[#F2EFFF] text-[#3525CD] border border-[#D5CEFF]'
                    : 'text-[#464555] hover:bg-[#F5F2FF] hover:text-[#3525CD]'
                }`}
              >
                {t('info_page.nav_usage')}
              </button>
            </nav>

            <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-[#F5F2FF] rounded-full border border-[#D5CEFF] text-[#1B1B24] text-xs font-semibold shrink-0">
              <Globe className="w-3.5 h-3.5 text-[#3525CD] shrink-0" />
              <select
                data-testid="info-guide-lang-select"
                aria-label={t('login.language_label')}
                value={activeLanguage}
                onChange={(e) => {
                  const nextLang = e.target.value;
                  i18n.changeLanguage(nextLang);
                  trackLanguageChange(nextLang, 'info_guide');
                }}
                className="bg-transparent border-none outline-none cursor-pointer pr-0.5 max-w-[96px] text-[#1B1B24]"
              >
                {LANGUAGES.map((lang) => (
                  <option key={lang.code} value={lang.code}>
                    {lang.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Mobile Quick Jump Bar */}
        <div className="md:hidden px-4 pb-2.5 flex items-center gap-1.5 overflow-x-auto">
          <button
            type="button"
            onClick={() => scrollToSection('google')}
            className="px-3 py-1 rounded-full bg-[#F5F2FF] text-[#3525CD] border border-[#DFD8FF] text-xs font-bold whitespace-nowrap cursor-pointer"
          >
            {t('info_page.nav_google')}
          </button>
          <button
            type="button"
            onClick={() => scrollToSection('key')}
            className="px-3 py-1 rounded-full bg-[#F5F2FF] text-[#3525CD] border border-[#DFD8FF] text-xs font-bold whitespace-nowrap cursor-pointer"
          >
            {t('info_page.nav_key')}
          </button>
          <button
            type="button"
            onClick={() => scrollToSection('usage')}
            className="px-3 py-1 rounded-full bg-[#F5F2FF] text-[#3525CD] border border-[#DFD8FF] text-xs font-bold whitespace-nowrap cursor-pointer"
          >
            {t('info_page.nav_usage')}
          </button>
        </div>
      </header>

      {/* Clean Dedicated Reading Content */}
      <main className="flex-1 w-full max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        {/* Section 1: Why Google Sign-In? */}
        <section id="info-google" className="scroll-mt-24 card-edtech rounded-3xl p-5 sm:p-7 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display font-extrabold text-lg sm:text-xl text-[#1B1B24]">
              {t('info_page.sec1_title')}
            </h2>
            <span className="inline-flex items-center px-3 py-1 rounded-full bg-[#E6FBF0] text-[#003825] border border-[#A7F3D0] text-xs font-bold">
              {t('info_page.sec1_badge')}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <div className="rounded-2xl bg-[#F8F6FF] border border-[#E3E0F4] p-4 sm:p-5 flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-xl bg-white border border-[#DFD8FF] text-[#006E4C] flex items-center justify-center shrink-0">
                <HardDrive className="w-5 h-5" />
              </div>
              <div className="space-y-1 min-w-0">
                <h3 className="font-bold text-sm sm:text-base text-[#1B1B24]">
                  {t('settings.google_optional.drive_title')}
                </h3>
                <p className="text-xs sm:text-sm text-[#464555] leading-relaxed">
                  {t('settings.google_optional.drive_desc')}
                </p>
              </div>
            </div>

            <div className="rounded-2xl bg-[#F8F6FF] border border-[#E3E0F4] p-4 sm:p-5 flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-xl bg-white border border-[#DFD8FF] text-[#3525CD] flex items-center justify-center shrink-0">
                <Calendar className="w-5 h-5" />
              </div>
              <div className="space-y-1 min-w-0">
                <h3 className="font-bold text-sm sm:text-base text-[#1B1B24]">
                  {t('settings.google_optional.calendar_title')}
                </h3>
                <p className="text-xs sm:text-sm text-[#464555] leading-relaxed">
                  {t('settings.google_optional.calendar_desc')}
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Section 2: Why Gemini API Key & Free 3-Step Guide */}
        <section id="info-key" className="scroll-mt-24 card-edtech rounded-3xl p-5 sm:p-7 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <h2 className="font-display font-extrabold text-lg sm:text-xl text-[#1B1B24]">
              {t('info_page.sec2_title')}
            </h2>
            <a
              href="https://aistudio.google.com/app/apikey"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#F2EFFF] hover:bg-[#E5DFFF] text-[#3525CD] border border-[#D5CEFF] text-xs font-bold transition-colors shrink-0"
            >
              <span>{t('settings.get_key')}</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>

          <div className="flex items-start gap-2.5 px-4 py-3 rounded-2xl bg-[#E6FBF0] border border-[#A7F3D0] text-[#003825] text-xs sm:text-sm font-semibold leading-relaxed">
            <ShieldCheck className="w-4 h-4 text-[#006E4C] shrink-0 mt-0.5" />
            <span>{t('info_page.sec2_reassure')}</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {[
              { n: 1, title: t('info_page.step1_title'), desc: t('onboarding.guide_step_1') },
              { n: 2, title: t('info_page.step2_title'), desc: t('onboarding.guide_step_2') },
              { n: 3, title: t('info_page.step3_title'), desc: t('onboarding.guide_step_3') },
            ].map((step) => (
              <div key={step.n} className="rounded-2xl bg-[#F8F6FF] border border-[#E3E0F4] p-4 space-y-1.5">
                <span className="inline-block text-[11px] font-extrabold text-[#3525CD] uppercase tracking-wide">
                  {t('info_page.step_badge', { n: step.n })}
                </span>
                <h3 className="font-bold text-sm text-[#1B1B24]">{step.title}</h3>
                <p className="text-xs text-[#464555] leading-relaxed">{step.desc}</p>
              </div>
            ))}
          </div>

          <div className="flex items-start gap-2.5 px-4 py-3 rounded-2xl bg-[#FFF4EC] border border-[#FFD7B8] text-[#6E3900] text-xs leading-relaxed">
            <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
            <span>{t('settings.cost_alert.quota_note')}</span>
          </div>
        </section>

        {/* Section 3: Transparent API Usage Breakdown & Live LED */}
        <section id="info-usage" className="scroll-mt-24 card-edtech rounded-3xl p-5 sm:p-7 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display font-extrabold text-lg sm:text-xl text-[#1B1B24]">
              {t('info_page.sec3_title')}
            </h2>
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F5F2FF] border border-[#DFD8FF] text-[#464555] text-xs font-bold">
              <span className="w-2 h-2 rounded-full bg-[#10B981]" />
              <span>{t('info_page.led_pill')}</span>
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            {apiUsageItems.map(({ icon: Icon, key, color }) => (
              <div key={key} className="rounded-2xl bg-[#F8F6FF] border border-[#E3E0F4] p-4 space-y-2">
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

        {/* Bottom Back CTA */}
        <div className="flex justify-center pt-2 pb-4">
          <button
            type="button"
            data-testid="info-guide-bottom-back-btn"
            onClick={onBack}
            className="btn-tactile-primary inline-flex items-center gap-2 px-7 py-3 rounded-2xl text-sm sm:text-base font-bold cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{backLabel}</span>
          </button>
        </div>
      </main>
    </div>
  );
}
