import { createViewBudget } from './view-budget.js';
import { isViewId } from '@lbss/shared';
import type { FastifyInstance } from 'fastify';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { articles, players } from '../db/schema/index.js';

const WINDOW_MS = 30 * 60_000;
// Both counters use the same connection pool. Leave capacity for scoring.
const reserve = createViewBudget();

/**
 * The browser suppresses repeat visits. Also coalesce simultaneous requests
 * and retries on this API instance. Only the aggregate is written to disk.
 */
export function registerViewCounter(app: FastifyInstance, kind: 'player' | 'article', maxEntries = 50_000) {
  type Total = { profileViews: number } | { views: number } | undefined;
  const recent = new Map<string, { expires: number; pending?: Promise<Total> }>();

  async function recordView(id: number, visit: string, now = Date.now()) {
    // All reservations have the same lifetime and stay in insertion order.
    for (const [key, entry] of recent) {
      if (entry.expires > now) break;
      recent.delete(key);
    }
    const key = id + '/' + visit;
    const previous = recent.get(key);
    if (previous?.pending) return previous.pending;
    if (!previous && recent.size >= maxEntries) return 'busy' as const;

    async function readOrIncrement(): Promise<Total> {
      // A retry must recheck visibility, but overlapping requests can share that read.
      if (previous) {
        const [current] = kind === 'player'
          ? await db.select({ profileViews: players.profileViews }).from(players)
            .where(and(eq(players.id, id), eq(players.isActive, true)))
          : await db.select({ views: articles.views }).from(articles)
            .where(and(eq(articles.id, id), eq(articles.isPublished, true)));
        return current;
      }
      const [updated] = kind === 'player'
        ? await db.update(players).set({ profileViews: sql`${players.profileViews} + 1` })
          .where(and(eq(players.id, id), eq(players.isActive, true))).returning({ profileViews: players.profileViews })
        : await db.update(articles).set({ views: sql`${articles.views} + 1` })
          .where(and(eq(articles.id, id), eq(articles.isPublished, true))).returning({ views: articles.views });
      return updated;
    }

    const expires = previous?.expires ?? now + WINDOW_MS;
    const pending = readOrIncrement();
    recent.set(key, { expires, pending });
    let counted = !!previous;
    try {
      const current = await pending;
      if (current) counted = true;
      return current;
    } finally {
      if (recent.get(key)?.pending === pending) {
        if (counted) recent.set(key, { expires });
        else recent.delete(key);
      }
    }
  }

  app.post<{ Params: { id: string } }>('/:id/views', { bodyLimit: 256 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const id = Number(request.params.id);
    const visit = request.headers['x-lbss-view-id'];
    if (!Number.isInteger(id) || id < 1 || id > 2147483647 || String(id) !== request.params.id ||
        !isViewId(visit)) {
      return reply.status(400).send({ message: 'Invalid view' });
    }
    const limited = () => reply.status(429).header('Retry-After', '2').send({ message: 'Please try again later' });
    const release = reserve(request.headers['x-forwarded-for'] ? request.ip : undefined);
    if (!release) return limited();
    const result = await recordView(id, visit.toLowerCase()).finally(release);
    if (result === 'busy') return limited();
    if (!result) return reply.status(404).send({ message: kind === 'player' ? 'Player not found' : 'Post not found' });
    return reply.send(result);
  });
}
