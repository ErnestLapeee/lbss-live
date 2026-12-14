import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../../middleware/auth.js';
import { scorerMayMutate } from '../../lib/statistician-guards.js';
import { authRoutes } from './auth.js';
import { adminSeasonsRoutes } from './seasons.js';
import { adminLeaguesRoutes } from './leagues.js';
import { adminTeamsRoutes } from './teams.js';
import { adminPlayersRoutes } from './players.js';
import { adminGamesRoutes } from './games.js';
import { adminArticlesRoutes } from './articles.js';
import { adminUsersRoutes } from './users.js';
import { adminScoringRoutes } from './scoring.js';
import { adminBackupRoutes } from './backup.js';
import { adminStatsRoutes } from './stats.js';
import { adminPlayoffsRoutes } from './playoffs.js';

export async function adminRoutes(app: FastifyInstance) {
  // Login/logout/me live under /auth without the global hook (registered before addHook).
  await app.register(authRoutes, { prefix: '/auth' });

  app.addHook('onRequest', requireAuth);

  // A cross-site form cannot set this header. The admin app sends it on every request.
  app.addHook('preHandler', async (request, reply) => {
    const method = request.method;
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
    if (request.headers['x-lbss-csrf'] === '1') return;
    return reply.status(403).send({ message: 'This request was blocked.' });
  });

  /** Scorers (statistician): read-only on most of admin; may only mutate via /games and /scoring. */
  app.addHook('preHandler', async (request, reply) => {
    const method = request.method;
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;

    const user = request.user;
    if (!user || user.role !== 'statistician') return;

    if (scorerMayMutate(request.raw.url ?? '')) return;

    return reply.status(403).send({
      message: 'Scorer accounts may only create or update games and use live scoring.',
    });
  });

  await app.register(adminSeasonsRoutes, { prefix: '/seasons' });
  await app.register(adminLeaguesRoutes, { prefix: '/leagues' });
  await app.register(adminTeamsRoutes, { prefix: '/teams' });
  await app.register(adminPlayersRoutes, { prefix: '/players' });
  await app.register(adminGamesRoutes, { prefix: '/games' });
  await app.register(adminPlayoffsRoutes, { prefix: '/playoffs' });
  await app.register(adminArticlesRoutes, { prefix: '/articles' });
  await app.register(adminUsersRoutes, { prefix: '/users' });
  await app.register(adminScoringRoutes, { prefix: '/scoring' });
  await app.register(adminBackupRoutes, { prefix: '/backup' });
  await app.register(adminStatsRoutes, { prefix: '/stats' });
}
