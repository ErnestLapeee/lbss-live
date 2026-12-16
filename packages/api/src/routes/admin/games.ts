import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { parseManualStatValue } from '@lbss/shared';
import { db } from '../../db/index.js';
import {
  games,
  gameEvents,
  gameStatEdits,
  type StatEditChange,
  gameLineups,
  leagues,
  leagueTeams,
  teams,
  seasons,
  playoffs,
  playerGameBatting,
  playerGamePitching,
  playerGameFielding,
  playerSeasonBatting,
  playerSeasonPitching,
  playerSeasonFielding,
  standings,
  playoffSeries,
} from '../../db/schema/index.js';
import { eq, and, or, sql, inArray, desc, isNull, isNotNull } from 'drizzle-orm';
import {
  finalizeGame,
  lockSeasonStats,
  FinalizeGameError,
  recomputeSeasonBatting,
  recomputeSeasonPitching,
  recomputeSeasonFielding,
  recomputeStandings,
  type ScoringDbConnection,
} from '../../services/finalize-game.js';
import { firstRowFromExecute } from '../../lib/pg-result.js';
import { gamesTableHasOfficialColumns } from '../../lib/games-official-columns.js';
import { isStatistician } from '../../lib/statistician-guards.js';
import { lockScoringGame } from '../../lib/scoring-game-lock.js';
import { gameTransitionError, normalizeGameStatus } from '../../lib/game-lifecycle.js';
import { refreshPlayoffTotals, setGameSeries } from '../../services/playoff-games.js';
import { getIO } from '../../app.js';

class AdminGameAbortError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

/** Columns safe for all deployed DBs (avoid RETURNING/select * on newer schema fields before migrations run). */
const adminGameListSelect = {
  id: games.id,
  leagueId: games.leagueId,
  homeTeamId: games.homeTeamId,
  awayTeamId: games.awayTeamId,
  scheduledAt: games.scheduledAt,
  venue: games.venue,
  status: games.status,
  homeScore: games.homeScore,
  awayScore: games.awayScore,
  inningsCount: games.inningsCount,
  currentInning: games.currentInning,
  currentHalf: games.currentHalf,
  currentOuts: games.currentOuts,
  isFinalized: games.isFinalized,
  finalizedAt: games.finalizedAt,
  finalizedBy: games.finalizedBy,
  playoffSeriesId: games.playoffSeriesId,
  createdAt: games.createdAt,
  updatedAt: games.updatedAt,
} as const;

async function assertGameTeamsInLeague(
  leagueId: number,
  homeTeamId: number,
  awayTeamId: number,
  conn: ScoringDbConnection = db,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (homeTeamId === awayTeamId) {
    return { ok: false, message: 'Home and away must be different teams' };
  }
  const rows: Array<{ teamId: number }> = await conn.select({ teamId: leagueTeams.teamId }).from(leagueTeams).where(eq(leagueTeams.leagueId, leagueId));
  const allowed = new Set(rows.map((r) => r.teamId));
  if (!allowed.has(homeTeamId)) {
    return {
      ok: false,
      message:
        'Home team is not registered in this league. Add the club to this league, then try again.',
    };
  }
  if (!allowed.has(awayTeamId)) {
    return {
      ok: false,
      message:
        'Away team is not registered in this league. Add the club to this league, then try again.',
    };
  }
  return { ok: true };
}

async function lockSeries(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], id: number) {
  if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647) {
    throw new AdminGameAbortError(400, 'Invalid playoffSeriesId');
  }
  const [row] = await tx.select({ id: playoffSeries.id }).from(playoffSeries)
    .where(eq(playoffSeries.id, id)).for('key share');
  if (!row) throw new AdminGameAbortError(400, 'playoffSeriesId not found');
}

