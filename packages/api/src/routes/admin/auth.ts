import type { FastifyInstance } from 'fastify';
import { hash, verify, argon2id } from 'argon2';
import { newSession, sessionKey } from '../../lib/session-token.js';
import { db } from '../../db/index.js';
import { users, sessions } from '../../db/schema/index.js';
import { eq, and, lt, sql } from 'drizzle-orm';
import { STAFF_ROLES } from '../../middleware/auth.js';
import { reserveLogin } from '../../lib/login-rate-limit.js';

const SESSION_DAYS = 7;
let timingHash: Promise<string> | null = null;

function timingHashPromise(): Promise<string> {
  timingHash ??= hash('lbss-login-timing', { type: argon2id });
  return timingHash;
}

export async function authRoutes(app: FastifyInstance) {
  // POST /login - accepts {email, password}
  app.post<{
    Body: { email?: string; password?: string };
  }>('/login', { bodyLimit: 16 * 1024 }, async (request, reply) => {
    let release: ((failed: boolean) => void) | undefined;
    let failed = false;
    try {
      const { email, password } = request.body ?? {};
      if (typeof email !== 'string' || !email.trim() || email.length > 255 || typeof password !== 'string' || !password) {
        return reply.status(400).send({ message: 'Email and password required' });
      }

      const normalizedEmail = email.trim().toLowerCase();
      const ip = request.ip || 'unknown';
      const rl = reserveLogin(normalizedEmail, ip);
      if (!rl.ok) {
        return reply
          .status(429)
          .header('Retry-After', String(rl.retryAfterSec))
          .send({
            message: `Too many login attempts. Try again in ${rl.retryAfterSec} seconds.`,
          });
      }

      release = rl.finish;
      const [user] = await db
        .select()
        .from(users)
        .where(sql`lower(${users.email}) = ${normalizedEmail}`)
        .limit(1);

      const valid = await verify(user?.isActive ? user.passwordHash : await timingHashPromise(), password);
      if (!valid || !user?.isActive) {
        failed = true;
        return reply.status(401).send({ message: 'Invalid credentials' });
      }
      if (!STAFF_ROLES.has(user.role ?? '')) {
        failed = true;
        return reply.status(403).send({ message: 'This account does not have admin access.' });
      }

      const { token, id: sessionId } = newSession();
      const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);

      // Recheck identity after verification. Account changes also lock this row.
      const created = await db.transaction(async (tx) => {
        const [current] = await tx.select({ id: users.id }).from(users)
          .where(and(eq(users.id, user.id), eq(users.isActive, true), eq(users.email, user.email),
            eq(users.passwordHash, user.passwordHash), eq(users.role, user.role!))).for('share');
        if (!current) return false;
        const old = sessionKey(request.cookies?.session);
        if (old) await tx.delete(sessions).where(eq(sessions.id, old));
        await tx.insert(sessions).values({ id: sessionId, userId: user.id, expiresAt });
        await tx.delete(sessions).where(lt(sessions.expiresAt, new Date()));
        return true;
      });
      if (!created) return reply.status(401).send({ message: 'Account changed. Sign in again.' });

      reply.setCookie('session', token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: true,
        path: '/',
        expires: expiresAt,
      });

      return reply.send({
        user: {
          id: user.id,
          email: user.email,
          displayName: user.displayName,
          role: user.role,
        },
      });
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Login failed' });
    } finally {
      release?.(failed);
    }
  });

  // POST /logout - delete session, clear cookie
  app.post('/logout', async (request, reply) => {
    try {
      const sessionId = sessionKey(request.cookies?.session);
      if (sessionId) {
        await db.delete(sessions).where(eq(sessions.id, sessionId));
      }
      reply.clearCookie('session', { path: '/', sameSite: 'lax', secure: true });
      return reply.send({ message: 'Logged out' });
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Logout failed' });
    }
  });

  app.get('/me', async (request, reply) => {
    const u = request.user;
    if (!u) return reply.status(401).send({ message: 'Authentication required' });
    return reply.send({ id: u.id, email: u.email, displayName: u.displayName, role: u.role });
  });
}
