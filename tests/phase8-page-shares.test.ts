import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NodeSqliteDb } from '../src/server/adapters/db/node-sqlite.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createNodeApp as createApp } from '../src/server/node-app.js';
import { loadConfig } from '../src/server/config.js';
import { initDatabase } from '../src/server/db/client.js';
import { generateId } from '../src/server/security/crypto.js';
import { Argon2PasswordHasher, hashPassword } from '../src/server/security/password-argon2.js';
import { DualDimensionRateLimiter } from '../src/server/security/rate-limit.js';

function extractCookie(res: Response, namePrefix: string): string {
  const rawSetCookie = res.headers.get('set-cookie') || '';
  const escaped = namePrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = rawSetCookie.match(new RegExp(`(${escaped}[^=]*)=([^;]+)`));
  if (!match) throw new Error(`Missing expected cookie: ${namePrefix}`);
  return `${match[1]}=${match[2]}`;
}

function extractCookies(res: Response, namePrefixes: string[]): string {
  return namePrefixes.map((p) => extractCookie(res, p)).join('; ');
}

function tokenFromSharePath(sharePath: string): string {
  const prefix = '/s#';
  expect(sharePath.startsWith(prefix)).toBe(true);
  return decodeURIComponent(sharePath.slice(prefix.length));
}

