import type { FastifyInstance } from 'fastify';
import { cacheControlForPublicPath } from '../../lib/cache-control.js';
import { seasonsRoutes } from './seasons.js';
import { leaguesRoutes } from './leagues.js';
import { teamsRoutes } from './teams.js';
import { playersRoutes } from './players.js';
import { gamesRoutes } from './games.js';
import { standingsRoutes } from './standings.js';
import { leaderboardsRoutes } from './leaderboards.js';
import { articlesRoutes } from './articles.js';
import { statsRoutes } from './stats.js';
import { playoffsRoutes } from './playoffs.js';

export async function publicRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (request, reply) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return;
    if (reply.statusCode >= 400) {
      reply.header('Cache-Control', 'no-store');
    } else if (!reply.hasHeader('Cache-Control')) {
      reply.header('Cache-Control', cacheControlForPublicPath(request.url));
    }
  });

  await app.register(seasonsRoutes, { prefix: '/seasons' });
  await app.register(leaguesRoutes, { prefix: '/leagues' });
  await app.register(teamsRoutes, { prefix: '/teams' });
  await app.register(playersRoutes, { prefix: '/players' });
  await app.register(gamesRoutes, { prefix: '/games' });
  await app.register(standingsRoutes, { prefix: '/standings' });
  await app.register(leaderboardsRoutes, { prefix: '/leaderboards' });
  await app.register(articlesRoutes, { prefix: '/articles' });
  await app.register(statsRoutes, { prefix: '/stats' });
  await app.register(playoffsRoutes, { prefix: '/playoffs' });
}
