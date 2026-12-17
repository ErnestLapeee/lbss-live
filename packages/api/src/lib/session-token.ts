import { createHash, randomBytes } from 'node:crypto';

// Database keys for new sessions are never valid browser tokens. Keep the two
// formats disjoint so a stored digest cannot be used directly for sign-in.
export function sessionKey(token?: string): string | undefined {
  if (!token) return undefined;
  // Existing seven-day sessions used nanoid(40). They expire normally and
  // are neither renewed nor issued by this version.
  if (/^[A-Za-z0-9_-]{40}$/.test(token)) return token;
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
  return 'sha256:' + createHash('sha256').update(token).digest('hex');
}

export function newSession() {
  const token = randomBytes(32).toString('base64url');
  return { token, id: sessionKey(token)! };
}
