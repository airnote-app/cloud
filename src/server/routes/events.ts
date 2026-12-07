import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { WorkspaceEvent } from '../../shared/types.js';
import { type AppDeps, type AppEnv } from '../context.js';
import { createRequireAuth } from '../middleware/auth.js';

const HEARTBEAT_INTERVAL_MS = 25_000;

export function createEventRoutes(deps: AppDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();
  const requireAuth = createRequireAuth(deps);

  router.use('*', requireAuth);

  // GET /api/events?clientId=<tabId>
  router.get('/', (c) => {
    const userId = c.get('user').id;
    const sessionId = c.get('sessionId');
    const rawClientId = c.req.query('clientId')?.trim() || null;
    const clientId = rawClientId ? rawClientId.slice(0, 64) : null;

    // Disable reverse-proxy response buffering (Nginx / Synology DSM Reverse Proxy)
    c.header('Cache-Control', 'no-cache, no-transform');
    c.header('X-Accel-Buffering', 'no');

    return streamSSE(c, async (stream) => {
      let closed = false;
      let resolveDone: (() => void) | null = null;
      const donePromise = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });

      let writeChain = Promise.resolve();
      const enqueue = (task: () => Promise<void>) => {
        writeChain = writeChain
          .then(async () => {
            if (closed || stream.aborted || stream.closed) return;
            await task();
          })
          .catch(() => {
            finish();
          });
      };

      let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
      let unsubscribe: (() => void) | null = null;

      const finish = () => {
        if (closed) return;
        closed = true;
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        if (unsubscribe) {
          const fn = unsubscribe;
          unsubscribe = null;
          fn();
        }
        resolveDone?.();
      };

      stream.onAbort(() => {
        finish();
      });

      const sendEvent = (event: WorkspaceEvent) => {
        enqueue(async () => {
          await stream.writeSSE({
            event: 'workspace',
            data: JSON.stringify(event),
          });
        });
      };

      if (deps.eventHub) {
        unsubscribe = deps.eventHub.subscribe({
          userId,
          sessionId,
          clientId,
          send: sendEvent,
          close: finish,
        });
      }

      // Immediately announce stream ready so clients & proxies flush headers
      enqueue(async () => {
        await stream.writeSSE({
          event: 'connected',
          data: JSON.stringify({ clientId, timestamp: Date.now() }),
          retry: 3000,
        });
      });

      // Keep-alive heartbeat to prevent NAT / reverse proxy idle disconnects
      heartbeatTimer = setInterval(() => {
        if (closed || stream.aborted || stream.closed) {
          finish();
          return;
        }
        enqueue(async () => {
          await stream.writeSSE({
            event: 'ping',
            data: String(Date.now()),
          });
        });
      }, HEARTBEAT_INTERVAL_MS);
      heartbeatTimer.unref?.();

      await donePromise;
      await writeChain.catch(() => undefined);
    });
  });

  return router;
}
