import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { RecomputeFailure, recomputeStoredStats } from '../../services/recompute-stats.js';

const bodySchema = z.object({
  seasonId: z.number().int().positive().optional(),
  gameIds: z.array(z.number().int().positive()).min(1).max(5000).optional(),
  dryRun: z.boolean().optional(),
});

async function requireAdmin(request: FastifyRequest, reply: FastifyReply) {
  if (request.user?.role !== 'admin') {
    return reply.status(403).send({ message: 'Only an admin can recompute stored stats.' });
  }
}

export async function adminStatsRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireAdmin);

  app.post('/recompute', async (request, reply) => {
    const parsed = bodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ message: 'Send seasonId, gameIds, and dryRun as JSON.' });
    }
    try {
      const report = await recomputeStoredStats({
        seasonId: parsed.data.seasonId ?? null,
        gameIds: parsed.data.gameIds ?? null,
        dryRun: parsed.data.dryRun ?? true,
        userId: request.user?.id ?? null,
      });
      return report;
    } catch (err) {
      request.log.error(err);
      if (err instanceof RecomputeFailure) {
        return reply.status(500).send({ message: err.message, gameId: err.gameId });
      }
      return reply.status(500).send({ message: 'Recompute failed. No stat changes were committed. Preview the season again.' });
    }
  });
}
