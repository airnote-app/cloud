import crypto from 'node:crypto';
import type { NodeSqliteDb } from '../src/server/adapters/db/node-sqlite.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createNodeApp as createApp } from '../src/server/node-app.js';
import { loadConfig } from '../src/server/config.js';
import { initDatabase } from '../src/server/db/client.js';
import { generateId } from '../src/server/security/crypto.js';
import { hashPassword } from '../src/server/security/password-argon2.js';
import { DualDimensionRateLimiter } from '../src/server/security/rate-limit.js';
import { groupPageOrder } from '../src/shared/page-order.js';
import type { PageSummary, WorkspaceEvent } from '../src/shared/types.js';
import { WorkspaceEventHub } from '../src/server/realtime/event-hub.js';
import { type PageDropZone, computePageDrop } from '../src/client/utils/pageTree.js';

class RecordingEventHub extends WorkspaceEventHub {
  events: WorkspaceEvent[] = [];
  override publish(userId: string, event: WorkspaceEvent): void {
    this.events.push(event);
    super.publish(userId, event);
  }
}

interface PageLite {
  id: string;
  title: string;
  parentPageId: string | null;
  sectionId: string;
  updatedAt: number;
}

describe('page hierarchy moves (promote / demote / cross-section)', () => {
  let db: NodeSqliteDb;
  let app: ReturnType<typeof createApp>;
  let cookieA: string;
  let cookieB: string;
  let eventHub: RecordingEventHub;

  async function seedAndLogin(username: string): Promise<string> {
    const password = 'StrongPassword!123';
    db.prepare(
      `INSERT INTO users (
         id, username, display_name, password_hash, role, status,
         totp_enabled, must_change_password, created_at
       ) VALUES (?, ?, ?, ?, 'user', 'active', 0, 0, ?)`,
    ).run(generateId(), username, username, await hashPassword(password), Date.now());
    const res = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    expect(res.status).toBe(200);
    const match = (res.headers.get('set-cookie') || '').match(/airnote_session=([^;]+)/);
    if (!match) throw new Error('missing session cookie');
    return `airnote_session=${match[1]}`;
  }

  function call(cookie: string, method: string, url: string, body?: unknown) {
    return app.request(url, {
      method,
      headers: { 'content-type': 'application/json', cookie },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  async function createSection(cookie: string): Promise<string> {
    const res = await call(cookie, 'POST', '/api/notebooks', { name: `NB ${generateId()}` });
    expect(res.status).toBe(201);
    return (await res.json()).defaultSection.id as string;
  }

  async function createPage(cookie: string, sectionId: string, title: string, parentPageId?: string) {
    const res = await call(cookie, 'POST', `/api/sections/${sectionId}/pages`, {
      title,
      ...(parentPageId ? { parentPageId } : {}),
    });
    expect(res.status).toBe(201);
    return (await res.json()).page as PageLite;
  }

  async function listPages(cookie: string, sectionId: string): Promise<PageLite[]> {
    const res = await call(cookie, 'GET', `/api/sections/${sectionId}/pages`);
    expect(res.status).toBe(200);
    return (await res.json()).pages as PageLite[];
  }

  /** Section as readable lines: "A" for top level, "A/a1" for a subpage of A */
  async function outline(cookie: string, sectionId: string): Promise<string[]> {
    const pages = await listPages(cookie, sectionId);
    const byId = new Map(pages.map((p) => [p.id, p]));
    return pages.map((p) => {
      const parent = p.parentPageId ? byId.get(p.parentPageId) : undefined;
      return parent ? `${parent.title}/${p.title}` : p.title;
    });
  }

  function move(cookie: string, pageId: string, body: object) {
    return call(cookie, 'POST', `/api/pages/${pageId}/move`, body);
  }

  /** Builds: A, A/a1, A/a2, B, B/b1, C */
  async function seedTree(cookie: string, sectionId: string) {
    const A = await createPage(cookie, sectionId, 'A');
    const B = await createPage(cookie, sectionId, 'B');
    const C = await createPage(cookie, sectionId, 'C');
    const reorder = await call(cookie, 'POST', `/api/sections/${sectionId}/pages/reorder`, {
      orderedIds: [A.id, B.id, C.id],
    });
    expect(reorder.status).toBe(200);
    const a1 = await createPage(cookie, sectionId, 'a1', A.id);
    const a2 = await createPage(cookie, sectionId, 'a2', A.id);
    const b1 = await createPage(cookie, sectionId, 'b1', B.id);
    expect(await outline(cookie, sectionId)).toEqual(['A', 'A/a1', 'A/a2', 'B', 'B/b1', 'C']);
    return { A, B, C, a1, a2, b1 };
  }

  beforeEach(async () => {
    db = initDatabase(':memory:');
    const config = loadConfig({
      dbPath: ':memory:',
      nodeEnv: 'test',
      masterKey: crypto.randomBytes(32),
      cookieSecure: false,
    });
    eventHub = new RecordingEventHub();
    app = createApp({ db, config, rateLimiter: new DualDimensionRateLimiter(), eventHub });
    cookieA = await seedAndLogin('alice@airnote.local');
    cookieB = await seedAndLogin('bob@airnote.local');
  });

  afterEach(() => {
    db.close();
  });

  it('demotes a parent page under another page and brings its subpages along', async () => {
    const sec = await createSection(cookieA);
    const { A, B, a1, a2 } = await seedTree(cookieA, sec);

    const res = await move(cookieA, A.id, { parentPageId: B.id });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.page.parentPageId).toBe(B.id);
    expect(body.movedPageIds).toEqual([A.id, a1.id, a2.id]);

    expect(await outline(cookieA, sec)).toEqual(['B', 'B/b1', 'B/A', 'B/a1', 'B/a2', 'C']);
    // Still two levels: nothing is nested under A any more
    const pages = await listPages(cookieA, sec);
    expect(pages.some((p) => p.parentPageId === A.id)).toBe(false);
  });

  it('promotes a subpage to top level right after its former parent group', async () => {
    const sec = await createSection(cookieA);
    const { a1 } = await seedTree(cookieA, sec);

    const res = await move(cookieA, a1.id, { parentPageId: null });
    expect(res.status).toBe(200);
    expect(await outline(cookieA, sec)).toEqual(['A', 'A/a2', 'a1', 'B', 'B/b1', 'C']);
  });

  it('honours before/after anchors and rejects anchors that do not fit the target parent', async () => {
    const sec = await createSection(cookieA);
    const { A, B, C, a2, b1 } = await seedTree(cookieA, sec);

    expect((await move(cookieA, C.id, { parentPageId: null, beforeId: A.id })).status).toBe(200);
    expect(await outline(cookieA, sec)).toEqual(['C', 'A', 'A/a1', 'A/a2', 'B', 'B/b1']);

    expect((await move(cookieA, C.id, { parentPageId: null, afterId: A.id })).status).toBe(200);
    expect(await outline(cookieA, sec)).toEqual(['A', 'A/a1', 'A/a2', 'C', 'B', 'B/b1']);

    expect((await move(cookieA, b1.id, { parentPageId: A.id, afterId: A.id })).status).toBe(200);
    expect(await outline(cookieA, sec)).toEqual(['A', 'A/b1', 'A/a1', 'A/a2', 'C', 'B']);

    expect((await move(cookieA, b1.id, { parentPageId: A.id, afterId: a2.id })).status).toBe(200);
    expect(await outline(cookieA, sec)).toEqual(['A', 'A/a1', 'A/a2', 'A/b1', 'C', 'B']);

    // Anchor under another parent, anchor that is a subpage for a top-level move, both anchors
    for (const bad of [
      { parentPageId: A.id, beforeId: B.id },
      { parentPageId: null, beforeId: a2.id },
      { parentPageId: null, beforeId: A.id, afterId: B.id },
    ]) {
      const res = await move(cookieA, C.id, bad);
      expect(res.status).toBe(400);
      expect((await res.json()).error.details.reason).toBe('invalid_anchor');
    }
    // An anchor this user does not have is not found, like any other id
    expect((await move(cookieA, C.id, { parentPageId: null, beforeId: 'missing-page' })).status).toBe(
      404,
    );
  });

  it('rejects moves that would create cycles or a third level', async () => {
    const sec = await createSection(cookieA);
    const { A, B, a1, b1 } = await seedTree(cookieA, sec);

    for (const [pageId, parentPageId] of [
      [A.id, A.id], // itself
      [A.id, a1.id], // its own subpage
      [B.id, a1.id], // a subpage (would be a third level)
    ]) {
      const res = await move(cookieA, pageId, { parentPageId });
      expect(res.status).toBe(400);
      expect((await res.json()).error.details.reason).toBe('invalid_parent');
    }

    // PATCH goes through the same rules
    const patchRes = await call(cookieA, 'PATCH', `/api/pages/${A.id}`, { parentPageId: b1.id });
    expect(patchRes.status).toBe(400);
    expect(await outline(cookieA, sec)).toEqual(['A', 'A/a1', 'A/a2', 'B', 'B/b1', 'C']);
  });

  it('keeps the tree two levels deep when PATCH changes the parent', async () => {
    const sec = await createSection(cookieA);
    const { A, C } = await seedTree(cookieA, sec);

    const res = await call(cookieA, 'PATCH', `/api/pages/${A.id}`, { parentPageId: C.id });
    expect(res.status).toBe(200);
    expect(await outline(cookieA, sec)).toEqual(['B', 'B/b1', 'C', 'C/A', 'C/a1', 'C/a2']);
  });

  it('moves a page with its subpages into another section under a chosen parent', async () => {
    const sec1 = await createSection(cookieA);
    const sec2 = await createSection(cookieA);
    const { A } = await seedTree(cookieA, sec1);
    const X = await createPage(cookieA, sec2, 'X');

    // Parent must live in the target section
    expect((await move(cookieA, A.id, { parentPageId: X.id })).status).toBe(404);

    const res = await move(cookieA, A.id, { sectionId: sec2, parentPageId: X.id });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.previousSectionId).toBe(sec1);
    expect(body.page.sectionId).toBe(sec2);

    expect(await outline(cookieA, sec1)).toEqual(['B', 'B/b1', 'C']);
    expect(await outline(cookieA, sec2)).toEqual(['X', 'X/A', 'X/a1', 'X/a2']);
  });

  it('puts a page moved to another section without a parent at the top, subpages kept', async () => {
    const sec1 = await createSection(cookieA);
    const sec2 = await createSection(cookieA);
    const { A } = await seedTree(cookieA, sec1);
    await createPage(cookieA, sec2, 'X');

    const res = await move(cookieA, A.id, { sectionId: sec2, parentPageId: null });
    expect(res.status).toBe(200);
    expect(await outline(cookieA, sec2)).toEqual(['A', 'A/a1', 'A/a2', 'X']);
  });

  it('does not change updated_at, so an open editor keeps saving without conflicts', async () => {
    const sec = await createSection(cookieA);
    const { A, a1, B } = await seedTree(cookieA, sec);

    expect((await move(cookieA, A.id, { parentPageId: B.id })).status).toBe(200);
    const after = await listPages(cookieA, sec);
    expect(after.find((p) => p.id === A.id)!.updatedAt).toBe(A.updatedAt);
    expect(after.find((p) => p.id === a1.id)!.updatedAt).toBe(a1.updatedAt);

    const save = await call(cookieA, 'PATCH', `/api/pages/${A.id}`, {
      contentText: 'still editing',
      expectedUpdatedAt: A.updatedAt,
    });
    expect(save.status).toBe(200);
  });

  it('treats a PATCH that only changes the tree position like a move', async () => {
    const sec = await createSection(cookieA);
    const { A, C } = await seedTree(cookieA, sec);
    eventHub.events = [];

    const res = await call(cookieA, 'PATCH', `/api/pages/${A.id}`, {
      parentPageId: C.id,
      expectedUpdatedAt: A.updatedAt,
    });
    expect(res.status).toBe(200);
    expect((await res.json()).page.updatedAt).toBe(A.updatedAt);
    expect(eventHub.events.map((e) => e.type)).toEqual(['pages.moved']);
    expect(eventHub.events[0]).toMatchObject({ pageId: A.id, sectionId: sec });

    // Content and position together: both events, and updated_at advances
    eventHub.events = [];
    const both = await call(cookieA, 'PATCH', `/api/pages/${A.id}`, {
      title: 'A2',
      parentPageId: null,
    });
    expect(both.status).toBe(200);
    expect((await both.json()).page.updatedAt).toBeGreaterThan(A.updatedAt);
    expect(eventHub.events.map((e) => e.type)).toEqual(['pages.moved', 'page.updated']);
  });

  it('publishes pages.moved with the previous section for cross-section moves', async () => {
    const sec1 = await createSection(cookieA);
    const sec2 = await createSection(cookieA);
    const { A } = await seedTree(cookieA, sec1);
    eventHub.events = [];

    expect((await move(cookieA, A.id, { sectionId: sec2, parentPageId: null })).status).toBe(200);
    expect(eventHub.events).toEqual([
      expect.objectContaining({
        type: 'pages.moved',
        pageId: A.id,
        sectionId: sec2,
        previousSectionId: sec1,
      }),
    ]);
  });

  it('reparents trashed subpages too, so restoring one never creates a third level', async () => {
    const sec = await createSection(cookieA);
    const { A, B, a1 } = await seedTree(cookieA, sec);

    expect((await call(cookieA, 'DELETE', `/api/pages/${a1.id}`)).status).toBe(200);
    expect((await move(cookieA, A.id, { parentPageId: B.id })).status).toBe(200);
    expect(
      (await call(cookieA, 'PATCH', `/api/pages/${a1.id}`, { isDeleted: false })).status,
    ).toBe(200);

    const restored = (await listPages(cookieA, sec)).find((p) => p.id === a1.id)!;
    expect(restored.parentPageId).toBe(B.id);
  });

  it('puts a restored subpage back inside its parent group after the parent moved', async () => {
    const sec = await createSection(cookieA);
    const { A, B, C, a1, a2, b1 } = await seedTree(cookieA, sec);

    expect((await call(cookieA, 'DELETE', `/api/pages/${a1.id}`)).status).toBe(200);
    // A (with a2) goes to the end; a1 keeps its old, now misplaced sort_order while trashed
    const reorder = await call(cookieA, 'POST', `/api/sections/${sec}/pages/reorder`, {
      orderedIds: [B.id, b1.id, C.id, A.id, a2.id],
    });
    expect(reorder.status).toBe(200);
    expect(
      (await call(cookieA, 'PATCH', `/api/pages/${a1.id}`, { isDeleted: false })).status,
    ).toBe(200);

    expect(await outline(cookieA, sec)).toEqual(['B', 'B/b1', 'C', 'A', 'A/a1', 'A/a2']);
  });

  it('keeps two levels when a page whose parent is trashed takes subpages and the parent returns', async () => {
    const sec = await createSection(cookieA);
    const { A, C, a1, a2 } = await seedTree(cookieA, sec);

    // a1 shows as top level while A is trashed, so it may take subpages
    expect((await call(cookieA, 'DELETE', `/api/pages/${A.id}`)).status).toBe(200);
    expect((await move(cookieA, C.id, { parentPageId: a1.id })).status).toBe(200);
    const created = await createPage(cookieA, sec, 'new', a2.id);
    expect(created.parentPageId).toBe(a2.id);
    expect(
      (await call(cookieA, 'PATCH', `/api/pages/${A.id}`, { isDeleted: false })).status,
    ).toBe(200);

    const pages = await listPages(cookieA, sec);
    const byId = new Map(pages.map((p) => [p.id, p]));
    for (const p of pages) {
      if (p.parentPageId) expect(byId.get(p.parentPageId)?.parentPageId ?? null).toBeNull();
    }
    expect(byId.get(a1.id)?.parentPageId).toBeNull();
    expect(byId.get(C.id)?.parentPageId).toBe(a1.id);
    expect(byId.get(a2.id)?.parentPageId).toBeNull();
    const out = await outline(cookieA, sec);
    expect(out.indexOf('a1/C')).toBe(out.indexOf('a1') + 1);
    expect(out.indexOf('a2/new')).toBe(out.indexOf('a2') + 1);
  });

  it('adds a new subpage inside its parent group even with trashed subpages moved along', async () => {
    const sec1 = await createSection(cookieA);
    const sec2 = await createSection(cookieA);
    const { A, B, C, a1, a2, b1 } = await seedTree(cookieA, sec1);
    // A's group last, so the trashed a1 keeps a high sort_order
    const last = await call(cookieA, 'POST', `/api/sections/${sec1}/pages/reorder`, {
      orderedIds: [B.id, b1.id, C.id, A.id, a1.id, a2.id],
    });
    expect(last.status).toBe(200);
    const P = await createPage(cookieA, sec2, 'P');
    const Q = await createPage(cookieA, sec2, 'Q');
    const R = await createPage(cookieA, sec2, 'R');
    const reorder = await call(cookieA, 'POST', `/api/sections/${sec2}/pages/reorder`, {
      orderedIds: [P.id, Q.id, R.id],
    });
    expect(reorder.status).toBe(200);

    expect((await call(cookieA, 'DELETE', `/api/pages/${a1.id}`)).status).toBe(200);
    expect((await move(cookieA, A.id, { sectionId: sec2, parentPageId: P.id })).status).toBe(200);
    await createPage(cookieA, sec2, 'D', P.id);

    expect(await outline(cookieA, sec2)).toEqual(['P', 'P/A', 'P/a2', 'P/D', 'Q', 'R']);
  });

  it('leaves updated_at and events alone when a position PATCH is retried', async () => {
    const sec = await createSection(cookieA);
    const { A, C } = await seedTree(cookieA, sec);
    const first = await call(cookieA, 'PATCH', `/api/pages/${A.id}`, { parentPageId: C.id });
    expect(first.status).toBe(200);
    eventHub.events = [];

    const retry = await call(cookieA, 'PATCH', `/api/pages/${A.id}`, {
      parentPageId: C.id,
      expectedUpdatedAt: A.updatedAt,
    });
    expect(retry.status).toBe(200);
    expect((await retry.json()).page.updatedAt).toBe(A.updatedAt);
    expect(eventHub.events).toEqual([]);
  });

  it('keeps subpages grouped when a PATCH carries a raw sortOrder, retried or not', async () => {
    const sec = await createSection(cookieA);
    const { A, C, a1 } = await seedTree(cookieA, sec);
    // sortOrder 0 would put C first in A's group if a retry honoured it
    const patch = { parentPageId: A.id, sortOrder: 0 };

    expect((await call(cookieA, 'PATCH', `/api/pages/${C.id}`, patch)).status).toBe(200);
    const first = await outline(cookieA, sec);
    expect(first).toEqual(['A', 'A/a1', 'A/a2', 'A/C', 'B', 'B/b1']);
    const retry = await call(cookieA, 'PATCH', `/api/pages/${C.id}`, patch);
    expect(retry.status).toBe(200);
    expect(await outline(cookieA, sec)).toEqual(first);
    expect((await retry.json()).page.updatedAt).toBe(C.updatedAt);

    // A raw sortOrder alone cannot pull a subpage out of its parent's group either
    expect((await call(cookieA, 'PATCH', `/api/pages/${a1.id}`, { sortOrder: 99 })).status).toBe(200);
    const out = await outline(cookieA, sec);
    expect(out.slice(0, 4).every((line) => line === 'A' || line.startsWith('A/'))).toBe(true);
  });

  it('refuses to put a page under a deeper descendant left by older versions', async () => {
    const sec = await createSection(cookieA);
    const { A, C, a1 } = await seedTree(cookieA, sec);
    // Older versions could store three levels: A → a1 → C
    db.prepare('UPDATE pages SET parent_page_id = ? WHERE id = ?').run(a1.id, C.id);

    const res = await move(cookieA, A.id, { parentPageId: C.id });
    expect(res.status).toBe(400);
    expect((await res.json()).error.details.reason).toBe('invalid_parent');
    const pages = await listPages(cookieA, sec);
    expect(pages.find((p) => p.id === A.id)?.parentPageId).toBeNull();
  });

  it('flattens a deeper tree left by older versions when it moves', async () => {
    const sec1 = await createSection(cookieA);
    const sec2 = await createSection(cookieA);
    const { A, C, a1, a2 } = await seedTree(cookieA, sec1);
    // Older versions could store three levels: A → a1 → C
    db.prepare('UPDATE pages SET parent_page_id = ? WHERE id = ?').run(a1.id, C.id);
    const X = await createPage(cookieA, sec2, 'X');

    const res = await move(cookieA, A.id, { sectionId: sec2, parentPageId: X.id });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect([...body.movedPageIds].sort()).toEqual([A.id, a1.id, a2.id, C.id].sort());
    expect(await outline(cookieA, sec2)).toEqual(['X', 'X/A', 'X/a1', 'X/a2', 'X/C']);
    expect(await outline(cookieA, sec1)).toEqual(['B', 'B/b1']);

    // Same rule without a new parent: the deeper page becomes a plain subpage
    db.prepare('UPDATE pages SET parent_page_id = ? WHERE id = ?').run(a1.id, C.id);
    expect((await move(cookieA, a1.id, { sectionId: sec1, parentPageId: null })).status).toBe(200);
    expect(await outline(cookieA, sec1)).toEqual(['a1', 'a1/C', 'B', 'B/b1']);
  });

  it('moves live pages below a trashed middle page of an older deeper tree', async () => {
    const sec1 = await createSection(cookieA);
    const sec2 = await createSection(cookieA);
    const { A, C, a1, a2 } = await seedTree(cookieA, sec1);
    // Older versions could store A → a1 → C; a1 is then trashed, C stays live
    db.prepare('UPDATE pages SET parent_page_id = ? WHERE id = ?').run(a1.id, C.id);
    expect((await call(cookieA, 'DELETE', `/api/pages/${a1.id}`)).status).toBe(200);
    const X = await createPage(cookieA, sec2, 'X');

    const res = await move(cookieA, A.id, { sectionId: sec2, parentPageId: X.id });
    expect(res.status).toBe(200);
    expect([...(await res.json()).movedPageIds].sort()).toEqual([A.id, a2.id, C.id].sort());
    expect(await outline(cookieA, sec2)).toEqual(['X', 'X/A', 'X/a2', 'X/C']);
    expect(await outline(cookieA, sec1)).toEqual(['B', 'B/b1']);
  });

  it('refuses to move a trashed page', async () => {
    const sec = await createSection(cookieA);
    const { C } = await seedTree(cookieA, sec);
    expect((await call(cookieA, 'DELETE', `/api/pages/${C.id}`)).status).toBe(200);
    expect((await move(cookieA, C.id, { parentPageId: null })).status).toBe(404);
  });

  it('keeps subpages under their parent whatever order a reorder request sends', async () => {
    const sec = await createSection(cookieA);
    const { A, B, C, a1, a2, b1 } = await seedTree(cookieA, sec);

    // a1 dropped among B's subpages: it still belongs to A, so it is regrouped there
    const res = await call(cookieA, 'POST', `/api/sections/${sec}/pages/reorder`, {
      orderedIds: [A.id, a2.id, B.id, a1.id, b1.id, C.id],
    });
    expect(res.status).toBe(200);
    expect(await outline(cookieA, sec)).toEqual(['A', 'A/a2', 'A/a1', 'B', 'B/b1', 'C']);
  });

  it('applies every drag-and-drop plan exactly as the client predicts it', async () => {
    const titles = ['A', 'a1', 'a2', 'B', 'b1', 'C'];
    const zones: PageDropZone[] = ['before', 'inside', 'after'];
    const outlineOfPages = (pages: PageSummary[]) => {
      const byId = new Map(pages.map((p) => [p.id, p]));
      return pages.map((p) => {
        const parent = p.parentPageId ? byId.get(p.parentPageId) : undefined;
        return parent ? `${parent.title}/${p.title}` : p.title;
      });
    };
    let checked = 0;

    for (const expandAll of [false, true]) {
      for (const dragTitle of titles) {
        for (const targetTitle of titles) {
          for (const zone of zones) {
            const sec = await createSection(cookieA);
            await seedTree(cookieA, sec);
            const pages = (await listPages(cookieA, sec)) as unknown as PageSummary[];
            const id = (title: string) => pages.find((p) => p.title === title)!.id;
            const expanded = new Set(expandAll ? [id('A'), id('B')] : []);
            const plan = computePageDrop(pages, id(dragTitle), id(targetTitle), zone, expanded);
            if (!plan) continue;

            const case_ = `${dragTitle} ${zone} ${targetTitle} (expanded: ${expandAll})`;
            let predicted: string[];
            if (plan.kind === 'reorder') {
              const byId = new Map(pages.map((p) => [p.id, p]));
              predicted = outlineOfPages(plan.orderedIds.map((pid) => byId.get(pid)!));
              const res = await call(cookieA, 'POST', `/api/sections/${sec}/pages/reorder`, {
                orderedIds: plan.orderedIds,
              });
              expect(res.status, case_).toBe(200);
            } else {
              predicted = outlineOfPages(plan.pages);
              const res = await move(cookieA, id(dragTitle), plan.target);
              expect(res.status, case_).toBe(200);
            }
            expect(await outline(cookieA, sec), case_).toEqual(predicted);
            checked += 1;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('isolates users: no moving or nesting across accounts', async () => {
    const secA = await createSection(cookieA);
    const { A } = await seedTree(cookieA, secA);
    const secB = await createSection(cookieB);
    const bobPage = await createPage(cookieB, secB, 'bob');

    expect((await move(cookieB, A.id, { parentPageId: null })).status).toBe(404);
    expect((await move(cookieB, A.id, { sectionId: secB, parentPageId: null })).status).toBe(404);
    expect((await move(cookieB, bobPage.id, { sectionId: secA, parentPageId: A.id })).status).toBe(404);
    expect((await move(cookieA, A.id, { sectionId: secB, parentPageId: null })).status).toBe(404);
    expect((await move(cookieA, A.id, { parentPageId: null, afterId: bobPage.id })).status).toBe(404);
    expect(await outline(cookieA, secA)).toEqual(['A', 'A/a1', 'A/a2', 'B', 'B/b1', 'C']);
  });

  it('rejects malformed move payloads', async () => {
    const sec = await createSection(cookieA);
    const { A } = await seedTree(cookieA, sec);
    expect((await move(cookieA, A.id, {})).status).toBe(400);
    expect((await move(cookieA, A.id, { parentPageId: '' })).status).toBe(400);
  });
});

describe('groupPageOrder', () => {
  it('places subpages right after their parent and keeps relative order', () => {
    expect(
      groupPageOrder([
        { id: 'c1', parentPageId: 'p1' },
        { id: 'p2', parentPageId: null },
        { id: 'p1', parentPageId: null },
        { id: 'c2', parentPageId: 'p2' },
        { id: 'c3', parentPageId: 'p1' },
      ]),
    ).toEqual(['p2', 'c2', 'p1', 'c1', 'c3']);
  });

  it('treats pages with a missing parent as top level and never drops cyclic pages', () => {
    expect(
      groupPageOrder([
        { id: 'orphan', parentPageId: 'gone' },
        { id: 'self', parentPageId: 'self' },
        { id: 'x', parentPageId: 'y' },
        { id: 'y', parentPageId: 'x' },
      ]),
    ).toEqual(['orphan', 'self', 'x', 'y']);
  });
});
