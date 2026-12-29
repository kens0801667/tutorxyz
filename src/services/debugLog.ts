import { useSyncExternalStore } from 'react';
import * as Sentry from '@sentry/react';
import { APP_VERSION_INFO } from '../utils/version';
import { getApiActivitySnapshot } from './apiActivity';

export type DebugLogLevel = 'info' | 'warn' | 'error';

export interface DebugLogEntry {
  id: number;
  ts: string;
  relMs: number;
  level: DebugLogLevel;
  scope: string;
  message: string;
  data?: string;
}

export interface DebugStateSnapshot {
  enabled: boolean;
  logs: DebugLogEntry[];
}

const DEBUG_STORAGE_KEY = 'tutorxyz_debug_mode';
const MAX_LOG_ENTRIES = 300;
const sessionStartMs = Date.now();

let seq = 0;
let entries: DebugLogEntry[] = [];
let debugEnabled = false;
let consoleHookInstalled = false;

const listeners = new Set<() => void>();

function sanitizeText(raw: string): string {
  return raw
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED_API_KEY]')
    .replace(/Bearer\s+[0-9A-Za-z\-._~+/]+=*/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(/ya29\.[0-9A-Za-z\-._]+/g, '[REDACTED_OAUTH_TOKEN]');
}

function serializeData(data: unknown): string | undefined {
  if (data === undefined) return undefined;
  try {
    const str =
      typeof data === 'string'
        ? data
        : JSON.stringify(data, (_k, v) => {
            if (v instanceof Error) {
              return { name: v.name, message: v.message };
            }
            return v;
          });
    const clean = sanitizeText(str || '');
    return clean.length > 600 ? `${clean.slice(0, 600)}…` : clean;
  } catch {
    return sanitizeText(String(data)).slice(0, 600);
  }
}

function readInitialDebugEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    const paramVal = params.get('debug');
    if (paramVal === '1' || paramVal === 'true') {
      window.sessionStorage.setItem(DEBUG_STORAGE_KEY, '1');
      return true;
    }
    if (paramVal === '0' || paramVal === 'false') {
      window.sessionStorage.removeItem(DEBUG_STORAGE_KEY);
      return false;
    }
    return window.sessionStorage.getItem(DEBUG_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

debugEnabled = readInitialDebugEnabled();

function buildSnapshot(): DebugStateSnapshot {
  return {
    enabled: debugEnabled,
    logs: entries,
  };
}

let cachedSnapshot: DebugStateSnapshot = buildSnapshot();

function emit() {
  cachedSnapshot = buildSnapshot();
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // ignore
    }
  });
}

export function debugLog(
  scope: string,
  message: string,
  data?: unknown,
  level: DebugLogLevel = 'info'
): void {
  const now = Date.now();
  const entry: DebugLogEntry = {
    id: ++seq,
    ts: new Date(now).toISOString().slice(11, 23),
    relMs: now - sessionStartMs,
    level,
    scope,
    message: sanitizeText(message),
    data: serializeData(data),
  };
  entries = [...entries.slice(-(MAX_LOG_ENTRIES - 1)), entry];
  emit();
}

export function installDebugHooks(): void {
  if (consoleHookInstalled || typeof window === 'undefined') return;
  consoleHookInstalled = true;

  const origWarn = console.warn.bind(console);
  const origError = console.error.bind(console);

  console.warn = (...args: unknown[]) => {
    try {
      const msg = args.map((a) => (typeof a === 'string' ? a : serializeData(a) || String(a))).join(' ');
      debugLog('console', msg.slice(0, 400), undefined, 'warn');
    } catch {
      // ignore
    }
    origWarn(...args);
  };

  console.error = (...args: unknown[]) => {
    try {
      const msg = args.map((a) => (typeof a === 'string' ? a : serializeData(a) || String(a))).join(' ');
      debugLog('console', msg.slice(0, 400), undefined, 'error');
    } catch {
      // ignore
    }
    origError(...args);
  };

  window.addEventListener('error', (event) => {
    debugLog(
      'window.error',
      event.message || 'Uncaught error',
      { filename: event.filename, lineno: event.lineno, colno: event.colno },
      'error'
    );
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason instanceof Error ? event.reason.message : String(event.reason);
    debugLog('unhandledrejection', reason, undefined, 'error');
  });

  debugLog('App', 'Diagnostics initialized', {
    version: APP_VERSION_INFO.fullVersion,
    ua: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
    isSecureContext: window.isSecureContext,
    hasAudioWorklet: typeof AudioWorkletNode !== 'undefined',
    hasSpeechSynthesis: 'speechSynthesis' in window,
    viewport: `${window.innerWidth}x${window.innerHeight}`,
  });
}

