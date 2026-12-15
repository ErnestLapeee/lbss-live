/**
 * Share overlapping reads only. A request after a write always starts a new
 * read once the previous read has settled. Overload is explicit to callers.
 */
export function inFlightReads<T>(limit: number) {
  const active = new Map<string, Promise<T>>();
  return (key: string, read: () => Promise<T>): Promise<T> | null => {
    const running = active.get(key);
    if (running) return running;
    if (active.size >= limit) return null;
    const job = Promise.resolve().then(read).finally(() => active.delete(key));
    active.set(key, job);
    return job;
  };
}
