import React, { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AppMode,
  Word,
  TestResult,
  AppConfig,
  ApiKeyStorageMode,
  getDefaultVoiceForStyle,
} from './types';
import { SetupScreen, SetupDraft } from './components/SetupScreen';
import { LoginScreen } from './components/LoginScreen';
import { InfoGuideScreen, InfoGuideSection } from './components/InfoGuideScreen';
import { VersionBadge } from './components/VersionBadge';
import { ApiActivityIndicator } from './components/ApiActivityIndicator';
import { BrandLogo } from './components/BrandLogo';
import type { CalendarSyncStatus } from './components/ReportScreen';
import { BookOpen, Mic, PenTool, BarChart, LogOut, Loader2, Settings, Globe, Check } from 'lucide-react';
import { useGoogleLogin, googleLogout } from '@react-oauth/google';
import { getOrCreateCalendar, addTestResultToCalendar } from './services/calendar';
import { getConfigFromDrive, saveConfigToDrive } from './services/drive';
import {
  loadLocalConfig,
  saveLocalConfig,
  clearLocalApiKey,
  normalizeAppConfig,
} from './services/configStorage';
import { resolveEffectiveCalendarName } from './i18n/defaults';
import {
  AUTO_MODEL,
  setGeminiApiKey,
  setGeminiModel,
  setGeminiLiveModel,
  resolveBestModels,
  validateGeminiApiKey,
  generateVocabulary,
  extractWordsFromImage,
  extractWordsFromText,
  isUserAbortedError,
  classifyGeminiError,
  ClassifiedGeminiError,
} from './services/gemini';
import { saveCustomList } from './services/history';
import { resolveEffectiveSpeakingEngine } from './services/speechBackend';
import {
  trackScreenView,
  trackAuthEvent,
  trackLanguageChange,
  trackConfigSaved,
  trackLessonStart,
  trackSessionReport,
  trackCalendarSyncRetry,
  setAnalyticsUserProperties,
} from './services/analytics';

const DEV_TOKEN_STORAGE_KEY = 'tutorxyz_dev_access_token';
const DEV_SCOPES_STORAGE_KEY = 'tutorxyz_dev_granted_scopes';
const LOGGED_OUT_FLAG_KEY = 'tutorxyz_logged_out';

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const CALENDAR_SCOPES =
  'https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/calendar.events';

const SUPPORTED_LANGUAGES = [
  { code: 'zh-Hant', name: '繁體中文' },
  { code: 'zh-Hans', name: '简体中文' },
  { code: 'ko', name: '한국어' },
  { code: 'ja', name: '日本語' },
  { code: 'es', name: 'Español' },
  { code: 'fr', name: 'Français' },
  { code: 'de', name: 'Deutsch' },
];

// Lazy-load secondary screens to keep initial bundle small and fast
const LearningScreen = lazy(() =>
  import('./components/LearningScreen').then((m) => ({ default: m.LearningScreen }))
);
const SpeakingScreen = lazy(() =>
  import('./components/SpeakingScreen').then((m) => ({ default: m.SpeakingScreen }))
);
const WrittenScreen = lazy(() =>
  import('./components/WrittenScreen').then((m) => ({ default: m.WrittenScreen }))
);
const MicCheckScreen = lazy(() =>
  import('./components/MicCheckScreen').then((m) => ({ default: m.MicCheckScreen }))
);
const ReportScreen = lazy(() =>
  import('./components/ReportScreen').then((m) => ({ default: m.ReportScreen }))
);
const ApiKeySetupScreen = lazy(() =>
  import('./components/ApiKeySetupScreen').then((m) => ({ default: m.ApiKeySetupScreen }))
);

interface PendingCalendarPayload {
  topic: string;
  finalScore: number;
  writtenScore: number;
  speakingScore: number;
  mistakes: string[];
  totalWords: number;
  totalSessionSec: number;
  level?: string;
  startTime: Date;
  endTime: Date;
}

type PendingGoogleAction =
  | null
  | { type: 'start_with_google' }
  | { type: 'restore_drive' }
  | { type: 'enable_drive' }
  | { type: 'enable_calendar' }
  | { type: 'sync_report' };

