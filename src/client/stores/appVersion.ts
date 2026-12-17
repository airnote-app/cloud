import { useSyncExternalStore } from 'react';
import type { AppVersionManifest } from '@shared/types';
import i18n from '@client/i18n';
import {
  getActiveNotificationUserId,
  getNotificationSnapshot,
  pushAppNotification,
} from '@client/stores/notifications';

export const APP_UPDATE_DEDUPE_PREFIX = 'app-update:';
export const MIN_CHECK_COOLDOWN_MS = 60_000;
export const POLL_INTERVAL_MS = 5 * 60 * 1000;
const INITIAL_CHECK_DELAY_MS = 3_000;

export interface AppUpdateSnapshot {
  currentVersion: string;
  currentBuildId: string;
  availableUpdate: AppVersionManifest | null;
  dismissedBuildId: string | null;
  checking: boolean;
  lastCheckedAt: number | null;
}

export type AppUpdateCheckStatus = 'update-available' | 'up-to-date' | 'skipped' | 'error';

export interface AppUpdateCheckResult {
  status: AppUpdateCheckStatus;
  manifest: AppVersionManifest | null;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Pick<Response, 'ok' | 'json'>>;

function readCompileTimeVersion(): string {
  try {
    if (typeof __APP_VERSION__ === 'string' && __APP_VERSION__.trim()) {
      return __APP_VERSION__.trim();
    }
  } catch {
    // Running outside Vite bundle (e.g. Node Vitest)
  }
  return '0.0.0';
}

function readCompileTimeBuildId(): string {
  try {
    if (typeof __APP_BUILD_ID__ === 'string' && __APP_BUILD_ID__.trim()) {
      return __APP_BUILD_ID__.trim();
    }
  } catch {
    // Running outside Vite bundle (e.g. Node Vitest)
  }
  return 'dev';
}

let currentVersion = readCompileTimeVersion();
let currentBuildId = readCompileTimeBuildId();
let fetchImpl: FetchLike | null = null;
let nowImpl: () => number = () => Date.now();

let snapshot: AppUpdateSnapshot = {
  currentVersion,
  currentBuildId,
  availableUpdate: null,
  dismissedBuildId: null,
  checking: false,
  lastCheckedAt: null,
};

let lastCheckAttemptAt = 0;
let inFlightCheck: Promise<AppUpdateCheckResult> | null = null;
const notifiedKeys = new Set<string>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function setSnapshot(patch: Partial<AppUpdateSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  emit();
}

export function getAppUpdateSnapshot(): AppUpdateSnapshot {
  return snapshot;
}

export function subscribeAppUpdate(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAppUpdate(): AppUpdateSnapshot {
  return useSyncExternalStore(subscribeAppUpdate, getAppUpdateSnapshot, getAppUpdateSnapshot);
}

export function parseVersionManifest(raw: unknown): AppVersionManifest | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const version = typeof obj.version === 'string' ? obj.version.trim() : '';
  const buildId = typeof obj.buildId === 'string' ? obj.buildId.trim() : '';
  if (!version || !buildId || version.length > 64 || buildId.length > 128) {
    return null;
  }
  const builtAt =
    typeof obj.builtAt === 'number' && Number.isFinite(obj.builtAt) ? obj.builtAt : undefined;
  return builtAt !== undefined ? { version, buildId, builtAt } : { version, buildId };
}

export function isRemoteManifestDifferent(
  current: { version: string; buildId: string },
  remote: AppVersionManifest,
): boolean {
  if (current.buildId === 'dev' || remote.buildId === 'dev') {
    return (
      current.version !== '0.0.0' &&
      remote.version !== '0.0.0' &&
      remote.version !== current.version
    );
  }
  return remote.buildId !== current.buildId || remote.version !== current.version;
}

function pushUpdateNotificationIfNeeded(remote: AppVersionManifest): void {
  const userScope = getActiveNotificationUserId() ?? '__default__';
  const scopeKey = `${userScope}:${remote.buildId}`;
  if (notifiedKeys.has(scopeKey)) return;

  const dedupeKey = `${APP_UPDATE_DEDUPE_PREFIX}${remote.buildId}`;
  const existing = getNotificationSnapshot().items.some((item) => item.dedupeKey === dedupeKey);
  notifiedKeys.add(scopeKey);
  if (existing) return;

  const versionChanged = remote.version !== currentVersion;
  pushAppNotification({
    titleKey: versionChanged
      ? 'notifications:items.appUpdateVersionTitle'
      : 'notifications:items.appUpdateBuildTitle',
    titleParams: versionChanged ? { version: remote.version } : undefined,
    bodyKey: versionChanged
      ? 'notifications:items.appUpdateVersionBody'
      : 'notifications:items.appUpdateBuildBody',
    bodyParams: versionChanged
      ? { current: currentVersion, version: remote.version }
      : undefined,
    category: 'system',
    severity: 'info',
    source: 'airnote',
    read: true,
    dedupeKey,
    action: {
      label: String(i18n.t('notifications:items.refreshNow')),
      labelKey: 'notifications:items.refreshNow',
      type: 'reload_app',
    },
    createdAt: nowImpl(),
  });
}

/**
 * Ensure the currently signed-in user sees a history entry in their notification
 * center if a newer deployment was already detected prior to sign-in.
 */
export function syncAppUpdateNotificationForCurrentUser(): void {
  if (!snapshot.availableUpdate) return;
  if (!getActiveNotificationUserId()) return;
  pushUpdateNotificationIfNeeded(snapshot.availableUpdate);
}

export async function checkForAppUpdate(
  options?: { force?: boolean; manual?: boolean },
): Promise<AppUpdateCheckResult> {
  if (inFlightCheck) {
    return inFlightCheck;
  }

  const now = nowImpl();
  if (!options?.force && lastCheckAttemptAt > 0 && now - lastCheckAttemptAt < MIN_CHECK_COOLDOWN_MS) {
    return { status: 'skipped', manifest: snapshot.availableUpdate };
  }

  const fetcher: FetchLike | undefined =
    fetchImpl ?? (typeof fetch === 'function' ? (input, init) => fetch(input, init) : undefined);
  if (!fetcher) {
    return { status: 'error', manifest: null };
  }

  lastCheckAttemptAt = now;
  setSnapshot({ checking: true });

  const task = (async (): Promise<AppUpdateCheckResult> => {
    try {
      const res = await fetcher(`/version.json?t=${nowImpl()}`, {
        method: 'GET',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
        },
      });
      if (!res.ok) {
        return { status: 'error', manifest: null };
      }
      const raw = await res.json().catch(() => null);
      const remote = parseVersionManifest(raw);
      if (!remote) {
        return { status: 'error', manifest: null };
      }

      const checkedAt = nowImpl();
      if (isRemoteManifestDifferent({ version: currentVersion, buildId: currentBuildId }, remote)) {
        setSnapshot({
          availableUpdate: remote,
          lastCheckedAt: checkedAt,
        });
        pushUpdateNotificationIfNeeded(remote);
        return { status: 'update-available', manifest: remote };
      }

      setSnapshot({ lastCheckedAt: checkedAt });
      return { status: 'up-to-date', manifest: remote };
    } catch {
      return { status: 'error', manifest: null };
    } finally {
      inFlightCheck = null;
      setSnapshot({ checking: false });
    }
  })();

