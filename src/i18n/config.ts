import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';

import zhHant from './locales/zh-Hant.json';
import zhHans from './locales/zh-Hans.json';
import ko from './locales/ko.json';
import ja from './locales/ja.json';
import es from './locales/es.json';
import fr from './locales/fr.json';
import de from './locales/de.json';

const resources = {
  'zh-Hant': { translation: zhHant },
  'zh-Hans': { translation: zhHans },
  ko: { translation: ko },
  ja: { translation: ja },
  es: { translation: es },
  fr: { translation: fr },
  de: { translation: de },
};

export function resolveEffectiveUiLanguage(lng?: string): string {
  if (!lng || lng.toLowerCase().startsWith('en')) {
    return 'zh-Hant';
  }
  return lng;
}

function syncDocumentMetadata(lng: string) {
  if (typeof document === 'undefined') return;
  const resolved = lng || 'zh-Hant';
  document.documentElement.lang = resolved;
  const title = i18n.t('login.title', { lng: resolved });
  const subtitle = i18n.t('login.subtitle', { lng: resolved });
  if (title && subtitle) {
    document.title = `${title} - ${subtitle}`;
  }
}

i18n.on('languageChanged', (lng) => {
  syncDocumentMetadata(lng);
});

i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources,
    fallbackLng: 'zh-Hant',
    interpolation: {
      escapeValue: false,
    },
    detection: {
      order: ['querystring', 'cookie', 'localStorage', 'sessionStorage', 'navigator', 'htmlTag', 'path', 'subdomain'],
      caches: ['localStorage', 'cookie'],
    },
  })
  .then(() => {
    // English vocabulary app for non-English learners: default English browsers to Traditional Chinese
    if (i18n.language.startsWith('en')) {
      i18n.changeLanguage('zh-Hant');
    } else {
      syncDocumentMetadata(i18n.resolvedLanguage || i18n.language);
    }
  });

export default i18n;
