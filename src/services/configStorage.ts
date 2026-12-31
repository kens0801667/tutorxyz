import {
  AppConfig,
  ApiKeyStorageMode,
  AudioEngineMode,
  SpeakingEngineMode,
  TeacherStyle,
  getDefaultVoiceForStyle,
  isTeacherVoice,
} from '../types';
import { isBuiltInCalendarName } from '../i18n/defaults';
import { AUTO_MODEL } from './gemini';

const CONFIG_PREFS_KEY = 'tutorxyz_local_config';
const API_KEY_STORAGE_KEY = 'tutorxyz_gemini_api_key';
const LEGACY_VOLUME_KEY = 'tutorxyz_volume';
const LEGACY_AUDIO_ENGINE_KEY = 'tutorxyz_audio_engine';
const LEGACY_CONFIG_FILENAME_KEY = 'tutorxyz_config_filename';

const DEFAULT_CONFIG_FILENAME = 'tutorxyz_config.json';

function safeGet(storage: Storage | undefined, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function safeSet(storage: Storage | undefined, key: string, value: string): void {
  try {
    storage?.setItem(key, value);
  } catch {
    // ignore quota / private browsing errors
  }
}

function safeRemove(storage: Storage | undefined, key: string): void {
  try {
    storage?.removeItem(key);
  } catch {
    // ignore
  }
}

export function normalizeAppConfig(raw: Partial<AppConfig> | null | undefined): AppConfig {
  const teacherStyle: TeacherStyle =
    raw?.teacherStyle === 'strict' ||
    raw?.teacherStyle === 'socratic' ||
    raw?.teacherStyle === 'humorous' ||
    raw?.teacherStyle === 'enthusiastic'
      ? raw.teacherStyle
      : 'enthusiastic';

  const teacherVoice = isTeacherVoice(raw?.teacherVoice)
    ? raw.teacherVoice
    : getDefaultVoiceForStyle(teacherStyle);

  const storageMode: ApiKeyStorageMode =
    raw?.apiKeyStorageMode === 'session' ? 'session' : 'local';

  const audioEngine: AudioEngineMode =
    raw?.audioEngine === 'browser' ? 'browser' : 'ai';

  const speakingEngine: SpeakingEngineMode =
    raw?.speakingEngine === 'cloud-proxy' ? 'cloud-proxy' : 'gemini';

  const volume =
    typeof raw?.volume === 'number' && !Number.isNaN(raw.volume)
      ? Math.max(0, Math.min(100, raw.volume))
      : 100;

  const rawCalendarName = typeof raw?.calendarName === 'string' ? raw.calendarName.trim() : '';
  // Treat a non-built-in custom calendar name as locked; otherwise respect explicit calendarNameLocked flag
  const calendarNameLocked =
    raw?.calendarNameLocked !== undefined
      ? Boolean(raw.calendarNameLocked) && Boolean(rawCalendarName)
      : Boolean(rawCalendarName) && !isBuiltInCalendarName(rawCalendarName);

  return {
    geminiApiKey: typeof raw?.geminiApiKey === 'string' ? raw.geminiApiKey.trim() : '',
    apiKeyStorageMode: storageMode,
    calendarName: calendarNameLocked ? rawCalendarName : '',
    calendarNameLocked,
    configFileName:
      typeof raw?.configFileName === 'string' && raw.configFileName.trim()
        ? raw.configFileName.trim()
        : DEFAULT_CONFIG_FILENAME,
    teacherStyle,
    teacherVoice,
    geminiModel: raw?.geminiModel || AUTO_MODEL,
    geminiLiveModel: raw?.geminiLiveModel || AUTO_MODEL,
    volume,
    audioEngine,
    speakingEngine,
    googleDriveSyncEnabled: Boolean(raw?.googleDriveSyncEnabled),
    googleCalendarSyncEnabled: Boolean(raw?.googleCalendarSyncEnabled),
  };
}

/**
 * Loads saved local preferences + API key (respecting local vs session storage mode).
 * Returns a normalized AppConfig; `geminiApiKey` may be empty if not set yet or if a session key expired.
 */
export function loadLocalConfig(): AppConfig {
  let parsedPrefs: Partial<AppConfig> = {};
  const rawJson = safeGet(typeof window !== 'undefined' ? window.localStorage : undefined, CONFIG_PREFS_KEY);
  if (rawJson) {
    try {
      parsedPrefs = JSON.parse(rawJson) as Partial<AppConfig>;
    } catch {
      parsedPrefs = {};
    }
  }

  // Merge legacy standalone keys if not present in unified config
  if (parsedPrefs.volume === undefined) {
    const legacyVol = safeGet(typeof window !== 'undefined' ? window.localStorage : undefined, LEGACY_VOLUME_KEY);
    if (legacyVol !== null) {
      const n = parseInt(legacyVol, 10);
      if (!Number.isNaN(n)) parsedPrefs.volume = n;
    }
  }
  if (!parsedPrefs.audioEngine) {
    const legacyEngine = safeGet(
      typeof window !== 'undefined' ? window.localStorage : undefined,
      LEGACY_AUDIO_ENGINE_KEY
    );
    if (legacyEngine === 'ai' || legacyEngine === 'browser') {
      parsedPrefs.audioEngine = legacyEngine;
    }
  }
  if (!parsedPrefs.configFileName) {
    const legacyFile = safeGet(
      typeof window !== 'undefined' ? window.localStorage : undefined,
      LEGACY_CONFIG_FILENAME_KEY
    );
    if (legacyFile) parsedPrefs.configFileName = legacyFile;
  }

  // Load API key from sessionStorage first (session mode), otherwise localStorage
  const sessionKey = safeGet(
    typeof window !== 'undefined' ? window.sessionStorage : undefined,
    API_KEY_STORAGE_KEY
  );
  const localKey = safeGet(
    typeof window !== 'undefined' ? window.localStorage : undefined,
    API_KEY_STORAGE_KEY
  );

  let effectiveKey = '';
  let effectiveMode: ApiKeyStorageMode =
    parsedPrefs.apiKeyStorageMode === 'session' ? 'session' : 'local';

  if (sessionKey) {
    effectiveKey = sessionKey;
    effectiveMode = 'session';
  } else if (effectiveMode === 'local' && localKey) {
    effectiveKey = localKey;
  }

  return normalizeAppConfig({
    ...parsedPrefs,
    geminiApiKey: effectiveKey,
    apiKeyStorageMode: effectiveMode,
  });
}

/**
 * Persists preferences to localStorage and stores the API key in either localStorage or sessionStorage
 * based on `config.apiKeyStorageMode`, ensuring the unused storage is scrubbed.
 */
export function saveLocalConfig(config: AppConfig): AppConfig {
  const normalized = normalizeAppConfig(config);
  if (typeof window === 'undefined') return normalized;

  const { geminiApiKey, ...prefsOnly } = normalized;
  safeSet(window.localStorage, CONFIG_PREFS_KEY, JSON.stringify(prefsOnly));
  safeSet(window.localStorage, LEGACY_VOLUME_KEY, String(normalized.volume ?? 100));
  safeSet(window.localStorage, LEGACY_AUDIO_ENGINE_KEY, normalized.audioEngine || 'ai');
  safeSet(window.localStorage, LEGACY_CONFIG_FILENAME_KEY, normalized.configFileName);

  if (normalized.apiKeyStorageMode === 'session') {
    safeRemove(window.localStorage, API_KEY_STORAGE_KEY);
    if (geminiApiKey) {
      safeSet(window.sessionStorage, API_KEY_STORAGE_KEY, geminiApiKey);
    } else {
      safeRemove(window.sessionStorage, API_KEY_STORAGE_KEY);
    }
  } else {
    safeRemove(window.sessionStorage, API_KEY_STORAGE_KEY);
    if (geminiApiKey) {
      safeSet(window.localStorage, API_KEY_STORAGE_KEY, geminiApiKey);
    } else {
      safeRemove(window.localStorage, API_KEY_STORAGE_KEY);
    }
  }

  return normalized;
}

export function clearLocalApiKey(): void {
  if (typeof window === 'undefined') return;
  safeRemove(window.localStorage, API_KEY_STORAGE_KEY);
  safeRemove(window.sessionStorage, API_KEY_STORAGE_KEY);
}