export function isDebugModeEnabled(): boolean {
  return debugEnabled;
}

export function setDebugModeEnabled(enabled: boolean): void {
  if (debugEnabled === enabled) return;
  debugEnabled = enabled;
  try {
    if (enabled) {
      window.sessionStorage.setItem(DEBUG_STORAGE_KEY, '1');
    } else {
      window.sessionStorage.removeItem(DEBUG_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
  debugLog('Debug', enabled ? 'Debug mode enabled' : 'Debug mode disabled');
  emit();
}

export function toggleDebugMode(): boolean {
  setDebugModeEnabled(!debugEnabled);
  return debugEnabled;
}

export function clearDebugLogs(): void {
  entries = [];
  debugLog('Debug', 'Logs cleared');
  emit();
}

export function buildDebugReportPayload(userNote = '') {
  const apiSnapshot = getApiActivitySnapshot();
  return {
    generatedAt: new Date().toISOString(),
    appVersion: APP_VERSION_INFO.fullVersion,
    userNote: sanitizeText(userNote.trim()),
    url: typeof window !== 'undefined' ? `${window.location.origin}${window.location.pathname}` : '',
    device:
      typeof navigator !== 'undefined'
        ? {
            userAgent: navigator.userAgent,
            platform: navigator.platform,
            language: navigator.language,
            maxTouchPoints: navigator.maxTouchPoints,
            viewport:
              typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : '',
            isSecureContext: typeof window !== 'undefined' ? window.isSecureContext : false,
            online: navigator.onLine,
          }
        : {},
    apiActivity: {
      liveConnected: apiSnapshot.liveConnected,
      liveModel: apiSnapshot.liveModel,
      lastErrorKind: apiSnapshot.lastErrorKind,
      counts: apiSnapshot.counts,
      recent: apiSnapshot.recent,
    },
    logCount: entries.length,
    logs: entries,
  };
}

export function formatDebugReportJson(userNote = ''): string {
  return JSON.stringify(buildDebugReportPayload(userNote), null, 2);
}

export interface UploadDebugLogResult {
  uploaded: boolean;
  eventId?: string;
  reason?: 'no_dsn' | 'failed';
  errorMessage?: string;
}

export async function uploadDebugLogToSentry(userNote = ''): Promise<UploadDebugLogResult> {
  const dsn = (import.meta as any).env?.VITE_SENTRY_DSN;
  const client = Sentry.getClient();
  if (!dsn || !client) {
    return { uploaded: false, reason: 'no_dsn' };
  }

  try {
    const payload = buildDebugReportPayload(userNote);
    const jsonStr = JSON.stringify(payload, null, 2);
    const tailText = entries
      .slice(-40)
      .map((e) => `${e.ts} [${e.level.toUpperCase()}][${e.scope}] ${e.message}${e.data ? ` ${e.data}` : ''}`)
      .join('\n');

    let capturedEventId: string | undefined;
    Sentry.withScope((scope) => {
      scope.setTag('debug_report', 'true');
      scope.setTag('device_touch', String(typeof navigator !== 'undefined' ? navigator.maxTouchPoints > 0 : false));
      scope.setExtra('appVersion', payload.appVersion);
      scope.setExtra('userNote', payload.userNote);
      scope.setExtra('device', payload.device);
      scope.setExtra('apiActivity', payload.apiActivity);
      scope.setExtra('recentLogsTail', tailText);
      scope.addAttachment({
        filename: `tutorxyz-debug-${Date.now()}.json`,
        data: jsonStr,
        contentType: 'application/json',
      });
      const summary = payload.userNote
        ? `User Debug Log Report: ${payload.userNote.slice(0, 80)}`
        : `User Debug Log Report (${payload.logCount} entries)`;
      capturedEventId = Sentry.captureMessage(summary, 'info');
    });

    await Sentry.flush(4000);
    debugLog('Debug', 'Uploaded diagnostic log to Sentry', { eventId: capturedEventId });
    return { uploaded: true, eventId: capturedEventId };
  } catch (err: any) {
    return {
      uploaded: false,
      reason: 'failed',
      errorMessage: String(err?.message || err),
    };
  }
}

export function subscribeDebugState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getDebugStateSnapshot(): DebugStateSnapshot {
  return cachedSnapshot;
}

export function useDebugState(): DebugStateSnapshot {
  return useSyncExternalStore(subscribeDebugState, getDebugStateSnapshot, getDebugStateSnapshot);
}
