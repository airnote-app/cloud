import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import type { PortalInfoResponse } from '../shared/types.js';
import { type AppDeps, type AppEnv, jsonError } from './context.js';
import { createCsrfMiddleware, createSecurityHeadersMiddleware } from './middleware/auth.js';
import { createAdminRoutes } from './routes/admin.js';
import { createAttachmentRoutes } from './routes/attachments.js';
import { createAuthRoutes } from './routes/auth.js';
import { createEventRoutes } from './routes/events.js';
import { createNotebookRoutes } from './routes/notebooks.js';
import { createPageRoutes } from './routes/pages.js';
import { createSearchRoutes } from './routes/search.js';
import { createSectionRoutes } from './routes/sections.js';
import { WorkspaceEventHub } from './realtime/event-hub.js';

export function createApp(rawDeps: AppDeps): Hono<AppEnv> {
  const deps: AppDeps = {
    ...rawDeps,
    eventHub: rawDeps.eventHub ?? new WorkspaceEventHub(),
  };
  const app = new Hono<AppEnv>();

  app.use('*', createSecurityHeadersMiddleware(deps));
  app.use('/api/*', createCsrfMiddleware(deps));

  app.get('/api/health', (c) => c.json({ ok: true, service: 'AirNote', timestamp: Date.now() }));

  app.get('/api/portal', (c) => {
    const externalUrl = deps.config.desktopDownloadUrl;
    if (externalUrl) {
      const payload: PortalInfoResponse = {
        desktopClient: {
          available: true,
          platform: 'macOS',
          fileName: 'AirNote.dmg',
          downloadUrl: externalUrl,
          sizeBytes: null,
        },
      };
      return c.json(payload);
    }

    const releasePath = path.resolve(process.cwd(), deps.config.desktopReleasePath);
    try {
      const stat = fs.statSync(releasePath);
      if (stat.isFile()) {
        const payload: PortalInfoResponse = {
          desktopClient: {
            available: true,
            platform: 'macOS',
            fileName: path.basename(releasePath) || 'AirNote.dmg',
            downloadUrl: '/api/portal/desktop-client',
            sizeBytes: stat.size,
          },
        };
        return c.json(payload);
      }
    } catch {
      // Desktop release file not present; fall through gracefully
    }

    const payload: PortalInfoResponse = {
      desktopClient: {
        available: false,
        platform: 'macOS',
        fileName: 'AirNote.dmg',
        downloadUrl: null,
        sizeBytes: null,
      },
    };
    return c.json(payload);
  });

  app.get('/api/portal/desktop-client', (c) => {
    const releasePath = path.resolve(process.cwd(), deps.config.desktopReleasePath);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(releasePath);
      if (!stat.isFile()) {
        return jsonError(c, 404, 'NOT_FOUND', '当前实例尚未提供桌面客户端安装包');
      }
    } catch {
      return jsonError(c, 404, 'NOT_FOUND', '当前实例尚未提供桌面客户端安装包');
    }

    const fileName = (path.basename(releasePath) || 'AirNote.dmg').replace(/["\r\n]/g, '');
    const stream = Readable.toWeb(fs.createReadStream(releasePath)) as ReadableStream;
    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Content-Length': String(stat.size),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
      },
    });
  });

  app.route('/api/auth', createAuthRoutes(deps));
  app.route('/api/admin', createAdminRoutes(deps));
  app.route('/api/events', createEventRoutes(deps));
  app.route('/api/notebooks', createNotebookRoutes(deps));
  app.route('/api/sections', createSectionRoutes(deps));
  app.route('/api/pages', createPageRoutes(deps));
  app.route('/api/search', createSearchRoutes(deps));
  app.route('/api/attachments', createAttachmentRoutes(deps));

  app.all('/api/*', (c) => jsonError(c, 404, 'NOT_FOUND', '请求的 API 接口不存在'));

  app.onError((err, c) => {
    console.error('[AirNote Error]', err);
    return jsonError(c, 500, 'INTERNAL_ERROR', '服务器内部错误，请稍后重试');
  });

  // Production static asset hosting (single-process mode)
  const clientDistDir = path.resolve(process.cwd(), 'dist/client');
  if (fs.existsSync(clientDistDir)) {
    app.use('/*', serveStatic({ root: './dist/client' }));
    app.get('*', (c) => {
      const indexHtml = fs.readFileSync(path.join(clientDistDir, 'index.html'), 'utf8');
      return c.html(indexHtml);
    });
  }

  return app;
}
