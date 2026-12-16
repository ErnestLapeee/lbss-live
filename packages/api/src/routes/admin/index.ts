import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../../middleware/auth.js';
import { scorerMayAccess } from '../../lib/statistician-guards.js';
import { authRoutes } from './auth.js';
import { adminStatsRoutes } from './stats.js';
import { adminSeasonsRoutes } from './seasons.js';
import { adminLeaguesRoutes } from './leagues.js';
import { adminTeamsRoutes } from './teams.js';
import { adminPlayersRoutes } from './players.js';
import { adminGamesRoutes } from './games.js';
import { adminArticlesRoutes } from './articles.js';
import { adminUsersRoutes } from './users.js';
import { adminScoringRoutes } from './scoring.js';
import { adminBackupRoutes } from './backup.js';
import { adminPlayoffsRoutes } from './playoffs.js';

export async function adminRoutes(app: FastifyInstance) {
  app.addHook('onRequest', async (_request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
  });
  app.addHook('onRequest', requireAuth);

  // A cross-site form cannot set this header. The admin app sends it on every request.
  app.addHook('onRequest', async (request, reply) => {
    const method = request.method;
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
    if (request.headers['x-lbss-csrf'] === '1') return;
    return reply.status(403).send({ message: 'This request was blocked.' });
  });

  // Login and logout are handled separately by requireAuth. No other admin reads
  // are implicit for scorers, including HEAD requests and direct links.
  app.addHook('onRequest', async (request, reply) => {
    if (request.user?.role !== 'statistician') return;
    const route = request.routeOptions.url ?? '';
    if (route === '/api/admin/auth/me' && (request.method === 'GET' || request.method === 'HEAD')) return;
    if (scorerMayAccess(route)) return;
    return reply.status(403).send({ message: 'Scorer accounts can only access games and live scoring.' });
  });

  await app.register(authRoutes, { prefix: '/auth' });
  await app.register(adminStatsRoutes, { prefix: '/stats' });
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
}
