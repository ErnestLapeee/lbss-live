import type { FastifyInstance, FastifyRequest } from 'fastify';
import { hash } from 'argon2';
import { db } from '../../db/index.js';
import { sessions, users } from '../../db/schema/index.js';
import { and, eq, gt, ne, sql } from 'drizzle-orm';
import { validatePasswordStrength } from '../../lib/password-policy.js';
import { z } from 'zod';

const fields = z.object({
  email: z.string().trim().email().max(255),
  displayName: z.string().trim().min(1).max(100),
  role: z.enum(['public', 'admin', 'league_official', 'statistician']),
});
const create = fields.extend({ password: z.string().min(1).max(4096), role: fields.shape.role.default('public') });
const patch = fields.partial().strict().refine(value => Object.keys(value).length > 0);
const identifier = z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.number().int().max(2147483647));
const safeFields = { id: users.id, email: users.email, displayName: users.displayName, role: users.role };
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Changes = Partial<z.infer<typeof fields>> & { isActive?: false };

async function lockDirectory(tx: Tx, request: FastifyRequest) {
  // Serialize the last-admin check and case-insensitive email uniqueness.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(1276316498, 1)`);
  const [actor] = await tx.select({ id: users.id }).from(users)
    .innerJoin(sessions, eq(sessions.userId, users.id))
    .where(and(eq(sessions.id, request.sessionId!), gt(sessions.expiresAt, new Date()),
      eq(users.id, request.user!.id), eq(users.role, 'admin'), eq(users.isActive, true))).for('share');
  return Boolean(actor);
}

async function emailTaken(tx: Tx, email: string, except = 0) {
  const [match] = await tx.select({ id: users.id }).from(users)
    .where(sql`lower(${users.email}) = ${email.toLowerCase()} and ${users.id} <> ${except}`).limit(1);
  return Boolean(match);
}

const forbidden = { status: 403, body: { message: 'Administrator access required' } };
const taken = { status: 409, body: { message: 'That email is already registered.' } };

async function changeUser(request: FastifyRequest, id: number, changes: Changes) {
  return db.transaction(async (tx) => {
    if (!await lockDirectory(tx, request)) return forbidden;
    const [existing] = await tx.select({ ...safeFields, isActive: users.isActive })
      .from(users).where(eq(users.id, id)).for('update');
    if (!existing) return { status: 404, body: { message: 'User not found' } };
    if (changes.email && await emailTaken(tx, changes.email, id)) return taken;
    const roleChanged = changes.role !== undefined && existing.role !== changes.role;
    if (existing.role === 'admin' && existing.isActive && (roleChanged || changes.isActive === false)) {
      const [other] = await tx.select({ id: users.id }).from(users)
        .where(and(eq(users.role, 'admin'), eq(users.isActive, true), ne(users.id, id))).limit(1);
      if (!other) return { status: 409, body: { message: 'Keep at least one active administrator.' } };
    }
    const [user] = await tx.update(users).set(changes).where(eq(users.id, id)).returning(safeFields);
    if (roleChanged || changes.isActive === false || (changes.email && changes.email !== existing.email)) {
      await tx.delete(sessions).where(eq(sessions.userId, id));
    }
    return { status: 200, body: changes.isActive === false ? { message: 'User deactivated' } : user };
  });
}

export async function adminUsersRoutes(app: FastifyInstance) {
  app.addHook('onRequest', async (request, reply) => {
    if (request.user?.role !== 'admin') return reply.status(403).send(forbidden.body);
  });

  app.get('/', async () => db.select({ ...safeFields, isActive: users.isActive, createdAt: users.createdAt }).from(users));

  app.post('/', { bodyLimit: 16 * 1024 }, async (request, reply) => {
    const input = create.safeParse(request.body);
    if (!input.success) return reply.status(400).send({ message: 'Check the account details.' });
    const { password, ...details } = input.data;
    const strength = validatePasswordStrength(password);
    if (!strength.ok) return reply.status(400).send({ message: strength.message });
    const passwordHash = await hash(password);
    const result = await db.transaction(async (tx) => {
      if (!await lockDirectory(tx, request)) return forbidden;
      if (await emailTaken(tx, details.email)) return taken;
      const [user] = await tx.insert(users).values({ ...details, passwordHash }).returning(safeFields);
      return { status: 201, body: user };
    });
    return reply.status(result.status).send(result.body);
  });

  app.put<{ Params: { id: string } }>('/:id', async (request, reply) => {
    const id = identifier.safeParse(request.params.id);
    const changes = patch.safeParse(request.body);
    if (!id.success || !changes.success) return reply.status(400).send({ message: 'Invalid account details' });
    const result = await changeUser(request, id.data, changes.data);
    return reply.status(result.status).send(result.body);
  });

  app.delete<{ Params: { id: string } }>('/:id', async (request, reply) => {
    const id = identifier.safeParse(request.params.id);
    if (!id.success) return reply.status(400).send({ message: 'Invalid user id' });
    const result = await changeUser(request, id.data, { isActive: false });
    return reply.status(result.status).send(result.body);
  });
}
