import { Hono } from 'hono';
import {
  movePageSchema,
  updatePageSchema,
  validationErrorDetails,
  validationErrorMessage,
} from '../../shared/validators.js';
import { type AppDeps, type AppEnv, emitWorkspaceEvent, jsonError } from '../context.js';
import { createScopedDb } from '../db/scoped.js';
import { createRequireAuth } from '../middleware/auth.js';
import { attachPageAttachmentRoutes } from './attachments.js';
import { attachPageShareRoutes } from './shares.js';

export function createPageRoutes(deps: AppDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();
  const requireAuth = createRequireAuth(deps);

  router.use('*', requireAuth);
  attachPageAttachmentRoutes(router, deps);
  attachPageShareRoutes(router, deps);

  // GET /api/pages/pinned
  router.get('/pinned', (c) => {
    const scoped = createScopedDb(deps.db, c.get('user').id);
    return c.json({ pages: scoped.listPinnedPages() });
  });

  // GET /api/pages/trash
  router.get('/trash', (c) => {
    const scoped = createScopedDb(deps.db, c.get('user').id);
    return c.json({ pages: scoped.listTrashPages() });
  });

  // DELETE /api/pages/trash/empty
  router.delete('/trash/empty', async (c) => {
    const userId = c.get('user').id;
    const attachmentPaths = (
      deps.db
        .prepare(
          `SELECT a.storage_path FROM attachments a
           JOIN pages p ON p.id = a.page_id
           WHERE p.user_id = ? AND p.is_deleted = 1 AND a.user_id = ?`,
        )
        .all(userId, userId) as unknown as Array<{ storage_path: string }>
    ).map((r) => r.storage_path);

    const scoped = createScopedDb(deps.db, userId);
    const deletedCount = scoped.emptyTrash();
    await deps.storage.deleteMany(userId, attachmentPaths);
    emitWorkspaceEvent(deps, c, 'workspace.reload');
    return c.json({ ok: true, deletedCount });
  });

  // GET /api/pages/quick-search?q=...
  router.get('/quick-search', (c) => {
    const q = c.req.query('q') ?? '';
    const scoped = createScopedDb(deps.db, c.get('user').id);
    return c.json({ pages: scoped.searchPagesQuick(q, 30) });
  });

  // GET /api/pages/:id
  router.get('/:id', (c) => {
    const scoped = createScopedDb(deps.db, c.get('user').id);
    const page = scoped.getPage(c.req.param('id'));
    if (!page) {
      return jsonError(c, 404, 'NOT_FOUND', 'Page not found', { reason: 'page' });
    }
    return c.json({ page });
  });

  // PATCH /api/pages/:id
  router.patch('/:id', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = updatePageSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(
        c,
        400,
        'VALIDATION_ERROR',
        validationErrorMessage(parsed.error, 'Invalid page update payload'),
        validationErrorDetails(parsed.error),
      );
    }

    const scoped = createScopedDb(deps.db, c.get('user').id);
    const result = scoped.updatePageWithCheck(c.req.param('id'), parsed.data);
    if (result.status === 'not_found') {
      return jsonError(c, 404, 'NOT_FOUND', 'Page, target section, or parent page not found', {
        reason: 'page_or_target',
      });
    }
    if (result.status === 'invalid') {
      return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid page move target', {
        reason: result.reason,
      });
    }
    if (result.status === 'conflict') {
      return jsonError(
        c,
        409,
        'PAGE_CONFLICT',
        'Page has been updated on another device',
        { serverPage: result.serverPage },
      );
    }

    const updated = result.page;
    const previousSection =
      result.previousSectionId !== updated.sectionId
        ? { previousSectionId: result.previousSectionId }
        : {};
    if (result.moved) {
      emitWorkspaceEvent(deps, c, 'pages.moved', {
        pageId: updated.id,
        sectionId: updated.sectionId,
        ...previousSection,
        notebookId: updated.notebookId,
      });
    }
    if (result.contentUpdated) {
      emitWorkspaceEvent(deps, c, 'page.updated', {
        pageId: updated.id,
        sectionId: updated.sectionId,
        ...previousSection,
        notebookId: updated.notebookId,
        updatedAt: updated.updatedAt,
      });
    }
    return c.json({ page: updated });
  });

  // POST /api/pages/:id/move — change parent page, section and/or position in one step
  router.post('/:id/move', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = movePageSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(
        c,
        400,
        'VALIDATION_ERROR',
        'Invalid page move payload',
        validationErrorDetails(parsed.error),
      );
    }

    const scoped = createScopedDb(deps.db, c.get('user').id);
    const result = scoped.movePage(c.req.param('id'), parsed.data);
    if (result.status === 'not_found') {
      return jsonError(c, 404, 'NOT_FOUND', 'Page, target section, or parent page not found', {
        reason: 'page_or_target',
      });
    }
    if (result.status === 'invalid') {
      return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid page move target', {
        reason: result.reason,
      });
    }

    const { page, previousSectionId } = result;
    emitWorkspaceEvent(deps, c, 'pages.moved', {
      pageId: page.id,
      sectionId: page.sectionId,
      ...(previousSectionId !== page.sectionId ? { previousSectionId } : {}),
      notebookId: page.notebookId,
    });
    return c.json({
      page,
      pages: result.pages,
      previousSectionId,
      movedPageIds: result.movedPageIds,
    });
  });

  // DELETE /api/pages/:id (?permanent=true for hard delete from trash)
  router.delete('/:id', async (c) => {
    const userId = c.get('user').id;
    const pageId = c.req.param('id');
    const permanent = c.req.query('permanent') === 'true';

    const scoped = createScopedDb(deps.db, userId);
    const existingPage = scoped.getPage(pageId);

    const attachmentPaths = permanent
      ? (
          deps.db
            .prepare('SELECT storage_path FROM attachments WHERE page_id = ? AND user_id = ?')
            .all(pageId, userId) as unknown as Array<{ storage_path: string }>
        ).map((r) => r.storage_path)
      : [];

    const deleted = scoped.deletePage(pageId, permanent);
    if (!deleted) {
      return jsonError(c, 404, 'NOT_FOUND', 'Page not found', { reason: 'page' });
    }
    if (permanent && attachmentPaths.length > 0) {
      await deps.storage.deleteMany(userId, attachmentPaths);
    }
    emitWorkspaceEvent(deps, c, 'page.deleted', {
      pageId,
      ...(existingPage ? { sectionId: existingPage.sectionId, notebookId: existingPage.notebookId } : {}),
      permanent,
    });
    return c.json({ ok: true, permanent });
  });

  return router;
}
