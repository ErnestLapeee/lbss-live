import type { FastifyInstance } from 'fastify';
import { db } from '../../db/index.js';
import { standings, teams, leagues, seasons } from '../../db/schema/index.js';
import { and, asc, desc, eq, gt, inArray } from 'drizzle-orm';
import { annotateFinish } from '../../lib/finish-places.js';
import { leagueTablesComplete } from '../../lib/season-honors.js';
import { omitIdleYouthRowsFromOtherGroups } from '../../lib/standings-age-group.js';

type StandingsRowDto = {
  id: number;
  leagueId: number;
  teamId: number;
  teamSlug: string;
  teamName: string;
  teamShortName: string | null;
  teamLogoUrl: string | null;
  wins: number | null;
  losses: number | null;
  ties: number | null;
  gamesPlayed: number | null;
  runsScored: number | null;
  runsAllowed: number | null;
  winPct: string | null;
  gamesBehind: string | null;
  streak: string | null;
  lastTen: string | null;
};

async function fetchStandingsRows(leagueIds: number[], includeZero: boolean): Promise<StandingsRowDto[]> {
  if (leagueIds.length === 0) return [];

  return db
    .select({
      id: standings.id,
      leagueId: standings.leagueId,
      teamId: standings.teamId,
      teamSlug: teams.slug,
      teamName: teams.name,
      teamShortName: teams.shortName,
      teamLogoUrl: teams.logoUrl,
      wins: standings.wins,
      losses: standings.losses,
      ties: standings.ties,
      gamesPlayed: standings.gamesPlayed,
      runsScored: standings.runsScored,
      runsAllowed: standings.runsAllowed,
      winPct: standings.winPct,
      gamesBehind: standings.gamesBehind,
      streak: standings.streak,
      lastTen: standings.lastTen,
    })
    .from(standings)
    .innerJoin(teams, eq(standings.teamId, teams.id))
    .where(and(
      inArray(standings.leagueId, leagueIds),
      ...(includeZero ? [] : [gt(standings.gamesPlayed, 0)]),
    ))
    .orderBy(asc(standings.leagueId), desc(standings.winPct));
}

/** Drop a 0-game youth row when that club already has results in another age group. */
async function withoutIdleCrossGroupRows(rows: StandingsRowDto[]): Promise<StandingsRowDto[]> {
  const idle = rows.filter((row) => (row.gamesPlayed ?? 0) === 0);
  if (idle.length === 0) return rows;

  const leagueIds = [...new Set(rows.map((row) => row.leagueId))];
  const leagueMeta = await db
    .select({
      id: leagues.id,
      seasonId: leagues.seasonId,
      leagueLevel: seasons.leagueLevel,
    })
    .from(leagues)
    .innerJoin(seasons, eq(leagues.seasonId, seasons.id))
    .where(inArray(leagues.id, leagueIds));
  const youthSeasonIds = [...new Set(
    leagueMeta.filter((league) => league.leagueLevel === 'youth').map((league) => league.seasonId),
  )];
  if (youthSeasonIds.length === 0) return rows;

  const played = await db
    .select({
      leagueId: standings.leagueId,
      teamId: standings.teamId,
      gamesPlayed: standings.gamesPlayed,
      seasonId: leagues.seasonId,
      leagueLevel: seasons.leagueLevel,
    })
    .from(standings)
    .innerJoin(leagues, eq(standings.leagueId, leagues.id))
    .innerJoin(seasons, eq(leagues.seasonId, seasons.id))
    .where(and(
      inArray(standings.teamId, [...new Set(idle.map((row) => row.teamId))]),
      inArray(leagues.seasonId, youthSeasonIds),
      gt(standings.gamesPlayed, 0),
    ));

  const known = new Map(leagueMeta.map((league) => [league.id, league]));
  for (const row of played) {
    if (!known.has(row.leagueId)) {
      known.set(row.leagueId, { id: row.leagueId, seasonId: row.seasonId, leagueLevel: row.leagueLevel });
    }
  }
  return omitIdleYouthRowsFromOtherGroups(rows, [...known.values()], [...rows, ...played]);
}

