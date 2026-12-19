import { SHOW_MEDIA, VISITOR_ANALYTICS } from '@lbss/shared';
import Fastify from 'fastify';
import { sql } from 'drizzle-orm';
import { db } from './db/index.js';
import cors from '@fastify/cors';
import cookie from '@fastify/cookie';
import compress from '@fastify/compress';
import { Server as SocketIOServer } from 'socket.io';
import { ensureOptionalSchemaColumns } from './db/ensure-schema.js';
import { publicRoutes } from './routes/public/index.js';
import { adminRoutes } from './routes/admin/index.js';

/** Comma- or whitespace-separated absolute origins (e.g. two Railway admin URLs). */
function parseOriginList(envVal: string | undefined, fallback: string): string[] {
  const raw = (envVal ?? '').trim() || fallback;
  const parts = raw
    .split(/[,|\s]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return [...new Set(parts.length > 0 ? parts : [fallback])];
}

// Global IO reference so routes can emit events
let io: SocketIOServer | null = null;
export function getIO(): SocketIOServer {
  if (!io) throw new Error('Socket.io not initialized');
  return io;
}

/** Reject malformed client payloads (Socket.io often sends strings). */
function parsePositiveIntId(raw: unknown): number | null {
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw))) return null;
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(n) || n <= 0 || n > 2147483647) return null;
  return n;
}

export async function buildApp({ visitorAnalytics = VISITOR_ANALYTICS, showMedia = SHOW_MEDIA }: { visitorAnalytics?: boolean; showMedia?: boolean } = {}) {
  await ensureOptionalSchemaColumns();

  // One trusted hop: Railway's proxy. Trusting the whole chain would let a visitor pick their own client address.
  const app = Fastify({
    bodyLimit: 5 * 1024 * 1024,
    trustProxy: 1,
    requestTimeout: 120_000,
    logger: {
      redact: ['req.headers.cookie', 'req.headers.authorization', 'password', 'passwordHash', 'sessionId'],
      serializers: {
        req: request => ({ method: request.method, route: request.routeOptions?.url }),
        err: err => ({
          type: err?.name || 'Error', code: err?.code,
          message: 'Request failed',
          stack: (err?.stack ?? '').split('\n').filter(line => /^\s+at /.test(line)).slice(0, 6).join('\n'),
        }),
      },
      hooks: {
        // Driver messages may include bound values. Avoid Pino's default error message.
        logMethod(args, method) {
          if (args[0] instanceof Error) {
            method.call(this, { err: args[0] }, 'Request failed');
            return;
          }
          method.apply(this, args);
        },
      },
    },
  });
  app.decorate('visitorAnalytics', visitorAnalytics);
  app.decorate('showMedia', showMedia);
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    if (reply.statusCode >= 400) reply.header('Cache-Control', 'no-store');
    return payload;
  });
  app.setErrorHandler((err, request, reply) => {
    const status = (err as { statusCode?: number } | null)?.statusCode;
    if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status < 500) {
      return reply.status(status).send({ message: status === 413 ? 'Request too large' : 'Invalid request' });
    }
    request.log.error(err);
    return reply.status(500).send({ message: 'Unexpected server error', requestId: request.id });
  });

  const corsOrigins = [
    ...parseOriginList(process.env.WEB_URL, 'http://localhost:3000'),
    ...parseOriginList(process.env.ADMIN_URL, 'http://localhost:3001'),
  ];

  await app.register(cors, {
    origin: corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-LBSS-CSRF'],
  });

  await app.register(cookie);

  await app.register(compress, {
    threshold: 2048,
    encodings: ['gzip', 'deflate'],
  });

  // Health check
  app.get('/api/health', async () => ({ status: 'ok', timestamp: new Date().toISOString() }));

  // Share an outstanding probe during outages. Keep liveness independent of the database.
  let probe: Promise<boolean> | undefined;
  app.get('/api/ready', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    probe ??= db.execute(sql`SELECT 1`).then(() => true, () => false).finally(() => { probe = undefined; });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const ready = await Promise.race([
        probe,
        new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), 2500); }),
      ]);
      if (!ready) return reply.status(503).send({ status: 'unavailable' });
      return { status: 'ready' };
    } finally {
      clearTimeout(timer);
    }
  });

  // Public API routes
  await app.register(publicRoutes, { prefix: '/api/public' });

  // Admin API routes
  await app.register(adminRoutes, { prefix: '/api/admin' });

  // After server is ready, attach Socket.io
  app.addHook('onReady', () => {
    const gameSocket = new SocketIOServer(app.server, {
      cors: {
        origin: corsOrigins,
        credentials: true,
      },
      path: '/ws',
      // Clients send only game IDs. No public socket event needs a large body.
      maxHttpBufferSize: 16 * 1024,
    });
    io = gameSocket;

    const publishViewers = (gameId: number) => {
      const room = `game:${gameId}`;
      const count = gameSocket.sockets.adapter.rooms.get(room)?.size ?? 0;
      if (count > 0) gameSocket.to(room).emit('game:viewers', { gameId, count });
    };

    gameSocket.on('connection', (socket) => {
      let subscribedGame: number | null = null;
      let lastSubscribe = -Infinity;
      socket.on('game:subscribe', (gameId: unknown) => {
        const id = parsePositiveIntId(gameId);
        const now = Date.now();
        if (id == null || id === subscribedGame || now - lastSubscribe < 1000) return;
        lastSubscribe = now;
        if (subscribedGame != null) {
          socket.leave(`game:${subscribedGame}`);
          publishViewers(subscribedGame);
        }
        socket.join(`game:${id}`);
        subscribedGame = id;
        publishViewers(id);
      });

      socket.on('game:unsubscribe', (gameId: unknown) => {
        const id = parsePositiveIntId(gameId);
        if (id == null || id !== subscribedGame) return;
        socket.leave(`game:${id}`);
        subscribedGame = null;
        publishViewers(id);
      });

      socket.on('disconnect', () => {
        if (subscribedGame != null) publishViewers(subscribedGame);
      });
    });

    app.log.info('Socket.io server attached');
  });

  // Disconnect upgraded sockets before waiting for HTTP requests to drain.
  app.addHook('preClose', async () => {
    io?.disconnectSockets(true);
    io?.engine.close();
  });
  app.addHook('onClose', async () => {
    if (io) {
      io.close();
      io = null;
    }
  });

  return app;
}
