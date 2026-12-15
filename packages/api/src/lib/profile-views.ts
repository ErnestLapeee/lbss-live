import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { players } from '../db/schema/index.js';

const WINDOW_MS = 30 * 60_000;

/**
 * The browser suppresses repeat visits. Also coalesce simultaneous requests
 * and retries on this API instance. Only the aggregate is written to disk.
 */
export function createProfileViewRecorder(maxEntries = 50_000) {
  const recent = new Map<string, { expires: number; pending?: Promise<unknown> }>();

  return async (playerId: number, visit: string, now = Date.now()) => {
    // All reservations have the same lifetime and stay in insertion order.
    for (const [key, entry] of recent) {
      if (entry.expires > now) break;
      recent.delete(key);
    }
    const key = playerId + '/' + visit;
    const active = and(eq(players.id, playerId), eq(players.isActive, true));
    const fields = { profileViews: players.profileViews };
    const previous = recent.get(key);
    if (previous) {
      await previous.pending;
      // The player may have been hidden since the original visit.
      const [current] = await db.select(fields).from(players).where(active);
      return current;
    }
    if (recent.size >= maxEntries) return 'busy' as const;

    const pending = db.update(players)
      .set({ profileViews: sql`${players.profileViews} + 1` })
      .where(active).returning(fields).execute();
    const expires = now + WINDOW_MS;
    recent.set(key, { expires, pending });
    try {
      const [updated] = await pending;
      if (updated) recent.set(key, { expires });
      else recent.delete(key);
      return updated;
    } catch (error) {
      recent.delete(key);
      throw error;
    }
  };
}