  inFlightCheck = task;
  return task;
}

export function dismissAvailableUpdate(): void {
  if (!snapshot.availableUpdate) return;
  if (snapshot.dismissedBuildId === snapshot.availableUpdate.buildId) return;
  setSnapshot({ dismissedBuildId: snapshot.availableUpdate.buildId });
}

export function startAppVersionMonitor(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      void checkForAppUpdate();
    }
  };

  const onFocus = () => {
    if (document.visibilityState === 'visible') {
      void checkForAppUpdate();
    }
  };

  const onOnline = () => {
    void checkForAppUpdate({ force: true });
  };

  const onPreloadError = () => {
    void checkForAppUpdate({ force: true });
  };

  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('focus', onFocus);
  window.addEventListener('online', onOnline);
  window.addEventListener('vite:preloadError', onPreloadError);

  const initialTimer = window.setTimeout(() => {
    if (document.visibilityState === 'visible' && navigator.onLine !== false) {
      void checkForAppUpdate();
    }
  }, INITIAL_CHECK_DELAY_MS);

  const pollTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible' && navigator.onLine !== false) {
      void checkForAppUpdate();
    }
  }, POLL_INTERVAL_MS);

  return () => {
    window.clearTimeout(initialTimer);
    window.clearInterval(pollTimer);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('vite:preloadError', onPreloadError);
  };
}

/** Test-only helper to configure build identity, fetch stub, and clock. */
export function __configureAppVersionForTest(opts: {
  version?: string;
  buildId?: string;
  fetcher?: FetchLike | null;
  now?: () => number;
}): void {
  if (opts.version !== undefined) currentVersion = opts.version;
  if (opts.buildId !== undefined) currentBuildId = opts.buildId;
  if (opts.fetcher !== undefined) fetchImpl = opts.fetcher;
  if (opts.now !== undefined) nowImpl = opts.now;
  snapshot = {
    ...snapshot,
    currentVersion,
    currentBuildId,
  };
  emit();
}

/** Test-only helper to reset singleton module state between test cases. */
export function __resetAppVersionForTest(): void {
  currentVersion = readCompileTimeVersion();
  currentBuildId = readCompileTimeBuildId();
  fetchImpl = null;
  nowImpl = () => Date.now();
  lastCheckAttemptAt = 0;
  inFlightCheck = null;
  notifiedKeys.clear();
  listeners.clear();
  snapshot = {
    currentVersion,
    currentBuildId,
    availableUpdate: null,
    dismissedBuildId: null,
    checking: false,
    lastCheckedAt: null,
  };
}
