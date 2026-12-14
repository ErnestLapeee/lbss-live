/** Share expensive scorebug snapshots across viewers without changing HTTP freshness. */
export function createScoreboardSnapshotCache<T>(ttlMs = 1000, capacity = 128, now = Date.now) {
  const entries = new Map<number, { result: Promise<T | null>; expiresAt: number }>();
  return function get(gameId: number, load: () => Promise<T | null>): Promise<T | null> {
    const current = entries.get(gameId);
    if (current && current.expiresAt > now()) return current.result;
    entries.delete(gameId);
    if (entries.size >= capacity) entries.delete(entries.keys().next().value!);

    const entry = {
      result: Promise.resolve().then(load),
      expiresAt: Infinity,
    };
    entries.set(gameId, entry);
    entry.result.then((snapshot) => {
      if (entries.get(gameId) !== entry) return;
      // A zero TTL shares only the in-flight request. Release large event lists immediately.
      if (snapshot === null || ttlMs <= 0) entries.delete(gameId);
      else entry.expiresAt = now() + ttlMs;
    }, () => {
      if (entries.get(gameId) === entry) entries.delete(gameId);
    });
    return entry.result;
  };
}
