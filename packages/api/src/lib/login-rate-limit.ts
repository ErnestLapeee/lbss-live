// Reserve before lookup and verification. Allow multiple staff on one club network.
const WINDOW = 15 * 60_000;
type Bucket = { attempts: number; expires: number };
type Reservation = { ok: false; retryAfterSec: number } | { ok: true; finish: (failed: boolean) => void };

export function createLoginLimiter(maxKeys = 10_000, maxConcurrent = 3) {
  const buckets = new Map<string, Bucket>();
  let running = 0;
  return (email: string, ip: string, now = Date.now()): Reservation => {
    if (running >= maxConcurrent) return { ok: false, retryAfterSec: 2 };
    // Fixed windows are ordered by insertion. Each expired entry is visited once.
    for (const [key, b] of buckets) {
      if (b.expires > now) break;
      buckets.delete(key);
    }
    const keys: [string, number][] = [[ip, 80], [ip + '|' + email.trim().toLowerCase(), 8]];
    for (const [key, limit] of keys) {
      const bucket = buckets.get(key);
      if (bucket && bucket.attempts >= limit) {
        return { ok: false, retryAfterSec: Math.max(1, Math.ceil((bucket.expires - now) / 1000)) };
      }
    }
    if (buckets.size + keys.filter(([k]) => !buckets.has(k)).length > maxKeys) {
      return { ok: false, retryAfterSec: 30 };
    }
    const reserved = keys.map(([key]) => {
      const bucket = buckets.get(key) ?? { attempts: 0, expires: now + WINDOW };
      bucket.attempts++;
      buckets.set(key, bucket);
      return { key, bucket };
    });
    running++;
    let done = false;
    return {
      ok: true,
      finish(failed) {
        if (done) return;
        done = true;
        running--;
        if (!failed) {
          for (const { key, bucket } of reserved) {
            if (--bucket.attempts === 0 && buckets.get(key) === bucket) buckets.delete(key);
          }
        }
      },
    };
  };
}

export const reserveLogin = createLoginLimiter();