export default function App() {
  const { t, i18n } = useTranslation();
  const [mode, setMode] = useState<AppMode>('setup');
  const [words, setWords] = useState<Word[]>([]);
  const [speakingResults, setSpeakingResults] = useState<Partial<TestResult>[]>([]);
  const [writtenResults, setWrittenResults] = useState<Partial<TestResult>[]>([]);
  const [sessionInfo, setSessionInfo] = useState<{ topic: string; level: string } | null>(null);
  const [sessionStartTime, setSessionStartTime] = useState<Date | null>(null);

  // Local-first configuration: loads immediately without requiring Google sign-in
  const [appConfig, setAppConfig] = useState<AppConfig>(() => loadLocalConfig());
  const [isSessionActive, setIsSessionActive] = useState<boolean>(() => {
    try {
      if (typeof window !== 'undefined' && window.sessionStorage.getItem(LOGGED_OUT_FLAG_KEY) === '1') {
        return false;
      }
    } catch {
      // ignore storage access errors
    }
    const initial = loadLocalConfig();
    return Boolean(initial.geminiApiKey && initial.geminiApiKey.trim().length > 0);
  });
  const [showApiKeySetup, setShowApiKeySetup] = useState(false);
  const [infoGuideState, setInfoGuideState] = useState<{
    section: InfoGuideSection;
    returnTo: 'login' | 'settings';
  } | null>(null);

  // Optional Google OAuth state (never blocks the core app)
  const [accessToken, setAccessToken] = useState<string | null>(() =>
    import.meta.env.DEV ? sessionStorage.getItem(DEV_TOKEN_STORAGE_KEY) : null
  );
  const [grantedScopes, setGrantedScopes] = useState<string>(() =>
    import.meta.env.DEV ? sessionStorage.getItem(DEV_SCOPES_STORAGE_KEY) || '' : ''
  );
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [googleFallbackToken, setGoogleFallbackToken] = useState(0);
  const [isSyncingDrive, setIsSyncingDrive] = useState(false);

  const [calendarSyncStatus, setCalendarSyncStatus] = useState<CalendarSyncStatus>('idle');
  const [isGenerating, setIsGenerating] = useState(false);
  const [setupDraft, setSetupDraft] = useState<SetupDraft | null>(null);
  const [setupError, setSetupError] = useState<ClassifiedGeminiError | null>(null);

  const hasApiKey = Boolean(appConfig.geminiApiKey && appConfig.geminiApiKey.trim().length > 0);
  const isEnteredApp = hasApiKey && isSessionActive;

  // Sync active Gemini client config & resolve best models whenever API key or model pref changes
  useEffect(() => {
    if (!appConfig.geminiApiKey) return;
    setGeminiApiKey(appConfig.geminiApiKey);
    const standardPref = appConfig.geminiModel || AUTO_MODEL;
    const livePref = appConfig.geminiLiveModel || AUTO_MODEL;
    setGeminiModel(standardPref);
    setGeminiLiveModel(livePref);

    let active = true;
    resolveBestModels(appConfig.geminiApiKey, standardPref, livePref)
      .then((resolved) => {
        if (!active) return;
        setAnalyticsUserProperties({
          teacher_style: appConfig.teacherStyle,
          gemini_model: resolved.standard,
          gemini_live_model: resolved.live,
        });
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [appConfig.geminiApiKey, appConfig.geminiModel, appConfig.geminiLiveModel, appConfig.teacherStyle]);

  const pendingCalendarPayloadRef = useRef<PendingCalendarPayload | null>(null);
  const pendingGoogleActionRef = useRef<PendingGoogleAction>(null);
  const pendingOnboardingApiKeyRef = useRef<string>('');
  const generationAbortRef = useRef<AbortController | null>(null);
  const oauthStateRef = useRef<string>(
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : Math.random().toString(36).substring(2, 15)
  );
  const loginPopupGuardRef = useRef<{ timer: ReturnType<typeof setTimeout> | null; onBlur: (() => void) | null }>({
    timer: null,
    onBlur: null,
  });

  const clearLoginPopupGuard = () => {
    if (loginPopupGuardRef.current.timer) {
      clearTimeout(loginPopupGuardRef.current.timer);
      loginPopupGuardRef.current.timer = null;
    }
    if (loginPopupGuardRef.current.onBlur) {
      window.removeEventListener('blur', loginPopupGuardRef.current.onBlur);
      loginPopupGuardRef.current.onBlur = null;
    }
  };

  useEffect(() => {
    return () => {
      clearLoginPopupGuard();
    };
  }, []);

  useEffect(() => {
    if (infoGuideState) {
      trackScreenView('info_guide', {
        guide_section: infoGuideState.section,
        return_to: infoGuideState.returnTo,
      });
    } else if (!isEnteredApp) {
      trackScreenView('onboarding');
    } else if (showApiKeySetup) {
      trackScreenView('api_key_setup');
    } else {
      trackScreenView(mode);
    }
  }, [infoGuideState, isEnteredApp, showApiKeySetup, mode]);

  const hasScope = (scopesStr: string, requiredScope: string) => {
    if (!scopesStr) return false;
    return scopesStr.split(' ').includes(requiredScope);
  };

  const hasDriveScope = Boolean(accessToken && hasScope(grantedScopes, DRIVE_SCOPE));
  const hasCalendarScope = Boolean(
    accessToken &&
      hasScope(grantedScopes, 'https://www.googleapis.com/auth/calendar') &&
      hasScope(grantedScopes, 'https://www.googleapis.com/auth/calendar.events')
  );

  const syncReportToCalendar = async (
    payload: PendingCalendarPayload,
    tokenOverride?: string,
    scopesOverride?: string,
    isRetry = false
  ) => {
    const token = tokenOverride || accessToken;
    const scopes = scopesOverride ?? grantedScopes;
    const calendarName = resolveEffectiveCalendarName(
      appConfig.calendarName,
      appConfig.calendarNameLocked,
      i18n.language
    );

    const reportBase = {
      finalScore: payload.finalScore,
      writtenScore: payload.writtenScore,
      speakingScore: payload.speakingScore,
      totalWords: payload.totalWords,
      mistakesCount: payload.mistakes.length,
      totalSessionSec: payload.totalSessionSec,
      topic: payload.topic,
      level: payload.level,
    };

    const emitSyncResult = (status: 'success' | 'failed' | 'skipped') => {
      if (isRetry) {
        trackCalendarSyncRetry(status);
      } else {
        trackSessionReport({ ...reportBase, calendarSyncStatus: status });
      }
    };

    if (!token) {
      setCalendarSyncStatus(appConfig.googleCalendarSyncEnabled ? 'needs_reauth' : 'not_connected');
      emitSyncResult('skipped');
      return;
    }

    if (
      !hasScope(scopes, 'https://www.googleapis.com/auth/calendar') ||
      !hasScope(scopes, 'https://www.googleapis.com/auth/calendar.events')
    ) {
      setCalendarSyncStatus('forbidden');
      emitSyncResult('skipped');
      return;
    }

    setCalendarSyncStatus('saving');
    try {
      const calendarId = await getOrCreateCalendar(token, calendarName);
      await addTestResultToCalendar(
        token,
        calendarId,
        payload.topic,
        payload.finalScore,
        payload.mistakes,
        payload.totalWords,
        payload.startTime,
        payload.endTime
      );
      setCalendarSyncStatus('success');
      // Once the user has actually synced to a calendar name, lock it as their chosen calendar
      // so switching UI languages later continues writing to the same Google Calendar!
      if (!appConfig.calendarNameLocked || appConfig.calendarName !== calendarName) {
        const lockedConfig = saveLocalConfig({
          ...appConfig,
          calendarName,
          calendarNameLocked: true,
        });
        setAppConfig(lockedConfig);
        if (lockedConfig.googleDriveSyncEnabled && hasScope(scopes, DRIVE_SCOPE)) {
          saveConfigToDrive(token, lockedConfig).catch(() => {});
        }
      }
      emitSyncResult('success');
    } catch (error: any) {
      console.error('Error saving to calendar:', error);
      emitSyncResult('failed');
      if (error.message === 'UNAUTHORIZED') {
        // Keep the user on ReportScreen and keep local app usable!
        setAccessToken(null);
        setCalendarSyncStatus('needs_reauth');
      } else if (error.message === 'FORBIDDEN') {
        setCalendarSyncStatus('forbidden');
      } else {
        setCalendarSyncStatus('failed');
      }
    }
  };

  const restoreConfigFromDrive = async (token: string, enableCalendar = false) => {
    setIsSyncingDrive(true);
    setLoginError(null);
    try {
      const remote = await getConfigFromDrive(token);
      if (remote && remote.geminiApiKey) {
        const merged = saveLocalConfig({
          ...appConfig,
          ...remote,
          volume: appConfig.volume ?? 100,
          googleDriveSyncEnabled: true,
          googleCalendarSyncEnabled: enableCalendar || Boolean(remote.googleCalendarSyncEnabled),
        });
        try {
          sessionStorage.removeItem(LOGGED_OUT_FLAG_KEY);
        } catch {}
        setAppConfig(merged);
        setIsSessionActive(true);
        setShowApiKeySetup(false);
      } else {
        setLoginError(t('onboarding.drive_no_backup_found'));
      }
    } catch (error: any) {
      if (error?.message === 'UNAUTHORIZED') {
        setAccessToken(null);
      }
      setLoginError(t('onboarding.drive_restore_failed'));
    } finally {
      setIsSyncingDrive(false);
    }
  };

  const completeStartWithGoogleAndKey = async (
    token: string,
    typedKey: string,
    driveGranted: boolean,
    calendarGranted: boolean
  ) => {
    setIsSyncingDrive(true);
    setLoginError(null);
    try {
      const validation = await validateGeminiApiKey(typedKey);
      if (!validation.valid) {
        setLoginError(t('api_status.errors.invalid_api_key.desc'));
        return;
      }
      const nextConfig = saveLocalConfig({
        ...appConfig,
        geminiApiKey: typedKey,
        apiKeyStorageMode: 'local',
        googleDriveSyncEnabled: driveGranted,
        googleCalendarSyncEnabled: calendarGranted,
      });
      setGeminiApiKey(nextConfig.geminiApiKey);
      const standardPref = nextConfig.geminiModel || AUTO_MODEL;
      const livePref = nextConfig.geminiLiveModel || AUTO_MODEL;
      setGeminiModel(standardPref);
      setGeminiLiveModel(livePref);
      const resolved = await resolveBestModels(nextConfig.geminiApiKey, standardPref, livePref);
      if (driveGranted) {
        saveConfigToDrive(token, nextConfig).catch(() => {});
      }
      try {
        sessionStorage.removeItem(LOGGED_OUT_FLAG_KEY);
      } catch {}
      setAppConfig(nextConfig);
      setIsSessionActive(true);
      setShowApiKeySetup(false);
      trackConfigSaved({
        teacherStyle: nextConfig.teacherStyle,
        geminiModel: resolved.standard,
        geminiLiveModel: resolved.live,
        volume: nextConfig.volume,
      });
    } finally {
      setIsSyncingDrive(false);
    }
  };

  const handleOAuthSuccess = (response: { access_token: string; scope?: string; state?: string }) => {
    clearLoginPopupGuard();
    setIsLoggingIn(false);
    setLoginError(null);

    const savedState = sessionStorage.getItem('oauth_state');
    if (response.state && savedState && response.state !== savedState) {
      console.error('OAuth state mismatch! CSRF suspected.');
      trackAuthEvent('error', { reason: 'oauth_state_mismatch' });
      setLoginError(t('app.alerts.auth_error'));
      sessionStorage.removeItem('oauth_state');
      pendingGoogleActionRef.current = null;
      return;
    }
    sessionStorage.removeItem('oauth_state');

    const mergedScopes = Array.from(
      new Set([...grantedScopes.split(' '), ...(response.scope || '').split(' ')].filter(Boolean))
    ).join(' ');

    trackAuthEvent('success', {
      has_calendar_scope: mergedScopes.includes('calendar'),
      has_drive_scope: mergedScopes.includes('drive.appdata'),
    });

    setAccessToken(response.access_token);
    setGrantedScopes(mergedScopes);
    if (import.meta.env.DEV) {
      sessionStorage.setItem(DEV_TOKEN_STORAGE_KEY, response.access_token);
      sessionStorage.setItem(DEV_SCOPES_STORAGE_KEY, mergedScopes);
    }

    const pending = pendingGoogleActionRef.current;
    pendingGoogleActionRef.current = null;

    if (pending?.type === 'start_with_google') {
      const typedKey = pendingOnboardingApiKeyRef.current.trim();
      pendingOnboardingApiKeyRef.current = '';
      const driveGranted = hasScope(mergedScopes, DRIVE_SCOPE);
      const calendarGranted =
        hasScope(mergedScopes, 'https://www.googleapis.com/auth/calendar') &&
        hasScope(mergedScopes, 'https://www.googleapis.com/auth/calendar.events');
      if (typedKey) {
        void completeStartWithGoogleAndKey(response.access_token, typedKey, driveGranted, calendarGranted);
      } else {
        void restoreConfigFromDrive(response.access_token, calendarGranted);
      }
    } else if (pending?.type === 'restore_drive') {
      void restoreConfigFromDrive(response.access_token);
    } else if (pending?.type === 'enable_drive') {
      const updated = saveLocalConfig({ ...appConfig, googleDriveSyncEnabled: true });
      setAppConfig(updated);
      if (updated.geminiApiKey) {
        saveConfigToDrive(response.access_token, updated).catch(() => {});
      }
    } else if (pending?.type === 'enable_calendar') {
      const updated = saveLocalConfig({ ...appConfig, googleCalendarSyncEnabled: true });
      setAppConfig(updated);
    } else if (pending?.type === 'sync_report' && pendingCalendarPayloadRef.current) {
      const updated = saveLocalConfig({ ...appConfig, googleCalendarSyncEnabled: true });
      setAppConfig(updated);
      void syncReportToCalendar(pendingCalendarPayloadRef.current, response.access_token, mergedScopes, true);
    }
  };

  const triggerOnboardingGoogleFallback = (defaultErrorKey: string) => {
    const wasStartWithGoogle = pendingGoogleActionRef.current?.type === 'start_with_google';
    pendingGoogleActionRef.current = null;
    pendingOnboardingApiKeyRef.current = '';
    if (wasStartWithGoogle) {
      setGoogleFallbackToken((n) => n + 1);
      setLoginError(t('landing.google_fallback_notice'));
    } else {
      setLoginError(t(defaultErrorKey));
    }
  };

  const handleOAuthError = () => {
    clearLoginPopupGuard();
    setIsLoggingIn(false);
    sessionStorage.removeItem('oauth_state');
    trackAuthEvent('error', { reason: 'oauth_error' });
    triggerOnboardingGoogleFallback('login.login_failed');
  };

  const handleNonOAuthError = (err: any) => {
    clearLoginPopupGuard();
    setIsLoggingIn(false);
    sessionStorage.removeItem('oauth_state');
    const errorType = err?.type || 'non_oauth_error';
    trackAuthEvent('error', { reason: errorType });
    if (errorType === 'popup_failed_to_open') {
      triggerOnboardingGoogleFallback('login.popup_blocked');
    } else if (errorType === 'popup_closed') {
      triggerOnboardingGoogleFallback('login.popup_closed');
    } else {
      triggerOnboardingGoogleFallback('login.login_failed');
    }
  };

  // Independent incremental OAuth clients: Drive, Calendar, or Unified Sync!
  const loginDriveOnly = useGoogleLogin({
    onSuccess: handleOAuthSuccess,
    onError: handleOAuthError,
    onNonOAuthError: handleNonOAuthError,
    scope: DRIVE_SCOPE,
    include_granted_scopes: true,
    state: oauthStateRef.current,
  });

  const loginCalendarOnly = useGoogleLogin({
    onSuccess: handleOAuthSuccess,
    onError: handleOAuthError,
    onNonOAuthError: handleNonOAuthError,
    scope: CALENDAR_SCOPES,
    include_granted_scopes: true,
    state: oauthStateRef.current,
  });

  const loginGoogleSync = useGoogleLogin({
    onSuccess: handleOAuthSuccess,
    onError: handleOAuthError,
    onNonOAuthError: handleNonOAuthError,
    scope: `${DRIVE_SCOPE} ${CALENDAR_SCOPES}`,
    include_granted_scopes: true,
    state: oauthStateRef.current,
  });

  const triggerGoogleAuth = (scopeType: 'drive' | 'calendar' | 'both', action: PendingGoogleAction) => {
    setLoginError(null);
    pendingGoogleActionRef.current = action;
    sessionStorage.setItem('oauth_state', oauthStateRef.current);

    const gisReady = Boolean((window as any).google?.accounts?.oauth2);
    if (!gisReady) {
      trackAuthEvent('error', { reason: 'gis_unavailable' });
      triggerOnboardingGoogleFallback('login.popup_blocked');
      return;
    }

    setIsLoggingIn(true);
    clearLoginPopupGuard();

    const onBlur = () => {
      clearLoginPopupGuard();
    };
    loginPopupGuardRef.current.onBlur = onBlur;
    window.addEventListener('blur', onBlur);

    loginPopupGuardRef.current.timer = setTimeout(() => {
      clearLoginPopupGuard();
      setIsLoggingIn(false);
      trackAuthEvent('error', { reason: 'popup_no_response' });
      triggerOnboardingGoogleFallback('login.popup_blocked');
    }, 2500);

    try {
      if (scopeType === 'drive') {
        loginDriveOnly();
      } else if (scopeType === 'calendar') {
        loginCalendarOnly();
      } else {
        loginGoogleSync();
      }
    } catch {
      clearLoginPopupGuard();
      setIsLoggingIn(false);
      triggerOnboardingGoogleFallback('login.popup_blocked');
    }
  };

  const handleDisconnectGoogle = () => {
    trackAuthEvent('logout');
    clearLoginPopupGuard();
    googleLogout();
    if (import.meta.env.DEV) {
      sessionStorage.removeItem(DEV_TOKEN_STORAGE_KEY);
      sessionStorage.removeItem(DEV_SCOPES_STORAGE_KEY);
    }
    setIsLoggingIn(false);
    setLoginError(null);
    setAccessToken(null);
    setGrantedScopes('');
    const updated = saveLocalConfig({
      ...appConfig,
      googleDriveSyncEnabled: false,
      googleCalendarSyncEnabled: false,
    });
    setAppConfig(updated);
  };

  const handleStartWithApiKey = async (apiKey: string, storageMode: ApiKeyStorageMode) => {
    const nextConfig = saveLocalConfig({
      ...appConfig,
      geminiApiKey: apiKey.trim(),
      apiKeyStorageMode: storageMode,
    });
    setGeminiApiKey(nextConfig.geminiApiKey);
    const standardPref = nextConfig.geminiModel || AUTO_MODEL;
    const livePref = nextConfig.geminiLiveModel || AUTO_MODEL;
    setGeminiModel(standardPref);
    setGeminiLiveModel(livePref);
    const resolved = await resolveBestModels(nextConfig.geminiApiKey, standardPref, livePref);
    try {
      sessionStorage.removeItem(LOGGED_OUT_FLAG_KEY);
    } catch {}
    setAppConfig(nextConfig);
    setIsSessionActive(true);
    setShowApiKeySetup(false);
    trackConfigSaved({
      teacherStyle: nextConfig.teacherStyle,
      geminiModel: resolved.standard,
      geminiLiveModel: resolved.live,
      volume: nextConfig.volume,
    });
  };

  const handleSaveConfig = async (config: AppConfig) => {
    const normalized = saveLocalConfig(normalizeAppConfig(config));

    setGeminiApiKey(normalized.geminiApiKey);
    const standardPref = normalized.geminiModel || AUTO_MODEL;
    const livePref = normalized.geminiLiveModel || AUTO_MODEL;
    setGeminiModel(standardPref);
    setGeminiLiveModel(livePref);
    const resolved = await resolveBestModels(normalized.geminiApiKey, standardPref, livePref);
    setAppConfig(normalized);

    // Optional Drive cloud backup when enabled and authorized
    if (normalized.googleDriveSyncEnabled && accessToken && hasScope(grantedScopes, DRIVE_SCOPE)) {
      try {
        await saveConfigToDrive(accessToken, normalized);
      } catch (error: any) {
        if (error?.message === 'UNAUTHORIZED') {
          setAccessToken(null);
        }
        console.warn('Drive backup failed; local settings were still saved.', error);
      }
    }

    setShowApiKeySetup(false);
    trackConfigSaved({
      teacherStyle: normalized.teacherStyle,
      geminiModel: resolved.standard,
      geminiLiveModel: resolved.live,
      volume: normalized.volume,
    });
  };

  const handleClearApiKey = () => {
    if (!window.confirm(t('settings.clear_local_key_confirm'))) return;
    clearLocalApiKey();
    setGeminiApiKey('');
    setAppConfig((prev) => ({ ...prev, geminiApiKey: '' }));
    setIsSessionActive(false);
    setShowApiKeySetup(false);
    handleRestart();
  };

  const handleLogout = () => {
    const isSessionOnly = appConfig.apiKeyStorageMode === 'session';

    trackAuthEvent('logout', { storage_mode: appConfig.apiKeyStorageMode || 'local' });
    clearLoginPopupGuard();

    // Disconnect active Google OAuth token if connected
    if (accessToken) {
      try {
        googleLogout();
      } catch {
        // ignore
      }
      if (import.meta.env.DEV) {
        sessionStorage.removeItem(DEV_TOKEN_STORAGE_KEY);
        sessionStorage.removeItem(DEV_SCOPES_STORAGE_KEY);
      }
      setAccessToken(null);
      setGrantedScopes('');
    }

    setIsLoggingIn(false);
    setLoginError(null);
    setShowApiKeySetup(false);
    handleRestart();

    // Follow configured API key storage mode: clear on session-only, keep on local browser storage
    if (isSessionOnly) {
      clearLocalApiKey();
      setGeminiApiKey('');
      setAppConfig((prev) => ({ ...prev, geminiApiKey: '' }));
      try {
        sessionStorage.removeItem(LOGGED_OUT_FLAG_KEY);
      } catch {}
    } else {
      // Remember explicit logout for this tab so refreshing stays on the welcome screen instead of auto-entering
      try {
        sessionStorage.setItem(LOGGED_OUT_FLAG_KEY, '1');
      } catch {}
    }
    setIsSessionActive(false);
  };

  const handleCancelGeneration = () => {
    generationAbortRef.current?.abort();
    generationAbortRef.current = null;
    setIsGenerating(false);
    setMode('setup');
  };

  const handleStart = async (config: any) => {
    generationAbortRef.current?.abort();
    const controller = new AbortController();
    generationAbortRef.current = controller;

    setSetupDraft({
      inputMode: config.inputMode,
      topic: config.topic,
      level: config.level,
      count: config.count,
      customText: config.customText || '',
      selectedImage: config.selectedImage || null,
      imagePreview: config.imagePreview || null,
    });
    setSetupError(null);
    setIsGenerating(true);

    try {
      let generatedWords: Word[] = [];
      let finalTopic = config.topic;
      let finalLevel = config.level;
      const lang = i18n.language;

      if (config.inputMode === 'topic') {
        generatedWords = await generateVocabulary(
          config.topic,
          config.level,
          config.count,
          lang,
          controller.signal
        );
        const savedList = saveCustomList(
          'topic',
          generatedWords,
          `[${config.level}] ${config.topic}`.trim(),
          config.level,
          config.topic
        );
        finalTopic = savedList.title;
        finalLevel = t('setup.history_label');
      } else if (config.inputMode === 'image' && config.selectedImage && config.imagePreview) {
        const base64Data = config.imagePreview.split(',')[1];
        generatedWords = await extractWordsFromImage(
          base64Data,
          config.selectedImage.type,
          config.count,
          lang,
          controller.signal
        );
        if (generatedWords.length === 0) throw new Error('NO_WORDS_DETECTED');
        const savedList = saveCustomList('image', generatedWords, t('setup.custom_list_label'));
        finalTopic = savedList.title;
        finalLevel = t('setup.custom_list_label');
      } else if (config.inputMode === 'text' && config.customText.trim()) {
        generatedWords = await extractWordsFromText(
          config.customText,
          config.count,
          lang,
          controller.signal
        );
        if (generatedWords.length === 0) throw new Error('NO_WORDS_DETECTED');
        const savedList = saveCustomList('text', generatedWords, t('setup.custom_list_label'));
        finalTopic = savedList.title;
        finalLevel = t('setup.custom_list_label');
      }

      if (controller.signal.aborted) return;

      if (generatedWords.length === 0) {
        throw new Error('NO_WORDS_DETECTED');
      }

      setWords(generatedWords);
      setSetupDraft(null);
      setSessionInfo({ topic: finalTopic, level: finalLevel });
      setSessionStartTime(new Date());
      setCalendarSyncStatus('idle');
      pendingCalendarPayloadRef.current = null;
      setMode('micCheck');
      trackLessonStart({
        inputMode: config.inputMode,
        level: config.level,
        topic: config.inputMode === 'topic' ? config.topic : config.inputMode,
        wordCount: generatedWords.length,
        uiLang: lang,
      });
    } catch (error: any) {
      if (isUserAbortedError(error) || controller.signal.aborted) {
        setMode('setup');
        return;
      }
      console.error(error);
      setSetupError(classifyGeminiError(error));
      setMode('setup');
    } finally {
      if (generationAbortRef.current === controller) {
        generationAbortRef.current = null;
        setIsGenerating(false);
      }
    }
  };

  const handleHistoricalStart = (historicalWords: Word[], topic: string, level: string) => {
    setWords(historicalWords);
    setSessionInfo({ topic, level });
    setSessionStartTime(new Date());
    setCalendarSyncStatus('idle');
    pendingCalendarPayloadRef.current = null;
    setMode('micCheck');
    setIsGenerating(false);
    trackLessonStart({
      inputMode: 'history',
      level,
      topic,
      wordCount: historicalWords.length,
      uiLang: i18n.language,
    });
  };

  const handlePracticeMistakes = (weakWords: Word[]) => {
    if (weakWords.length === 0) return;
    const baseTopic = sessionInfo?.topic || t('setup.custom_list_label');
    const reviewSuffix = t('report.review_suffix');
    const nextTopic = baseTopic.endsWith(reviewSuffix) ? baseTopic : `${baseTopic} ${reviewSuffix}`;

    setWords(weakWords);
    setSpeakingResults([]);
    setWrittenResults([]);
    setSessionInfo({ topic: nextTopic, level: sessionInfo?.level || t('setup.history_label') });
    setSessionStartTime(new Date());
    setCalendarSyncStatus('idle');
    pendingCalendarPayloadRef.current = null;
    setMode('learning');
    trackLessonStart({
      inputMode: 'history',
      level: sessionInfo?.level || 'review',
      topic: nextTopic,
      wordCount: weakWords.length,
      uiLang: i18n.language,
    });
  };

  const handleMicCheckComplete = () => setMode('learning');
  const handleLearningComplete = () => setMode('speaking');

  const handleSpeakingComplete = (results: Partial<TestResult>[]) => {
    setSpeakingResults(results);
    setMode('written');
  };

  const handleWrittenComplete = async (results: Partial<TestResult>[]) => {
    setWrittenResults(results);
    setMode('report');

    const totalWords = words.length;
    const writtenTotal = results.length || totalWords;
    const writtenCorrectCount = results.filter((r) => r.writtenCorrect).length;
    const writtenScore = writtenTotal > 0 ? Math.round((writtenCorrectCount / writtenTotal) * 100) : 0;

    const validSpeaking = speakingResults.filter((r) => r.speakingScore !== undefined);
    const avgSpeakingScore =
      validSpeaking.length > 0
        ? Math.round(validSpeaking.reduce((acc, curr) => acc + (curr.speakingScore || 0), 0) / validSpeaking.length)
        : 0;

    const finalScore = Math.round((writtenScore + avgSpeakingScore) / 2);
    const mistakes = results.filter((r) => !r.writtenCorrect && r.word).map((r) => r.word as string);

    const endTime = new Date();
    const startTime = sessionStartTime || new Date(endTime.getTime() - 30 * 60000);
    const totalSessionSec = sessionStartTime
      ? Math.round((endTime.getTime() - sessionStartTime.getTime()) / 1000)
      : 0;

    const payload: PendingCalendarPayload = {
      topic: sessionInfo?.topic || t('setup.custom_list_label'),
      level: sessionInfo?.level,
      finalScore,
      writtenScore,
      speakingScore: avgSpeakingScore,
      mistakes,
      totalWords,
      totalSessionSec,
      startTime,
      endTime,
    };

    pendingCalendarPayloadRef.current = payload;

    if (sessionInfo && appConfig.googleCalendarSyncEnabled) {
      await syncReportToCalendar(payload);
    } else {
      setCalendarSyncStatus('not_connected');
      trackSessionReport({
        finalScore,
        writtenScore,
        speakingScore: avgSpeakingScore,
        totalWords,
        mistakesCount: mistakes.length,
        totalSessionSec,
        topic: sessionInfo?.topic,
        level: sessionInfo?.level,
        calendarSyncStatus: 'skipped',
      });
    }
  };

  const handleRetryCalendarSync = (requireReauth: boolean) => {
    const payload = pendingCalendarPayloadRef.current;
    if (!payload) return;

    if (requireReauth) {
      triggerGoogleAuth('calendar', { type: 'sync_report' });
    } else {
      void syncReportToCalendar(payload, undefined, undefined, true);
    }
  };

  const handleRestart = () => {
    generationAbortRef.current?.abort();
    generationAbortRef.current = null;
    setIsGenerating(false);
    setWords([]);
    setSpeakingResults([]);
    setWrittenResults([]);
    setSessionInfo(null);
    setSessionStartTime(null);
    setSetupDraft(null);
    setSetupError(null);
    setCalendarSyncStatus('idle');
    pendingCalendarPayloadRef.current = null;
    pendingGoogleActionRef.current = null;
    setMode('setup');
  };

  const steps = [
    { id: 'setup', icon: BookOpen, label: t('app.steps.setup') },
    { id: 'learning', icon: BookOpen, label: t('app.steps.learning') },
    { id: 'speaking', icon: Mic, label: t('app.steps.speaking') },
    { id: 'written', icon: PenTool, label: t('app.steps.written') },
    { id: 'report', icon: BarChart, label: t('app.steps.report') },
  ];

  const screenFallback = (
    <div className="flex flex-col items-center justify-center h-full min-h-[50vh] gap-4 text-slate-500">
      <Loader2 className="w-10 h-10 text-indigo-600 animate-spin" />
      <p className="text-base font-medium">{t('app.loading.loading_screen')}</p>
    </div>
  );

  if (isSyncingDrive) {
    return (
      <div className="min-h-screen bg-[#FCF8FF] flex items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <Loader2 className="w-12 h-12 text-[#3525CD] animate-spin" />
          <p className="text-lg font-bold text-[#1B1B24]">{t('app.loading.checking_config')}</p>
        </div>
      </div>
    );
  }

  if (infoGuideState) {
    return (
      <InfoGuideScreen
        initialSection={infoGuideState.section}
        returnTo={infoGuideState.returnTo}
        onBack={() => setInfoGuideState(null)}
      />
    );
  }

  // First-time onboarding (or after logging out): Unified CTA with default-checked Google sync + graceful fallback
  if (!isEnteredApp) {
    return (
      <LoginScreen
        isLoggingIn={isLoggingIn}
        loginError={loginError}
        googleFallbackToken={googleFallbackToken}
        initialApiKey={appConfig.apiKeyStorageMode === 'session' ? '' : appConfig.geminiApiKey}
        initialStorageMode={appConfig.apiKeyStorageMode || 'local'}
        onStartWithApiKey={handleStartWithApiKey}
        onOpenInfoGuide={(section) => setInfoGuideState({ section, returnTo: 'login' })}
        onStartWithGoogleSync={(optionalApiKey) => {
          trackAuthEvent('attempt');
          pendingOnboardingApiKeyRef.current = optionalApiKey;
          triggerGoogleAuth('both', { type: 'start_with_google' });
        }}
      />
    );
  }

  if (showApiKeySetup) {
    return (
      <div className="min-h-screen bg-[#FCF8FF]">
        <Suspense fallback={screenFallback}>
          <ApiKeySetupScreen
            onSave={handleSaveConfig}
            initialConfig={appConfig}
            onCancel={() => setShowApiKeySetup(false)}
            onClearApiKey={handleClearApiKey}
            onOpenInfoGuide={(section) => setInfoGuideState({ section, returnTo: 'settings' })}
            googleState={{
              isConnected: Boolean(accessToken),
              hasDriveScope,
              hasCalendarScope,
              isAuthorizing: isLoggingIn,
              authError: loginError,
            }}
            onRequestGoogleScope={(scope) => {
              trackAuthEvent('attempt', { scope });
              triggerGoogleAuth(
                scope,
                scope === 'drive' ? { type: 'enable_drive' } : { type: 'enable_calendar' }
              );
            }}
            onDisconnectGoogle={handleDisconnectGoogle}
          />
        </Suspense>
      </div>
    );
  }

  const currentStepId = mode === 'micCheck' ? 'learning' : mode;
  const currentStepIndex = Math.max(
    0,
    steps.findIndex((s) => s.id === currentStepId)
  );
  const activeStep = steps[currentStepIndex] || steps[0];
  const progressPercent = ((currentStepIndex + 1) / steps.length) * 100;
  const activeTeacherVoice =
    appConfig.teacherVoice || getDefaultVoiceForStyle(appConfig.teacherStyle || 'enthusiastic');

  return (
    <div className="min-h-screen bg-[#FCF8FF] text-[#1B1B24] font-sans flex flex-col">
      <header className="bg-white/95 backdrop-blur-md border-b border-[#E3E0F4] sticky top-0 z-20">
        <div className="max-w-6xl mx-auto px-3 sm:px-6 h-16 flex items-center justify-between gap-2 sm:gap-4">
          {/* Brand (Desktop) & Compact Non-Clipping Stepper (Mobile) */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="hidden md:flex items-center gap-2 shrink-0">
              <BrandLogo className="w-9 h-9 rounded-[26%] shadow-sm shrink-0" />
              <div className="flex items-baseline gap-1.5">
                <span className="font-display font-extrabold text-lg text-[#3525CD] tracking-tight">
                  {t('login.title')}
                </span>
                <span className="hidden 2xl:inline text-xs font-medium text-[#464555]">
                  · {t('login.subtitle')}
                </span>
              </div>
            </div>

            {/* Compact Mobile Stepper Pill (< md) */}
            <div className="flex md:hidden items-center gap-2 min-w-0">
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#F2EFFF] text-[#3525CD] border border-[#D5CEFF] text-xs font-bold truncate">
                <span>
                  {t('app.step_of', { current: currentStepIndex + 1, total: steps.length })}
                </span>
                <span aria-hidden="true">·</span>
                <span className="truncate">{activeStep.label}</span>
              </span>
            </div>
          </div>

          {/* Desktop 5-Step Progress Pill (md+) */}
          <nav
            aria-label="Learning progress"
            className="hidden md:flex items-center gap-1 lg:gap-1.5 px-2.5 py-1.5 bg-[#F5F2FF] rounded-full border border-[#E3E0F4] shrink-0"
          >
            {steps.map((step, index) => {
              const isActive = index === currentStepIndex;
              const isPast = index < currentStepIndex;
              const Icon = step.icon;

              return (
                <React.Fragment key={step.id}>
                  <div
                    className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-xs lg:text-sm font-bold transition-all whitespace-nowrap ${
                      isActive
                        ? 'bg-[#3525CD] text-white shadow-sm'
                        : isPast
                          ? 'text-[#006E4C]'
                          : 'text-[#646278]'
                    }`}
                  >
                    {isPast ? (
                      <Check className="w-3.5 h-3.5 stroke-[3] shrink-0" />
                    ) : (
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>{step.label}</span>
                  </div>
                  {index < steps.length - 1 && (
                    <span className="text-[#C7C4D8] text-xs select-none" aria-hidden="true">
                      →
                    </span>
                  )}
                </React.Fragment>
              );
            })}
          </nav>

          {/* Right Utilities: Gemini API Activity LED + Language (setup only) + Settings + Logout */}
          <div className="shrink-0 flex items-center gap-1 sm:gap-2">
            <ApiActivityIndicator onOpenSettings={() => setShowApiKeySetup(true)} />

            {mode === 'setup' && (
              <div className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 bg-[#F5F2FF] rounded-full border border-[#D5CEFF] text-[#1B1B24] text-xs sm:text-sm font-semibold">
                <Globe className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-[#3525CD] shrink-0" />
                <select
                  id="header-language-selector"
                  aria-label={t('login.language_label')}
                  value={
                    SUPPORTED_LANGUAGES.some((l) => l.code === (i18n.resolvedLanguage || i18n.language))
                      ? i18n.resolvedLanguage || i18n.language
                      : 'zh-Hant'
                  }
                  onChange={(e) => {
                    const nextLang = e.target.value;
                    i18n.changeLanguage(nextLang);
                    trackLanguageChange(nextLang, mode);
                  }}
                  className="bg-transparent border-none outline-none cursor-pointer pr-0.5 max-w-[80px] sm:max-w-none text-[#1B1B24]"
                >
                  {SUPPORTED_LANGUAGES.map((lang) => (
                    <option key={lang.code} value={lang.code}>
                      {lang.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <button
              type="button"
              data-testid="header-settings-btn"
              onClick={() => setShowApiKeySetup(true)}
              className="flex items-center gap-1.5 p-2 sm:px-3 sm:py-2 text-xs sm:text-sm font-semibold text-[#464555] hover:text-[#3525CD] hover:bg-[#F5F2FF] rounded-full transition-colors whitespace-nowrap cursor-pointer"
              title={t('app.nav.settings')}
              aria-label={t('app.nav.settings')}
            >
              <Settings className="w-4 h-4 sm:w-5 sm:h-5" />
              <span className="hidden lg:inline">{t('app.nav.settings')}</span>
            </button>
            <button
              type="button"
              data-testid="header-logout-btn"
              onClick={handleLogout}
              className="flex items-center gap-1.5 p-2 sm:px-3 sm:py-2 text-xs sm:text-sm font-semibold text-[#464555] hover:text-[#BA1A1A] hover:bg-red-50 rounded-full transition-colors whitespace-nowrap cursor-pointer"
              title={t('app.nav.logout')}
              aria-label={t('app.nav.logout')}
            >
              <LogOut className="w-4 h-4 sm:w-5 sm:h-5" />
              <span className="hidden lg:inline">{t('app.nav.logout')}</span>
            </button>
          </div>
        </div>

        {/* Mobile Thin Progress Bar */}
        <div className="md:hidden h-1 w-full bg-[#ECE8F8]">
          <div
            className="h-full bg-[#3525CD] transition-all duration-300"
            style={{ width: `${progressPercent}%` }}
          />
        </div>
      </header>

      <main className="flex-1 overflow-hidden relative">
        <Suspense fallback={screenFallback}>
          {mode === 'setup' && (
            <SetupScreen
              onStart={handleStart}
              onHistoryStart={handleHistoricalStart}
              initialDraft={setupDraft}
              apiError={setupError}
              isGenerating={isGenerating}
              onCancelGeneration={handleCancelGeneration}
              onClearApiError={() => setSetupError(null)}
              onOpenSettings={() => setShowApiKeySetup(true)}
            />
          )}
          {mode === 'micCheck' && (
            <MicCheckScreen
              onComplete={handleMicCheckComplete}
              onSkip={handleMicCheckComplete}
              onCancel={handleCancelGeneration}
              isReady={!isGenerating}
            />
          )}
          {mode === 'learning' && (
            <LearningScreen
              words={words}
              onComplete={handleLearningComplete}
              onRestart={handleRestart}
              teacherStyle={appConfig.teacherStyle || 'enthusiastic'}
              teacherVoice={activeTeacherVoice}
              volume={appConfig.volume ?? 100}
              audioEngine={appConfig.audioEngine || 'ai'}
              onAudioEngineChange={(nextEngine) => {
                const updated = saveLocalConfig({ ...appConfig, audioEngine: nextEngine });
                setAppConfig(updated);
              }}
            />
          )}
          {mode === 'speaking' && (
            <SpeakingScreen
              words={words}
              onComplete={handleSpeakingComplete}
              onRestart={handleRestart}
              onOpenSettings={() => setShowApiKeySetup(true)}
              teacherStyle={appConfig.teacherStyle || 'enthusiastic'}
              teacherVoice={activeTeacherVoice}
              volume={appConfig.volume ?? 100}
              speakingEngine={resolveEffectiveSpeakingEngine(appConfig.speakingEngine)}
            />
          )}
          {mode === 'written' && (
            <WrittenScreen
              words={words}
              onComplete={handleWrittenComplete}
              onRestart={handleRestart}
              onOpenSettings={() => setShowApiKeySetup(true)}
              teacherStyle={appConfig.teacherStyle || 'enthusiastic'}
              teacherVoice={activeTeacherVoice}
              volume={appConfig.volume ?? 100}
              audioEngine={appConfig.audioEngine || 'ai'}
            />
          )}
          {mode === 'report' && (
            <ReportScreen
              words={words}
              speakingResults={speakingResults}
              writtenResults={writtenResults}
              onRestart={handleRestart}
              onPracticeMistakes={handlePracticeMistakes}
              calendarSyncStatus={calendarSyncStatus}
              onRetryCalendarSync={handleRetryCalendarSync}
              teacherStyle={appConfig.teacherStyle || 'enthusiastic'}
              teacherVoice={activeTeacherVoice}
              volume={appConfig.volume ?? 100}
              audioEngine={appConfig.audioEngine || 'ai'}
            />
          )}
        </Suspense>
      </main>

      <footer className="bg-white border-t border-[#E3E0F4] py-3.5 px-4 text-center">
        <div className="flex flex-wrap items-center justify-center gap-3 sm:gap-4 text-xs font-medium">
          <a href="/privacy.html" className="text-[#464555] hover:text-[#3525CD] transition-colors">
            {t('app.footer.privacy')}
          </a>
          <a href="/terms.html" className="text-[#464555] hover:text-[#3525CD] transition-colors">
            {t('app.footer.terms')}
          </a>
          <span className="text-[#C7C4D8]">|</span>
          <span className="text-[#464555]">© 2026 tutorxyz</span>
          <VersionBadge />
        </div>
      </footer>
    </div>
  );
}
