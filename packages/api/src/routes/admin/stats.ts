import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdministrator } from '../../middleware/auth.js';
import { FinalizeGameError } from '../../services/finalize-game.js';
import { rebuildSeason } from '../../services/season-rebuild.js';

const body = z.object({
  season: z.number().int().positive().max(2147483647),
  dryRun: z.boolean().default(true),
  previewHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
}).strict();

export async function adminStatsRoutes(app: FastifyInstance) {
  app.addHook('onRequest', requireAdministrator);

  app.post('/recompute', { bodyLimit: 1024 }, async (request, reply) => {
    const input = body.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ message: 'Choose one season and a valid rebuild mode.' });
    try {
      return await rebuildSeason(input.data, request.user!.id);
    } catch (error) {
      if (error instanceof FinalizeGameError) return reply.code(error.statusCode).send({ message: error.message });
      throw error;
    }
  });
}
