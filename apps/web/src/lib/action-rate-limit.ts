import { createHmac, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';

// Keep counts in this process only. Rotate the key every minute and never retain
// addresses or send them to the API. Separate budgets keep views out of comment limits.
const limits = { visit: 120, comment: 4, like: 40, players: 120, articles: 120 } as const;
const buckets = new Map<string, number>();
let key = randomBytes(32);
let minute = Math.floor(Date.now() / 60_000);

export function allowAction(request: Request, action: keyof typeof limits) {
  const now = Math.floor(Date.now() / 60_000);
  if (minute !== now) {
    buckets.clear();
    key = randomBytes(32);
    minute = now;
  }
  const real = request.headers.get('x-real-ip')?.trim() ?? '';
  const forwarded = request.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() ?? '';
  const address = isIP(real) ? real : isIP(forwarded) ? forwarded : 'local';
  const client = createHmac('sha256', key).update(action).update(':').update(address).digest('base64url');
  const hits = buckets.get(client) ?? 0;
  if (hits >= limits[action] || (hits === 0 && buckets.size >= 10_000)) return false;
  buckets.set(client, hits + 1);
  return true;
}
