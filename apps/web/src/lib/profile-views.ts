const STORAGE_KEY = 'lbss:recent-profile-views';
const WINDOW_MS = 30 * 60_000;
type Visit = { playerId: number; at: number; count?: number; pending?: string };
let fallback: Visit[] = [];
let memoryOnly = false;
const pendingViews = new Map<number, Promise<number | undefined>>();

function recent(now: number): Visit[] {
  let visits = fallback;
  try {
    if (!memoryOnly) {
      const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
      if (Array.isArray(stored)) visits = stored;
    }
  } catch { /* Storage may be disabled. */ }
  return visits.filter(v => Number.isSafeInteger(v?.playerId) &&
    Number.isSafeInteger(v.at) && v.at <= now && now - v.at < WINDOW_MS);
}

function save(visit: Visit) {
  const others = recent(Date.now()).filter(v => v.playerId !== visit.playerId);
  fallback = [...others.slice(-199), visit];
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback));
  } catch { memoryOnly = true; }
}

async function countVisit(playerId: number) {
  const now = Date.now();
  const visit = recent(now).find(v => v.playerId === playerId);
  if (visit?.count != null && Number.isSafeInteger(visit.count) && visit.count >= 0) return visit.count;

  // A retry after a lost response must use the same operation ID. Discard
  // it on success. No identifier is shared between different profiles.
  const pending = typeof visit?.pending === 'string' && /^[a-f0-9-]{36}$/i.test(visit.pending)
    ? visit.pending : crypto.randomUUID();
  const at = visit?.at ?? now;
  save({ playerId, at, pending });
  const response = await fetch('/api/profile-views/' + playerId, {
    method: 'POST',
    headers: { 'X-LBSS-View-Id': pending },
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(6_000),
  });
  if (!response.ok) return;
  const { profileViews } = await response.json();
  if (!Number.isSafeInteger(profileViews) || profileViews < 0) return;
  save({ playerId, at, count: profileViews });
  return profileViews as number;
}

// Serialize concurrent opens in different tabs where Web Locks are available.
export function recordProfileView(playerId: number): Promise<number | undefined> {
  const pending = pendingViews.get(playerId);
  if (pending) return pending;
  const request = navigator.locks
    ? navigator.locks.request('lbss:profile:' + playerId, () => countVisit(playerId))
    : countVisit(playerId);
  const result = Promise.resolve(request).finally(() => pendingViews.delete(playerId));
  pendingViews.set(playerId, result);
  return result;
}
