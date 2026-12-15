import type { FastifyRequest, FastifyReply } from 'fastify';
import { db } from '../db/index.js';
import { sessions, users } from '../db/schema/index.js';
import { eq, and, gt } from 'drizzle-orm';

/** Roles allowed into the admin API at all; `public` accounts are not staff. */
export const STAFF_ROLES = new Set(['admin', 'league_official', 'statistician']);

export async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
  if (request.method === 'OPTIONS') return;

  if (request.method === 'POST' && ['/api/admin/auth/login', '/api/admin/auth/logout'].includes(request.routeOptions.url ?? '')) return;

  const sessionId = request.cookies?.session;
  if (!sessionId) {
    return reply.status(401).send({ message: 'Authentication required' });
  }

  const [user] = await db.select({
    id: users.id, email: users.email, displayName: users.displayName, role: users.role,
    isActive: users.isActive, playerId: users.playerId, createdAt: users.createdAt,
  }).from(sessions).innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, sessionId), gt(sessions.expiresAt, new Date()), eq(users.isActive, true)))
    .limit(1);
  if (!user) return reply.status(401).send({ message: 'Invalid or expired session' });

  if (!STAFF_ROLES.has(user.role ?? '')) {
    return reply.status(403).send({ message: 'This account does not have admin access.' });
  }

  request.user = user;
  request.sessionId = sessionId;
}
