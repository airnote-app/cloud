import { type Context, Hono } from 'hono';
import type {
  AttachmentItem,
  PageShareInfo,
  PublicShareResponse,
} from '../../shared/types.js';
import {
  openPublicShareSchema,
  regeneratePageShareSchema,
  revokePageShareSchema,
  unlockPublicShareSchema,
  upsertPageShareSchema,
  validationErrorDetails,
  validationErrorMessage,
} from '../../shared/validators.js';
import { type AppDeps, type AppEnv, emitWorkspaceEvent, jsonError } from '../context.js';
import { createScopedDb } from '../db/scoped.js';
import { writeAuditLog } from '../security/audit.js';
import { defaultContentCodec } from '../security/content-codec.js';
import { decryptSecret, encryptSecret, generateToken, hashToken } from '../security/crypto.js';
import {
  docHasInlineImageAttachment,
  sanitizeSharedTipTapDoc,
} from '../security/share-content.js';
import {
  hasValidShareAccessCookie,
  hasValidShareUnlockCookie,
  setShareAccessCookie,
  setShareUnlockCookie,
} from '../security/share-unlock.js';
import {
  type AttachmentRow,
  buildAttachmentBinaryResponse,
  INLINE_SAFE_IMAGE_MIMES,
} from './attachments.js';

interface PublicShareMetaRow {
  share_id: string;
  user_id: string;
  page_id: string;
  token_hash: string;
  password_hash: string | null;
  allow_attachments: number;
  expires_at: number | null;
  share_updated_at: number;
  is_deleted: number;
  user_status: string;
}

interface PublicPageContentRow {
  page_title: string;
  content_json: string;
  content_text: string;
  encryption_ver: number;
  page_updated_at: number;
}

const PUBLIC_SHARE_META_QUERY = `
  SELECT ps.id AS share_id, ps.user_id, ps.page_id, ps.token_hash,
         ps.password_hash, ps.allow_attachments, ps.expires_at,
         ps.updated_at AS share_updated_at,
         p.is_deleted,
         u.status AS user_status
  FROM page_shares ps
  JOIN pages p ON p.id = ps.page_id AND p.user_id = ps.user_id
  JOIN users u ON u.id = ps.user_id
`;

function buildSharePath(rawToken: string): string {
  return `/s#${encodeURIComponent(rawToken)}`;
}