async function withFinishPlaces<T extends StandingsRowDto>(rows: T[]): Promise<(T & { rank: number; place: 1 | 2 | 3 | null })[]> {
  const leagueIds = [...new Set(rows.map((row) => row.leagueId))];
  const complete = await leagueTablesComplete(leagueIds);
  const byLeague = new Map<number, T[]>();
  for (const row of rows) {
    const list = byLeague.get(row.leagueId) ?? [];
    list.push(row);
    byLeague.set(row.leagueId, list);
  }
  const placed: (T & { rank: number; place: 1 | 2 | 3 | null })[] = [];
  for (const [leagueId, leagueRows] of byLeague) {
    placed.push(
      ...annotateFinish(
        leagueRows.map((row) => ({
          ...row,
          wins: row.wins ?? 0,
          losses: row.losses ?? 0,
        })),
        complete.get(leagueId) === true,
      ),
    );
  }
  return placed;
}

function groupByLeague(
  rows: StandingsRowDto[],
  leagueMeta: { id: number; name: string }[],
): { leagueId: number; leagueName: string; rows: StandingsRowDto[] }[] {
  const byLeague = new Map<number, StandingsRowDto[]>();
  for (const row of rows) {
    const list = byLeague.get(row.leagueId) ?? [];
    list.push(row);
    byLeague.set(row.leagueId, list);
  }
  return leagueMeta.map((lg) => ({
    leagueId: lg.id,
    leagueName: lg.name,
    rows: byLeague.get(lg.id) ?? [],
  }));
}

export async function standingsRoutes(app: FastifyInstance) {
  // GET /by-season/:seasonId — all leagues for a season in one request (register before /:leagueId)
  app.get<{
    Params: { seasonId: string };
    Querystring: { includeZeroGames?: string };
  }>('/by-season/:seasonId', async (request, reply) => {
    try {
      const seasonId = parseInt(request.params.seasonId, 10);
      if (isNaN(seasonId)) {
        return reply.status(400).send({ message: 'Invalid season id' });
      }
      const includeZero =
        request.query?.includeZeroGames === '1' || request.query?.includeZeroGames === 'true';

      const seasonLeagues = await db
        .select({ id: leagues.id, name: leagues.name })
        .from(leagues)
        .where(eq(leagues.seasonId, seasonId))
        .orderBy(asc(leagues.name));

      if (seasonLeagues.length === 0) {
        return reply.send({ seasonId, leagues: [] });
      }

      const leagueIds = seasonLeagues.map((l) => l.id);
      const rows = await withFinishPlaces(
        await withoutIdleCrossGroupRows(await fetchStandingsRows(leagueIds, includeZero)),
      );

      return reply.send({
        seasonId,
        leagues: groupByLeague(rows, seasonLeagues),
      });
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch standings by season' });
    }
  });

  // GET /:leagueId - get standings for a league, ordered by winPct desc
  app.get<{ Params: { leagueId: string }; Querystring: { includeZeroGames?: string } }>(
    '/:leagueId',
    async (request, reply) => {
      try {
        const leagueId = parseInt(request.params.leagueId, 10);
        if (isNaN(leagueId)) {
          return reply.status(400).send({ message: 'Invalid league id' });
        }
        const includeZero =
          request.query?.includeZeroGames === '1' || request.query?.includeZeroGames === 'true';

        const result = await withFinishPlaces(
          await withoutIdleCrossGroupRows(await fetchStandingsRows([leagueId], includeZero)),
        );
        return reply.send(result);
      } catch (err) {
        request.log.error(err);
        return reply.status(500).send({ message: 'Failed to fetch standings' });
      }
    },
  );
}
