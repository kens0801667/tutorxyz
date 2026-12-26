import * as Sentry from '@sentry/react';

declare global {
  interface Window {
    dataLayer: any[];
    gtag: (...args: any[]) => void;
  }
}

export interface VisitorBackground {
  visitorId: string;
  visitCount: number;
  isReturningVisitor: boolean;
  firstVisitAt: string;
  browserLanguage: string;
  supportedLanguages: string;
  uiLanguage: string;
  timezone: string;
  screenResolution: string;
  viewportSize: string;
  deviceType: 'mobile' | 'tablet' | 'desktop';
  osPlatform: string;
  colorScheme: 'dark' | 'light';
  networkType: string;
  speechRecognitionSupported: boolean;
  speechSynthesisSupported: boolean;
  audioWorkletSupported: boolean;
  referrer: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  appVersion: string;
}

const VISITOR_ID_KEY = 'tutorxyz_visitor_id';
const VISIT_COUNT_KEY = 'tutorxyz_visit_count';
const FIRST_VISIT_KEY = 'tutorxyz_first_visit_at';
const SESSION_COUNTED_KEY = 'tutorxyz_session_counted';

let isInitialized = false;
let currentScreen: string | null = null;
let screenEnterTime: number = Date.now();

function getMeasurementId(): string | undefined {
  return (import.meta as any).env?.VITE_GA_MEASUREMENT_ID;
}

function detectDeviceType(): 'mobile' | 'tablet' | 'desktop' {
  const ua = navigator.userAgent.toLowerCase();
  if (/(tablet|ipad|playbook|silk)|(android(?!.*mobi))/i.test(ua)) {
    return 'tablet';
  }
  if (/mobile|iphone|ipod|android|blackberry|opera mini|iemobile/i.test(ua)) {
    return 'mobile';
  }
  return 'desktop';
}

function detectOS(): string {
  const ua = navigator.userAgent;
  if (/Windows/i.test(ua)) return 'Windows';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'macOS';
  if (/Android/i.test(ua)) return 'Android';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'Other';
}

function getOrCreateVisitorStats(): {
  visitorId: string;
  visitCount: number;
  isReturningVisitor: boolean;
  firstVisitAt: string;
} {
  try {
    let visitorId = localStorage.getItem(VISITOR_ID_KEY);
    if (!visitorId) {
      visitorId =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `v_${Date.now()}_${Math.random().toString(36).substring(2, 10)}`;
      localStorage.setItem(VISITOR_ID_KEY, visitorId);
    }

    let firstVisitAt = localStorage.getItem(FIRST_VISIT_KEY);
    if (!firstVisitAt) {
      firstVisitAt = new Date().toISOString();
      localStorage.setItem(FIRST_VISIT_KEY, firstVisitAt);
    }

    let visitCount = parseInt(localStorage.getItem(VISIT_COUNT_KEY) || '0', 10);
    if (!sessionStorage.getItem(SESSION_COUNTED_KEY)) {
      visitCount += 1;
      localStorage.setItem(VISIT_COUNT_KEY, visitCount.toString());
      sessionStorage.setItem(SESSION_COUNTED_KEY, 'true');
    }

    return {
      visitorId,
      visitCount,
      isReturningVisitor: visitCount > 1,
      firstVisitAt,
    };
  } catch {
    return {
      visitorId: 'anonymous',
      visitCount: 1,
      isReturningVisitor: false,
      firstVisitAt: new Date().toISOString(),
    };
  }
}

/**
 * Collects non-PII visitor background and device capability information.
 */
export function collectVisitorBackground(uiLanguage = 'zh-Hant'): VisitorBackground {
  const stats = getOrCreateVisitorStats();
  const urlParams = new URLSearchParams(window.location.search);
  const connection = (navigator as any).connection || (navigator as any).mozConnection || (navigator as any).webkitConnection;
  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;

  return {
    visitorId: stats.visitorId,
    visitCount: stats.visitCount,
    isReturningVisitor: stats.isReturningVisitor,
    firstVisitAt: stats.firstVisitAt,
    browserLanguage: navigator.language || 'unknown',
    supportedLanguages: navigator.languages ? navigator.languages.join(',') : navigator.language || 'unknown',
    uiLanguage,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'unknown',
    screenResolution: `${window.screen.width}x${window.screen.height}`,
    viewportSize: `${window.innerWidth}x${window.innerHeight}`,
    deviceType: detectDeviceType(),
    osPlatform: detectOS(),
    colorScheme: window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    networkType: connection?.effectiveType || 'unknown',
    speechRecognitionSupported: Boolean('SpeechRecognition' in window || 'webkitSpeechRecognition' in window),
    speechSynthesisSupported: Boolean('speechSynthesis' in window),
    audioWorkletSupported: Boolean(AudioCtx && 'audioWorklet' in AudioCtx.prototype),
    referrer: document.referrer || 'direct',
    utmSource: urlParams.get('utm_source') || undefined,
    utmMedium: urlParams.get('utm_medium') || undefined,
    utmCampaign: urlParams.get('utm_campaign') || undefined,
    utmTerm: urlParams.get('utm_term') || undefined,
    utmContent: urlParams.get('utm_content') || undefined,
    appVersion: (import.meta as any).env?.VITE_APP_FULL_VERSION || (import.meta as any).env?.VITE_APP_VERSION || '1.2.0',
  };
}

