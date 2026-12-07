import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NodeSqliteDb } from '../src/server/adapters/db/node-sqlite.js';
import { loadConfig } from '../src/server/config.js';
import { initDatabase } from '../src/server/db/client.js';
import { createNodeApp } from '../src/server/node-app.js';
import {
  type AirNoteArchivePayload,
  decodeAirNoteArchive,
  encodeAirNoteArchive,
} from '../src/server/security/backup-archive.js';
import { generateId } from '../src/server/security/crypto.js';
import { hashPbkdf2, hashSaltedSha256 } from '../src/server/security/password.js';
import { hashPassword } from '../src/server/security/password-argon2.js';
import { DualDimensionRateLimiter } from '../src/server/security/rate-limit.js';
import { createTotpInstance } from '../src/server/security/totp.js';

describe('Phase 7 — Node runtime: volume export (NAS → Cloudflare migration) & WS route', () => {
  let db: NodeSqliteDb;
  let uploadsDir: string;
  let app: ReturnType<typeof createNodeApp>;
  let cookie: string;

  beforeEach(async () => {
    uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'airnote-p7-vol-'));
    db = initDatabase(':memory:', uploadsDir);
    const config = loadConfig({
      dbPath: ':memory:',
      uploadsDir,
      nodeEnv: 'test',
      masterKey: crypto.randomBytes(32),
      cookieSecure: false,
    });
    app = createNodeApp({ db, config, rateLimiter: new DualDimensionRateLimiter() });
    db.prepare(
      `INSERT INTO users (id, username, display_name, password_hash, role, status, must_change_password, created_at)
       VALUES (?, 'admin', 'Admin', ?, 'admin', 'active', 0, ?)`,
    ).run(generateId(), await hashPassword('AdminPassword!123'), Date.now());
    const res = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'AdminPassword!123' }),
    });
    cookie = (res.headers.get('set-cookie') ?? '').split(';')[0];
  });

  afterEach(() => {
    db.close();
    fs.rmSync(uploadsDir, { recursive: true, force: true });
  });

  it('exports a single archive by default and volumes when splitMb is requested', async () => {
    const nbRes = await app.request('/api/notebooks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ name: 'NB' }),
    });
    const { defaultSection } = (await nbRes.json()) as { defaultSection: { id: string } };
    const pageRes = await app.request(`/api/sections/${defaultSection.id}/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ title: 'P' }),
    });
    const { page } = (await pageRes.json()) as { page: { id: string } };
    for (let i = 0; i < 3; i += 1) {
      const form = new FormData();
      form.append('file', new File([crypto.randomBytes(2.5 * 1024 * 1024)], `f${i}.bin`));
      const up = await app.request(`/api/pages/${page.id}/attachments`, { method: 'POST', headers: { cookie }, body: form });
      expect(up.status).toBe(201);
    }

    const full = await app.request('/api/admin/data/export', { headers: { cookie } });
    expect(full.status).toBe(200);
    expect(decodeAirNoteArchive(Buffer.from(await full.arrayBuffer())).files).toHaveLength(3);

    const needVolumes = await app.request('/api/admin/data/export?splitMb=5', { headers: { cookie } });
    expect(needVolumes.status).toBe(409);
    const { error } = (await needVolumes.json()) as { error: { details: { totalVolumes: number } } };
    expect(error.details.totalVolumes).toBe(3);
    const v2 = await app.request('/api/admin/data/export?splitMb=5&volume=2', { headers: { cookie } });
    const decoded = decodeAirNoteArchive(Buffer.from(await v2.arrayBuffer()));
    expect(decoded.volume).toMatchObject({ index: 2, total: 3, kind: 'files' });
    expect(decoded.files).toHaveLength(2);
    expect(decoded.files.every((f) => typeof f.attachmentId === 'string')).toBe(true);
  });

  it('imports a Cloudflare split backup into Node: PBKDF2 upgrades to Argon2id, 2FA/recovery & blobs work', async () => {
    const now = Date.now();
    const cfPassword = 'Cf-User-Pass-9!';
    const totpSecret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
    const recoveryCode = 'WXYZ-2345';
    const blobBytes = crypto.randomBytes(64 * 1024);

    const dataVolume: AirNoteArchivePayload = {
      format: 'airnote-archive',
      version: 1,
      exportedAt: now,
      volume: { index: 1, total: 2, kind: 'data', setId: 'cf-set-1' },
      tables: {
        users: [
          {
            id: 'cf-user-1',
            username: 'cfuser',
            display_name: 'CF 用户',
            password_hash: await hashPbkdf2(cfPassword, 100_000),
            role: 'user',
            status: 'active',
            totp_secret_plain: totpSecret,
            totp_enabled: 1,
            totp_last_step: null,
            must_change_password: 0,
            created_at: now,
            last_login_at: null,
          },
        ],
        recovery_codes: [
          {
            id: 'cf-rc-1',
            user_id: 'cf-user-1',
            code_hash: await hashSaltedSha256('WXYZ2345'),
            used_at: null,
          },
        ],
        notebooks: [
          { id: 'cf-nb-1', user_id: 'cf-user-1', name: 'CF 笔记本', icon: '📓', color: '#6366F1', sort_order: 0, created_at: now, updated_at: now },
        ],
        sections: [
          { id: 'cf-sec-1', user_id: 'cf-user-1', notebook_id: 'cf-nb-1', name: '迁移', color: '#6366F1', sort_order: 0, created_at: now, updated_at: now },
        ],
        pages: [
          {
            id: 'cf-page-1',
            user_id: 'cf-user-1',
            section_id: 'cf-sec-1',
            parent_page_id: null,
            title: '来自 Cloudflare 的页面',
            content_json: '{"type":"doc","content":[]}',
            content_text: 'Cloudflare 迁回 NAS',
            encryption_ver: 0,
            is_pinned: 0,
            is_deleted: 0,
            sort_order: 0,
            created_at: now,
            updated_at: now,
          },
        ],
        attachments: [
          {
            id: 'cf-att-1',
            user_id: 'cf-user-1',
            page_id: 'cf-page-1',
            filename: 'cf.bin',
            mime_type: 'application/octet-stream',
            size_bytes: blobBytes.byteLength,
            storage_path: 'cf-user-1/cf-att-1.bin',
            created_at: now,
          },
        ],
        audit_logs: [],
      },
      files: [],
    };

    const fileVolume: AirNoteArchivePayload = {
      format: 'airnote-archive',
      version: 1,
      exportedAt: now,
      volume: { index: 2, total: 2, kind: 'files', setId: 'cf-set-1' },
      tables: { users: [], recovery_codes: [], notebooks: [], sections: [], pages: [], attachments: [], audit_logs: [] },
      files: [
        {
          storagePath: 'cf-user-1/cf-att-1.bin',
          attachmentId: 'cf-att-1',
          dataBase64: blobBytes.toString('base64'),
        },
      ],
    };

    // 1. 导入数据卷（合并模式）
    const form1 = new FormData();
    form1.append('file', new File([new Uint8Array(encodeAirNoteArchive(dataVolume))], 'part01of02.airnote'));
    form1.append('mode', 'merge');
    const imp1 = await app.request('/api/admin/data/import', { method: 'POST', headers: { cookie }, body: form1 });
    expect(imp1.status).toBe(200);

    // 2. 导入附件分卷
    const form2 = new FormData();
    form2.append('file', new File([new Uint8Array(encodeAirNoteArchive(fileVolume))], 'part02of02.airnote'));
    form2.append('mode', 'merge');
    const imp2 = await app.request('/api/admin/data/import', { method: 'POST', headers: { cookie }, body: form2 });
    expect(imp2.status).toBe(200);
    expect(((await imp2.json()) as { mode: string; stats: { attachments: number } })).toMatchObject({
      mode: 'attachments',
      stats: { attachments: 1 },
    });

    // 3. 登录：PBKDF2 验证通过并透明升级为 Argon2id
    const login1 = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'cfuser', password: cfPassword }),
    });
    expect(login1.status).toBe(200);
    const { status, challengeToken } = (await login1.json()) as { status: string; challengeToken: string };
    expect(status).toBe('requires_2fa');
    const upgraded = db.prepare("SELECT password_hash FROM users WHERE username = 'cfuser'").get() as { password_hash: string };
    expect(upgraded.password_hash.startsWith('$argon2id$')).toBe(true);

    // 4. TOTP 2FA 验证通过并可完整下载分卷还原的附件
    const totpCode = createTotpInstance('cfuser', totpSecret).generate();
    const verifyTotp = await app.request('/api/auth/verify-2fa', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challengeToken, code: totpCode, isRecoveryCode: false }),
    });
    expect(verifyTotp.status).toBe(200);
    const cfUserCookie = (verifyTotp.headers.get('set-cookie') ?? '').split(';')[0];
    const dl = await app.request('/api/attachments/cf-att-1?download=1', { headers: { cookie: cfUserCookie } });
    expect(dl.status).toBe(200);
    expect(Buffer.from(await dl.arrayBuffer()).equals(blobBytes)).toBe(true);

    // 5. 再次登录（用升级后的 Argon2id）并验证 $sha256-salted$ 恢复码可用
    const login2 = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'cfuser', password: cfPassword }),
    });
    expect(login2.status).toBe(200);
    const { challengeToken: challenge2 } = (await login2.json()) as { challengeToken: string };
    const verifyRc = await app.request('/api/auth/verify-2fa', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challengeToken: challenge2, code: recoveryCode, isRecoveryCode: true }),
    });
    expect(verifyRc.status).toBe(200);
  });

  it('does not offer the WebSocket channel on Node (SSE only) and still enforces Origin', async () => {
    const portal = (await (await app.request('/api/portal')).json()) as { realtimeTransport: string };
    expect(portal.realtimeTransport).toBe('sse');
    const crossSite = await app.request('http://localhost/api/events/ws', {
      headers: { cookie, origin: 'https://evil.example', upgrade: 'websocket' },
    });
    expect(crossSite.status).toBe(403);
    const sameSite = await app.request('http://localhost/api/events/ws', {
      headers: { cookie, origin: 'http://localhost', upgrade: 'websocket' },
    });
    expect(sameSite.status).toBe(404);
  });
});
