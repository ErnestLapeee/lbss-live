const WINDOW_MS = 30 * 60_000;
type Visit = { id: number; at: number; count?: number; pending?: string };

function createCounter(kind: 'profile' | 'media') {
  const STORAGE_KEY = `lbss:recent-${kind}-views`;
  let fallback: Visit[] = [];
  let memoryOnly = false;
  const pendingViews = new Map<number, Promise<number | undefined>>();

  function recent(now: number): Visit[] {
    let visits = fallback;
    try {
      if (!memoryOnly) {
        const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
        if (Array.isArray(stored)) {
          // Preserve the cooldown for profiles opened before the shared counter shipped.
          visits = stored.map(v => kind === 'profile' && v?.playerId ? { ...v, id: v.playerId } : v);
        }
      }
    } catch { /* Storage may be disabled. */ }
    return visits.filter(v => Number.isSafeInteger(v?.id) &&
      Number.isSafeInteger(v.at) && v.at <= now && now - v.at < WINDOW_MS);
  }

  function save(visit: Visit) {
    const others = recent(Date.now()).filter(v => v.id !== visit.id);
    fallback = [...others.slice(-199), visit];
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback));
    } catch { memoryOnly = true; }
  }

  async function countVisit(id: number) {
    const now = Date.now();
    const visit = recent(now).find(v => v.id === id);
    if (visit?.count != null && Number.isSafeInteger(visit.count) && visit.count >= 0) return visit.count;

    // A retry after a lost response must use the same operation ID. Discard
    // it on success. No identifier is shared between different items.
    const pending = typeof visit?.pending === 'string' && /^[a-f0-9-]{36}$/i.test(visit.pending)
      ? visit.pending : crypto.randomUUID();
    const at = visit?.at ?? now;
    save({ id, at, pending });
    const response = await fetch(`/api/${kind}-views/${id}`, {
      method: 'POST',
      headers: { 'X-LBSS-View-Id': pending },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal: AbortSignal.timeout(6_000),
    });
    if (!response.ok) return;
    const result = await response.json();
    const total = kind === 'profile' ? result.profileViews : result.views;
    if (!Number.isSafeInteger(total) || total < 0) return;
    save({ id, at, count: total });
    return total as number;
  }

  // Serialize concurrent opens in different tabs where Web Locks are available.
  return function recordView(id: number): Promise<number | undefined> {
    const pending = pendingViews.get(id);
    if (pending) return pending;
    const request = navigator.locks
      ? navigator.locks.request(`lbss:${kind}:` + id, () => countVisit(id))
      : countVisit(id);
    const result = Promise.resolve(request).finally(() => pendingViews.delete(id));
    pendingViews.set(id, result);
    return result;
  };
}

export const recordProfileView = createCounter('profile');
export const recordMediaView = createCounter('media');