function sanitizeParams(params?: Record<string, any>): Record<string, any> {
  if (!params) return {};
  const sanitized = { ...params };
  delete sanitized.apiKey;
  delete sanitized.geminiApiKey;
  delete sanitized.accessToken;
  delete sanitized.token;
  return sanitized;
}

/**
 * Initializes Google Analytics 4 (gtag.js) and records initial visitor background context.
 */
export function initAnalytics(uiLanguage = 'zh-Hant'): void {
  if (isInitialized || typeof window === 'undefined') return;
  isInitialized = true;

  const measurementId = getMeasurementId();
  const background = collectVisitorBackground(uiLanguage);

  // Attach visitor background context to Sentry for richer diagnostics
  Sentry.setContext('visitor_background', background as Record<string, any>);
  Sentry.setTag('device_type', background.deviceType);
  Sentry.setTag('os_platform', background.osPlatform);
  Sentry.setTag('ui_language', background.uiLanguage);

  if (measurementId) {
    window.dataLayer = window.dataLayer || [];
    window.gtag = function gtag() {
      window.dataLayer.push(arguments);
    };

    const script = document.createElement('script');
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(measurementId)}`;
    document.head.appendChild(script);

    window.gtag('js', new Date());
    window.gtag('set', 'user_properties', {
      visitor_id: background.visitorId,
      visit_count: background.visitCount,
      is_returning_visitor: background.isReturningVisitor,
      browser_language: background.browserLanguage,
      ui_language: background.uiLanguage,
      timezone: background.timezone,
      device_type: background.deviceType,
      os_platform: background.osPlatform,
      speech_recognition_supported: background.speechRecognitionSupported,
      speech_synthesis_supported: background.speechSynthesisSupported,
      audio_worklet_supported: background.audioWorkletSupported,
    });
    window.gtag('config', measurementId, {
      send_page_view: true,
      app_version: background.appVersion,
    });
  }

  trackEvent('session_initialized', {
    visit_count: background.visitCount,
    is_returning_visitor: background.isReturningVisitor,
    browser_language: background.browserLanguage,
    ui_language: background.uiLanguage,
    timezone: background.timezone,
    screen_resolution: background.screenResolution,
    viewport_size: background.viewportSize,
    device_type: background.deviceType,
    os_platform: background.osPlatform,
    network_type: background.networkType,
    speech_recognition_supported: background.speechRecognitionSupported,
    speech_synthesis_supported: background.speechSynthesisSupported,
    audio_worklet_supported: background.audioWorkletSupported,
    referrer: background.referrer,
    utm_source: background.utmSource,
    utm_medium: background.utmMedium,
    utm_campaign: background.utmCampaign,
  });
}

/**
 * Updates user properties in GA4 and Sentry (e.g., when UI language or teacher style changes).
 */
export function setAnalyticsUserProperties(properties: Record<string, any>): void {
  const sanitized = sanitizeParams(properties);
  if (typeof window !== 'undefined' && typeof window.gtag === 'function') {
    window.gtag('set', 'user_properties', sanitized);
  }
  Object.entries(sanitized).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      Sentry.setTag(key, String(value));
    }
  });
}

/**
 * Sends a structured custom event to GA4.
 */
export function trackEvent(eventName: string, params?: Record<string, any>): void {
  const sanitized = sanitizeParams(params);

  if (typeof window !== 'undefined' && typeof window.gtag === 'function') {
    window.gtag('event', eventName, sanitized);
  } else if ((import.meta as any).env?.DEV) {
    console.debug(`[Analytics::${eventName}]`, sanitized);
  }
}

/**
 * Tracks virtual SPA screen views and calculates duration spent on the previous screen.
 */
export function trackScreenView(screenName: string, additionalParams?: Record<string, any>): void {
  const now = Date.now();
  if (currentScreen && currentScreen !== screenName) {
    const durationSec = Math.round((now - screenEnterTime) / 1000);
    trackEvent('screen_timing', {
      previous_screen: currentScreen,
      next_screen: screenName,
      duration_sec: durationSec,
    });
  }

  currentScreen = screenName;
  screenEnterTime = now;

  trackEvent('screen_view', {
    screen_name: screenName,
    app_name: 'tutorxyz',
    ...sanitizeParams(additionalParams),
  });
}

// ============================================================================
// Domain-Specific Analytics Helpers for tutorxyz
// ============================================================================

export function trackAuthEvent(
  status: 'attempt' | 'success' | 'error' | 'logout',
  details?: Record<string, any>
): void {
  trackEvent(`auth_${status}`, details);
}

export function trackLanguageChange(newLanguage: string, sourceScreen: string): void {
  setAnalyticsUserProperties({ ui_language: newLanguage });
  trackEvent('language_changed', {
    ui_language: newLanguage,
    source_screen: sourceScreen,
  });
}

export function trackConfigSaved(config: {
  teacherStyle: string;
  geminiModel?: string;
  geminiLiveModel?: string;
  volume?: number;
}): void {
  setAnalyticsUserProperties({
    teacher_style: config.teacherStyle,
    gemini_model: config.geminiModel,
    gemini_live_model: config.geminiLiveModel,
  });
  trackEvent('config_saved', {
    teacher_style: config.teacherStyle,
    gemini_model: config.geminiModel,
    gemini_live_model: config.geminiLiveModel,
    volume: config.volume,
  });
}

export function trackLessonStart(params: {
  inputMode: 'topic' | 'image' | 'text' | 'history';
  level?: string;
  topic?: string;
  wordCount: number;
  uiLang: string;
}): void {
  trackEvent('lesson_started', {
    input_mode: params.inputMode,
    level: params.level || 'custom',
    topic: params.topic || 'custom',
    word_count: params.wordCount,
    ui_language: params.uiLang,
  });
}

export function trackMicCheck(params: {
  status: 'completed' | 'skipped' | 'error';
  errorKey?: string;
  hasDetectedSound?: boolean;
  deviceCount?: number;
}): void {
  trackEvent('mic_check_result', {
    status: params.status,
    error_key: params.errorKey,
    has_detected_sound: params.hasDetectedSound,
    device_count: params.deviceCount,
  });
}

export function trackLearningAction(params: {
  action: 'pronounce_word' | 'play_teacher_script' | 'play_example' | 'complete' | 'skip' | 'abandon';
  wordIndex: number;
  totalWords: number;
  teacherStyle: string;
}): void {
  trackEvent('learning_interaction', {
    action: params.action,
    word_index: params.wordIndex + 1,
    total_words: params.totalWords,
    progress_pct: params.totalWords > 0 ? Math.round(((params.wordIndex + 1) / params.totalWords) * 100) : 0,
    teacher_style: params.teacherStyle,
  });
}

export function trackSpeakingResult(params: {
  action: 'connected' | 'completed' | 'abandoned' | 'error';
  score?: number;
  totalWords: number;
  teacherStyle: string;
}): void {
  trackEvent('speaking_session', {
    action: params.action,
    speaking_score: params.score,
    total_words: params.totalWords,
    teacher_style: params.teacherStyle,
  });
}

export function trackWrittenQuestion(params: {
  questionType: 'multiple_choice' | 'fill_in_the_blank';
  isCorrect: boolean;
  questionIndex: number;
  totalQuestions: number;
}): void {
  trackEvent('written_question_answered', {
    question_type: params.questionType,
    is_correct: params.isCorrect,
    question_number: params.questionIndex + 1,
    total_questions: params.totalQuestions,
  });
}

export function trackSessionReport(params: {
  finalScore: number;
  writtenScore: number;
  speakingScore: number;
  totalWords: number;
  mistakesCount: number;
  totalSessionSec: number;
  calendarSyncStatus: 'success' | 'failed' | 'skipped';
  topic?: string;
  level?: string;
}): void {
  trackEvent('lesson_completed_report', {
    final_score: params.finalScore,
    written_score: params.writtenScore,
    speaking_score: params.speakingScore,
    total_words: params.totalWords,
    mistakes_count: params.mistakesCount,
    total_session_sec: params.totalSessionSec,
    calendar_sync_status: params.calendarSyncStatus,
    topic: params.topic,
    level: params.level,
  });
}

