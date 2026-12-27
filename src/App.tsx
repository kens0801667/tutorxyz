import React, { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { AppMode, Word, TestResult } from './types';
import { SetupScreen, SetupDraft } from './components/SetupScreen';
import { LoginScreen } from './components/LoginScreen';
import { VersionBadge } from './components/VersionBadge';
import type { AppConfig } from './components/ApiKeySetupScreen';
import type { AudioEngineMode } from './components/LearningScreen';
import type { CalendarSyncStatus } from './components/ReportScreen';
import { BookOpen, Mic, PenTool, BarChart, LogOut, Loader2, Settings, Globe, Check } from 'lucide-react';
import { useGoogleLogin, googleLogout } from '@react-oauth/google';
import { getOrCreateCalendar, addTestResultToCalendar } from './services/calendar';
import { getConfigFromDrive, saveConfigToDrive } from './services/drive';
import {
  AUTO_MODEL,
  setGeminiApiKey,
  setGeminiModel,
  setGeminiLiveModel,
  resolveBestModels,
  generateVocabulary,
  extractWordsFromImage,
  extractWordsFromText,
  isUserAbortedError,
} from './services/gemini';
import { saveCustomList } from './services/history';
import {
  trackScreenView,
  trackAuthEvent,
  trackLanguageChange,
  trackConfigSaved,
  trackLessonStart,
  trackSessionReport,
  setAnalyticsUserProperties,
} from './services/analytics';

const DEV_TOKEN_STORAGE_KEY = 'tutorxyz_dev_access_token';
const DEV_SCOPES_STORAGE_KEY = 'tutorxyz_dev_granted_scopes';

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

export default function App() {
  const { t, i18n } = useTranslation();
  const [mode, setMode] = useState<AppMode>('setup');
  const [words, setWords] = useState<Word[]>([]);
  const [speakingResults, setSpeakingResults] = useState<Partial<TestResult>[]>([]);
  const [writtenResults, setWrittenResults] = useState<Partial<TestResult>[]>([]);
  const [sessionInfo, setSessionInfo] = useState<{ topic: string; level: string } | null>(null);
  const [sessionStartTime, setSessionStartTime] = useState<Date | null>(null);

  const [accessToken, setAccessToken] = useState<string | null>(() =>
    import.meta.env.DEV ? sessionStorage.getItem(DEV_TOKEN_STORAGE_KEY) : null
  );
  const [grantedScopes, setGrantedScopes] = useState<string>(() =>
    import.meta.env.DEV ? sessionStorage.getItem(DEV_SCOPES_STORAGE_KEY) || '' : ''
  );
  const [calendarSyncStatus, setCalendarSyncStatus] = useState<CalendarSyncStatus>('idle');
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [isCheckingKey, setIsCheckingKey] = useState(false);
  const [showApiKeySetup, setShowApiKeySetup] = useState(false);
  const [appConfig, setAppConfig] = useState<AppConfig | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [setupDraft, setSetupDraft] = useState<SetupDraft | null>(null);

  useEffect(() => {
    if (import.meta.env.DEV && accessToken && !appConfig && !isCheckingKey && !showApiKeySetup) {
      checkApiKey(accessToken);
    }
    // Only restore persisted dev session on initial mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (appConfig?.geminiApiKey) {
      setGeminiApiKey(appConfig.geminiApiKey);
      setGeminiModel(appConfig.geminiModel || AUTO_MODEL);
      setGeminiLiveModel(appConfig.geminiLiveModel || AUTO_MODEL);
    }
  }, [appConfig]);

  const pendingCalendarPayloadRef = useRef<PendingCalendarPayload | null>(null);
  const pendingCalendarReauthRef = useRef<boolean>(false);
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
    if (!accessToken) {
      trackScreenView('login');
    } else if (showApiKeySetup) {
      trackScreenView('api_key_setup');
    } else {
      trackScreenView(mode);
    }
  }, [accessToken, showApiKeySetup, mode]);

  const checkApiKey = async (token: string) => {
    setIsCheckingKey(true);
    try {
      const config = await getConfigFromDrive(token);
      const localVolume = localStorage.getItem('tutorxyz_volume');
      const volume = localVolume ? parseInt(localVolume) : 100;
      const localAudioEngine = localStorage.getItem('tutorxyz_audio_engine') as AudioEngineMode | null;

      if (config && config.geminiApiKey) {
        config.volume = volume;
        config.audioEngine = localAudioEngine || config.audioEngine || 'ai';
        setGeminiApiKey(config.geminiApiKey);
        const standardPref = config.geminiModel || AUTO_MODEL;
        const livePref = config.geminiLiveModel || AUTO_MODEL;
        setGeminiModel(standardPref);
        setGeminiLiveModel(livePref);
        const resolved = await resolveBestModels(config.geminiApiKey, standardPref, livePref);
        setAppConfig(config);
        setShowApiKeySetup(false);
        setAnalyticsUserProperties({
          teacher_style: config.teacherStyle,
          gemini_model: resolved.standard,
          gemini_live_model: resolved.live,
        });
      } else {
        const partialConfig: Partial<AppConfig> = config || {};
        partialConfig.volume = volume;
        partialConfig.audioEngine = localAudioEngine || 'ai';
        setAppConfig(partialConfig as AppConfig);
        setShowApiKeySetup(true);
      }
    } catch (error: any) {
      if (error.message === 'UNAUTHORIZED') {
        handleLogout();
      } else {
        console.error('Config check failed', error);
        setShowApiKeySetup(true);
      }
    }
    setIsCheckingKey(false);
  };

  const hasScope = (scopesStr: string, requiredScope: string) => {
    if (!scopesStr) return false;
    return scopesStr.split(' ').includes(requiredScope);
  };

  const checkScope = (requiredScope: string) => hasScope(grantedScopes, requiredScope);

  const syncReportToCalendar = async (
    payload: PendingCalendarPayload,
    tokenOverride?: string,
    scopesOverride?: string
  ) => {
    const token = tokenOverride || accessToken;
    const scopes = scopesOverride ?? grantedScopes;
    const calendarName = appConfig?.calendarName || t('settings.calendar_default_name');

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

    if (!token) {
      setCalendarSyncStatus('needs_reauth');
      trackSessionReport({ ...reportBase, calendarSyncStatus: 'skipped' });
      return;
    }

    if (
      !hasScope(scopes, 'https://www.googleapis.com/auth/calendar') ||
      !hasScope(scopes, 'https://www.googleapis.com/auth/calendar.events')
    ) {
      setCalendarSyncStatus('forbidden');
      trackSessionReport({ ...reportBase, calendarSyncStatus: 'skipped' });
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
      trackSessionReport({ ...reportBase, calendarSyncStatus: 'success' });
    } catch (error: any) {
      console.error('Error saving to calendar:', error);
      trackSessionReport({ ...reportBase, calendarSyncStatus: 'failed' });
      if (error.message === 'UNAUTHORIZED') {
        // Keep the user on ReportScreen so their results are never lost!
        setCalendarSyncStatus('needs_reauth');
      } else if (error.message === 'FORBIDDEN') {
        setCalendarSyncStatus('forbidden');
      } else {
        setCalendarSyncStatus('failed');
      }
    }
  };

  const login = useGoogleLogin({
    onSuccess: (response) => {
      clearLoginPopupGuard();
      setIsLoggingIn(false);
      setLoginError(null);

      const savedState = sessionStorage.getItem('oauth_state');
      if (response.state && savedState && response.state !== savedState) {
        console.error('OAuth state mismatch! CSRF suspected.');
        trackAuthEvent('error', { reason: 'oauth_state_mismatch' });
        setLoginError(t('app.alerts.auth_error'));
        sessionStorage.removeItem('oauth_state');
        return;
      }
      sessionStorage.removeItem('oauth_state');

      const scopes = response.scope || '';
      trackAuthEvent('success', {
        has_calendar_scope: scopes.includes('calendar'),
        has_drive_scope: scopes.includes('drive.appdata'),
      });
      setAccessToken(response.access_token);
      setGrantedScopes(scopes);
      if (import.meta.env.DEV) {
        sessionStorage.setItem(DEV_TOKEN_STORAGE_KEY, response.access_token);
        sessionStorage.setItem(DEV_SCOPES_STORAGE_KEY, scopes);
      }

      // If user re-authorized specifically to save a pending report to Calendar, retry without wiping state
      if (pendingCalendarReauthRef.current && pendingCalendarPayloadRef.current && appConfig) {
        pendingCalendarReauthRef.current = false;
        syncReportToCalendar(pendingCalendarPayloadRef.current, response.access_token, scopes);
      } else {
        checkApiKey(response.access_token);
      }
    },
    onError: () => {
      clearLoginPopupGuard();
      setIsLoggingIn(false);
      pendingCalendarReauthRef.current = false;
      sessionStorage.removeItem('oauth_state');
      trackAuthEvent('error', { reason: 'oauth_error' });
      setLoginError(t('login.login_failed'));
    },
    onNonOAuthError: (err) => {
      clearLoginPopupGuard();
      setIsLoggingIn(false);
      pendingCalendarReauthRef.current = false;
      sessionStorage.removeItem('oauth_state');
      const errorType = (err as any)?.type || 'non_oauth_error';
      trackAuthEvent('error', { reason: errorType });
      if (errorType === 'popup_failed_to_open') {
        setLoginError(t('login.popup_blocked'));
      } else if (errorType === 'popup_closed') {
        setLoginError(t('login.popup_closed'));
      } else {
        setLoginError(t('login.login_failed'));
      }
    },
    scope:
      'https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/drive.appdata',
    include_granted_scopes: true,
    state: oauthStateRef.current,
  });

  const triggerGoogleLogin = () => {
    setLoginError(null);
    sessionStorage.setItem('oauth_state', oauthStateRef.current);

    const gisReady = Boolean((window as any).google?.accounts?.oauth2);
    if (!gisReady) {
      trackAuthEvent('error', { reason: 'gis_unavailable' });
      setLoginError(t('login.popup_blocked'));
      return;
    }

    setIsLoggingIn(true);
    clearLoginPopupGuard();

    const onBlur = () => {
      clearLoginPopupGuard();
    };
    loginPopupGuardRef.current.onBlur = onBlur;
    window.addEventListener('blur', onBlur);

    // If the popup never opened (window never blurred and GIS did not invoke any callback), inform the user
    loginPopupGuardRef.current.timer = setTimeout(() => {
      clearLoginPopupGuard();
      setIsLoggingIn(false);
      pendingCalendarReauthRef.current = false;
      setLoginError(t('login.popup_blocked'));
      trackAuthEvent('error', { reason: 'popup_no_response' });
    }, 2500);

    try {
      login();
    } catch {
      clearLoginPopupGuard();
      setIsLoggingIn(false);
      pendingCalendarReauthRef.current = false;
      setLoginError(t('login.popup_blocked'));
    }
  };

  const handleLogout = () => {
    trackAuthEvent('logout');
    clearLoginPopupGuard();
    googleLogout();
    localStorage.removeItem('google_access_token');
    if (import.meta.env.DEV) {
      sessionStorage.removeItem(DEV_TOKEN_STORAGE_KEY);
      sessionStorage.removeItem(DEV_SCOPES_STORAGE_KEY);
    }
    setIsLoggingIn(false);
    setLoginError(null);
    setAccessToken(null);
    setAppConfig(null);
    setShowApiKeySetup(false);
    handleRestart();
  };

  const handleSaveConfig = async (config: AppConfig) => {
    if (!accessToken) return;

    if (!checkScope('https://www.googleapis.com/auth/drive.appdata')) {
      const confirm = window.confirm(t('app.alerts.drive_auth_confirm'));
      if (confirm) triggerGoogleLogin();
      return;
    }

    try {
      if (config.volume !== undefined) {
        localStorage.setItem('tutorxyz_volume', config.volume.toString());
      }
      if (config.audioEngine) {
        localStorage.setItem('tutorxyz_audio_engine', config.audioEngine);
      }
      const success = await saveConfigToDrive(accessToken, config);
      if (success) {
        setGeminiApiKey(config.geminiApiKey);
        const standardPref = config.geminiModel || AUTO_MODEL;
        const livePref = config.geminiLiveModel || AUTO_MODEL;
        setGeminiModel(standardPref);
        setGeminiLiveModel(livePref);
        const resolved = await resolveBestModels(config.geminiApiKey, standardPref, livePref);
        setAppConfig(config);
        setShowApiKeySetup(false);
        trackConfigSaved({
          teacherStyle: config.teacherStyle,
          geminiModel: resolved.standard,
          geminiLiveModel: resolved.live,
          volume: config.volume,
        });
      } else {
        alert(t('app.alerts.save_config_failed'));
      }
    } catch (error: any) {
      if (error.message === 'UNAUTHORIZED') {
        alert(t('app.alerts.login_expired'));
        handleLogout();
      } else {
        alert(t('app.alerts.save_config_failed'));
      }
    }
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
    setMode('micCheck');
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
      const errMsg = String(error?.message || '');
      const status = error?.status;
      if (errMsg === 'NO_WORDS_DETECTED') {
        alert(t('setup.errors.image_no_words'));
      } else if (
        status === 402 ||
        status === 429 ||
        errMsg.includes('RESOURCE_EXHAUSTED') ||
        errMsg.includes('credits are depleted') ||
        errMsg.toLowerCase().includes('quota')
      ) {
        alert(t('setup.errors.quota_exceeded'));
      } else if (
        errMsg.includes('API_KEY_INVALID') ||
        errMsg.includes('API key not valid') ||
        errMsg.includes('API Key is missing')
      ) {
        alert(t('setup.errors.invalid_api_key'));
      } else {
        alert(t('setup.errors.failed'));
      }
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

  const handleMicCheckComplete = () => {
    setMode('learning');
  };

  const handleLearningComplete = () => {
    setMode('speaking');
  };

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

    if (sessionInfo && appConfig) {
      await syncReportToCalendar(payload);
    } else {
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
      pendingCalendarReauthRef.current = true;
      triggerGoogleLogin();
    } else {
      syncReportToCalendar(payload);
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
    setCalendarSyncStatus('idle');
    pendingCalendarPayloadRef.current = null;
    pendingCalendarReauthRef.current = false;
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

  if (!accessToken) {
    return (
      <LoginScreen
        isLoggingIn={isLoggingIn}
        loginError={loginError}
        onLogin={() => {
          trackAuthEvent('attempt');
          triggerGoogleLogin();
        }}
      />
    );
  }

  if (isCheckingKey) {
    return (
      <div className="min-h-screen bg-[#FCF8FF] flex items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <Loader2 className="w-12 h-12 text-[#3525CD] animate-spin" />
          <p className="text-lg font-bold text-[#1B1B24]">{t('app.loading.checking_config')}</p>
        </div>
      </div>
    );
  }

  if (showApiKeySetup) {
    return (
      <div className="min-h-screen bg-[#FCF8FF]">
        <Suspense fallback={screenFallback}>
          <ApiKeySetupScreen
            onSave={handleSaveConfig}
            initialConfig={appConfig || undefined}
            onCancel={appConfig ? () => setShowApiKeySetup(false) : undefined}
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

  return (
    <div className="min-h-screen bg-[#FCF8FF] text-[#1B1B24] font-sans flex flex-col">
      <header className="bg-white/95 backdrop-blur-md border-b border-[#E3E0F4] sticky top-0 z-20">
        <div className="max-w-6xl mx-auto px-3 sm:px-6 h-16 flex items-center justify-between gap-2 sm:gap-4">
          {/* Brand (Desktop) & Compact Non-Clipping Stepper (Mobile) */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="hidden md:flex items-center gap-2 shrink-0">
              <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#4F46E5] to-[#3525CD] text-white flex items-center justify-center shadow-sm">
                <BookOpen className="w-5 h-5" />
              </div>
              <div className="flex items-baseline gap-1.5">
                <span className="font-display font-extrabold text-lg text-[#1B1B24] tracking-tight">
                  {t('login.title')}
                </span>
                <span className="hidden xl:inline text-xs font-medium text-[#464555]">
                  · {t('login.subtitle')}
                </span>
              </div>
            </div>

            {/* Compact Mobile Stepper Pill (< md): Zero clipping at 360px+ & 7 languages */}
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

          {/* Right Utilities */}
          <div className="shrink-0 flex items-center gap-1 sm:gap-2">
            <div className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#F5F2FF] rounded-full border border-[#D5CEFF] text-[#1B1B24] text-xs sm:text-sm font-semibold">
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
                className="bg-transparent border-none outline-none cursor-pointer pr-0.5 max-w-[88px] sm:max-w-none text-[#1B1B24]"
              >
                {SUPPORTED_LANGUAGES.map((lang) => (
                  <option key={lang.code} value={lang.code}>
                    {lang.name}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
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
            <SetupScreen onStart={handleStart} onHistoryStart={handleHistoricalStart} initialDraft={setupDraft} />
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
              teacherStyle={appConfig?.teacherStyle || 'enthusiastic'}
              volume={appConfig?.volume ?? 100}
              audioEngine={appConfig?.audioEngine || 'ai'}
              onAudioEngineChange={(nextEngine) => {
                localStorage.setItem('tutorxyz_audio_engine', nextEngine);
                setAppConfig((prev) => (prev ? { ...prev, audioEngine: nextEngine } : prev));
              }}
            />
          )}
          {mode === 'speaking' && (
            <SpeakingScreen
              words={words}
              onComplete={handleSpeakingComplete}
              onRestart={handleRestart}
              teacherStyle={appConfig?.teacherStyle || 'enthusiastic'}
              volume={appConfig?.volume ?? 100}
            />
          )}
          {mode === 'written' && (
            <WrittenScreen words={words} onComplete={handleWrittenComplete} onRestart={handleRestart} />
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
