import { createHmac, randomBytes } from 'node:crypto';

// Instance-wide backstop for both direct and proxied requests. A full half-hour
// at the sustained rate stays below the 50,000-entry retry window per counter.
// The separate in-flight limit protects scoring when database calls slow down.
export function createViewBudget(now = () => performance.now()) {
  const burst = 120;
  const perSecond = 20;
  // Keys are only needed for clients arriving via the public edge. Website
  // requests on the private network already passed a per-source check.
  const hits = new Map<string, number>();
  let salt = randomBytes(32);
  let windowStart = now();
  let tokens = burst;
  let last = now();
  let active = 0;
  return function reserve(source?: string) {
    if (active >= 8) return null;
    const time = now();
    tokens = Math.min(burst, tokens + (time - last) * perSecond / 1000);
    last = time;
    if (tokens < 1) return null;
    if (source) {
      if (time - windowStart >= 60_000) {
        windowStart = time;
        hits.clear();
        salt = randomBytes(32);
      }
      const key = createHmac('sha256', salt).update(source).digest('base64url');
      const count = hits.get(key) ?? 0;
      if (count >= 120) return null;
      hits.set(key, count + 1);
    }
    tokens--;
    active++;
    let released = false;
    return () => {
      if (!released) active--;
      released = true;
    };
  };
}