describe('AirNote Phase 8 — Public Page Sharing & Isolation', () => {
  let db: NodeSqliteDb;
  let uploadsDir: string;
  let app: ReturnType<typeof createApp>;
  let aliceId: string;
  let cookieAlice: string;
  let cookieBob: string;
  let cookieAdmin: string;

  async function seedAndLogin(username: string, role: 'admin' | 'user' = 'user') {
    const id = generateId();
    const password = 'StrongPassword!123';
    const hash = await hashPassword(password);
    db.prepare(
      `INSERT INTO users (
         id, username, display_name, password_hash, role, status,
         totp_enabled, must_change_password, created_at
       ) VALUES (?, ?, ?, ?, ?, 'active', 0, 0, ?)`,
    ).run(id, username, username, hash, role, Date.now());

    const res = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    expect(res.status).toBe(200);
    return { id, cookie: extractCookie(res, 'airnote_session') };
  }

  async function createSection(cookie: string, name = 'Share Notebook'): Promise<string> {
    const nbRes = await app.request('/api/notebooks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ name }),
    });
    expect(nbRes.status).toBe(201);
    const { defaultSection } = await nbRes.json();
    return defaultSection.id as string;
  }

  async function createPage(
    cookie: string,
    sectionId: string,
    title: string,
    contentJson: unknown,
    contentText = '',
  ): Promise<string> {
    const res = await app.request(`/api/sections/${sectionId}/pages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        title,
        contentJson: JSON.stringify(contentJson),
        contentText,
      }),
    });
    expect(res.status).toBe(201);
    return (await res.json()).page.id as string;
  }

  async function uploadFile(
    cookie: string,
    pageId: string,
    filename: string,
    mimeType: string,
    bytes: Uint8Array,
  ) {
    const form = new FormData();
    form.append('file', new File([bytes.slice()], filename, { type: mimeType }));
    const res = await app.request(`/api/pages/${pageId}/attachments`, {
      method: 'POST',
      headers: { cookie },
      body: form,
    });
    expect(res.status).toBe(201);
    return (await res.json()).attachment as { id: string; url: string; filename: string };
  }

  function accessShare(token: string, cookie?: string) {
    return app.request('/api/shares/access', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify({ token }),
    });
  }

  beforeEach(async () => {
    uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'airnote-p8-shares-'));
    db = initDatabase(':memory:', uploadsDir);
    const config = loadConfig({
      dbPath: ':memory:',
      uploadsDir,
      nodeEnv: 'test',
      masterKey: crypto.randomBytes(32),
      cookieSecure: false,
    });
    app = createApp({ db, config, rateLimiter: new DualDimensionRateLimiter() });

    cookieAdmin = (await seedAndLogin('admin@airnote.local', 'admin')).cookie;
    const alice = await seedAndLogin('alice@airnote.local', 'user');
    aliceId = alice.id;
    cookieAlice = alice.cookie;
    cookieBob = (await seedAndLogin('bob@airnote.local', 'user')).cookie;
  });

  afterEach(() => {
    db.close();
    fs.rmSync(uploadsDir, { recursive: true, force: true });
  });

  it('creates, fetches, updates, and revokes shares with strict user_id isolation and no stale plaintext', async () => {
    const secId = await createSection(cookieAlice);
    const pageId = await createPage(
      cookieAlice,
      secId,
      'Public Notes',
      {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Secret draft text' }] }],
      },
      'Secret draft text',
    );

    // JSON-only PATCH removes secret text while leaving old content_text in DB
    const patchRes = await app.request(`/api/pages/${pageId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({
        contentJson: JSON.stringify({
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello share' }] }],
        }),
      }),
    });
    expect(patchRes.status).toBe(200);

    // Initially no share
    const initGet = await app.request(`/api/pages/${pageId}/share`, {
      headers: { cookie: cookieAlice },
    });
    expect(initGet.status).toBe(200);
    expect(await initGet.json()).toEqual({ share: null });

    // Cross-user IDOR returns 404
    const bobGet = await app.request(`/api/pages/${pageId}/share`, {
      headers: { cookie: cookieBob },
    });
    expect(bobGet.status).toBe(404);
    const bobPut = await app.request(`/api/pages/${pageId}/share`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: cookieBob },
      body: JSON.stringify({ allowAttachments: false, expectedShareId: null, expectedUpdatedAt: null }),
    });
    expect(bobPut.status).toBe(404);

    // Password supplied without passwordMode='set' is rejected (never silently ignored)
    const mismatchPwdRes = await app.request(`/api/pages/${pageId}/share`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({
        password: 'pass-without-mode',
        allowAttachments: false,
        expectedShareId: null,
        expectedUpdatedAt: null,
      }),
    });
    expect(mismatchPwdRes.status).toBe(400);

    // Missing preconditions on PUT are rejected (400)
    const missingPrecondPut = await app.request(`/api/pages/${pageId}/share`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({ allowAttachments: false }),
    });
    expect(missingPrecondPut.status).toBe(400);

    // Alice creates share (fragment URL keeps token out of HTTP URLs)
    const createRes = await app.request(`/api/pages/${pageId}/share`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({ allowAttachments: false, expectedShareId: null, expectedUpdatedAt: null }),
    });
    expect(createRes.status).toBe(200);
    expect(createRes.headers.get('cache-control')).toBe('private, no-store');
    expect(createRes.headers.get('vary')).toBe('Cookie');
    const { share } = await createRes.json();
    expect(share.sharePath).toMatch(/^\/s#.+/);
    expect(share.hasPassword).toBe(false);
    expect(share.allowAttachments).toBe(false);

    // Owner GET carries private, no-store + Vary: Cookie
    const repeatGet = await app.request(`/api/pages/${pageId}/share`, {
      headers: { cookie: cookieAlice },
    });
    expect(repeatGet.headers.get('cache-control')).toBe('private, no-store');
    expect(repeatGet.headers.get('vary')).toBe('Cookie');
    expect((await repeatGet.json()).share.sharePath).toBe(share.sharePath);

    // Audit logs for shares must not leak pageId to administrators
    const auditRows = db
      .prepare("SELECT action, target_info FROM audit_logs WHERE action LIKE 'share_%'")
      .all() as Array<{ action: string; target_info: string | null }>;
    expect(auditRows.length).toBeGreaterThanOrEqual(1);
    expect(auditRows.every((r) => r.target_info === null)).toBe(true);

    // Stale expectedUpdatedAt is rejected with 409 SHARE_CONFLICT and NEVER leaks live share tokens
    const conflictRes = await app.request(`/api/pages/${pageId}/share`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({
        allowAttachments: true,
        expectedShareId: share.id,
        expectedUpdatedAt: share.updatedAt - 1,
      }),
    });
    expect(conflictRes.status).toBe(409);
    const conflictText = await conflictRes.text();
    expect(conflictText).not.toContain('/s#');
    expect(conflictText).not.toContain(tokenFromSharePath(share.sharePath));

    // Unauthenticated visitor reads shared page via POST /api/shares/access; stale plaintext is NOT leaked
    const token = tokenFromSharePath(share.sharePath);
    const publicRes = await accessShare(token);
    expect(publicRes.status).toBe(200);
    expect(publicRes.headers.get('cache-control')).toContain('no-store');
    expect(publicRes.headers.get('x-robots-tag')).toContain('noindex');
    const pubJson = await publicRes.json();
    expect(pubJson.status).toBe('ok');
    expect(pubJson.page.title).toBe('Public Notes');
    expect(pubJson.page.contentText).toBe('Hello share');
    expect(pubJson.page.contentText).not.toContain('Secret draft text');
    expect(pubJson.attachments).toEqual([]);
    expect((pubJson as Record<string, unknown>).userId).toBeUndefined();
    expect((pubJson as Record<string, unknown>).notebookName).toBeUndefined();

    // Missing preconditions on regenerate/revoke are rejected (400)
    expect(
      (
        await app.request(`/api/pages/${pageId}/share/regenerate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: cookieAlice },
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request(`/api/pages/${pageId}/share`, {
          method: 'DELETE',
          headers: { cookie: cookieAlice },
        })
      ).status,
    ).toBe(400);

    // Regenerating invalidates old token immediately
    const regenRes = await app.request(`/api/pages/${pageId}/share/regenerate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({ expectedShareId: share.id, expectedUpdatedAt: share.updatedAt }),
    });
    expect(regenRes.status).toBe(200);
    const { share: nextShare } = await regenRes.json();
    expect(nextShare.sharePath).not.toBe(share.sharePath);

    expect((await accessShare(token)).status).toBe(404);

    const nextToken = tokenFromSharePath(nextShare.sharePath);
    expect((await accessShare(nextToken)).status).toBe(200);

    // Stale revoke with old share updatedAt returns 409 and preserves the regenerated share
    const staleRevoke = await app.request(`/api/pages/${pageId}/share`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({ expectedShareId: share.id, expectedUpdatedAt: share.updatedAt }),
    });
    expect(staleRevoke.status).toBe(409);
    expect(await staleRevoke.text()).not.toContain(nextToken);
    expect((await accessShare(nextToken)).status).toBe(200);

    // Revoking with current precondition deletes share immediately
    const delRes = await app.request(`/api/pages/${pageId}/share`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({ expectedShareId: nextShare.id, expectedUpdatedAt: nextShare.updatedAt }),
    });
    expect(delRes.status).toBe(200);
    expect((await accessShare(nextToken)).status).toBe(404);
  });

  it('normalizes same-origin attachment URLs, requires access cookie for media, and enforces allowAttachments', async () => {
    const secAlice = await createSection(cookieAlice);
    const secBob = await createSection(cookieBob, 'Bob Secret');
    const pageId = await createPage(cookieAlice, secAlice, 'Media Page', { type: 'doc', content: [] });
    const otherAlicePageId = await createPage(cookieAlice, secAlice, 'Private Sibling', {
      type: 'doc',
      content: [],
    });
    const bobPageId = await createPage(cookieBob, secBob, 'Bob Page', { type: 'doc', content: [] });

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const pdfBytes = new TextEncoder().encode('%PDF-1.4 secret spec');
    const svgBytes = new TextEncoder().encode('<svg><script>alert(1)</script></svg>');

    const imgAtt = await uploadFile(cookieAlice, pageId, 'diagram.png', 'image/png', pngBytes);
    const pdfAtt = await uploadFile(cookieAlice, pageId, 'report.pdf', 'application/pdf', pdfBytes);
    const svgAtt = await uploadFile(cookieAlice, pageId, 'xss.svg', 'image/svg+xml', svgBytes);
    const siblingAtt = await uploadFile(cookieAlice, otherAlicePageId, 'sibling.png', 'image/png', pngBytes);
    const bobAtt = await uploadFile(cookieBob, bobPageId, 'bob.png', 'image/png', pngBytes);

    const hiddenImgAtt = await uploadFile(cookieAlice, pageId, 'hidden-in-text.png', 'image/png', pngBytes);

    const encodedFirstChar = `%${imgAtt.id.charCodeAt(0).toString(16).padStart(2, '0')}${imgAtt.id.slice(1)}`;
    // Include escaped slashes (\/), path-relative ./api/..., percent-encoded, hidden content inside text leaf node, unknown nodes, protocol-relative external, and cross-page URLs
    const rawContentWithEscapedSlashes = JSON.stringify({
      type: 'doc',
      content: [
        { type: 'image', attrs: { src: `./api/attachments/${encodedFirstChar}#preview`, alt: 'diagram.png', width: 320 } },
        { type: 'image', attrs: { src: `//cdn.example.org${imgAtt.url}`, alt: 'cdn' } },
        { type: 'image', attrs: { src: `http://localhost${siblingAtt.url}`, alt: 'sibling' } },
        { type: 'image', attrs: { src: bobAtt.url, alt: 'bob' } },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'PDF link',
              content: [{ type: 'image', attrs: { src: hiddenImgAtt.url, alt: 'hidden' } }],
              marks: [{ type: 'link', attrs: { href: `http://localhost${pdfAtt.url}?download=1#page=2` } }],
            },
          ],
        },
        {
          type: 'unknownCustomBlock',
          content: [{ type: 'image', attrs: { src: hiddenImgAtt.url, alt: 'hidden2' } }],
        },
      ],
    }).replace(`./api/attachments/${encodedFirstChar}`, `.\\/api\\/attachments\\/${encodedFirstChar}`);
    await app.request(`/api/pages/${pageId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({
        contentJson: rawContentWithEscapedSlashes,
        contentText: 'Diagram page',
      }),
    });

    // 1. Share with allowAttachments = false
    const s1 = await app.request(`/api/pages/${pageId}/share`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({ allowAttachments: false, expectedShareId: null, expectedUpdatedAt: null }),
    });
    const { share } = await s1.json();
    const token = tokenFromSharePath(share.sharePath);

    const pub1 = await accessShare(token);
    const accessCookie = extractCookie(pub1, 'airnote_sctx_');
    const pub1Json = await pub1.json();
    expect(pub1Json.attachments).toEqual([]);
    const doc1 = JSON.parse(pub1Json.page.contentJson);
    const expectedMediaUrl = `/api/shares/media/${share.id}/${imgAtt.id}`;
    expect(doc1.content[0].attrs.src).toBe(expectedMediaUrl);
    expect(doc1.content[0].attrs.src).not.toContain(token);
    // Protocol-relative external URL stays untouched (not rewritten as local attachment)
    expect(doc1.content[1].attrs.src).toBe(`//cdn.example.org${imgAtt.url}`);
    // Cross-page and cross-user attachment URLs are stripped
    expect(doc1.content[2].attrs.src).toBe('');
    expect(doc1.content[3].attrs.src).toBe('');
    // Private PDF link is stripped and hidden nested content on text leaf / unknown nodes is purged
    expect(doc1.content[4].content[0].marks ?? []).toEqual([]);
    expect(doc1.content[4].content[0].content).toBeUndefined();
    expect(doc1.content).toHaveLength(5);

    // Media endpoint without HttpOnly access cookie returns 404 (even if shareId is known)
    expect((await app.request(expectedMediaUrl)).status).toBe(404);

    // Inline raster image is served with valid access cookie AND preserves X-Robots-Tag: noindex, nofollow
    const inlineImgRes = await app.request(expectedMediaUrl, {
      headers: { cookie: accessCookie },
    });
    expect(inlineImgRes.status).toBe(200);
    expect(inlineImgRes.headers.get('content-type')).toBe('image/png');
    expect(inlineImgRes.headers.get('content-disposition')).toContain('inline');
    expect(inlineImgRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(inlineImgRes.headers.get('cache-control')).toBe('private, no-store');
    expect(new Uint8Array(await inlineImgRes.arrayBuffer())).toEqual(pngBytes);

    // Hidden image inside malformed text leaf / unknown node is NOT authorized
    expect(
      (await app.request(`/api/shares/media/${share.id}/${hiddenImgAtt.id}`, { headers: { cookie: accessCookie } })).status,
    ).toBe(404);

    // Non-inline / non-image / ?download=1 / sibling / bob attachments blocked when allowAttachments=false
    expect(
      (await app.request(`${expectedMediaUrl}?download=1`, { headers: { cookie: accessCookie } })).status,
    ).toBe(404);
    expect(
      (await app.request(`/api/shares/media/${share.id}/${pdfAtt.id}`, { headers: { cookie: accessCookie } })).status,
    ).toBe(404);
    expect(
      (await app.request(`/api/shares/media/${share.id}/${svgAtt.id}`, { headers: { cookie: accessCookie } })).status,
    ).toBe(404);
    expect(
      (await app.request(`/api/shares/media/${share.id}/${siblingAtt.id}`, { headers: { cookie: accessCookie } })).status,
    ).toBe(404);
    expect(
      (await app.request(`/api/shares/media/${share.id}/${bobAtt.id}`, { headers: { cookie: accessCookie } })).status,
    ).toBe(404);

    // 2. Enable allowAttachments = true
    await app.request(`/api/pages/${pageId}/share`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({
        allowAttachments: true,
        expectedShareId: share.id,
        expectedUpdatedAt: share.updatedAt,
      }),
    });

    const pub2Res = await accessShare(token);
    const accessCookie2 = extractCookie(pub2Res, 'airnote_sctx_');
    const pub2Json = await pub2Res.json();
    expect(pub2Json.attachments).toHaveLength(4);
    const doc2 = JSON.parse(pub2Json.page.contentJson);
    expect(doc2.content[4].content[0].marks[0].attrs.href).toBe(
      `/api/shares/media/${share.id}/${pdfAtt.id}?download=1#page=2`,
    );

    // PDF & SVG still force Content-Disposition: attachment + application/octet-stream + nosniff
    const pdfRes = await app.request(
      `/api/shares/media/${share.id}/${pdfAtt.id}/report.pdf?download=1`,
      { headers: { cookie: accessCookie2 } },
    );
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get('content-type')).toBe('application/octet-stream');
    expect(pdfRes.headers.get('content-disposition')).toContain('attachment');
    expect(pdfRes.headers.get('x-content-type-options')).toBe('nosniff');

    const svgRes = await app.request(`/api/shares/media/${share.id}/${svgAtt.id}`, {
      headers: { cookie: accessCookie2 },
    });
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get('content-type')).toBe('application/octet-stream');
    expect(svgRes.headers.get('content-disposition')).toContain('attachment');

    // Cross-page / cross-user still strictly 404 even when allowAttachments=true
    expect(
      (await app.request(`/api/shares/media/${share.id}/${siblingAtt.id}`, { headers: { cookie: accessCookie2 } })).status,
    ).toBe(404);
    expect(
      (await app.request(`/api/shares/media/${share.id}/${bobAtt.id}`, { headers: { cookie: accessCookie2 } })).status,
    ).toBe(404);
  });

  it('protects password shares with unlock cookie, concurrent rate limiting, and invalidates on password change', async () => {
    const secId = await createSection(cookieAlice);
    const pageId = await createPage(
      cookieAlice,
      secId,
      'Secret Roadmap',
      { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Top secret' }] }] },
      'Top secret',
    );
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const imgAtt = await uploadFile(cookieAlice, pageId, 'secret.png', 'image/png', pngBytes);

    const createRes = await app.request(`/api/pages/${pageId}/share`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({
        passwordMode: 'set',
        password: 'pass-1234',
        allowAttachments: true,
        expectedShareId: null,
        expectedUpdatedAt: null,
      }),
    });
    expect(createRes.status).toBe(200);
    const { share } = await createRes.json();
    const token = tokenFromSharePath(share.sharePath);

    // Locked access does not expose title, content, or attachments
    const lockedRes = await accessShare(token);
    expect(lockedRes.status).toBe(200);
    const accessCookie = extractCookie(lockedRes, 'airnote_sctx_');
    expect(await lockedRes.json()).toEqual({ status: 'locked', expiresAt: null });

    // Attachment endpoint also returns 404 while locked (even with access cookie)
    expect(
      (await app.request(`/api/shares/media/${share.id}/${imgAtt.id}`, { headers: { cookie: accessCookie } })).status,
    ).toBe(404);

    // Wrong password returns 401; correct password succeeds and sets HMAC cookies
    const wrongRes = await app.request('/api/shares/unlock', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-client-ip': '10.1.2.4' },
      body: JSON.stringify({ token, password: 'wrong-password' }),
    });
    expect(wrongRes.status).toBe(401);

    const unlockRes = await app.request('/api/shares/unlock', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-client-ip': '10.1.2.4' },
      body: JSON.stringify({ token, password: 'pass-1234' }),
    });
    expect(unlockRes.status).toBe(200);
    const shareCookies = extractCookies(unlockRes, ['airnote_sctx_', 'airnote_share_']);

    // Cookies grant access to page and attachment
    const unlockedPage = await accessShare(token, shareCookies);
    expect((await unlockedPage.json()).status).toBe('ok');
    const unlockedAtt = await app.request(`/api/shares/media/${share.id}/${imgAtt.id}`, {
      headers: { cookie: shareCookies },
    });
    expect(unlockedAtt.status).toBe(200);

    // Changing password invalidates previously issued unlock cookie
    await app.request(`/api/pages/${pageId}/share`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({
        passwordMode: 'set',
        password: 'new-pass-5678',
        allowAttachments: true,
        expectedShareId: share.id,
        expectedUpdatedAt: share.updatedAt,
      }),
    });
    const staleCookiePage = await accessShare(token, shareCookies);
    expect((await staleCookiePage.json()).status).toBe('locked');

    // Concurrent unlock flood: 7 parallel wrong-password requests allow at most 5 attempts before 429
    const concurrentResults = await Promise.all(
      Array.from({ length: 7 }, () =>
        app.request('/api/shares/unlock', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-test-client-ip': '10.1.2.3' },
          body: JSON.stringify({ token, password: 'wrong-password' }),
        }),
      ),
    );
    const statuses = concurrentResults.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 401)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(2);
  });

  it('prevents delayed password update from resurrecting a concurrently revoked share', async () => {
    const baseHasher = new Argon2PasswordHasher();
    let resolveHashGate!: () => void;
    let notifyHashingStarted!: () => void;
    const hashStarted = new Promise<void>((resolve) => {
      notifyHashingStarted = resolve;
    });
    const hashGate = new Promise<void>((resolve) => {
      resolveHashGate = resolve;
    });

    const raceConfig = loadConfig({
      dbPath: ':memory:',
      uploadsDir,
      nodeEnv: 'test',
      masterKey: crypto.randomBytes(32),
      cookieSecure: false,
    });
    const raceApp = createApp({
      db,
      config: raceConfig,
      rateLimiter: new DualDimensionRateLimiter(),
      passwordHasher: {
        async hash(plain: string) {
          notifyHashingStarted();
          await hashGate;
          return baseHasher.hash(plain);
        },
        verify(hash: string, plain: string) {
          return baseHasher.verify(hash, plain);
        },
        needsRehash(hash: string) {
          return baseHasher.needsRehash(hash);
        },
        hashRecoveryCode(normalized: string) {
          return baseHasher.hashRecoveryCode(normalized);
        },
        verifyRecoveryCode(storedHash: string, normalized: string) {
          return baseHasher.verifyRecoveryCode(storedHash, normalized);
        },
      },
    });

    const secId = await createSection(cookieAlice);
    const pageId = await createPage(cookieAlice, secId, 'Race Page', { type: 'doc', content: [] });
    const createRes = await raceApp.request(`/api/pages/${pageId}/share`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({ allowAttachments: false, expectedShareId: null, expectedUpdatedAt: null }),
    });
    expect(createRes.status).toBe(200);
    const createdShare = (await createRes.json()).share;
    const oldToken = tokenFromSharePath(createdShare.sharePath);

    // Start slow password update
    const slowUpdatePromise = raceApp.request(`/api/pages/${pageId}/share`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({
        passwordMode: 'set',
        password: 'late-password',
        expectedShareId: createdShare.id,
        expectedUpdatedAt: createdShare.updatedAt,
      }),
    });
    await hashStarted;

    // Revoke share while hashing is in flight
    const revokeRes = await raceApp.request(`/api/pages/${pageId}/share`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({
        expectedShareId: createdShare.id,
        expectedUpdatedAt: createdShare.updatedAt,
      }),
    });
    expect(revokeRes.status).toBe(200);
    resolveHashGate();

    const slowUpdateRes = await slowUpdatePromise;
    expect(slowUpdateRes.status).toBe(409);

    // Old link remains dead (404)
    const oldAccess = await raceApp.request('/api/shares/access', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: oldToken }),
    });
    expect(oldAccess.status).toBe(404);
  });

  it('invalidates shares on expiration, page soft-delete, user disablement, and applies noindex to /s HTML', async () => {
    const secId = await createSection(cookieAlice);
    const page1 = await createPage(cookieAlice, secId, 'Expire Page', { type: 'doc', content: [] });
    const page2 = await createPage(cookieAlice, secId, 'Trash Page', { type: 'doc', content: [] });
    const page3 = await createPage(cookieAlice, secId, 'User Disable Page', { type: 'doc', content: [] });

    // Rejects past expiry in API validation
    const pastRes = await app.request(`/api/pages/${page1}/share`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({
        expiresAt: Date.now() - 1000,
        expectedShareId: null,
        expectedUpdatedAt: null,
      }),
    });
    expect(pastRes.status).toBe(400);

    // Create valid share, verify omitted expiresAt on PUT preserves expiration, then force expires_at in the past in DB
    const initialExpiry = Date.now() + 60_000;
    const s1 = await app.request(`/api/pages/${page1}/share`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({
        expiresAt: initialExpiry,
        expectedShareId: null,
        expectedUpdatedAt: null,
      }),
    });
    const share1 = (await s1.json()).share;
    const updateWithoutExpiry = await app.request(`/api/pages/${page1}/share`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({
        allowAttachments: true,
        expectedShareId: share1.id,
        expectedUpdatedAt: share1.updatedAt,
      }),
    });
    expect(updateWithoutExpiry.status).toBe(200);
    const updatedShare1 = (await updateWithoutExpiry.json()).share;
    expect(updatedShare1.expiresAt).toBe(initialExpiry);

    const token1 = tokenFromSharePath(updatedShare1.sharePath);
    db.prepare('UPDATE page_shares SET expires_at = ? WHERE page_id = ?').run(Date.now() - 1, page1);
    expect((await accessShare(token1)).status).toBe(404);

    // Ordinary PUT on an expired share MUST NOT reactivate the old expired token
    const reviveAttempt = await app.request(`/api/pages/${page1}/share`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({
        allowAttachments: false,
        expiresAt: null,
        expectedShareId: updatedShare1.id,
        expectedUpdatedAt: updatedShare1.updatedAt,
      }),
    });
    expect(reviveAttempt.status).toBe(400);
    expect((await accessShare(token1)).status).toBe(404);

    // Regenerating an expired share without extending expiration is rejected (400)
    const expiredRegenFail = await app.request(`/api/pages/${page1}/share/regenerate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({
        expectedShareId: updatedShare1.id,
        expectedUpdatedAt: updatedShare1.updatedAt,
      }),
    });
    expect(expiredRegenFail.status).toBe(400);

    // Atomic regenerate + extend expiration rotates token without ever reviving the old expired token
    const expiredRegenOk = await app.request(`/api/pages/${page1}/share/regenerate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({
        expectedShareId: updatedShare1.id,
        expectedUpdatedAt: updatedShare1.updatedAt,
        expiresAt: Date.now() + 120_000,
      }),
    });
    expect(expiredRegenOk.status).toBe(200);
    const rotatedToken1 = tokenFromSharePath((await expiredRegenOk.json()).share.sharePath);
    expect(rotatedToken1).not.toBe(token1);
    expect((await accessShare(token1)).status).toBe(404);
    expect((await accessShare(rotatedToken1)).status).toBe(200);

    // Moving page to trash removes its share immediately
    const s2 = await app.request(`/api/pages/${page2}/share`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({ expectedShareId: null, expectedUpdatedAt: null }),
    });
    const token2 = tokenFromSharePath((await s2.json()).share.sharePath);
    expect((await accessShare(token2)).status).toBe(200);

    await app.request(`/api/pages/${page2}`, {
      method: 'DELETE',
      headers: { cookie: cookieAlice },
    });
    expect((await accessShare(token2)).status).toBe(404);

    // Disabling user disables public share access immediately
    const s3 = await app.request(`/api/pages/${page3}/share`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({ expectedShareId: null, expectedUpdatedAt: null }),
    });
    const share3 = (await s3.json()).share;
    const token3 = tokenFromSharePath(share3.sharePath);
    expect((await accessShare(token3)).status).toBe(200);

    // Malformed / non-doc contentJson fails closed to empty safe doc
    db.prepare('UPDATE pages SET content_json = ? WHERE id = ?').run('{"notDoc":true,"secret":"/api/attachments/x"}', page3);
    const sFailClosed = await app.request(`/api/pages/${page3}/share`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: cookieAlice },
      body: JSON.stringify({ expectedShareId: share3.id, expectedUpdatedAt: share3.updatedAt }),
    });
    const fcToken = tokenFromSharePath((await sFailClosed.json()).share.sharePath);
    const fcRes = await accessShare(fcToken);
    expect(fcRes.status).toBe(200);
    const fcJson = await fcRes.json();
    expect(fcJson.page.contentJson).toBe('{"type":"doc","content":[]}');
    expect(fcJson.page.contentText).toBe('');

    const disableRes = await app.request(`/api/admin/users/${aliceId}/status`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: cookieAdmin },
      body: JSON.stringify({ status: 'disabled' }),
    });
    expect(disableRes.status).toBe(200);
    expect((await accessShare(token3)).status).toBe(404);

    // Verify /s SPA document carries X-Robots-Tag: noindex, nofollow in Node static fallback
    const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'airnote-p8-dist-'));
    try {
      fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><body>AirNote</body></html>');
      const staticApp = createApp({
        db,
        config: loadConfig({
          dbPath: ':memory:',
          uploadsDir,
          nodeEnv: 'test',
          masterKey: crypto.randomBytes(32),
          cookieSecure: false,
        }),
        rateLimiter: new DualDimensionRateLimiter(),
        clientDistDir: distDir,
      });
      const shareHtmlRes = await staticApp.request('/s');
      expect(shareHtmlRes.status).toBe(200);
      expect(shareHtmlRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
      expect(shareHtmlRes.headers.get('cache-control')).toContain('no-store');
    } finally {
      fs.rmSync(distDir, { recursive: true, force: true });
    }
  });
});
