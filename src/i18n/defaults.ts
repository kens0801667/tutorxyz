import zhHant from './locales/zh-Hant.json';
import zhHans from './locales/zh-Hans.json';
import ko from './locales/ko.json';
import ja from './locales/ja.json';
import es from './locales/es.json';
import fr from './locales/fr.json';
import de from './locales/de.json';

type LocaleBundle = typeof zhHant;

const LOCALE_BUNDLES: Record<string, LocaleBundle> = {
  'zh-Hant': zhHant,
  'zh-Hans': zhHans,
  ko,
  ja,
  es,
  fr,
  de,
};

function resolveLocaleBundle(lang: string): LocaleBundle {
  const raw = (lang || '').trim();
  if (LOCALE_BUNDLES[raw]) return LOCALE_BUNDLES[raw];
  const lower = raw.toLowerCase();
  if (lower.startsWith('zh-cn') || lower.startsWith('zh-hans')) return zhHans;
  if (lower.startsWith('zh')) return zhHant;
  if (lower.startsWith('ko')) return ko;
  if (lower.startsWith('ja')) return ja;
  if (lower.startsWith('es')) return es;
  if (lower.startsWith('fr')) return fr;
  if (lower.startsWith('de')) return de;
  return zhHant;
}

const ALL_BUNDLES = Object.values(LOCALE_BUNDLES);

const BUILTIN_LEVEL_SET = new Set<string>([
  ...ALL_BUNDLES.map((b) => (b.setup?.defaults?.level || '').trim()).filter(Boolean),
  // Legacy historical strings
  'Grade 7 Semester 1',
  '중학교 1학년 1學期',
]);

const BUILTIN_TOPIC_SET = new Set<string>([
  ...ALL_BUNDLES.map((b) => (b.setup?.defaults?.topic || '').trim()).filter(Boolean),
  // Legacy historical / typo strings
  'School Life & Stationery',
  '학교 生活과 文具類',
  'Schullalltag und Schreibwaren',
]);

const BUILTIN_CALENDAR_SET = new Set<string>(
  ALL_BUNDLES.map((b) => (b.settings?.calendar_default_name || '').trim()).filter(Boolean)
);

function findQuickTopicIndex(value: string): number {
  const trimmed = (value || '').trim();
  if (!trimmed) return -1;
  for (const bundle of ALL_BUNDLES) {
    const chips = bundle.setup?.quick_topics;
    if (!Array.isArray(chips)) continue;
    const idx = chips.findIndex((c) => c.trim() === trimmed);
    if (idx !== -1) return idx;
  }
  return -1;
}

export function isBuiltInLevel(value: string): boolean {
  const trimmed = (value || '').trim();
  return !trimmed || BUILTIN_LEVEL_SET.has(trimmed);
}

export function isBuiltInTopic(value: string): boolean {
  const trimmed = (value || '').trim();
  return !trimmed || BUILTIN_TOPIC_SET.has(trimmed) || findQuickTopicIndex(trimmed) !== -1;
}

export function isBuiltInCalendarName(value: string | undefined): boolean {
  const trimmed = (value || '').trim();
  return !trimmed || BUILTIN_CALENDAR_SET.has(trimmed);
}

export function getDefaultLevel(lang: string): string {
  return resolveLocaleBundle(lang).setup.defaults.level;
}

export function getDefaultTopic(lang: string): string {
  return resolveLocaleBundle(lang).setup.defaults.topic;
}

export function getDefaultCalendarName(lang: string): string {
  return resolveLocaleBundle(lang).settings.calendar_default_name;
}

/**
 * If `value` is empty or matches any of the 7 built-in default levels, returns `targetLang`'s default level.
 * Otherwise preserves the user's custom input verbatim.
 */
export function localizeDefaultLevel(value: string, targetLang: string): string {
  const trimmed = (value || '').trim();
  if (!trimmed || BUILTIN_LEVEL_SET.has(trimmed)) {
    return getDefaultLevel(targetLang);
  }
  return value;
}

/**
 * If `value` is empty or matches any of the 7 built-in default topics or 4 quick-pick chips,
 * translates it cleanly to `targetLang`. Custom user topics are preserved verbatim.
 */
export function localizeDefaultTopic(value: string, targetLang: string): string {
  const trimmed = (value || '').trim();
  if (!trimmed || BUILTIN_TOPIC_SET.has(trimmed)) {
    return getDefaultTopic(targetLang);
  }
  const chipIdx = findQuickTopicIndex(trimmed);
  if (chipIdx !== -1) {
    const targetBundle = resolveLocaleBundle(targetLang);
    const targetChips = targetBundle.setup?.quick_topics;
    if (Array.isArray(targetChips) && targetChips[chipIdx]) {
      return targetChips[chipIdx];
    }
    return getDefaultTopic(targetLang);
  }
  return value;
}

/**
 * Resolves the effective Google Calendar name:
 * - If locked (user already synced with it or manually customized it), keeps the saved name across language switches.
 * - Otherwise, if empty or any built-in localized default, follows `targetLang`'s default calendar name.
 */
export function resolveEffectiveCalendarName(
  calendarName: string | undefined,
  calendarNameLocked: boolean | undefined,
  targetLang: string
): string {
  const trimmed = (calendarName || '').trim();
  if (calendarNameLocked && trimmed) {
    return trimmed;
  }
  if (!trimmed || BUILTIN_CALENDAR_SET.has(trimmed)) {
    return getDefaultCalendarName(targetLang);
  }
  return trimmed;
}
