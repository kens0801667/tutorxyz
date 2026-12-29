import { useSyncExternalStore } from 'react';

export type ApiActivityKind = 'models' | 'text' | 'image' | 'tts' | 'asr' | 'live';
export type ApiActivityStatus = 'running' | 'success' | 'rate_limited' | 'error';

export interface ApiActivityEntry {
  id: string;
  kind: ApiActivityKind;
  operation: string;
  model?: string;
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
  status: ApiActivityStatus;
  background?: boolean;
}

export interface ApiActivitySnapshot {
  activeCount: number;
  activeKinds: ApiActivityKind[];
  activeEntry: ApiActivityEntry | null;
  isPulsing: boolean;
  liveConnected: boolean;
  liveStreaming: boolean;
  liveModel?: string;
  lastErrorKind: 'rate_limited' | 'error' | null;
  lastErrorAt: number | null;
  counts: {
    standard: number;
    tts: number;
    asr: number;
    liveSessions: number;
    total: number;
  };
  recent: ApiActivityEntry[];
}

const MIN_PULSE_HOLD_MS = 480;
const LIVE_STREAM_PULSE_MS = 360;
const ERROR_HIGHLIGHT_MS = 4500;
const MAX_RECENT_ENTRIES = 10;

let seq = 0;
const activeEntries = new Map<string, ApiActivityEntry>();
let recentEntries: ApiActivityEntry[] = [];
const counts = {
  standard: 0,
  tts: 0,
  asr: 0,
  liveSessions: 0,
  total: 0,
};

let pulseUntil = 0;
let pulseTimer: ReturnType<typeof setTimeout> | null = null;
let liveConnected = false;
let liveModel: string | undefined;
let liveStreamingUntil = 0;
let liveStreamTimer: ReturnType<typeof setTimeout> | null = null;
let lastErrorKind: 'rate_limited' | 'error' | null = null;
let lastErrorAt: number | null = null;
let errorClearTimer: ReturnType<typeof setTimeout> | null = null;

const listeners = new Set<() => void>();

function buildSnapshot(): ApiActivitySnapshot {
  const now = Date.now();
  const activeList = Array.from(activeEntries.values());
  const activeKinds = Array.from(new Set(activeList.map((e) => e.kind)));
  const activeEntry = activeList.length > 0 ? activeList[activeList.length - 1] : null;
  const errorFresh = lastErrorAt !== null && now - lastErrorAt < ERROR_HIGHLIGHT_MS;

  return {
    activeCount: activeList.length,
    activeKinds,
    activeEntry,
    isPulsing: activeList.length > 0 || now < pulseUntil,
    liveConnected,
    liveStreaming: liveConnected && now < liveStreamingUntil,
    liveModel,
    lastErrorKind: errorFresh ? lastErrorKind : null,
    lastErrorAt: errorFresh ? lastErrorAt : null,
    counts: { ...counts },
    recent: [...recentEntries],
  };
}

let cachedSnapshot: ApiActivitySnapshot = buildSnapshot();

function emit() {
  cachedSnapshot = buildSnapshot();
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  });
}

function schedulePulseHold(durationMs = MIN_PULSE_HOLD_MS) {
  const target = Date.now() + durationMs;
  if (target > pulseUntil) {
    pulseUntil = target;
  }
  if (pulseTimer) clearTimeout(pulseTimer);
  const delay = Math.max(20, pulseUntil - Date.now());
  pulseTimer = setTimeout(() => {
    pulseTimer = null;
    emit();
  }, delay);
}

