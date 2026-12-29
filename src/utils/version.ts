export interface AppVersionInfo {
  version: string;
  buildNumber: string;
  gitSha: string;
  buildTime: string;
  fullVersion: string;
  shortLabel: string;
}

const env = (import.meta as any).env || {};
const version = env.VITE_APP_VERSION || '0.0.0-dev';
const buildNumber = env.VITE_BUILD_NUMBER || '0';
const gitSha = env.VITE_GIT_SHA || 'local';
const buildTime = env.VITE_BUILD_TIME || '';
const fullVersion = env.VITE_APP_FULL_VERSION || `v${version}+b${buildNumber}.${gitSha}`;

export const APP_VERSION_INFO: AppVersionInfo = {
  version,
  buildNumber,
  gitSha,
  buildTime,
  fullVersion,
  shortLabel: `v${version} · #${buildNumber} (${gitSha})`,
};

export function formatBuildTime(iso: string): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString(undefined, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return iso;
  }
}

const VERSION_CHECK_COOLDOWN_MS = 60_000;
let lastCheckedAt = 0;
let cachedNewVersion: AppVersionInfo | null = null;
let inFlightCheck: Promise<AppVersionInfo | null> | null = null;

/**
 * Checks /version.json (cache-busted) to detect if a newer version has been deployed.
 * Deduplicates concurrent requests and throttles checks to avoid redundant polling.
 */
export async function checkForNewVersion(force = false): Promise<AppVersionInfo | null> {
  if (typeof window === 'undefined' || env.DEV) return null;
  if (cachedNewVersion) return cachedNewVersion;

  const now = Date.now();
  if (!force && lastCheckedAt > 0 && now - lastCheckedAt < VERSION_CHECK_COOLDOWN_MS) {
    return null;
  }

  if (inFlightCheck) {
    return inFlightCheck;
  }

  lastCheckedAt = now;
  inFlightCheck = (async () => {
    try {
      const res = await fetch(`/version.json?t=${now}`, { cache: 'no-store' });
      if (!res.ok) return null;
      const remote = await res.json();
      if (remote?.fullVersion && remote.fullVersion !== APP_VERSION_INFO.fullVersion) {
        cachedNewVersion = {
          version: remote.version || '',
          buildNumber: remote.buildNumber || '',
          gitSha: remote.gitSha || '',
          buildTime: remote.buildTime || '',
          fullVersion: remote.fullVersion,
          shortLabel: `v${remote.version} · #${remote.buildNumber} (${remote.gitSha})`,
        };
        return cachedNewVersion;
      }
      return null;
    } catch {
      return null;
    } finally {
      inFlightCheck = null;
    }
  })();

  return inFlightCheck;
}
