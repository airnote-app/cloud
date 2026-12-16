import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { matchLocale, normalizeLocale } from '../src/shared/locales.js';
import { createPageSchema, validationErrorDetails } from '../src/shared/validators.js';
import { ApiError } from '../src/client/api/client.js';
import i18n, {
  applyLocalePreference,
  getStoredLocale,
  i18nReady,
  setStoredLocale,
} from '../src/client/i18n/index.js';
import { getErrorMessage } from '../src/client/i18n/errors.js';
import { formatRelativeTime } from '../src/client/i18n/format.js';
import {
  createDraftDrainController,
  createSerializedPreferenceController,
} from '../src/client/utils/asyncGuards.js';
import type { NodeSqliteDb } from '../src/server/adapters/db/node-sqlite.js';
import { loadConfig } from '../src/server/config.js';
import { initDatabase } from '../src/server/db/client.js';
import { createNodeApp as createApp } from '../src/server/node-app.js';
import { encodeAirNoteArchive } from '../src/server/security/backup-archive.js';
import { DualDimensionRateLimiter } from '../src/server/security/rate-limit.js';

function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get('set-cookie') || '';
  const match = setCookie.match(/airnote_session=([^;]+)/);
  if (!match) throw new Error(`Expected session cookie, got: ${setCookie}`);
  return `airnote_session=${match[1]}`;
}