export function beginApiActivity(
  kind: ApiActivityKind,
  operation: string,
  model?: string,
  background = false
): (status?: 'success' | 'rate_limited' | 'error', finalModel?: string) => void {
  const id = `api_${Date.now()}_${++seq}`;
  const entry: ApiActivityEntry = {
    id,
    kind,
    operation,
    model,
    startedAt: Date.now(),
    status: 'running',
    background,
  };

  activeEntries.set(id, entry);
  counts.total += 1;
  if (kind === 'tts') {
    counts.tts += 1;
  } else if (kind === 'asr') {
    counts.asr += 1;
  } else if (kind === 'live') {
    counts.liveSessions += 1;
  } else {
    counts.standard += 1;
  }

  schedulePulseHold(MIN_PULSE_HOLD_MS);
  emit();

  let finished = false;
  return (status: 'success' | 'rate_limited' | 'error' = 'success', finalModel?: string) => {
    if (finished) return;
    finished = true;

    const current = activeEntries.get(id);
    activeEntries.delete(id);

    const endedAt = Date.now();
    const completed: ApiActivityEntry = {
      ...(current || entry),
      model: finalModel || current?.model || model,
      endedAt,
      durationMs: Math.max(1, endedAt - (current?.startedAt || entry.startedAt)),
      status,
    };

    recentEntries = [completed, ...recentEntries].slice(0, MAX_RECENT_ENTRIES);

    if (status === 'rate_limited' || status === 'error') {
      lastErrorKind = status;
      lastErrorAt = endedAt;
      if (errorClearTimer) clearTimeout(errorClearTimer);
      errorClearTimer = setTimeout(() => {
        errorClearTimer = null;
        emit();
      }, ERROR_HIGHLIGHT_MS + 50);
    }

    schedulePulseHold(Math.min(MIN_PULSE_HOLD_MS, 320));
    emit();
  };
}

export function setLiveActivityState(connected: boolean, model?: string): void {
  const wasConnected = liveConnected;
  liveConnected = connected;
  if (connected) {
    liveModel = model || liveModel;
    if (!wasConnected) {
      counts.liveSessions += 1;
      counts.total += 1;
      const liveEntry: ApiActivityEntry = {
        id: `live_${Date.now()}_${++seq}`,
        kind: 'live',
        operation: 'liveSession',
        model: liveModel,
        startedAt: Date.now(),
        status: 'running',
      };
      recentEntries = [liveEntry, ...recentEntries].slice(0, MAX_RECENT_ENTRIES);
    }
    pulseLiveActivity();
  } else {
    liveStreamingUntil = 0;
    if (liveStreamTimer) {
      clearTimeout(liveStreamTimer);
      liveStreamTimer = null;
    }
    if (wasConnected) {
      const idx = recentEntries.findIndex((e) => e.kind === 'live' && e.status === 'running');
      if (idx !== -1) {
        const now = Date.now();
        recentEntries = recentEntries.map((e, i) =>
          i === idx
            ? {
                ...e,
                endedAt: now,
                durationMs: Math.max(1, now - e.startedAt),
                status: 'success',
              }
            : e
        );
      }
    }
  }
  emit();
}

export function pulseLiveActivity(): void {
  if (!liveConnected) return;
  const now = Date.now();
  const alreadyStreaming = now < liveStreamingUntil;
  liveStreamingUntil = now + LIVE_STREAM_PULSE_MS;
  if (liveStreamTimer) clearTimeout(liveStreamTimer);
  liveStreamTimer = setTimeout(() => {
    liveStreamTimer = null;
    emit();
  }, LIVE_STREAM_PULSE_MS + 20);
  if (!alreadyStreaming) {
    emit();
  }
}

export function resetApiActivityStats(): void {
  counts.standard = 0;
  counts.tts = 0;
  counts.asr = 0;
  counts.liveSessions = 0;
  counts.total = 0;
  recentEntries = [];
  lastErrorKind = null;
  lastErrorAt = null;
  emit();
}

export function subscribeApiActivity(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getApiActivitySnapshot(): ApiActivitySnapshot {
  return cachedSnapshot;
}

export function useApiActivity(): ApiActivitySnapshot {
  return useSyncExternalStore(subscribeApiActivity, getApiActivitySnapshot, getApiActivitySnapshot);
}
