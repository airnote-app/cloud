import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createNodeApp } from '../src/server/node-app.js';
import { loadConfig } from '../src/server/config.js';
import { initDatabase } from '../src/server/db/client.js';
import { DualDimensionRateLimiter } from '../src/server/security/rate-limit.js';
import {
  APP_UPDATE_DEDUPE_PREFIX,
  MIN_CHECK_COOLDOWN_MS,
  __configureAppVersionForTest,
  __resetAppVersionForTest,
  checkForAppUpdate,
  dismissAvailableUpdate,
  getAppUpdateSnapshot,
  isRemoteManifestDifferent,
  parseVersionManifest,
  syncAppUpdateNotificationForCurrentUser,
} from '@client/stores/appVersion';
import {
  __resetNotificationsForTest,
  getNotificationSnapshot,
  installNotificationBridge,
  reconcileAppliedAppUpdate,
  registerReloadAppHandler,
  runNotificationAction,
  setNotificationUser,
} from '@client/stores/notifications';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

function makeJsonResponse(body: unknown, ok = true) {
  return {
    ok,
    async json() {
      return body;
    },
  };
}

describe('App version update detection & notification integration', () => {
  let now: number;
  let setAppBadge: ReturnType<typeof vi.fn<(count?: number) => void>>;
  let clearAppBadge: ReturnType<typeof vi.fn<() => void>>;

  beforeEach(() => {
    __resetNotificationsForTest();
    __resetAppVersionForTest();
    now = 1_700_000_000_000;
    setAppBadge = vi.fn<(count?: number) => void>();
    clearAppBadge = vi.fn<() => void>();
    installNotificationBridge({
      win: {} as never,
      nav: { setAppBadge, clearAppBadge },
      storage: createMemoryStorage(),
    });
    setNotificationUser('user-1');
    setAppBadge.mockClear();
    clearAppBadge.mockClear();
  });

  it('parses valid manifests and rejects malformed payloads', () => {
    expect(parseVersionManifest({ version: '0.4.3', buildId: '0.4.3-abc', builtAt: 123 })).toEqual({
      version: '0.4.3',
      buildId: '0.4.3-abc',
      builtAt: 123,
    });
    expect(parseVersionManifest({ version: '0.4.3', buildId: '0.4.3-abc' })).toEqual({
      version: '0.4.3',
      buildId: '0.4.3-abc',
    });
    expect(parseVersionManifest(null)).toBeNull();
    expect(parseVersionManifest([])).toBeNull();
    expect(parseVersionManifest({ version: '', buildId: 'x' })).toBeNull();
    expect(parseVersionManifest({ version: '0.4.3' })).toBeNull();
  });

  it('detects both version upgrades and same-version hotfix rebuilds while avoiding dev false positives', () => {
    expect(
      isRemoteManifestDifferent(
        { version: '0.4.2', buildId: '0.4.2-build-a' },
        { version: '0.4.3', buildId: '0.4.3-build-b' },
      ),
    ).toBe(true);

    // Same version, new buildId (hotfix redeploy)
    expect(
      isRemoteManifestDifferent(
        { version: '0.4.2', buildId: '0.4.2-build-a' },
        { version: '0.4.2', buildId: '0.4.2-build-b' },
      ),
    ).toBe(true);

    // Identical build
    expect(
      isRemoteManifestDifferent(
        { version: '0.4.2', buildId: '0.4.2-build-a' },
        { version: '0.4.2', buildId: '0.4.2-build-a' },
      ),
    ).toBe(false);

    // Dev server should not trigger false update on same version
    expect(
      isRemoteManifestDifferent(
        { version: '0.4.2', buildId: 'dev' },
        { version: '0.4.2', buildId: 'dev' },
      ),
    ).toBe(false);
  });

  it('enforces cooldown throttling, force bypass, and single-flight request deduplication', async () => {
    let resolvePending: ((res: ReturnType<typeof makeJsonResponse>) => void) | null = null;
    const fetcher = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePending = resolve;
        }),
    );

    __configureAppVersionForTest({
      version: '0.4.2',
      buildId: '0.4.2-a',
      fetcher,
      now: () => now,
    });

    // Concurrent calls share a single in-flight fetch
    const p1 = checkForAppUpdate();
    const p2 = checkForAppUpdate({ force: true });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(getAppUpdateSnapshot().checking).toBe(true);

    resolvePending!(makeJsonResponse({ version: '0.4.2', buildId: '0.4.2-a' }));
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.status).toBe('up-to-date');
    expect(r2.status).toBe('up-to-date');
    expect(getAppUpdateSnapshot().checking).toBe(false);

    // Within cooldown window -> skipped
    now += MIN_CHECK_COOLDOWN_MS - 1_000;
    const skipped = await checkForAppUpdate();
    expect(skipped.status).toBe('skipped');
    expect(fetcher).toHaveBeenCalledTimes(1);

    // force: true bypasses cooldown
    fetcher.mockResolvedValueOnce(makeJsonResponse({ version: '0.4.2', buildId: '0.4.2-a' }));
    const forced = await checkForAppUpdate({ force: true });
    expect(forced.status).toBe('up-to-date');
    expect(fetcher).toHaveBeenCalledTimes(2);

    // After cooldown expires -> checks normally
    now += MIN_CHECK_COOLDOWN_MS + 1;
    fetcher.mockResolvedValueOnce(makeJsonResponse({ version: '0.4.2', buildId: '0.4.2-a' }));
    const afterCooldown = await checkForAppUpdate();
    expect(afterCooldown.status).toBe('up-to-date');
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('records one read-only info notification without Dock badge, supports dismiss & re-alert on newer build, and reconciles reload action after upgrade', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(makeJsonResponse({ version: '0.4.3', buildId: '0.4.3-build-1' }))
      .mockResolvedValueOnce(makeJsonResponse({ version: '0.4.3', buildId: '0.4.3-build-1' }))
      .mockResolvedValueOnce(makeJsonResponse({ version: '0.4.3', buildId: '0.4.3-build-2' }));

    __configureAppVersionForTest({
      version: '0.4.2',
      buildId: '0.4.2-build-0',
      fetcher,
      now: () => now,
    });

    const first = await checkForAppUpdate({ force: true });
    expect(first.status).toBe('update-available');
    expect(getAppUpdateSnapshot().availableUpdate?.version).toBe('0.4.3');

    // Notification center receives 1 info (read) item with reload_app CTA and zero Dock badge
    const notifSnap = getNotificationSnapshot();
    expect(notifSnap.unreadCount).toBe(0);
    expect(setAppBadge).not.toHaveBeenCalled();
    expect(notifSnap.items).toHaveLength(1);
    expect(notifSnap.items[0].severity).toBe('info');
    expect(notifSnap.items[0].read).toBe(true);
    expect(notifSnap.items[0].dedupeKey).toBe(`${APP_UPDATE_DEDUPE_PREFIX}0.4.3-build-1`);
    expect(notifSnap.items[0].action?.type).toBe('reload_app');

    // Clicking the notification action invokes registered safe reload handler
    const reloadSpy = vi.fn().mockResolvedValue(undefined);
    registerReloadAppHandler(reloadSpy);
    const acted = await runNotificationAction(notifSnap.items[0].action!);
    expect(acted).toBe(true);
    expect(reloadSpy).toHaveBeenCalledTimes(1);

    // Dismiss hides banner for build-1 even if polled again
    dismissAvailableUpdate();
    expect(getAppUpdateSnapshot().dismissedBuildId).toBe('0.4.3-build-1');
    await checkForAppUpdate({ force: true });
    expect(getNotificationSnapshot().items).toHaveLength(1);
    expect(getAppUpdateSnapshot().dismissedBuildId).toBe('0.4.3-build-1');

    // A subsequent hotfix deploy (build-2) re-surfaces the banner and adds a new history entry
    now += 10_000;
    const second = await checkForAppUpdate({ force: true });
    expect(second.status).toBe('update-available');
    expect(getAppUpdateSnapshot().availableUpdate?.buildId).toBe('0.4.3-build-2');
    expect(getAppUpdateSnapshot().dismissedBuildId).not.toBe('0.4.3-build-2');
    expect(getNotificationSnapshot().items).toHaveLength(2);
    expect(getNotificationSnapshot().unreadCount).toBe(0);

    // After reload onto build-2, reconciling strips stale reload_app CTA for build-2
    reconcileAppliedAppUpdate('0.4.3-build-2');
    const afterReconcile = getNotificationSnapshot().items.find(
      (i) => i.dedupeKey === `${APP_UPDATE_DEDUPE_PREFIX}0.4.3-build-2`,
    );
    expect(afterReconcile).toBeDefined();
    expect(afterReconcile?.action).toBeUndefined();
  });

  it('backfills notification history when user signs in after an update was already detected', async () => {
    setNotificationUser(null);
    const fetcher = vi.fn().mockResolvedValueOnce(
      makeJsonResponse({ version: '0.4.3', buildId: '0.4.3-prelogin' }),
    );
    __configureAppVersionForTest({
      version: '0.4.2',
      buildId: '0.4.2-old',
      fetcher,
      now: () => now,
    });

    await checkForAppUpdate({ force: true });
    // User logs in
    setNotificationUser('user-2');
    expect(getNotificationSnapshot().items).toHaveLength(0);

    syncAppUpdateNotificationForCurrentUser();
    expect(getNotificationSnapshot().items).toHaveLength(1);
    expect(getNotificationSnapshot().items[0].dedupeKey).toBe(
      `${APP_UPDATE_DEDUPE_PREFIX}0.4.3-prelogin`,
    );
  });

  it('handles network errors and non-OK responses quietly without crashing', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(makeJsonResponse({}, false))
      .mockRejectedValueOnce(new Error('network down'));

    __configureAppVersionForTest({
      version: '0.4.2',
      buildId: '0.4.2-a',
      fetcher,
      now: () => now,
    });

    expect((await checkForAppUpdate({ force: true })).status).toBe('error');
    expect((await checkForAppUpdate({ force: true })).status).toBe('error');
    expect(getAppUpdateSnapshot().availableUpdate).toBeNull();
    expect(getAppUpdateSnapshot().checking).toBe(false);
  });
});