describe('AirNote Cloud i18n runtime, error translation & locale persistence', () => {
  let db: NodeSqliteDb;
  let uploadsDir: string;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    await i18nReady;
    await i18n.loadLanguages(['zh-CN', 'en']);

    db = initDatabase(':memory:');
    uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'airnote-i18n-'));
    const config = loadConfig({
      dbPath: ':memory:',
      uploadsDir,
      nodeEnv: 'test',
      masterKey: crypto.randomBytes(32),
      cookieSecure: false,
    });
    app = createApp({
      db,
      config,
      rateLimiter: new DualDimensionRateLimiter({ maxFailures: 10, lockoutMs: 60_000 }),
    });
  });

  afterEach(() => {
    db.close();
    fs.rmSync(uploadsDir, { recursive: true, force: true });
  });

  it('normalizes and matches browser locales accurately', () => {
    expect(normalizeLocale('zh-CN')).toBe('zh-CN');
    expect(normalizeLocale('zh-Hans-SG')).toBe('zh-CN');
    expect(normalizeLocale('zh_TW')).toBe('zh-CN');
    expect(normalizeLocale('en-US')).toBe('en');
    expect(normalizeLocale('en-GB')).toBe('en');
    expect(normalizeLocale('fr-FR')).toBeNull();

    expect(matchLocale(['fr-FR', 'en-AU'])).toBe('en');
    expect(matchLocale(['ja-JP', 'zh-HK'])).toBe('zh-CN');
    expect(matchLocale(['de-DE'])).toBe('en');
    expect(matchLocale([])).toBe('en');
  });

  it('translates structured server errors and Zod validation issues in both zh-CN and en', () => {
    const rateLimited = new ApiError(429, 'RATE_LIMITED', 'Too many login attempts', {
      reason: 'login',
      retryAfterSeconds: 180,
    });
    expect(getErrorMessage(rateLimited, undefined, 'zh-CN')).toContain('3 分钟');
    expect(getErrorMessage(rateLimited, undefined, 'en')).toContain('3 minute(s)');

    const invalidRecovery = new ApiError(401, 'INVALID_2FA_CODE', 'Invalid code', {
      reason: 'recovery_code',
    });
    expect(getErrorMessage(invalidRecovery, undefined, 'zh-CN')).toContain('备用恢复码');
    expect(getErrorMessage(invalidRecovery, undefined, 'en')).toContain('recovery code');

    const hugeContent = 'a'.repeat(7 * 1024 * 1024);
    const parsed = createPageSchema.safeParse({ title: 'Big', contentText: hugeContent });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const apiErr = new ApiError(
        400,
        'VALIDATION_ERROR',
        'Page too large',
        validationErrorDetails(parsed.error),
      );
      expect(getErrorMessage(apiErr, undefined, 'zh-CN')).toContain('6 MB');
      expect(getErrorMessage(apiErr, undefined, 'en')).toContain('6 MB');
    }

    expect(formatRelativeTime(Date.now(), 'zh-CN')).toBe('刚刚');
    expect(formatRelativeTime(Date.now(), 'en')).toBe('Just now');

    // Same-day and yesterday bucket formatting (P3-3)
    const now = new Date();
    const todayEarlier = new Date(now);
    if (now.getHours() >= 2) {
      todayEarlier.setHours(now.getHours() - 2, 0, 0, 0);
      expect(formatRelativeTime(todayEarlier.getTime(), 'zh-CN')).toMatch(/^今天 \d{2}:\d{2}$/);
      expect(formatRelativeTime(todayEarlier.getTime(), 'en')).toMatch(/^Today /);
    }
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    yesterday.setHours(10, 30, 0, 0);
    expect(formatRelativeTime(yesterday.getTime(), 'zh-CN')).toMatch(/^昨天 \d{2}:\d{2}$/);
    expect(formatRelativeTime(yesterday.getTime(), 'en')).toMatch(/^Yesterday /);

    // Localized slash command aliases (P3-2)
    expect(String(i18n.t('editor:slashKeywords.callout', { lng: 'zh-CN' }))).toContain('卡片');
    expect(String(i18n.t('editor:slashKeywords.clearFormat', { lng: 'zh-CN' }))).toContain('纯文本');
  });

  it('serializes rapid locale switches (latest wins) and clears local override on Follow browser', async () => {
    const store = new Map<string, string>();
    const prevWindow = globalThis.window;
    const prevNavigator = globalThis.navigator;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => {
            store.set(k, v);
          },
          removeItem: (k: string) => {
            store.delete(k);
          },
        },
      },
    });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { languages: ['en-US'], language: 'en-US' },
    });

    try {
      // Simulate local zh-CN override while browser is English, then explicitly choose Follow browser (null)
      setStoredLocale('zh-CN');
      expect(getStoredLocale()).toBe('zh-CN');
      const afterFollowBrowser = await applyLocalePreference(null);
      expect(getStoredLocale()).toBeNull();
      expect(afterFollowBrowser).toBe('en');
      expect(i18n.language).toBe('en');

      // Rapid concurrent switching settles on the last requested locale
      const first = applyLocalePreference('en');
      const second = applyLocalePreference('zh-CN');
      const [, finalLocale] = await Promise.all([first, second]);
      expect(finalLocale).toBe('zh-CN');
      expect(i18n.language).toBe('zh-CN');

      // Toast message resolves in the newly active language (P3-5)
      expect(String(i18n.t('settings:appearance.languageSaved', { lng: 'en' }))).toBe(
        'Interface language updated',
      );
      expect(String(i18n.t('settings:appearance.languageSaved', { lng: 'zh-CN' }))).toBe(
        '已切换界面语言',
      );
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow });
      }
      if (prevNavigator === undefined) {
        delete (globalThis as { navigator?: unknown }).navigator;
      } else {
        Object.defineProperty(globalThis, 'navigator', {
          configurable: true,
          value: prevNavigator,
        });
      }
    }
  });

  it('supports welcomeLocale on setup, PATCH /api/auth/me, English admin user seed, and locale backup roundtrip', async () => {
    // 1. Setup admin with welcomeLocale='en' and locale='en'
    const setupRes = await app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'admin@airnote.local',
        displayName: 'Admin',
        password: 'AdminPassword!123',
        locale: 'en',
        welcomeLocale: 'en',
      }),
    });
    expect(setupRes.status).toBe(201);
    const setupBody = (await setupRes.json()) as { user: { locale: string | null } };
    expect(setupBody.user.locale).toBe('en');
    const cookie = extractSessionCookie(setupRes);

    // Verify seeded welcome notebook is in English
    const nbRes = await app.request('/api/notebooks', { headers: { cookie } });
    const nbBody = (await nbRes.json()) as { notebooks: Array<{ name: string }> };
    expect(nbBody.notebooks[0]?.name).toBe('My Notebook');

    // 2. PATCH /api/auth/me updates locale to 'zh-CN' and then null (follow browser)
    const patchZh = await app.request('/api/auth/me', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ locale: 'zh-CN' }),
    });
    expect(patchZh.status).toBe(200);
    expect(((await patchZh.json()) as { user: { locale: string | null } }).user.locale).toBe('zh-CN');

    const patchNull = await app.request('/api/auth/me', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ locale: null }),
    });
    expect(patchNull.status).toBe(200);
    expect(((await patchNull.json()) as { user: { locale: string | null } }).user.locale).toBeNull();

    // 3. Create member with locale='en' and verify their locale + welcome notebook
    const createMemberRes = await app.request('/api/admin/users', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        username: 'alex@airnote.local',
        displayName: 'Alex',
        role: 'user',
        locale: 'en',
      }),
    });
    expect(createMemberRes.status).toBe(201);
    const memberBody = (await createMemberRes.json()) as {
      user: { id: string; locale: string | null };
    };
    expect(memberBody.user.locale).toBe('en');

    const memberNb = db
      .prepare('SELECT name FROM notebooks WHERE user_id = ?')
      .get(memberBody.user.id) as { name: string } | undefined;
    expect(memberNb?.name).toBe('My Notebook');

    // 4. Export backup and merge-import a legacy backup without `locale` field
    const exportRes = await app.request('/api/admin/data/export', { headers: { cookie } });
    expect(exportRes.status).toBe(200);

    const legacyArchive = encodeAirNoteArchive({
      format: 'airnote-archive',
      version: 1,
      exportedAt: Date.now(),
      tables: {
        users: [
          {
            id: 'legacy-user-1',
            username: 'legacy@airnote.local',
            display_name: 'Legacy User',
            password_hash: 'dummy-hash',
            role: 'user',
            status: 'active',
            totp_enabled: 0,
            must_change_password: 0,
            created_at: Date.now(),
          },
        ],
        recovery_codes: [],
        notebooks: [],
        sections: [],
        pages: [],
        attachments: [],
        audit_logs: [],
      },
      files: [],
    });

    const form = new FormData();
    form.append('file', new File([new Uint8Array(legacyArchive)], 'legacy.airnote'));
    form.append('mode', 'merge');
    const importRes = await app.request('/api/admin/data/import', {
      method: 'POST',
      headers: { cookie },
      body: form,
    });
    expect(importRes.status).toBe(200);
    const importedRow = db
      .prepare('SELECT locale FROM users WHERE id = ?')
      .get('legacy-user-1') as { locale: string | null } | undefined;
    expect(importedRow?.locale).toBeNull();
  });

  it('drains concurrent edits before logout, distinguishes auth_expired (401), preserves multi-page drafts, and blocks stale sessions (R1, R3, F3, F5)', async () => {
    type Draft = { pageId: string; title: string };
    const drain = createDraftDrainController<Draft>();
    const events: string[] = [];

    let releaseV1!: () => void;
    const v1Gate = new Promise<void>((r) => {
      releaseV1 = r;
    });

    // 1. Auto-save starts v1 (delayed), user edits v2 and clicks Logout
    drain.enqueue({ pageId: 'p1', title: 'v1' });
    let savedTitle = '';
    const autoSavePromise = drain.flush(async (draft) => {
      events.push(`save:${draft.title}:start`);
      if (draft.title === 'v1') {
        await v1Gate;
      }
      savedTitle = draft.title;
      events.push(`save:${draft.title}:ok`);
      return 'saved';
    });

    await Promise.resolve();
    drain.enqueue({ pageId: 'p1', title: 'v2' });

    const logoutFlow = (async () => {
      const outcome = await drain.flush(async () => 'saved');
      if (outcome === 'saved') events.push('logout');
      return outcome;
    })();

    // Release v1; logout MUST wait until v2 also finishes
    releaseV1();
    const [autoOutcome, logoutOutcome] = await Promise.all([autoSavePromise, logoutFlow]);
    expect(autoOutcome).toBe('saved');
    expect(logoutOutcome).toBe('saved');
    expect(savedTitle).toBe('v2');
    expect(events).toEqual(['save:v1:start', 'save:v1:ok', 'save:v2:start', 'save:v2:ok', 'logout']);

    // 2. Failure preserves draft and blocks logout, then retry succeeds
    drain.enqueue({ pageId: 'p1', title: 'v3-retry' });
    let failOnce = true;
    const attempt1 = await drain.flush(async () => {
      if (failOnce) {
        failOnce = false;
        return 'error';
      }
      return 'saved';
    });
    expect(attempt1).toBe('error');
    expect(drain.getPending('p1')).toEqual({ pageId: 'p1', title: 'v3-retry' });

    const attempt2 = await drain.flush(async (draft) => {
      savedTitle = draft.title;
      return 'saved';
    });
    expect(attempt2).toBe('saved');
    expect(savedTitle).toBe('v3-retry');
    expect(drain.hasPending()).toBe(false);

    // 3. Expired session (401) returns 'auth_expired' so logout immediately exits workspace (F3)
    drain.enqueue({ pageId: 'p1', title: 'v4-expired' });
    const expiredOutcome = await drain.flush(async () => 'auth_expired');
    expect(expiredOutcome).toBe('auth_expired');
    expect(drain.getPending('p1')).toEqual({ pageId: 'p1', title: 'v4-expired' });
    drain.clear();

    // 4. Multi-page drafts are stored per pageId and in-flight page is visible to hasPendingForOtherPage (F5, G2)
    drain.enqueue({ pageId: 'page-A', title: 'A-unsaved' });
    expect(drain.hasPendingForOtherPage('page-B')).toBe(true);
    expect(drain.hasPendingForOtherPage('page-A')).toBe(false);
    let releasePageA!: () => void;
    const pageAGate = new Promise<void>((r) => {
      releasePageA = r;
    });
    const flushedPages: string[] = [];
    const inFlightPageAFlush = drain.flush(async (draft) => {
      if (draft.pageId === 'page-A') {
        await pageAGate;
      }
      flushedPages.push(`${draft.pageId}:${draft.title}`);
      return 'saved';
    });
    await Promise.resolve();
    // While page-A is actively in flight (popped from map), hasPendingForOtherPage('page-B') MUST still be true!
    expect(drain.hasPending()).toBe(true);
    expect(drain.hasPendingForOtherPage('page-B')).toBe(true);
    expect(drain.hasPendingForOtherPage('page-A')).toBe(false);
    drain.enqueue({ pageId: 'page-B', title: 'B-unsaved' });
    releasePageA();
    expect(await inFlightPageAFlush).toBe('saved');
    expect(flushedPages).toEqual(['page-A:A-unsaved', 'page-B:B-unsaved']);
    expect(drain.hasPending()).toBe(false);

    // 5. Session invalidation drops in-flight save from previous account (R3)
    drain.enqueue({ pageId: 'pA', title: 'secret-A' });
    let releaseA!: () => void;
    const gateA = new Promise<void>((r) => {
      releaseA = r;
    });
    const inFlightA = drain.flush(async () => {
      await gateA;
      return 'saved';
    });
    await Promise.resolve();
    drain.invalidateSession();
    releaseA();
    expect(await inFlightA).toBe('error');
    expect(drain.hasPending()).toBe(false);
  });

  it('serializes Cloud locale updates and rolls back UI/state to lastCommitted when the second click fails (R6, F7)', async () => {
    const ctrl = createSerializedPreferenceController<'zh-CN' | 'en' | null>('zh-CN');
    const serverWrites: Array<'zh-CN' | 'en' | null> = [];
    let dbLocale: 'zh-CN' | 'en' | null = 'zh-CN';
    let uiLocale: 'zh-CN' | 'en' | null = 'zh-CN';

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });

    // Click 1: zh-CN -> en (delayed, SUCCEEDS on server)
    const p1 = ctrl.update('en', {
      persist: async (next) => {
        await firstGate;
        serverWrites.push(next);
        dbLocale = next;
        return { applied: true, value: next };
      },
      onLatestCommitted: (val) => {
        uiLocale = val;
      },
    });

    // Click 2: en -> zh-CN (queued behind Click 1, FAILS on server)
    const p2 = ctrl.update('zh-CN', {
      persist: async () => {
        throw new Error('500 simulated');
      },
      onLatestCommitted: (val) => {
        uiLocale = val;
      },
      onLatestRollback: (committedVal) => {
        if (committedVal !== undefined) {
          uiLocale = committedVal;
        }
      },
    });

    releaseFirst();
    const r1 = await p1;
    await expect(p2).rejects.toThrow('500 simulated');

    // Server committed 'en', so rollback MUST sync UI & latestDesired to 'en' (not stale 'zh-CN')
    expect(r1).toBe(false);
    expect(serverWrites).toEqual(['en']);
    expect(dbLocale).toBe('en');
    expect(uiLocale).toBe('en');
    expect(ctrl.getLastCommitted()).toBe('en');
    expect(ctrl.getLatestDesired()).toBe('en');

    // Re-clicking 'zh-CN' MUST NOT be skipped by shouldSkip and now succeeds
    const r3 = await ctrl.update('zh-CN', {
      shouldSkip: (currentDesired) => currentDesired === 'zh-CN',
      persist: async (next) => {
        serverWrites.push(next);
        dbLocale = next;
        return { applied: true, value: next };
      },
      onLatestCommitted: (val) => {
        uiLocale = val;
      },
    });
    expect(r3).toBe(true);
    expect(dbLocale).toBe('zh-CN');
    expect(uiLocale).toBe('zh-CN');
    expect(serverWrites).toEqual(['en', 'zh-CN']);
  });

  it('preserves localStorage locale override when account locale is null and a switch fails (G6)', async () => {
    const store = new Map<string, string>();
    const prevWindow = globalThis.window;
    const prevNavigator = globalThis.navigator;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => {
            store.set(k, v);
          },
          removeItem: (k: string) => {
            store.delete(k);
          },
        },
      },
    });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { languages: ['en-US'], language: 'en-US' },
    });

    try {
      // Account locale is null, browser is en-US, localStorage override is zh-CN -> UI starts in zh-CN
      setStoredLocale('zh-CN');
      await applyLocalePreference('zh-CN');
      expect(getStoredLocale()).toBe('zh-CN');
      expect(i18n.language).toBe('zh-CN');

      const ctrl = createSerializedPreferenceController<'zh-CN' | 'en' | null>(null);
      let committedStoredLocale: 'zh-CN' | 'en' | null = getStoredLocale();

      // Switch to 'en' fails with 500 -> rollback MUST preserve stored 'zh-CN' and keep UI in zh-CN
      await expect(
        ctrl.update('en', {
          persist: async () => {
            throw new Error('500 simulated');
          },
          onLatestCommitted: async (committed) => {
            committedStoredLocale = committed;
            await applyLocalePreference(committed);
          },
          onLatestRollback: async (committed) => {
            if (committed === undefined) return;
            const targetStored = committed !== null ? committed : committedStoredLocale;
            await applyLocalePreference(targetStored);
          },
        }),
      ).rejects.toThrow('500 simulated');

      expect(ctrl.getLastCommitted()).toBeNull();
      expect(getStoredLocale()).toBe('zh-CN');
      expect(i18n.language).toBe('zh-CN');
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow });
      }
      if (prevNavigator === undefined) {
        delete (globalThis as { navigator?: unknown }).navigator;
      } else {
        Object.defineProperty(globalThis, 'navigator', {
          configurable: true,
          value: prevNavigator,
        });
      }
    }
  });
});
