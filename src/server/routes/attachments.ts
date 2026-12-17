import { type Context, Hono } from 'hono';
import type { AttachmentItem } from '../../shared/types.js';
import { type AppDeps, type AppEnv, emitWorkspaceEvent, jsonError } from '../context.js';
import { buildStoragePath } from '../adapters/storage/types.js';
import { createScopedDb } from '../db/scoped.js';
import { createRequireAuth } from '../middleware/auth.js';
import { generateId } from '../security/crypto.js';
import { basenameLite, extnameLite } from '../util/path-lite.js';

const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024; // 20 MB per file

export const INLINE_SAFE_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
]);

export interface AttachmentRow {
  id: string;
  user_id: string;
  page_id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  storage_path: string;
  created_at: number;
}

function sanitizeFilename(raw: string): string {
  const base = basenameLite(raw || 'attachment').replace(/[\r\n"\\]/g, '_').trim();
  return base.slice(0, 180) || 'attachment';
}

function safeExtension(filename: string, mimeType: string): string {
  const ext = extnameLite(filename).toLowerCase();
  if (/^\.[a-z0-9]{1,10}$/.test(ext)) return ext;
  const mimeMap: Record<string, string> = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/gif': '.gif',
    'image/webp': '.webp',
    'image/avif': '.avif',
    'application/pdf': '.pdf',
    'text/plain': '.txt',
  };
  return mimeMap[mimeType] ?? '';
}

function mapAttachmentRow(row: AttachmentRow): AttachmentItem {
  return {
    id: row.id,
    pageId: row.page_id,
    filename: row.filename,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    url: `/api/attachments/${row.id}`,
    createdAt: row.created_at,
  };
}

function buildContentDisposition(inline: boolean, filename: string): string {
  const type = inline ? 'inline' : 'attachment';
  const asciiFallback =
    filename
      .replace(/[^\x20-\x7e]/g, '_')
      .replace(/["\\;]/g, '_')
      .trim() || 'attachment';
  const encodedName = encodeURIComponent(filename).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${type}; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`;
}

export function buildAttachmentBinaryResponse(
  row: AttachmentRow,
  fileBytes: Uint8Array<ArrayBuffer>,
  forceDownload: boolean,
  cacheControl = 'private, max-age=3600',
  extraHeaders?: Record<string, string>,
): Response {
  const canInline = !forceDownload && INLINE_SAFE_IMAGE_MIMES.has(row.mime_type);
  const disposition = buildContentDisposition(canInline, row.filename);

  return new Response(fileBytes, {
    status: 200,
    headers: {
      'Content-Type': canInline ? row.mime_type : 'application/octet-stream',
      'Content-Length': String(fileBytes.byteLength),
      'Content-Disposition': disposition,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': cacheControl,
      ...(extraHeaders ?? {}),
    },
  });
}

/**
 * 隔离附件路由：
 * - 二进制经 deps.storage（BlobStorage）按 <user_id>/<uuid><ext> 隔离存储（Node 本地磁盘 / DO SQLite 分块 / R2）
 * - 严禁公开静态暴露，下载/预览均强校验 attachment.user_id === session.userId
 * - 非安全光栅图片（如 SVG/HTML/PDF/文档）一律强制 Content-Disposition: attachment 防止 XSS
 */
export function createAttachmentRoutes(deps: AppDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();
  const requireAuth = createRequireAuth(deps);

  router.use('*', requireAuth);

  const serveAttachment = async (c: Context<AppEnv>) => {
    const userId = c.get('user').id;
    const attachmentId = c.req.param('id');
    if (!attachmentId) {
      return jsonError(c, 404, 'NOT_FOUND', 'Attachment not found', { reason: 'attachment' });
    }
    const row = deps.db
      .prepare('SELECT * FROM attachments WHERE id = ? AND user_id = ?')
      .get(attachmentId, userId) as unknown as AttachmentRow | undefined;

    if (!row) {
      return jsonError(c, 404, 'NOT_FOUND', 'Attachment not found', { reason: 'attachment' });
    }

    const fileBytes = await deps.storage.get(userId, row.storage_path);
    if (!fileBytes) {
      return jsonError(c, 404, 'FILE_MISSING', 'Attachment file is missing from storage');
    }

    const forceDownload = c.req.query('download') === '1';
    return buildAttachmentBinaryResponse(row, fileBytes, forceDownload);
  };

  // GET /api/attachments/:id and GET /api/attachments/:id/:filename
  router.get('/:id', serveAttachment);
  router.get('/:id/:filename', serveAttachment);

  // DELETE /api/attachments/:id
  router.delete('/:id', async (c) => {
    const userId = c.get('user').id;
    const attachmentId = c.req.param('id');
    const row = deps.db
      .prepare('SELECT * FROM attachments WHERE id = ? AND user_id = ?')
      .get(attachmentId, userId) as unknown as AttachmentRow | undefined;

    if (!row) {
      return jsonError(c, 404, 'NOT_FOUND', 'Attachment not found', { reason: 'attachment' });
    }

    deps.db
      .prepare('DELETE FROM attachments WHERE id = ? AND user_id = ?')
      .run(attachmentId, userId);

    await deps.storage.delete(userId, row.storage_path);

    emitWorkspaceEvent(deps, c, 'attachment.changed', { pageId: row.page_id });
    return c.json({ ok: true });
  });

  return router;
}

export function attachPageAttachmentRoutes(router: Hono<AppEnv>, deps: AppDeps): void {
  // GET /api/pages/:pageId/attachments
  router.get('/:pageId/attachments', (c) => {
    const userId = c.get('user').id;
    const pageId = c.req.param('pageId');
    const scoped = createScopedDb(deps.db, userId);
    if (!scoped.getPage(pageId)) {
      return jsonError(c, 404, 'NOT_FOUND', 'Page not found', { reason: 'page' });
    }

    const rows = deps.db
      .prepare(
        'SELECT * FROM attachments WHERE page_id = ? AND user_id = ? ORDER BY created_at DESC',
      )
      .all(pageId, userId) as unknown as AttachmentRow[];

    return c.json({ attachments: rows.map(mapAttachmentRow) });
  });

  // POST /api/pages/:pageId/attachments
  router.post('/:pageId/attachments', async (c) => {
    const userId = c.get('user').id;
    const pageId = c.req.param('pageId');
    const scoped = createScopedDb(deps.db, userId);
    if (!scoped.getPage(pageId)) {
      return jsonError(c, 404, 'NOT_FOUND', 'Target page not found', { reason: 'page' });
    }

    const formData = await c.req.formData().catch(() => null);
    if (!formData) {
      return jsonError(c, 400, 'INVALID_MULTIPART', 'Expected multipart/form-data upload');
    }

    const fileEntry = formData.get('file');
    if (!(fileEntry instanceof File)) {
      return jsonError(c, 400, 'FILE_REQUIRED', 'Missing uploaded file field');
    }

    if (fileEntry.size === 0) {
      return jsonError(c, 400, 'FILE_EMPTY', 'Cannot upload an empty file');
    }

    if (fileEntry.size > MAX_ATTACHMENT_BYTES) {
      return jsonError(c, 413, 'FILE_TOO_LARGE', 'Attachment size exceeds 20 MB limit');
    }

    const id = generateId();
    const filename = sanitizeFilename(fileEntry.name);
    const mimeType = (fileEntry.type || 'application/octet-stream').toLowerCase();
    const ext = safeExtension(filename, mimeType);
    const relativeStoragePath = buildStoragePath(userId, `${id}${ext}`);

    const bytes = new Uint8Array(await fileEntry.arrayBuffer());
    await deps.storage.put(userId, relativeStoragePath, bytes);

    const now = Date.now();
    deps.db
      .prepare(
        `INSERT INTO attachments (id, user_id, page_id, filename, mime_type, size_bytes, storage_path, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, userId, pageId, filename, mimeType, bytes.byteLength, relativeStoragePath, now);

    const attachment: AttachmentItem = {
      id,
      pageId,
      filename,
      mimeType,
      sizeBytes: bytes.byteLength,
      url: `/api/attachments/${id}`,
      createdAt: now,
    };

    emitWorkspaceEvent(deps, c, 'attachment.changed', { pageId });
    return c.json({ attachment }, 201);
  });
}
