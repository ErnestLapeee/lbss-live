import Fastify from 'fastify';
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

export async function buildApp() {
  await ensureOptionalSchemaColumns();

  // One trusted hop: Railway's proxy. Trusting the whole chain would let a visitor pick their own client address.
  const app = Fastify({ logger: true, bodyLimit: 5 * 1024 * 1024, trustProxy: 1 });

  const corsOrigins = [
    ...parseOriginList(process.env.WEB_URL, 'http://localhost:3000'),
    ...parseOriginList(process.env.ADMIN_URL, 'http://localhost:3001'),
  ];

  await app.register(cors, {
    origin: corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });

  await app.register(cookie);

  await app.register(compress, {
    threshold: 2048,
    encodings: ['gzip', 'deflate'],
  });

  // Health check
  app.get('/api/health', async () => ({ status: 'ok', timestamp: new Date().toISOString() }));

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

  // Cleanup on close
  app.addHook('onClose', async () => {
    if (io) {
      io.close();
      io = null;
    }
  });

  return app;
}