function mapOwnerShareInfo(
  row: {
    id: string;
    page_id: string;
    token_enc: string;
    password_hash: string | null;
    allow_attachments: number;
    expires_at: number | null;
    created_at: number;
    updated_at: number;
  },
  masterKey: Buffer,
): PageShareInfo {
  const rawToken = decryptSecret(row.token_enc, masterKey);
  return {
    id: row.id,
    pageId: row.page_id,
    sharePath: buildSharePath(rawToken),
    hasPassword: Boolean(row.password_hash),
    allowAttachments: row.allow_attachments === 1,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function isShareMetaActive(row: PublicShareMetaRow | undefined): row is PublicShareMetaRow {
  if (!row) return false;
  if (row.is_deleted !== 0 || row.user_status !== 'active') return false;
  if (row.expires_at !== null && row.expires_at <= Date.now()) return false;
  return true;
}

function findActiveShareMetaByToken(deps: AppDeps, rawToken: string): PublicShareMetaRow | null {
  if (!rawToken || rawToken.length > 256) return null;
  const tokenHash = hashToken(rawToken);
  const row = deps.db
    .prepare(`${PUBLIC_SHARE_META_QUERY} WHERE ps.token_hash = ?`)
    .get(tokenHash) as unknown as PublicShareMetaRow | undefined;
  return isShareMetaActive(row) ? row : null;
}

function findActiveShareMetaById(deps: AppDeps, shareId: string): PublicShareMetaRow | null {
  if (!shareId || shareId.length > 128) return null;
  const row = deps.db
    .prepare(`${PUBLIC_SHARE_META_QUERY} WHERE ps.id = ?`)
    .get(shareId) as unknown as PublicShareMetaRow | undefined;
  return isShareMetaActive(row) ? row : null;
}

function loadPageContentForShare(
  deps: AppDeps,
  pageId: string,
  userId: string,
): PublicPageContentRow | null {
  const row = deps.db
    .prepare(
      `SELECT title AS page_title, content_json, content_text, encryption_ver, updated_at AS page_updated_at
       FROM pages
       WHERE id = ? AND user_id = ? AND is_deleted = 0`,
    )
    .get(pageId, userId) as unknown as PublicPageContentRow | undefined;
  return row ?? null;
}

function setOwnerShareHeaders(c: Context): void {
  c.header('Cache-Control', 'private, no-store');
  c.header('Vary', 'Cookie');
}

function setPublicShareHeaders(c: Context): void {
  c.header('Cache-Control', 'no-store');
  c.header('X-Robots-Tag', 'noindex, nofollow');
}

function resolveTrustedOrigin(c: Context, deps: AppDeps): string | undefined {
  try {
    const parsed = new URL(c.req.url);
    const forwardedProto = deps.config.trustProxy
      ? c.req.header('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
      : undefined;
    const protocol =
      forwardedProto === 'http' || forwardedProto === 'https'
        ? `${forwardedProto}:`
        : parsed.protocol;
    const forwardedHost = deps.config.trustProxy
      ? c.req.header('x-forwarded-host')?.split(',')[0]?.trim()
      : undefined;
    const host = forwardedHost || c.req.header('host')?.trim() || parsed.host;
    return host ? `${protocol}//${host}` : parsed.origin;
  } catch {
    return undefined;
  }
}

function isPublicShareUnlocked(c: Context<AppEnv>, deps: AppDeps, row: PublicShareMetaRow): boolean {
  if (!row.password_hash) return true;
  return hasValidShareUnlockCookie(c, {
    tokenHash: row.token_hash,
    updatedAt: row.share_updated_at,
    masterKey: deps.config.masterKey,
  });
}

function mapSharedAttachment(shareId: string, row: AttachmentRow): AttachmentItem {
  return {
    id: row.id,
    pageId: row.page_id,
    filename: row.filename,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    url: `/api/shares/media/${encodeURIComponent(shareId)}/${encodeURIComponent(row.id)}`,
    createdAt: row.created_at,
  };
}

function shareConflictResponse(c: Context<AppEnv>) {
  // 严禁在冲突错误响应中返回或解密活跃分享令牌
  return jsonError(c, 409, 'SHARE_CONFLICT', 'Share settings were modified on another device', {
    reason: 'share_conflict',
  });
}

/**
 * 挂载在 `/api/pages`（已启用 `requireAuth`）下的页面分享管理接口。
 */
export function attachPageShareRoutes(router: Hono<AppEnv>, deps: AppDeps): void {
  // GET /api/pages/:id/share
  router.get('/:id/share', (c) => {
    setOwnerShareHeaders(c);
    const userId = c.get('user').id;
    const pageId = c.req.param('id');
    const scoped = createScopedDb(deps.db, userId);

    if (!scoped.getActivePageForShare(pageId)) {
      return jsonError(c, 404, 'NOT_FOUND', 'Page not found', { reason: 'page' });
    }

    const row = scoped.getPageShareRow(pageId);
    if (!row) {
      return c.json({ share: null });
    }

    return c.json({ share: mapOwnerShareInfo(row, deps.config.masterKey) });
  });

  // PUT /api/pages/:id/share
  router.put('/:id/share', async (c) => {
    setOwnerShareHeaders(c);
    const userId = c.get('user').id;
    const pageId = c.req.param('id');
    const body = await c.req.json().catch(() => null);
    const parsed = upsertPageShareSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(
        c,
        400,
        'VALIDATION_ERROR',
        validationErrorMessage(parsed.error, 'Invalid page share settings'),
        validationErrorDetails(parsed.error),
      );
    }

    const scoped = createScopedDb(deps.db, userId);
    if (!scoped.getActivePageForShare(pageId)) {
      return jsonError(c, 404, 'NOT_FOUND', 'Page not found', { reason: 'page' });
    }

    const existing = scoped.getPageShareRow(pageId);
    const {
      passwordMode,
      password,
      allowAttachments,
      expiresAt,
      expectedShareId,
      expectedUpdatedAt,
    } = parsed.data;

    if (
      (existing?.id ?? null) !== expectedShareId ||
      (existing?.updated_at ?? null) !== expectedUpdatedAt
    ) {
      return shareConflictResponse(c);
    }

    // 已过期的分享严禁通过普通 PUT 恢复访问（必须经 /regenerate 轮换新令牌，防止旧外链复活）
    if (existing && existing.expires_at !== null && existing.expires_at <= Date.now()) {
      return jsonError(
        c,
        400,
        'VALIDATION_ERROR',
        'Expired share link must be rotated before reactivation',
        { issues: [{ path: 'expiresAt', key: 'validation.shareExpiredMustRegenerate' }] },
      );
    }

    const resolvedExpiresAt =
      expiresAt !== undefined ? expiresAt : (existing?.expires_at ?? null);

    let nextPasswordHash: string | null = existing?.password_hash ?? null;
    if (passwordMode === 'set' && password) {
      nextPasswordHash = await deps.passwordHasher.hash(password);
    } else if (passwordMode === 'clear') {
      nextPasswordHash = null;
    }

    let tokenHash = existing?.token_hash ?? '';
    let tokenEnc = existing?.token_enc ?? '';
    if (!existing) {
      const rawToken = generateToken(24);
      tokenHash = hashToken(rawToken);
      tokenEnc = encryptSecret(rawToken, deps.config.masterKey);
    }

    const saveResult = scoped.upsertPageShareRow({
      pageId,
      tokenHash,
      tokenEnc,
      passwordHash: nextPasswordHash,
      allowAttachments,
      expiresAt: resolvedExpiresAt,
      expectedShareId: existing?.id ?? null,
      expectedUpdatedAt: existing?.updated_at ?? null,
    });

    if (saveResult.status === 'not_found') {
      return jsonError(c, 404, 'NOT_FOUND', 'Page not found', { reason: 'page' });
    }
    if (saveResult.status === 'conflict') {
      return shareConflictResponse(c);
    }

    // 遵守管理员隐私边界：不记录可枚举用户具体页面的稳定 pageId
    writeAuditLog(deps.db, {
      actorId: userId,
      action: existing ? 'share_updated' : 'share_created',
      targetInfo: null,
      ipAddress: c.get('clientIp'),
    });

    emitWorkspaceEvent(deps, c, 'share.changed', { pageId });
    return c.json({ share: mapOwnerShareInfo(saveResult.row, deps.config.masterKey) });
  });

  // POST /api/pages/:id/share/regenerate
  router.post('/:id/share/regenerate', async (c) => {
    setOwnerShareHeaders(c);
    const userId = c.get('user').id;
    const pageId = c.req.param('id');
    const body = await c.req.json().catch(() => null);
    const parsed = regeneratePageShareSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(
        c,
        400,
        'VALIDATION_ERROR',
        validationErrorMessage(parsed.error, 'Invalid share regenerate payload'),
        validationErrorDetails(parsed.error),
      );
    }

    const scoped = createScopedDb(deps.db, userId);
    if (!scoped.getActivePageForShare(pageId)) {
      return jsonError(c, 404, 'NOT_FOUND', 'Page not found', { reason: 'page' });
    }

    const existing = scoped.getPageShareRow(pageId);
    if (!existing) {
      return shareConflictResponse(c);
    }

    const {
      passwordMode,
      password,
      allowAttachments,
      expiresAt,
      expectedShareId,
      expectedUpdatedAt,
    } = parsed.data;

    if (existing.id !== expectedShareId || existing.updated_at !== expectedUpdatedAt) {
      return shareConflictResponse(c);
    }

    const effectiveExpiresAt = expiresAt !== undefined ? expiresAt : existing.expires_at;
    if (effectiveExpiresAt !== null && effectiveExpiresAt <= Date.now()) {
      return jsonError(c, 400, 'VALIDATION_ERROR', 'Link expiration must be in the future', {
        issues: [{ path: 'expiresAt', key: 'validation.shareExpiresInPast' }],
      });
    }

    let nextPasswordHash: string | null | undefined;
    if (passwordMode === 'set' && password) {
      nextPasswordHash = await deps.passwordHasher.hash(password);
    } else if (passwordMode === 'clear') {
      nextPasswordHash = null;
    }

    const rawToken = generateToken(24);
    const result = scoped.regeneratePageShareToken({
      pageId,
      tokenHash: hashToken(rawToken),
      tokenEnc: encryptSecret(rawToken, deps.config.masterKey),
      ...(nextPasswordHash !== undefined ? { passwordHash: nextPasswordHash } : {}),
      ...(allowAttachments !== undefined ? { allowAttachments } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      expectedShareId: existing.id,
      expectedUpdatedAt: existing.updated_at,
    });

    if (result.status === 'not_found') {
      return jsonError(c, 404, 'NOT_FOUND', 'Page share not found', { reason: 'share' });
    }
    if (result.status === 'conflict') {
      return shareConflictResponse(c);
    }

    writeAuditLog(deps.db, {
      actorId: userId,
      action: 'share_regenerated',
      targetInfo: null,
      ipAddress: c.get('clientIp'),
    });

    emitWorkspaceEvent(deps, c, 'share.changed', { pageId });
    return c.json({ share: mapOwnerShareInfo(result.row, deps.config.masterKey) });
  });

  // DELETE /api/pages/:id/share
  router.delete('/:id/share', async (c) => {
    setOwnerShareHeaders(c);
    const userId = c.get('user').id;
    const pageId = c.req.param('id');
    const body = await c.req.json().catch(() => null);
    const parsed = revokePageShareSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(
        c,
        400,
        'VALIDATION_ERROR',
        validationErrorMessage(parsed.error, 'Invalid share revoke payload'),
        validationErrorDetails(parsed.error),
      );
    }

    const scoped = createScopedDb(deps.db, userId);
    if (!scoped.getActivePageForShare(pageId)) {
      return jsonError(c, 404, 'NOT_FOUND', 'Page not found', { reason: 'page' });
    }

    const result = scoped.revokePageShare(pageId, {
      expectedShareId: parsed.data.expectedShareId,
      expectedUpdatedAt: parsed.data.expectedUpdatedAt,
    });
    if (result === 'not_found') {
      return jsonError(c, 404, 'NOT_FOUND', 'Page share not found', { reason: 'share' });
    }
    if (result === 'conflict') {
      return shareConflictResponse(c);
    }

    writeAuditLog(deps.db, {
      actorId: userId,
      action: 'share_revoked',
      targetInfo: null,
      ipAddress: c.get('clientIp'),
    });

    emitWorkspaceEvent(deps, c, 'share.changed', { pageId });
    return c.json({ ok: true });
  });
}

/**
 * 公开只读分享路由（挂载在 `/api/shares`，无需登录态）。
 * 分享凭证仅通过 POST 请求体传入（不出现在 URL 或服务器访问日志中），
 * 通过 HttpOnly HMAC Cookie 授权只读媒体代理 `/api/shares/media/:shareId/:attachmentId`。
 */
export function createPublicShareRoutes(deps: AppDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  // POST /api/shares/access
  router.post('/access', async (c) => {
    setPublicShareHeaders(c);
    const body = await c.req.json().catch(() => null);
    const parsed = openPublicShareSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(c, 404, 'SHARE_NOT_FOUND', 'Shared page not found or has expired', {
        reason: 'share',
      });
    }

    const meta = findActiveShareMetaByToken(deps, parsed.data.token);
    if (!meta) {
      return jsonError(c, 404, 'SHARE_NOT_FOUND', 'Shared page not found or has expired', {
        reason: 'share',
      });
    }

    setShareAccessCookie(c, {
      shareId: meta.share_id,
      tokenHash: meta.token_hash,
      updatedAt: meta.share_updated_at,
      shareExpiresAt: meta.expires_at,
      config: deps.config,
    });

    if (!isPublicShareUnlocked(c, deps, meta)) {
      const lockedPayload: PublicShareResponse = {
        status: 'locked',
        expiresAt: meta.expires_at,
      };
      return c.json(lockedPayload);
    }

    const pageRow = loadPageContentForShare(deps, meta.page_id, meta.user_id);
    if (!pageRow) {
      return jsonError(c, 404, 'SHARE_NOT_FOUND', 'Shared page not found or has expired', {
        reason: 'share',
      });
    }

    const decoded = defaultContentCodec.decode({
      contentJson: pageRow.content_json,
      contentText: pageRow.content_text,
      encryptionVer: pageRow.encryption_ver,
    });

    const attachmentRows = deps.db
      .prepare('SELECT * FROM attachments WHERE page_id = ? AND user_id = ? ORDER BY created_at DESC')
      .all(meta.page_id, meta.user_id) as unknown as AttachmentRow[];

    const allowedIds = new Set(attachmentRows.map((a) => a.id));
    const allowAttachments = meta.allow_attachments === 1;
    const trustedOrigin = resolveTrustedOrigin(c, deps);
    const sanitized = sanitizeSharedTipTapDoc(
      decoded.contentJson,
      meta.share_id,
      allowedIds,
      allowAttachments,
      trustedOrigin,
    );

    const payload: PublicShareResponse = {
      status: 'ok',
      page: {
        title: pageRow.page_title,
        contentJson: sanitized.contentJson,
        contentText: sanitized.contentText,
        updatedAt: pageRow.page_updated_at,
      },
      attachments: allowAttachments ? attachmentRows.map((a) => mapSharedAttachment(meta.share_id, a)) : [],
      allowAttachments,
      expiresAt: meta.expires_at,
    };

    return c.json(payload);
  });

  // POST /api/shares/unlock
  router.post('/unlock', async (c) => {
    setPublicShareHeaders(c);
    const body = await c.req.json().catch(() => null);
    const parsed = unlockPublicShareSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(
        c,
        400,
        'VALIDATION_ERROR',
        validationErrorMessage(parsed.error, 'Invalid share password'),
        validationErrorDetails(parsed.error),
      );
    }

    const meta = findActiveShareMetaByToken(deps, parsed.data.token);
    if (!meta) {
      return jsonError(c, 404, 'SHARE_NOT_FOUND', 'Shared page not found or has expired', {
        reason: 'share',
      });
    }

    if (!meta.password_hash) {
      setShareAccessCookie(c, {
        shareId: meta.share_id,
        tokenHash: meta.token_hash,
        updatedAt: meta.share_updated_at,
        shareExpiresAt: meta.expires_at,
        config: deps.config,
      });
      return c.json({ ok: true });
    }

    const ip = c.get('clientIp');
    const limit = deps.rateLimiter.tryAcquireAttempt('share_unlock', ip, meta.token_hash);
    if (!limit.allowed) {
      return jsonError(
        c,
        429,
        'RATE_LIMITED',
        'Too many incorrect password attempts; please try again later',
        { reason: 'share_unlock', retryAfterSeconds: limit.retryAfterSeconds },
      );
    }

    const valid = await deps.passwordHasher.verify(meta.password_hash, parsed.data.password);
    if (!valid) {
      return jsonError(c, 401, 'INVALID_SHARE_PASSWORD', 'Incorrect share password');
    }

    deps.rateLimiter.releaseSuccessAttempt('share_unlock', ip, meta.token_hash);
    setShareAccessCookie(c, {
      shareId: meta.share_id,
      tokenHash: meta.token_hash,
      updatedAt: meta.share_updated_at,
      shareExpiresAt: meta.expires_at,
      config: deps.config,
    });
    setShareUnlockCookie(c, {
      tokenHash: meta.token_hash,
      updatedAt: meta.share_updated_at,
      shareExpiresAt: meta.expires_at,
      config: deps.config,
    });

    return c.json({ ok: true });
  });

  // GET /api/shares/media/:shareId/:attachmentId and /:filename
  const serveSharedAttachment = async (c: Context<AppEnv>) => {
    setPublicShareHeaders(c);
    const shareId = c.req.param('shareId');
    const attachmentId = c.req.param('attachmentId');
    if (!shareId || !attachmentId) {
      return jsonError(c, 404, 'NOT_FOUND', 'Attachment not found', { reason: 'attachment' });
    }

    const meta = findActiveShareMetaById(deps, shareId);
    if (!meta) {
      return jsonError(c, 404, 'NOT_FOUND', 'Attachment not found', { reason: 'attachment' });
    }

    const hasAccess = hasValidShareAccessCookie(c, {
      shareId: meta.share_id,
      tokenHash: meta.token_hash,
      updatedAt: meta.share_updated_at,
      masterKey: deps.config.masterKey,
    });
    if (!hasAccess || !isPublicShareUnlocked(c, deps, meta)) {
      return jsonError(c, 404, 'NOT_FOUND', 'Attachment not found', { reason: 'attachment' });
    }

    const attRow = deps.db
      .prepare('SELECT * FROM attachments WHERE id = ? AND page_id = ? AND user_id = ?')
      .get(attachmentId, meta.page_id, meta.user_id) as unknown as AttachmentRow | undefined;

    if (!attRow) {
      return jsonError(c, 404, 'NOT_FOUND', 'Attachment not found', { reason: 'attachment' });
    }

    const forceDownload = c.req.query('download') === '1';
    const allowAttachments = meta.allow_attachments === 1;

    if (!allowAttachments) {
      if (forceDownload || !INLINE_SAFE_IMAGE_MIMES.has(attRow.mime_type)) {
        return jsonError(c, 404, 'NOT_FOUND', 'Attachment not found', { reason: 'attachment' });
      }
      const pageRow = loadPageContentForShare(deps, meta.page_id, meta.user_id);
      if (!pageRow) {
        return jsonError(c, 404, 'NOT_FOUND', 'Attachment not found', { reason: 'attachment' });
      }
      const decoded = defaultContentCodec.decode({
        contentJson: pageRow.content_json,
        contentText: pageRow.content_text,
        encryptionVer: pageRow.encryption_ver,
      });
      const trustedOrigin = resolveTrustedOrigin(c, deps);
      if (!docHasInlineImageAttachment(decoded.contentJson, meta.share_id, attRow.id, trustedOrigin)) {
        return jsonError(c, 404, 'NOT_FOUND', 'Attachment not found', { reason: 'attachment' });
      }
    }

    const fileBytes = await deps.storage.get(meta.user_id, attRow.storage_path);
    if (!fileBytes) {
      return jsonError(c, 404, 'FILE_MISSING', 'Attachment file is missing from storage');
    }

    return buildAttachmentBinaryResponse(attRow, fileBytes, forceDownload, 'private, no-store', {
      'X-Robots-Tag': 'noindex, nofollow',
    });
  };

  router.get('/media/:shareId/:attachmentId', serveSharedAttachment);
  router.get('/media/:shareId/:attachmentId/:filename', serveSharedAttachment);

  return router;
}