describe('Node static hosting cache headers for version manifest & SPA entry', () => {
  let tmpDir: string;
  let uploadsDir: string;
  let clientDistDir: string;
  let db: ReturnType<typeof initDatabase>;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'airnote-version-node-'));
    uploadsDir = path.join(tmpDir, 'uploads');
    clientDistDir = path.join(tmpDir, 'client');
    fs.mkdirSync(path.join(clientDistDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(clientDistDir, 'index.html'), '<!doctype html><html><body>AirNote</body></html>');
    fs.writeFileSync(
      path.join(clientDistDir, 'version.json'),
      JSON.stringify({ version: '0.4.2', buildId: '0.4.2-test', builtAt: 1700000000000 }),
    );
    fs.writeFileSync(path.join(clientDistDir, 'assets', 'app-abc123.js'), 'console.log("ok");');
    fs.writeFileSync(path.join(clientDistDir, '_headers'), '/version.json\n  Cache-Control: no-store\n');
    db = initDatabase(':memory:', uploadsDir);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('serves /version.json, /, /index.html, and SPA fallback with no-store, /assets/* as immutable, and hides /_headers', async () => {
    const config = loadConfig({
      dbPath: ':memory:',
      uploadsDir,
      nodeEnv: 'test',
      masterKey: crypto.randomBytes(32),
      cookieSecure: false,
    });
    const app = createNodeApp({
      db,
      config,
      rateLimiter: new DualDimensionRateLimiter(),
      clientDistDir,
    });

    const versionRes = await app.request('/version.json');
    expect(versionRes.status).toBe(200);
    expect(versionRes.headers.get('cache-control')).toBe('no-cache, no-store, must-revalidate');
    expect(versionRes.headers.get('pragma')).toBe('no-cache');
    expect(await versionRes.json()).toEqual({
      version: '0.4.2',
      buildId: '0.4.2-test',
      builtAt: 1700000000000,
    });

    const rootRes = await app.request('/');
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers.get('cache-control')).toBe('no-cache, no-store, must-revalidate');

    const indexRes = await app.request('/index.html');
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers.get('cache-control')).toBe('no-cache, no-store, must-revalidate');

    const spaRes = await app.request('/some/deep/spa-route');
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers.get('cache-control')).toBe('no-cache, no-store, must-revalidate');
    expect(await spaRes.text()).toContain('AirNote');

    const assetRes = await app.request('/assets/app-abc123.js');
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');

    const headersFileRes = await app.request('/_headers');
    expect(headersFileRes.status).toBe(404);
  });
});