export async function adminGamesRoutes(app: FastifyInstance) {
  // Only the labels and identifiers needed by the game editor. Scorers
  // cannot query the admin season, team, league or bracket directories.
  app.get('/seasons', async () => db.select({
    id: seasons.id, year: seasons.year, name: seasons.name, isActive: seasons.isActive,
    seasonKind: seasons.seasonKind, leagueLevel: seasons.leagueLevel,
  }).from(seasons).orderBy(desc(seasons.year), desc(seasons.id)));

  app.get<{ Querystring: { seasonId?: string } }>('/options', async (request, reply) => {
    const seasonId = Number(request.query.seasonId);
    if (!Number.isInteger(seasonId) || seasonId < 1 || seasonId > 2147483647) {
      return reply.status(400).send({ message: 'Invalid seasonId' });
    }
    const seasonLeagues = db.select({ id: leagues.id }).from(leagues).where(eq(leagues.seasonId, seasonId));
    const activeBracket = db.select({ id: playoffs.id }).from(playoffs)
      .where(and(eq(playoffs.seasonId, seasonId), eq(playoffs.isActive, true)))
      .orderBy(desc(playoffs.id)).limit(1);
    const [leagueRows, teamRows, series] = await Promise.all([
      db.select({ id: leagues.id, name: leagues.name, seasonId: leagues.seasonId })
        .from(leagues).where(eq(leagues.seasonId, seasonId)).orderBy(leagues.id),
      // Keep old games readable after a club leaves a league. Only current
      // members have a leagueId and can be selected for new games.
      db.select({ id: teams.id, name: teams.name, shortName: teams.shortName, leagueId: leagueTeams.leagueId })
        .from(teams).leftJoin(leagueTeams, and(eq(teams.id, leagueTeams.teamId), inArray(leagueTeams.leagueId, seasonLeagues)))
        .where(or(
          isNotNull(leagueTeams.leagueId),
          inArray(teams.id, db.select({ id: games.homeTeamId }).from(games).where(inArray(games.leagueId, seasonLeagues))),
          inArray(teams.id, db.select({ id: games.awayTeamId }).from(games).where(inArray(games.leagueId, seasonLeagues))),
        )),
      db.select({ id: playoffSeries.id, label: playoffSeries.label,
        roundNumber: playoffSeries.roundNumber, seriesIndex: playoffSeries.seriesIndex })
        .from(playoffSeries).where(inArray(playoffSeries.playoffsId, activeBracket))
        .orderBy(playoffSeries.roundNumber, playoffSeries.seriesIndex),
    ]);
    return { leagues: leagueRows, teams: teamRows, series };
  });

  // GET / - list games; optional ?seasonId= filters to leagues in that season
  app.get<{ Querystring: { seasonId?: string } }>('/', async (request, reply) => {
    try {
      const seasonIdStr = request.query?.seasonId;

      if (seasonIdStr !== undefined && seasonIdStr !== '') {
        const sid = parseInt(seasonIdStr, 10);
        if (isNaN(sid)) {
          return reply.status(400).send({ message: 'Invalid seasonId' });
        }
        const leagueRows = await db.select({ id: leagues.id }).from(leagues).where(eq(leagues.seasonId, sid));
        const leagueIds = leagueRows.map((r) => r.id);
        if (leagueIds.length === 0) {
          return reply.send([]);
        }
        const filtered = await db
          .select(adminGameListSelect)
          .from(games)
          .where(inArray(games.leagueId, leagueIds))
          .orderBy(desc(games.scheduledAt), desc(games.id));
        return reply.send(filtered);
      }

      const result = await db.select(adminGameListSelect).from(games).orderBy(desc(games.scheduledAt), desc(games.id));
      return reply.send(result);
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch games' });
    }
  });

  // POST / - create game
  app.post<{
    Body: {
      leagueId: number;
      homeTeamId: number;
      awayTeamId: number;
      scheduledAt: string;
      venue?: string;
      playoffSeriesId?: number | null;
    };
  }>('/', async (request, reply) => {
    try {
      const body = request.body ?? {};
      const leagueId = Number(body.leagueId);
      const homeTeamId = Number(body.homeTeamId);
      const awayTeamId = Number(body.awayTeamId);
      const scheduledAtRaw = body.scheduledAt;
      const venue = body.venue;
      const playoffRaw = body.playoffSeriesId;

      if (
        !Number.isFinite(leagueId) ||
        !Number.isFinite(homeTeamId) ||
        !Number.isFinite(awayTeamId) ||
        leagueId <= 0 ||
        homeTeamId <= 0 ||
        awayTeamId <= 0
      ) {
        return reply.status(400).send({ message: 'Valid leagueId, homeTeamId, and awayTeamId are required' });
      }
      if (scheduledAtRaw == null || String(scheduledAtRaw).trim() === '') {
        return reply.status(400).send({ message: 'scheduledAt is required' });
      }
      const scheduledAt = new Date(String(scheduledAtRaw));
      if (Number.isNaN(scheduledAt.getTime())) {
        return reply.status(400).send({ message: 'Invalid scheduledAt' });
      }

      const members = await assertGameTeamsInLeague(leagueId, homeTeamId, awayTeamId);
      if (!members.ok) {
        return reply.status(400).send({ message: members.message });
      }

      let playoffSeriesId: number | null = null;
      if (playoffRaw != null && String(playoffRaw).trim() !== '') {
        const sid = Number(playoffRaw);
        if (!Number.isFinite(sid) || sid <= 0) {
          return reply.status(400).send({ message: 'Invalid playoffSeriesId' });
        }
        playoffSeriesId = sid;
      }

      const venueStr = venue != null && String(venue).trim() !== '' ? String(venue).trim() : null;
      /** Raw `sql\`...\`` placeholders must not be `Date` instances (postgres.js expects string/Buffer). */
      const scheduledAtIso = scheduledAt.toISOString();

      /** Without migration 0012, `games.umpire` / `official_scorer` are missing; narrow SQL avoids driver/ORM SQL that references them. */
      const hasOfficialCols = await gamesTableHasOfficialColumns();
      let newGameId: number;
      if (hasOfficialCols) {
        const [inserted] = await db
          .insert(games)
          .values({
            leagueId,
            homeTeamId,
            awayTeamId,
            scheduledAt,
            venue: venueStr,
            playoffSeriesId,
          })
          .returning({ id: games.id });
        if (!inserted?.id) {
          request.log.error('insert(games) returned no id');
          return reply.status(500).send({ message: 'Failed to create game (no row id)' });
        }
        newGameId = inserted.id;
      } else {
        const ins = await db.execute(sql`
          INSERT INTO games (
            league_id,
            home_team_id,
            away_team_id,
            scheduled_at,
            venue,
            playoff_series_id
          )
          VALUES (
            ${leagueId},
            ${homeTeamId},
            ${awayTeamId},
            ${scheduledAtIso},
            ${venueStr},
            ${playoffSeriesId}
          )
          RETURNING id
        `);
        const row = firstRowFromExecute<{ id: number | string }>(ins);
        const rawId = row?.id;
        if (rawId == null) {
          request.log.error('insert games (legacy columns) returned no id');
          return reply.status(500).send({ message: 'Failed to create game (no row id)' });
        }
        newGameId = Number(rawId);
      }

      const [game] = await db
        .select(adminGameListSelect)
        .from(games)
        .where(eq(games.id, newGameId))
        .limit(1);

      if (!game) {
        return reply.status(500).send({ message: 'Failed to load game after create' });
      }

      return reply.status(201).send(game);
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to create game' });
    }
  });

  // POST /bulk/playoff-series — set playoffSeriesId on many games (must be registered before /:id)
  app.post<{
    Body: { gameIds: number[]; playoffSeriesId: number | null };
  }>('/bulk/playoff-series', async (request, reply) => {
    try {
      if (isStatistician(request)) {
        return reply.status(403).send({ message: 'Scorers cannot bulk-link playoff series.' });
      }
      const { gameIds, playoffSeriesId: seriesRaw } = request.body ?? {};
      if (!Array.isArray(gameIds) || gameIds.length === 0) {
        return reply.status(400).send({ message: 'gameIds array required' });
      }
      const ids = [...new Set(gameIds.map(Number))];
      if (seriesRaw === undefined || ids.some(id => !Number.isSafeInteger(id) || id < 1 || id > 2147483647)) {
        return reply.status(400).send({ message: 'No valid game ids' });
      }

      const seriesId = seriesRaw === null ? null : Number(seriesRaw);
      const updated = await db.transaction(async tx => {
        if (seriesId !== null) await lockSeries(tx, seriesId);
        return setGameSeries(tx, ids, seriesId);
      });
      if (updated === null) return reply.status(404).send({ message: 'One or more games were not found. No games changed.' });
      return reply.send({ updated });
    } catch (err) {
      if (err instanceof AdminGameAbortError) return reply.status(err.statusCode).send({ message: err.message });
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to update games' });
    }
  });

  // PUT /:id - update game
  app.put<{
    Params: { id: string };
    Body: {
      leagueId?: number;
      homeTeamId?: number;
      awayTeamId?: number;
      scheduledAt?: string;
      venue?: string;
      status?: string;
      playoffSeriesId?: number | null;
    };
  }>('/:id', async (request, reply) => {
    try {
      const id = parseInt(request.params.id, 10);
      if (isNaN(id)) {
        return reply.status(400).send({ message: 'Invalid game id' });
      }

      const body = request.body ?? {};
      const game = await db.transaction(async (tx) => {
        if (body.playoffSeriesId != null) await lockSeries(tx, body.playoffSeriesId);
        await lockScoringGame(tx, id);
        const [existing] = await tx.select(adminGameListSelect).from(games).where(eq(games.id, id)).limit(1);
        if (!existing) {
          throw new AdminGameAbortError(404, 'Game not found');
        }

        if (
          isStatistician(request) &&
          (Boolean(existing.isFinalized) || String(existing.status) === 'final')
        ) {
          throw new AdminGameAbortError(403, 'Scorers cannot edit completed or finalized games.');
        }

        const nextStatus = body.status !== undefined ? normalizeGameStatus(body.status) : null;
        if (body.status !== undefined) {
          if (!nextStatus) {
            throw new AdminGameAbortError(400, `Invalid game status: ${String(body.status)}`);
          }
          if (isStatistician(request) && nextStatus === 'final') {
            throw new AdminGameAbortError(403, 'Scorers cannot set a game to final status. Ask an admin to finalize.');
          }
          if (nextStatus !== existing.status) {
            const transitionErr = gameTransitionError({
              currentStatus: existing.status,
              targetStatus: nextStatus,
              isFinalized: existing.isFinalized,
              source: 'admin',
            });
            if (transitionErr) {
              throw new AdminGameAbortError(409, transitionErr);
            }
          }
        }

        const nextLeagueId = body.leagueId !== undefined ? Number(body.leagueId) : existing.leagueId;
        const nextHome = body.homeTeamId !== undefined ? Number(body.homeTeamId) : existing.homeTeamId;
        const nextAway = body.awayTeamId !== undefined ? Number(body.awayTeamId) : existing.awayTeamId;
        if (
          !Number.isFinite(nextLeagueId) ||
          !Number.isFinite(nextHome) ||
          !Number.isFinite(nextAway) ||
          nextLeagueId <= 0 ||
          nextHome <= 0 ||
          nextAway <= 0
        ) {
          throw new AdminGameAbortError(400, 'leagueId, homeTeamId, and awayTeamId must be valid positive numbers');
        }

        const identityChanged =
          nextLeagueId !== existing.leagueId ||
          nextHome !== existing.homeTeamId ||
          nextAway !== existing.awayTeamId;
        if (identityChanged) {
          if (existing.isFinalized || existing.status === 'live' || existing.status === 'suspended' || existing.status === 'final') {
            throw new AdminGameAbortError(409, 'Teams and league cannot be changed once a game has started or been finalized');
          }
          const [existingEvent] = await tx
            .select({ id: gameEvents.id })
            .from(gameEvents)
            .where(and(eq(gameEvents.gameId, id), eq(gameEvents.isDeleted, false)))
            .limit(1);
          if (existingEvent) {
            throw new AdminGameAbortError(409, 'Teams and league cannot be changed after scoring events have been recorded');
          }
        }

        const members = await assertGameTeamsInLeague(nextLeagueId, nextHome, nextAway, tx);
        if (!members.ok) {
          throw new AdminGameAbortError(400, members.message);
        }

        const updateData: Record<string, unknown> = {};
        if (body.leagueId !== undefined) updateData.leagueId = nextLeagueId;
        if (body.homeTeamId !== undefined) updateData.homeTeamId = nextHome;
        if (body.awayTeamId !== undefined) updateData.awayTeamId = nextAway;
        if (body.scheduledAt !== undefined)
          updateData.scheduledAt = new Date(body.scheduledAt);
        if (body.venue !== undefined) updateData.venue = body.venue;
        if (nextStatus !== null) updateData.status = nextStatus;
        if (identityChanged || (nextStatus !== null && nextStatus !== existing.status)) {
          updateData.bookRevision = randomUUID();
        }
        if (body.playoffSeriesId !== undefined) updateData.playoffSeriesId = body.playoffSeriesId;

        const [updated] = await tx
          .update(games)
          .set({ ...updateData, updatedAt: new Date() })
          .where(eq(games.id, id))
          .returning({ id: games.id });

        if (!updated) {
          throw new AdminGameAbortError(404, 'Game not found');
        }

        if (existing.isFinalized && body.playoffSeriesId !== undefined && body.playoffSeriesId !== existing.playoffSeriesId) {
          await refreshPlayoffTotals(tx, [existing.leagueId]);
        }
        const [refetched] = await tx
          .select(adminGameListSelect)
          .from(games)
          .where(eq(games.id, id))
          .limit(1);
        return refetched;
      });

      return reply.send(game);
    } catch (err) {
      if (err instanceof AdminGameAbortError) {
        return reply.status(err.statusCode).send({ message: err.message });
      }
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to update game' });
    }
  });

  // DELETE /:id - delete game and all related data, then recompute season stats atomically
  app.delete<{ Params: { id: string } }>('/:id', async (request, reply) => {
    try {
      if (isStatistician(request)) {
        return reply.status(403).send({ message: 'Scorers cannot delete games.' });
      }
      const id = parseInt(request.params.id, 10);
      if (isNaN(id)) {
        return reply.status(400).send({ message: 'Invalid game id' });
      }

      await db.transaction(async (tx) => {
        await lockScoringGame(tx, id);
        const [game] = await tx
          .select(adminGameListSelect)
          .from(games)
          .where(eq(games.id, id))
          .limit(1);

        if (!game) {
          throw new AdminGameAbortError(404, 'Game not found');
        }

        const leagueId = game.leagueId;
        const { seasonId } = await lockSeasonStats(tx, leagueId);
        await tx.delete(playerGameFielding).where(eq(playerGameFielding.gameId, id));
        await tx.delete(playerGamePitching).where(eq(playerGamePitching.gameId, id));
        await tx.delete(playerGameBatting).where(eq(playerGameBatting.gameId, id));
        await tx.delete(gameEvents).where(eq(gameEvents.gameId, id));
        await tx.delete(gameLineups).where(eq(gameLineups.gameId, id));
        await tx.delete(games).where(eq(games.id, id));

        if (game.isFinalized) {
          await recomputeSeasonBatting(seasonId, tx);
          await recomputeSeasonPitching(seasonId, tx);
          await recomputeSeasonFielding(seasonId, tx);
          await recomputeStandings(leagueId, tx);
        }
      });

      return reply.send({ message: 'Game deleted' });
    } catch (err) {
      if (err instanceof AdminGameAbortError) {
        return reply.status(err.statusCode).send({ message: err.message });
      }
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to delete game' });
    }
  });

  // POST /:id/finalize - finalize game (computes stats, standings, etc.)
  app.post<{ Params: { id: string } }>('/:id/finalize', async (request, reply) => {
    try {
      if (isStatistician(request)) {
        return reply.status(403).send({ message: 'Only staff accounts can finalize games.' });
      }
      const id = parseInt(request.params.id, 10);
      if (isNaN(id)) {
        return reply.status(400).send({ message: 'Invalid game id' });
      }

      const user = request.user;
      const result = await finalizeGame(id, user?.id);
      try {
        getIO().to(`game:${id}`).emit('game:final', {
          gameId: id,
          homeScore: result.homeScore,
          awayScore: result.awayScore,
          status: 'final',
        });
      } catch {}
      return reply.send(result);
    } catch (err: any) {
      if (err instanceof FinalizeGameError) {
        return reply.status(err.statusCode).send({ message: err.message });
      }
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to finalize game' });
    }
  });

  // GET /:id/stats - fetch per-game batting/pitching/fielding rows (for manual edits)
  app.get<{ Params: { id: string } }>('/:id/stats', async (request, reply) => {
    try {
      const id = parseInt(request.params.id, 10);
      if (isNaN(id)) return reply.status(400).send({ message: 'Invalid game id' });

      // All three categories and the revision on screen belong to one snapshot.
      const data = await db.transaction(async (tx) => {
        const batting = await tx.select().from(playerGameBatting).where(eq(playerGameBatting.gameId, id));
        const pitching = await tx.select().from(playerGamePitching).where(eq(playerGamePitching.gameId, id));
        const fielding = await tx.select().from(playerGameFielding).where(eq(playerGameFielding.gameId, id));
        const history = isStatistician(request) ? [] : await tx.select().from(gameStatEdits)
          .where(eq(gameStatEdits.gameId, id)).orderBy(desc(gameStatEdits.id));
        return { batting, pitching, fielding, history };
      }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
      return reply.send(data);
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch game stats' });
    }
  });

  const fields = {
    batting: [
      'plateAppearances', 'atBats', 'hits', 'singles', 'doubles', 'triples', 'homeRuns', 'rbi',
      'runs', 'walks', 'strikeouts', 'hitByPitch', 'sacrificeFlies', 'sacrificeBunts', 'stolenBases',
      'caughtStealing', 'groundOuts', 'flyOuts', 'groundedIntoDoublePlays', 'intentionalWalks',
      'reachedOnError', 'totalBases', 'buntSingles', 'strikeoutsLooking', 'strikeoutsSwinging',
      'pickedOff', 'fieldersChoice', 'catcherInterference', 'groundedIntoTriplePlay',
    ],
    pitching: [
      'inningsPitched', 'hitsAllowed', 'runsAllowed', 'earnedRuns', 'walksAllowed', 'strikeouts',
      'homeRunsAllowed', 'hitBatters', 'wildPitches', 'pitchesThrown', 'isStarter', 'decision',
      'battersFaced', 'balks', 'intentionalWalks', 'groundOuts', 'flyOuts', 'holds', 'saveOpportunities',
      'blownSaves', 'completeGames', 'gameScore', 'qualityStarts', 'shutouts', 'inheritedRunners',
      'inheritedRunnersScored', 'strikeoutsLooking', 'strikeoutsSwinging',
    ],
    fielding: [
      'position', 'innings', 'putouts', 'assists', 'errors', 'doublePlays', 'triplePlays',
      'passedBalls', 'catcherStolenBases', 'catcherCaughtStealing', 'pickoffs',
    ],
  };

  type Kind = keyof typeof fields;
  type RecordBody = Record<string, unknown>;
  type StatRequest = { Params: { id: string; kind?: string; playerId?: string }; Body: RecordBody };
  const isRecord = (value: unknown): value is RecordBody =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

  // Releasing protection records authorization only. No play or stat changes here.
  app.post<{ Params: { id: string }; Body: { revision?: number } }>('/:id/stats/release', async (request, reply) => {
    if (isStatistician(request)) return reply.status(403).send({ message: 'Official access required.' });
    const id = Number(request.params.id);
    const revision = request.body?.revision;
    if (!Number.isInteger(id) || id < 1 || id > 2147483647 || !Number.isSafeInteger(revision)) {
      return reply.status(400).send({ message: 'Check the game and revision.' });
    }
    const released = await db.transaction(async (tx) => {
      await lockScoringGame(tx, id);
      const active = and(eq(gameStatEdits.gameId, id), isNull(gameStatEdits.releasedAt));
      const [latest] = await tx.select({ id: gameStatEdits.id }).from(gameStatEdits)
        .where(active).orderBy(desc(gameStatEdits.id)).limit(1);
      if (!latest || latest.id !== revision) return false;
      await tx.update(gameStatEdits).set({ releasedAt: new Date(), releasedBy: request.user!.id }).where(active);
      return true;
    });
    if (!released) return reply.status(409).send({ message: 'Edits changed. Reload the totals before releasing.' });
    return reply.send({ success: true });
  });

  async function saveStats(request: FastifyRequest<StatRequest>, reply: FastifyReply) {
    try {
      if (isStatistician(request)) {
        return reply.status(403).send({ message: 'Scorers cannot edit official stat lines from the games admin.' });
      }
      const id = Number(request.params.id);
      if (!Number.isSafeInteger(id) || id < 1) return reply.status(400).send({ message: 'Invalid game id' });
      const batch = request.params.kind === undefined;
      const reason = request.body?.reason;
      if (reason !== undefined && (typeof reason !== 'string' || reason.length > 240)) {
        return reply.status(400).send({ message: 'Edit notes may contain up to 240 characters.' });
      }
      if (!batch && !isRecord(request.body?.original)) {
        return reply.status(428).send({ message: 'Send the original row and a patch to avoid replacing newer edits.' });
      }
      const lines: unknown = batch ? request.body?.lines : [{
        kind: request.params.kind, playerId: Number(request.params.playerId),
        patch: request.body?.patch, original: request.body?.original,
      }];
      if (!Array.isArray(lines) || !lines.length || lines.length > 200) {
        return reply.status(400).send({ message: 'Send between 1 and 200 stat lines.' });
      }
      const seen = new Set<string>();
      const changes = lines.map((line: unknown) => {
        if (!isRecord(line) || typeof line.kind !== 'string' || !Object.hasOwn(fields, line.kind) ||
            typeof line.playerId !== 'number' || !Number.isSafeInteger(line.playerId) || line.playerId < 1 ||
            !isRecord(line.patch) || !isRecord(line.original)) {
          throw new AdminGameAbortError(400, 'Invalid player, category or stat line.');
        }
        const kind = line.kind as Kind;
        const key = kind + ':' + line.playerId;
        if (seen.has(key)) throw new AdminGameAbortError(400, 'Duplicate stat line.');
        seen.add(key);
        const updates: Record<string, string | number | boolean | null> = {};
        for (const field of fields[kind]) {
          if (!Object.hasOwn(line.patch, field)) continue;
          const parsed = parseManualStatValue(field, line.patch[field]);
          if (!parsed.ok) throw new AdminGameAbortError(400, field + ': ' + parsed.message);
          updates[field] = parsed.value;
        }
        if (!Object.keys(updates).length || Object.keys(updates).length !== Object.keys(line.patch).length) {
          throw new AdminGameAbortError(400, 'Check the fields on the stat line.');
        }
        return { kind, playerId: line.playerId, updates, original: line.original };
      });

      const { rows, edit } = await db.transaction(async (tx) => {
        await lockScoringGame(tx, id);
        const [game] = await tx.select(adminGameListSelect).from(games).where(eq(games.id, id)).limit(1);
        if (!game) throw new AdminGameAbortError(404, 'Game not found');

        if (!game.isFinalized) throw new AdminGameAbortError(409, 'Finalize the game before editing official totals.');
        const { seasonId } = await lockSeasonStats(tx, game.leagueId);
        const saved = [];
        const history: StatEditChange[] = [];
        for (const { kind, playerId, updates, original } of changes) {
          const table = kind === 'batting' ? playerGameBatting : kind === 'pitching' ? playerGamePitching : playerGameFielding;
          const condition = and(eq(table.gameId, id), eq(table.playerId, playerId));
          const [current] = await tx.select().from(table).where(condition).limit(1);
          if (!current) throw new AdminGameAbortError(404, 'This stat line no longer exists.');
          const recorded: RecordBody = current;
          if (['id', 'teamId', ...fields[kind]].some((field) => original[field] !== recorded[field])) {
            throw new AdminGameAbortError(409, 'Official totals changed while you were editing. Reload and review your changes. No lines were saved.');
          }
          const [updated] = await tx.update(table).set(updates).where(condition).returning();
          if (!updated) throw new AdminGameAbortError(404, 'This player no longer has a stat line in this category.');
          // Check the resulting row inside the transaction, including legacy
          // single-line requests. A conflict rolls back every line in the batch.
          const row: RecordBody = updated;
          const check = (part: string, total: string, message: string) => {
            if ((part in updates || total in updates) && Number(row[part]) > Number(row[total])) {
              throw new AdminGameAbortError(400, message);
            }
          };
          if (kind === 'pitching') {
            check('earnedRuns', 'runsAllowed', 'Earned runs exceed runs allowed.');
            check('homeRunsAllowed', 'hitsAllowed', 'Home runs exceed hits allowed.');
            check('inheritedRunnersScored', 'inheritedRunners', 'More inherited runners scored than were inherited.');
          } else if (kind === 'batting') {
            check('hits', 'atBats', 'Hits exceed at-bats.');
            check('atBats', 'plateAppearances', 'At-bats exceed plate appearances.');
          }
          if (kind !== 'fielding') {
            check('intentionalWalks', kind === 'pitching' ? 'walksAllowed' : 'walks', 'Intentional walks exceed walks.');
          }
          for (const field of Object.keys(updates)) {
            if (recorded[field] === row[field]) continue;
            history.push({ kind, playerId, teamId: updated.teamId, field,
              before: recorded[field] as StatEditChange['before'], after: row[field] as StatEditChange['after'] });
          }
          saved.push({ kind, row: updated });
        }

        if (!history.length) return { rows: saved, edit: null };
        const [edit] = await tx.insert(gameStatEdits).values({
          gameId: id, editorId: request.user!.id, reason: reason?.trim() || null, changes: history,
        }).returning();
        // Official game scores drive standings. Line edits only affect the
        // edited categories, once per batch, regardless of the player count.
        const kinds = new Set(changes.map((change) => change.kind));
        if (kinds.has('batting')) await recomputeSeasonBatting(seasonId, tx);
        if (kinds.has('pitching')) await recomputeSeasonPitching(seasonId, tx);
        if (kinds.has('fielding')) await recomputeSeasonFielding(seasonId, tx);
        return { rows: saved, edit };
      });

      return reply.send({
        success: true, manualOverride: true, edit,
        ...(batch ? { rows } : { row: rows[0].row }),
        message: 'Official totals saved. New edits are protected from play corrections.',
      });
    } catch (err) {
      if (err instanceof AdminGameAbortError) {
        return reply.status(err.statusCode).send({ message: err.message });
      }
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to update game stats' });
    }
  }

  app.put<StatRequest>('/:id/stats', saveStats);
  app.put<StatRequest>('/:id/stats/:kind/:playerId', saveStats);
}
