import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { alias } from 'drizzle-orm/pg-core';
import { positiveId } from '../../lib/positive-id.js';
import { db } from '../../db/index.js';
import {
  games,
  teams,
  leagues,
  seasons,
  playerGameBatting,
  playerGamePitching,
  playerGameFielding,
  playerSeasonBatting,
  playerSeasonPitching,
  gameLineups,
  players,
  gameEvents,
} from '../../db/schema/index.js';
import { eq, and, gte, lte, sql, desc, sum, inArray, or, gt, isNull } from 'drizzle-orm';
import { rowsFromExecute } from '../../lib/pg-result.js';
import { sqlIntArray } from '../../lib/sql-int-array.js';
import { gamesTableHasOfficialColumns } from '../../lib/games-official-columns.js';
import { addLineScoreEvent, buildPublicLineScores, initialGameState, reduceGameState, type GameEvent } from '@lbss/shared';
import {
  broadcastMatchup,
  broadcastPlayerName,
  liveGameBattingCounts,
  resolveBatterAverage,
  scoreboardSituation,
  type ScoreboardSituation,
} from '../../lib/scoreboard-situation.js';
import { createScoreboardSnapshotCache } from '../../lib/scoreboard-snapshot-cache.js';

function toScoreboardEvent(row: {
  id: number;
  gameId: number;
  eventNumber: number;
  inning: number;
  half: string;
  batterId: number | null;
  pitcherId: number | null;
  eventType: string;
  eventDetail: string | null;
  rbi: number | null;
  runsScored: number | null;
  outsRecorded: number | null;
  errorsOnPlay: number | null;
  balls: number | null;
  strikes: number | null;
  runnerFirstId: number | null;
  runnerSecondId: number | null;
  runnerThirdId: number | null;
  runnersScored: unknown;
  isDeleted: boolean | null;
  createdAt: Date | null;
}): GameEvent {
  const halfRaw = String(row.half ?? 'top').trim().toLowerCase();
  const scored = Array.isArray(row.runnersScored)
    ? row.runnersScored.map((value) => Number(value)).filter((value) => Number.isFinite(value))
    : [];
  return {
    id: row.id,
    gameId: row.gameId,
    eventNumber: row.eventNumber,
    inning: row.inning,
    half: halfRaw === 'bottom' || halfRaw === 'bot' ? 'bot' : 'top',
    batterId: row.batterId,
    pitcherId: row.pitcherId,
    eventType: row.eventType as GameEvent['eventType'],
    eventDetail: row.eventDetail,
    rbi: row.rbi ?? 0,
    runsScored: row.runsScored ?? 0,
    outsRecorded: row.outsRecorded ?? 0,
    errorsOnPlay: row.errorsOnPlay ?? 0,
    balls: row.balls ?? 0,
    strikes: row.strikes ?? 0,
    runnerFirstId: row.runnerFirstId,
    runnerSecondId: row.runnerSecondId,
    runnerThirdId: row.runnerThirdId,
    runnersScored: scored,
    isDeleted: Boolean(row.isDeleted),
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : '',
    createdBy: null,
  };
}

const homeClub = alias(teams, 'home_club');
const awayClub = alias(teams, 'away_club');
const clubFields = {
  homeTeamName: homeClub.name, awayTeamName: awayClub.name,
  homeTeamLogoUrl: homeClub.logoUrl, awayTeamLogoUrl: awayClub.logoUrl,
};

async function fieldingErrors(ids: number[]) {
  const totals: Record<number, Record<number, number>> = {};
  const rows = await db.select({
    gameId: playerGameFielding.gameId, teamId: playerGameFielding.teamId, errors: sum(playerGameFielding.errors),
  }).from(playerGameFielding).where(inArray(playerGameFielding.gameId, ids))
    .groupBy(playerGameFielding.gameId, playerGameFielding.teamId);
  for (const row of rows) (totals[row.gameId] ??= {})[row.teamId] = Number(row.errors ?? 0);
  return totals;
}

export async function gamesRoutes(app: FastifyInstance) {
  const cachedSituation = createScoreboardSnapshotCache<ScoreboardSituation>();
  // GET / - list games with optional filters: seasonId, leagueId, status, from/to dates
  app.get<{
    Querystring: {
      seasonId?: string;
      leagueId?: string;
      status?: string;
      from?: string;
      to?: string;
    };
  }>('/', async (request, reply) => {
    try {
      const { seasonId, leagueId, status, from, to } = request.query;
      if ([seasonId, leagueId, status, from, to].some(value => value !== undefined && typeof value !== 'string')) {
        return reply.status(400).send({ message: 'Specify each game filter only once' });
      }

      const conditions = [];
      if (seasonId) {
        const sid = positiveId(seasonId);
        if (!sid) return reply.status(400).send({ message: 'Invalid seasonId' });
        conditions.push(eq(leagues.seasonId, sid));
      }
      if (leagueId) {
        const id = positiveId(leagueId);
        if (!id) return reply.status(400).send({ message: 'Invalid leagueId' });
        conditions.push(eq(games.leagueId, id));
      }
      if (status) conditions.push(eq(games.status, status));
      if (from) {
        const fromDate = new Date(from);
        if (!isNaN(fromDate.getTime())) conditions.push(gte(games.scheduledAt, fromDate));
      }
      if (to) {
        const toDate = new Date(to);
        if (!isNaN(toDate.getTime())) conditions.push(lte(games.scheduledAt, toDate));
      }

      const hasOfficialCols = await gamesTableHasOfficialColumns();
      const gameSelect = {
        ...clubFields,
        homeTeamShort: homeClub.shortName, awayTeamShort: awayClub.shortName,
        seasonId: seasons.id, seasonYear: seasons.year, seasonName: seasons.name, leagueName: leagues.name,
        id: games.id,
        leagueId: games.leagueId,
        homeTeamId: games.homeTeamId,
        awayTeamId: games.awayTeamId,
        scheduledAt: games.scheduledAt,
        venue: games.venue,
        ...(hasOfficialCols ? { umpire: games.umpire, officialScorer: games.officialScorer } : {}),
        status: games.status,
        homeScore: games.homeScore,
        awayScore: games.awayScore,
        currentInning: games.currentInning,
        currentHalf: games.currentHalf,
        currentOuts: games.currentOuts,
        isFinalized: games.isFinalized,
        inningsCount: games.inningsCount,
      };

      // Resolve both clubs and the league in the same snapshot as the schedule.
      const gamesList = await db.select(gameSelect).from(games)
        .innerJoin(leagues, eq(games.leagueId, leagues.id))
        .innerJoin(seasons, eq(leagues.seasonId, seasons.id))
        .innerJoin(homeClub, eq(games.homeTeamId, homeClub.id))
        .innerJoin(awayClub, eq(games.awayTeamId, awayClub.id))
        .where(and(...conditions)).orderBy(games.scheduledAt, games.id);

      // Batch fetch linescores + game state for live/final games
      const scoredIds = gamesList.filter(g => g.status === 'live' || g.status === 'suspended' || g.status === 'final').map(g => g.id);
      const linescoreMap: Record<number, { homeLineScore: number[]; awayLineScore: number[] }> = {};
      const boundsMap: Record<number, { maxTop: number; maxBot: number }> = {};
      for (const id of scoredIds) boundsMap[id] = { maxTop: 0, maxBot: 0 };

      if (scoredIds.length > 0) {
        // Skip pitch rows — line scores only need scoring plays and inning boundaries (much smaller for final games).
        const allEvts = await db.select({
          gameId: gameEvents.gameId,
          inning: gameEvents.inning,
          half: gameEvents.half,
          eventType: gameEvents.eventType,
          eventDetail: gameEvents.eventDetail,
          runsScored: gameEvents.runsScored,
        }).from(gameEvents)
          .where(and(
            sql`${gameEvents.gameId} = ANY(${sqlIntArray(scoredIds)})`,
            eq(gameEvents.isDeleted, false),
            or(
              eq(gameEvents.eventType, 'adjust_score'),
              eq(gameEvents.eventType, 'end_half_inning'),
              gt(gameEvents.runsScored, 0),
            ),
          ))
          .orderBy(gameEvents.eventNumber);

        for (const e of allEvts) {
          const b = boundsMap[e.gameId];
          if (b && e.eventType === 'end_half_inning' && e.inning != null && e.half) {
            if (e.half === 'top') b.maxTop = Math.max(b.maxTop, e.inning);
            else b.maxBot = Math.max(b.maxBot, e.inning);
          }
          const line = linescoreMap[e.gameId] ??= { homeLineScore: [], awayLineScore: [] };
          addLineScoreEvent(line, e);
        }
      }

      // Batch fetch base occupancy + current batter for live games
      const liveIds = gamesList.filter(g => g.status === 'live' || g.status === 'suspended').map(g => g.id);
      const basesMap: Record<number, { first: boolean; second: boolean; third: boolean }> = {};
      const currentBatterMap: Record<number, { name: string; battingOrder: number } | null> = {};
      if (liveIds.length > 0) {
        const liveIdArray = sqlIntArray(liveIds);
        const [basesResult, battersResult] = await Promise.all([
          db.execute(sql`
          select distinct on (game_id)
            game_id, inning, half, runner_first_id, runner_second_id, runner_third_id
          from game_events
          where game_id = any(${liveIdArray})
            and is_deleted = false
            and event_type not in ('pitch', 'adjust_score', 'substitution')
          order by game_id, event_number desc
        `),
          db.execute(sql`
          select distinct on (game_id) game_id, batter_id
          from game_events
          where game_id = any(${liveIdArray})
            and is_deleted = false
            and batter_id is not null
          order by game_id, event_number desc
        `),
        ]);
        const baseRows = rowsFromExecute<{
          game_id: number;
          inning: number;
          half: string;
          runner_first_id: number | null;
          runner_second_id: number | null;
          runner_third_id: number | null;
        }>(basesResult);
        const byId = new Map(gamesList.map(g => [g.id, g]));
        for (const row of baseRows) {
          const game = byId.get(row.game_id);
          // A third out can leave runners in the previous play's snapshot.
          if ((game?.currentInning != null && game.currentInning !== row.inning) ||
              (game?.currentHalf && game.currentHalf !== row.half)) continue;
          basesMap[row.game_id] = {
            first: !!row.runner_first_id,
            second: !!row.runner_second_id,
            third: !!row.runner_third_id,
          };
        }

        const batterRows = rowsFromExecute<{ game_id: number; batter_id: number }>(battersResult);
        const batterIds = [...new Set(batterRows.map((row) => row.batter_id))];
        if (batterIds.length > 0) {
          const [playerRows, lineupRows] = await Promise.all([
            db.select({
              id: players.id,
              firstName: players.firstName,
              lastName: players.lastName,
            }).from(players).where(inArray(players.id, batterIds)),
            db.select({
              gameId: gameLineups.gameId,
              playerId: gameLineups.playerId,
              battingOrder: gameLineups.battingOrder,
            }).from(gameLineups).where(and(
              inArray(gameLineups.gameId, liveIds),
              inArray(gameLineups.playerId, batterIds),
            )),
          ]);
          const playerMap = new Map(playerRows.map((row) => [row.id, row]));
          const lineupMap = new Map(lineupRows.map((row) => [`${row.gameId}:${row.playerId}`, row]));
          for (const row of batterRows) {
            const playerRow = playerMap.get(row.batter_id);
            if (!playerRow) continue;
            const lineupRow = lineupMap.get(`${row.game_id}:${row.batter_id}`);
            currentBatterMap[row.game_id] = {
              name: `${playerRow.firstName.charAt(0)}. ${playerRow.lastName}`,
              battingOrder: lineupRow?.battingOrder ?? 0,
            };
          }
        }
      }

      // Batch fetch W/L pitchers for finalized games
      const finalIds = gamesList.filter(g => g.isFinalized).map(g => g.id);
      const wpMap: Record<number, { decision: string; firstName: string; lastName: string; teamId: number; ip: string; h: number; er: number; bb: number; k: number }[]> = {};
      if (finalIds.length > 0) {
        const pitcherRows = await db.select({
          gameId: playerGamePitching.gameId,
          teamId: playerGamePitching.teamId,
          decision: playerGamePitching.decision,
          firstName: players.firstName,
          lastName: players.lastName,
          inningsPitched: playerGamePitching.inningsPitched,
          hitsAllowed: playerGamePitching.hitsAllowed,
          earnedRuns: playerGamePitching.earnedRuns,
          walksAllowed: playerGamePitching.walksAllowed,
          strikeouts: playerGamePitching.strikeouts,
        }).from(playerGamePitching)
          .innerJoin(players, eq(playerGamePitching.playerId, players.id))
          .where(and(
            sql`${playerGamePitching.gameId} = ANY(${sqlIntArray(finalIds)})`,
            sql`${playerGamePitching.decision} IN ('W', 'L', 'S')`,
          ));
        for (const r of pitcherRows) {
          if (!wpMap[r.gameId]) wpMap[r.gameId] = [];
          wpMap[r.gameId].push({
            decision: r.decision!,
            firstName: r.firstName,
            lastName: r.lastName,
            teamId: r.teamId,
            ip: r.inningsPitched ?? '0',
            h: r.hitsAllowed ?? 0,
            er: r.earnedRuns ?? 0,
            bb: r.walksAllowed ?? 0,
            k: r.strikeouts ?? 0,
          });
        }
      }

      // Team hits & fielding errors (final games) for schedule mini box R/H/E
      const finalStatIds = gamesList.filter(g => g.status === 'final').map(g => g.id);
      const hitsByGameTeam: Record<number, Record<number, number>> = {};
      const errorsByGameTeam: Record<number, Record<number, number>> = {};
      if (finalStatIds.length > 0) {
        const hitRows = await db
          .select({
            gameId: playerGameBatting.gameId,
            teamId: playerGameBatting.teamId,
            totalHits: sum(playerGameBatting.hits),
          })
          .from(playerGameBatting)
          .where(inArray(playerGameBatting.gameId, finalStatIds))
          .groupBy(playerGameBatting.gameId, playerGameBatting.teamId);
        for (const r of hitRows) {
          if (!hitsByGameTeam[r.gameId]) hitsByGameTeam[r.gameId] = {};
          hitsByGameTeam[r.gameId][r.teamId] = Number(r.totalHits ?? 0);
        }
        Object.assign(errorsByGameTeam, await fieldingErrors(finalStatIds));
      }

      const result = gamesList.map(g => {
        const ls = linescoreMap[g.id];
        const paddedLines =
          g.status === 'live' || g.status === 'suspended' || g.status === 'final'
            ? buildPublicLineScores({
                awayScoring: ls?.awayLineScore ?? [],
                homeScoring: ls?.homeLineScore ?? [],
                bounds: boundsMap[g.id] ?? { maxTop: 0, maxBot: 0 },
                gameStatus: g.status,
                isFinalized: !!g.isFinalized,
                awayRuns: g.awayScore ?? 0,
                homeRuns: g.homeScore ?? 0,
                currentInning: g.currentInning ?? null,
                currentHalf: g.currentHalf ?? null,
              })
            : null;
        const pitchers = wpMap[g.id] || [];
        const wp = pitchers.find(p => p.decision === 'W');
        const lp = pitchers.find(p => p.decision === 'L');
        const sv = pitchers.find(p => p.decision === 'S');
        const bases = basesMap[g.id] ?? null;
        const currentBatter = currentBatterMap[g.id] ?? null;
        const row = g as typeof g & { umpire?: string | null; officialScorer?: string | null };
        return {
          ...g,
          umpire: hasOfficialCols ? row.umpire ?? null : null,
          officialScorer: hasOfficialCols ? row.officialScorer ?? null : null,
          homeLineScore: paddedLines?.homeLineScore ?? null,
          homeSkippedLast: paddedLines?.homeSkippedLast ?? false,
          awayLineScore: paddedLines?.awayLineScore ?? null,
          homeTeamHits: g.status === 'final' ? (hitsByGameTeam[g.id]?.[g.homeTeamId] ?? 0) : null,
          awayTeamHits: g.status === 'final' ? (hitsByGameTeam[g.id]?.[g.awayTeamId] ?? 0) : null,
          homeTeamErrors: g.status === 'final' ? (errorsByGameTeam[g.id]?.[g.homeTeamId] ?? 0) : null,
          awayTeamErrors: g.status === 'final' ? (errorsByGameTeam[g.id]?.[g.awayTeamId] ?? 0) : null,
          bases,
          currentBatter,
          winPitcher: wp ? { name: `${wp.firstName.charAt(0)}. ${wp.lastName}`, ip: wp.ip, h: wp.h, er: wp.er, bb: wp.bb, k: wp.k } : null,
          lossPitcher: lp ? { name: `${lp.firstName.charAt(0)}. ${lp.lastName}`, ip: lp.ip, h: lp.h, er: lp.er, bb: lp.bb, k: lp.k } : null,
          savePitcher: sv ? { name: `${sv.firstName.charAt(0)}. ${sv.lastName}`, ip: sv.ip, h: sv.h, er: sv.er, bb: sv.bb, k: sv.k } : null,
        };
      });

      return reply.send(result);
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch games' });
    }
  });

  // GET /:id - get game details with team names
  app.get<{ Params: { id: string } }>('/:id', async (request, reply) => {
    try {
      const id = positiveId(request.params.id);
      if (!id) {
        return reply.status(400).send({ message: 'Invalid game id' });
      }

      // IMPORTANT: do not `select()` all columns from games, because production DB may lag behind
      // app schema during deployments/migration rollbacks (e.g. playoff columns). Keep this to core columns.
      const hasOfficialCols = await gamesTableHasOfficialColumns();
      const [gameRow] = await db
        .select({
          id: games.id,
          leagueId: games.leagueId,
          homeTeamId: games.homeTeamId,
          awayTeamId: games.awayTeamId,
          scheduledAt: games.scheduledAt,
          venue: games.venue,
          ...(hasOfficialCols ? { umpire: games.umpire, officialScorer: games.officialScorer } : {}),
          status: games.status,
          homeScore: games.homeScore,
          awayScore: games.awayScore,
          inningsCount: games.inningsCount,
          currentInning: games.currentInning,
          currentHalf: games.currentHalf,
          currentOuts: games.currentOuts,
          isFinalized: games.isFinalized,
          finalizedAt: games.finalizedAt,
          ...clubFields,
          homeTeamSlug: homeClub.slug, awayTeamSlug: awayClub.slug,
          homeTeamShortName: homeClub.shortName, awayTeamShortName: awayClub.shortName,
          coachPitch: leagues.coachPitch,
          createdAt: games.createdAt,
          updatedAt: games.updatedAt,
        })
        .from(games)
        .innerJoin(leagues, eq(games.leagueId, leagues.id))
        .innerJoin(homeClub, eq(games.homeTeamId, homeClub.id))
        .innerJoin(awayClub, eq(games.awayTeamId, awayClub.id))
        .where(eq(games.id, id))
        .limit(1);

      if (!gameRow) {
        return reply.status(404).send({ message: 'Game not found' });
      }

      const gr = gameRow as typeof gameRow & { umpire?: string | null; officialScorer?: string | null };
      const game = {
        ...gameRow,
        umpire: hasOfficialCols ? gr.umpire ?? null : null,
        officialScorer: hasOfficialCols ? gr.officialScorer ?? null : null,
      };

      const errors = game.status === 'final' ? (await fieldingErrors([id]))[id] : undefined;
      return reply.send({
        ...game,
        homeTeamErrors: game.status === 'final' ? (errors?.[game.homeTeamId] ?? 0) : null,
        awayTeamErrors: game.status === 'final' ? (errors?.[game.awayTeamId] ?? 0) : null,
        coachPitch: game.coachPitch === true,
      });
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch game' });
    }
  });

  // GET /:id/boxscore - get batting stats for all players in this game
  app.get<{ Params: { id: string } }>('/:id/boxscore', async (request, reply) => {
    try {
      const id = positiveId(request.params.id);
      if (!id) {
        return reply.status(400).send({ message: 'Invalid game id' });
      }

      const battingStats = await db
        .select({
          id: playerGameBatting.id,
          gameId: playerGameBatting.gameId,
          playerId: playerGameBatting.playerId,
          teamId: playerGameBatting.teamId,
          plateAppearances: playerGameBatting.plateAppearances,
          atBats: playerGameBatting.atBats,
          hits: playerGameBatting.hits,
          singles: playerGameBatting.singles,
          doubles: playerGameBatting.doubles,
          triples: playerGameBatting.triples,
          homeRuns: playerGameBatting.homeRuns,
          rbi: playerGameBatting.rbi,
          runs: playerGameBatting.runs,
          walks: playerGameBatting.walks,
          strikeouts: playerGameBatting.strikeouts,
          hitByPitch: playerGameBatting.hitByPitch,
          sacrificeFlies: playerGameBatting.sacrificeFlies,
          sacrificeBunts: playerGameBatting.sacrificeBunts,
          stolenBases: playerGameBatting.stolenBases,
          caughtStealing: playerGameBatting.caughtStealing,
          errors: playerGameBatting.errors,
          groundOuts: playerGameBatting.groundOuts,
          flyOuts: playerGameBatting.flyOuts,
          groundedIntoDoublePlays: playerGameBatting.groundedIntoDoublePlays,
          intentionalWalks: playerGameBatting.intentionalWalks,
          reachedOnError: playerGameBatting.reachedOnError,
          totalBases: playerGameBatting.totalBases,
          buntSingles: playerGameBatting.buntSingles,
          strikeoutsLooking: playerGameBatting.strikeoutsLooking,
          strikeoutsSwinging: playerGameBatting.strikeoutsSwinging,
          pickedOff: playerGameBatting.pickedOff,
          fieldersChoice: playerGameBatting.fieldersChoice,
          catcherInterference: playerGameBatting.catcherInterference,
          groundedIntoTriplePlay: playerGameBatting.groundedIntoTriplePlay,
          firstName: players.firstName,
          lastName: players.lastName,
          teamName: teams.name,
        })
        .from(playerGameBatting)
        .innerJoin(players, eq(playerGameBatting.playerId, players.id))
        .innerJoin(teams, eq(playerGameBatting.teamId, teams.id))
        .where(eq(playerGameBatting.gameId, id));

      return reply.send(battingStats);
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch boxscore' });
    }
  });

  // Viewers of a game tend to refresh together after a socket update. Share
  // only concurrent reads and never reuse a completed snapshot on a later read.
  async function loadPublicEvents(id: number) {
    // Opt in to public fields. Staff IDs and future internal columns stay in the database.
    const evts = await db
      .select({
        id: gameEvents.id,
        gameId: gameEvents.gameId,
        eventNumber: gameEvents.eventNumber,
        inning: gameEvents.inning,
        half: gameEvents.half,
        batterId: gameEvents.batterId,
        batterSide: gameEvents.batterSide,
        pitcherId: gameEvents.pitcherId,
        eventType: gameEvents.eventType,
        eventDetail: gameEvents.eventDetail,
        rbi: gameEvents.rbi,
        runsScored: gameEvents.runsScored,
        outsRecorded: gameEvents.outsRecorded,
        errorsOnPlay: gameEvents.errorsOnPlay,
        balls: gameEvents.balls,
        strikes: gameEvents.strikes,
        runnerFirstId: gameEvents.runnerFirstId,
        runnerSecondId: gameEvents.runnerSecondId,
        runnerThirdId: gameEvents.runnerThirdId,
        runnersScored: gameEvents.runnersScored,
        runnerScoredReasons: gameEvents.runnerScoredReasons,
        fieldingSequence: gameEvents.fieldingSequence,
        putoutFielderIds: gameEvents.putoutFielderIds,
        assistFielderIds: gameEvents.assistFielderIds,
        errorFielderIds: gameEvents.errorFielderIds,
        hitLocationX: gameEvents.hitLocationX,
        hitLocationY: gameEvents.hitLocationY,
        hitType: gameEvents.hitType,
        hitHardness: gameEvents.hitHardness,
        pitchCount: gameEvents.pitchCount,
        pitchSequence: gameEvents.pitchSequence,
        isDeleted: gameEvents.isDeleted,
        createdAt: gameEvents.createdAt,
      })
      .from(gameEvents)
      .where(and(eq(gameEvents.gameId, id), eq(gameEvents.isDeleted, false)))
      .orderBy(gameEvents.eventNumber);

    // Collect unique player IDs to resolve names
    const playerIds = new Set<number>();
    for (const e of evts) {
      if (e.batterId) playerIds.add(e.batterId);
      if (e.pitcherId) playerIds.add(e.pitcherId);
      if (e.runnerFirstId) playerIds.add(e.runnerFirstId);
      if (e.runnerSecondId) playerIds.add(e.runnerSecondId);
      if (e.runnerThirdId) playerIds.add(e.runnerThirdId);
      const rs = (e.runnersScored as number[]) || [];
      for (const r of rs) playerIds.add(r);
    }

    const playerMap: Record<number, string> = {};
    const batsMap: Record<number, string | null> = {};
    if (playerIds.size > 0) {
      const ids = [...playerIds];
      const allPlayers = await db.select({
        id: players.id,
        firstName: players.firstName,
        lastName: players.lastName,
        bats: players.bats,
      })
        .from(players)
        .where(inArray(players.id, ids));
      for (const p of allPlayers) {
        playerMap[p.id] = `${p.firstName} ${p.lastName}`;
        batsMap[p.id] = p.bats ?? null;
      }
    }

    const rows = evts.map(e => ({
      ...e,
      batterName: e.batterId ? playerMap[e.batterId] || null : null,
      batterBats: e.batterId ? batsMap[e.batterId] ?? null : null,
      pitcherName: e.pitcherId ? playerMap[e.pitcherId] || null : null,
      runnerFirstName: e.runnerFirstId ? playerMap[e.runnerFirstId] || null : null,
      runnerSecondName: e.runnerSecondId ? playerMap[e.runnerSecondId] || null : null,
      runnerThirdName: e.runnerThirdId ? playerMap[e.runnerThirdId] || null : null,
      runnersScoredNames: ((e.runnersScored as number[]) || []).map(id => playerMap[id] || `#${id}`),
    }));

    // Validate the actual public representation, including corrections and
    // player name edits. An event number alone cannot detect those changes.
    const body = Buffer.from(JSON.stringify(rows));
    const etag = 'W/"plays-' + createHash('sha256').update(body).digest('base64url') + '"';
    return { body, etag };
  }
  const inFlightEvents = createScoreboardSnapshotCache<Awaited<ReturnType<typeof loadPublicEvents>>>(0);

  // GET /:id/events - get all non-deleted events for this game, ordered by eventNumber
  app.get<{ Params: { id: string } }>('/:id/events', async (request, reply) => {
    try {
      const id = positiveId(request.params.id);
      if (!id) {
        return reply.status(400).send({ message: 'Invalid game id' });
      }

      const snapshot = await inFlightEvents(id, () => loadPublicEvents(id));
      if (!snapshot) return reply.status(503).send({ message: 'Game unavailable' });
      const { body, etag } = snapshot;
      reply.header('ETag', etag).header('Cache-Control', 'no-store');
      const matches = request.headers['if-none-match']?.split(',').some(entry => {
        const tag = entry.trim();
        return tag === '*' || tag === etag || tag === etag.slice(2);
      });
      if (matches) return reply.code(304).send();
      return reply.type('application/json; charset=utf-8').send(body);
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch events' });
    }
  });

  // GET /:id/situation — live scorebug: score, count, bases, logos, and the current pitcher and batter.
  app.get<{ Params: { id: string } }>('/:id/situation', async (request, reply) => {
    const id = positiveId(request.params.id);
    if (!id) {
      return reply.status(400).send({ message: 'Invalid game id' });
    }

    const loadSituation = async (): Promise<ScoreboardSituation | null> => {
      const [game] = await db
        .select({
          id: games.id,
          status: games.status,
          isFinalized: games.isFinalized,
          homeScore: games.homeScore,
          awayScore: games.awayScore,
          currentInning: games.currentInning,
          currentHalf: games.currentHalf,
          homeTeamId: games.homeTeamId,
          awayTeamId: games.awayTeamId,
          seasonId: leagues.seasonId,
          leagueLevel: seasons.leagueLevel,
          coachPitch: leagues.coachPitch,
        })
        .from(games)
        .leftJoin(leagues, eq(games.leagueId, leagues.id))
        .leftJoin(seasons, eq(leagues.seasonId, seasons.id))
        .where(eq(games.id, id))
        .limit(1);
      if (!game) return null;

      const teamQuery = db
        .select({ id: teams.id, name: teams.name, shortName: teams.shortName, logoUrl: teams.logoUrl })
        .from(teams)
        .where(inArray(teams.id, [game.homeTeamId, game.awayTeamId]));
      if (game.status === 'final' && game.isFinalized) {
        const teamRows = await teamQuery;
        const away = teamRows.find((team) => team.id === game.awayTeamId);
        const home = teamRows.find((team) => team.id === game.homeTeamId);
        // The finalized score is authoritative; a final overlay doesn't need
        // to replay pitches, resolve lineups, or calculate batting averages.
        return scoreboardSituation({
          id, status: game.status,
          state: {
            ...initialGameState(),
            homeScore: game.homeScore ?? 0,
            awayScore: game.awayScore ?? 0,
            inning: game.currentInning ?? 1,
            half: game.currentHalf === 'bot' || game.currentHalf === 'bottom' ? 'bot' : 'top',
          },
          awayName: away?.name, awayShort: away?.shortName, awayLogoUrl: away?.logoUrl,
          homeName: home?.name, homeShort: home?.shortName, homeLogoUrl: home?.logoUrl,
        });
      }

      const [teamRows, evts, lineupRows] = await Promise.all([
        teamQuery,
        db
          .select({
            id: gameEvents.id,
            gameId: gameEvents.gameId,
            eventNumber: gameEvents.eventNumber,
            inning: gameEvents.inning,
            half: gameEvents.half,
            batterId: gameEvents.batterId,
            pitcherId: gameEvents.pitcherId,
            eventType: gameEvents.eventType,
            eventDetail: gameEvents.eventDetail,
            rbi: gameEvents.rbi,
            runsScored: gameEvents.runsScored,
            outsRecorded: gameEvents.outsRecorded,
            errorsOnPlay: gameEvents.errorsOnPlay,
            balls: gameEvents.balls,
            strikes: gameEvents.strikes,
            runnerFirstId: gameEvents.runnerFirstId,
            runnerSecondId: gameEvents.runnerSecondId,
            runnerThirdId: gameEvents.runnerThirdId,
            runnersScored: gameEvents.runnersScored,
            isDeleted: gameEvents.isDeleted,
            createdAt: gameEvents.createdAt,
          })
          .from(gameEvents)
          .where(and(eq(gameEvents.gameId, id), eq(gameEvents.isDeleted, false)))
          .orderBy(gameEvents.eventNumber),
        db
          .select({
            teamId: gameLineups.teamId,
            playerId: gameLineups.playerId,
            battingOrder: gameLineups.battingOrder,
            position: gameLineups.position,
            isStarter: gameLineups.isStarter,
            isActive: gameLineups.isActive,
          })
          .from(gameLineups)
          .where(eq(gameLineups.gameId, id)),
      ]);
      const teamById = new Map(teamRows.map((team) => [team.id, team]));
      const away = teamById.get(game.awayTeamId);
      const home = teamById.get(game.homeTeamId);
      const state = reduceGameState(evts.map(toScoreboardEvent));
      const matchup = broadcastMatchup({
        state,
        homeTeamId: game.homeTeamId,
        awayTeamId: game.awayTeamId,
        events: evts,
        lineup: lineupRows,
        youth: game.leagueLevel === 'youth',
      });
      const nameIds = [...new Set([matchup.pitcherId, matchup.batterId].filter((playerId): playerId is number => playerId != null))];
      const battingTeamId = state.half === 'bot' ? game.homeTeamId : game.awayTeamId;
      const batterId = matchup.batterId;
      const seasonId = game.seasonId;
      const [people, avgRows, gameAvgRows] = await Promise.all([
        nameIds.length
          ? db
            .select({ id: players.id, firstName: players.firstName, lastName: players.lastName })
            .from(players)
            .where(inArray(players.id, nameIds))
          : Promise.resolve([]),
        batterId != null && seasonId != null
          ? db
            .select({
              teamId: playerSeasonBatting.teamId,
              hits: playerSeasonBatting.hits,
              atBats: playerSeasonBatting.atBats,
              battingAvg: playerSeasonBatting.battingAvg,
            })
            .from(playerSeasonBatting)
            .where(and(
              eq(playerSeasonBatting.playerId, batterId),
              eq(playerSeasonBatting.seasonId, seasonId),
            ))
          : Promise.resolve([]),
        // A missing season row still has an average when finalized game lines exist.
        batterId != null && seasonId != null
          ? db
            .select({
              teamId: playerGameBatting.teamId,
              hits: sql<number | null>`sum(${playerGameBatting.hits})::int`,
              atBats: sql<number | null>`sum(${playerGameBatting.atBats})::int`,
              battingAvg: sql<null>`null`,
            })
            .from(playerGameBatting)
            .innerJoin(games, eq(playerGameBatting.gameId, games.id))
            .innerJoin(leagues, eq(games.leagueId, leagues.id))
            .innerJoin(seasons, eq(leagues.seasonId, seasons.id))
            .where(and(
              eq(playerGameBatting.playerId, batterId),
              eq(leagues.seasonId, seasonId),
              eq(games.isFinalized, true),
              or(isNull(games.playoffSeriesId), eq(seasons.seasonKind, 'playoff')),
            ))
            .groupBy(playerGameBatting.teamId)
          : Promise.resolve([]),
      ]);
      const person = (playerId: number | null) => people.find((row) => row.id === playerId);
      const pitcher = person(matchup.pitcherId);
      const batter = person(matchup.batterId);
      // Season and finalized game lines omit the open game. Its at-bats are in the event log.
      const liveCounts = game.isFinalized
        ? null
        : liveGameBattingCounts(evts, lineupRows, game.homeTeamId, game.awayTeamId, matchup.batterId);
      return scoreboardSituation({
        id: game.id,
        status: game.status,
        state,
        awayName: away?.name,
        awayShort: away?.shortName,
        homeName: home?.name,
        homeShort: home?.shortName,
        awayLogoUrl: away?.logoUrl,
        homeLogoUrl: home?.logoUrl,
        pitcherName: game.coachPitch ? null : (pitcher ? broadcastPlayerName(pitcher.firstName, pitcher.lastName) : null),
        pitchCount: game.coachPitch ? null : matchup.pitchCount,
        batterName: batter ? broadcastPlayerName(batter.firstName, batter.lastName) : null,
        batterOrder: matchup.batterOrder,
        batterAvg: resolveBatterAverage(avgRows, gameAvgRows, battingTeamId, liveCounts),
      });
    };
    try {
      const situation = await cachedSituation(id, loadSituation);
      return situation ? reply.send(situation) : reply.status(404).send({ message: 'Game not found' });
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch game situation' });
    }
  });

  // GET /:id/lineups - get lineups with player names
  app.get<{ Params: { id: string } }>('/:id/lineups', async (request, reply) => {
    try {
      const id = positiveId(request.params.id);
      if (!id) return reply.status(400).send({ message: 'Invalid game id' });

      const lineupRows = await db
        .select({
          id: gameLineups.id,
          gameId: gameLineups.gameId,
          teamId: gameLineups.teamId,
          playerId: gameLineups.playerId,
          battingOrder: gameLineups.battingOrder,
          position: gameLineups.position,
          isStarter: gameLineups.isStarter,
          isActive: gameLineups.isActive,
          firstName: players.firstName,
          lastName: players.lastName,
        })
        .from(gameLineups)
        .leftJoin(players, eq(gameLineups.playerId, players.id))
        .where(eq(gameLineups.gameId, id))
        .orderBy(gameLineups.battingOrder);

      return reply.send(
        lineupRows.map((row) => ({
          ...row,
          firstName: row.firstName ?? '—',
          lastName: row.lastName ?? 'Vacant slot',
        })),
      );
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch lineups' });
    }
  });

  // GET /:id/pitching-boxscore - pitching stats for this game
  app.get<{ Params: { id: string } }>('/:id/pitching-boxscore', async (request, reply) => {
    try {
      const id = positiveId(request.params.id);
      if (!id) return reply.status(400).send({ message: 'Invalid game id' });

      const stats = await db
        .select({
          playerId: playerGamePitching.playerId,
          teamId: playerGamePitching.teamId,
          inningsPitched: playerGamePitching.inningsPitched,
          hits: playerGamePitching.hitsAllowed,
          runs: playerGamePitching.runsAllowed,
          earnedRuns: playerGamePitching.earnedRuns,
          walks: playerGamePitching.walksAllowed,
          strikeouts: playerGamePitching.strikeouts,
          homeRuns: playerGamePitching.homeRunsAllowed,
          hitBatters: playerGamePitching.hitBatters,
          pitchesThrown: playerGamePitching.pitchesThrown,
          decision: playerGamePitching.decision,
          isStarter: playerGamePitching.isStarter,
          battersFaced: playerGamePitching.battersFaced,
          balks: playerGamePitching.balks,
          intentionalWalks: playerGamePitching.intentionalWalks,
          groundOuts: playerGamePitching.groundOuts,
          flyOuts: playerGamePitching.flyOuts,
          gameScore: playerGamePitching.gameScore,
          qualityStarts: playerGamePitching.qualityStarts,
          shutouts: playerGamePitching.shutouts,
          completeGames: playerGamePitching.completeGames,
          strikeoutsLooking: playerGamePitching.strikeoutsLooking,
          strikeoutsSwinging: playerGamePitching.strikeoutsSwinging,
          wildPitches: playerGamePitching.wildPitches,
          balls: playerGamePitching.balls,
          strikes: playerGamePitching.strikes,
          firstName: players.firstName,
          lastName: players.lastName,
        })
        .from(playerGamePitching)
        .innerJoin(players, eq(playerGamePitching.playerId, players.id))
        .innerJoin(games, eq(games.id, playerGamePitching.gameId))
        .innerJoin(leagues, eq(leagues.id, games.leagueId))
        .where(and(eq(playerGamePitching.gameId, id), sql`${leagues.coachPitch} IS NOT TRUE`));

      return reply.send(stats);
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch pitching boxscore' });
    }
  });

  // GET /:id/fielding-boxscore - fielding stats for this game (errors, PB, etc.)
  app.get<{ Params: { id: string } }>('/:id/fielding-boxscore', async (request, reply) => {
    try {
      const id = positiveId(request.params.id);
      if (!id) return reply.status(400).send({ message: 'Invalid game id' });

      const stats = await db
        .select({
          playerId: playerGameFielding.playerId,
          teamId: playerGameFielding.teamId,
          position: playerGameFielding.position,
          putouts: playerGameFielding.putouts,
          assists: playerGameFielding.assists,
          errors: playerGameFielding.errors,
          doublePlays: playerGameFielding.doublePlays,
          triplePlays: playerGameFielding.triplePlays,
          passedBalls: playerGameFielding.passedBalls,
          firstName: players.firstName,
          lastName: players.lastName,
        })
        .from(playerGameFielding)
        .innerJoin(players, eq(playerGameFielding.playerId, players.id))
        .where(eq(playerGameFielding.gameId, id));

      return reply.send(stats);
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch fielding boxscore' });
    }
  });

  // GET /:id/linescore - compute per-inning linescore from events
  app.get<{ Params: { id: string } }>('/:id/linescore', async (request, reply) => {
    try {
      const id = positiveId(request.params.id);
      if (!id) return reply.status(400).send({ message: 'Invalid game id' });

      const evts = await db
        .select({
          inning: gameEvents.inning,
          half: gameEvents.half,
          eventType: gameEvents.eventType,
          eventDetail: gameEvents.eventDetail,
          runsScored: gameEvents.runsScored,
        })
        .from(gameEvents)
        .where(and(eq(gameEvents.gameId, id), eq(gameEvents.isDeleted, false)))
        .orderBy(gameEvents.eventNumber);

      const homeLineScore: number[] = [];
      const awayLineScore: number[] = [];

      for (const e of evts) addLineScoreEvent({ homeLineScore, awayLineScore }, e);

      return reply.send({ homeLineScore, awayLineScore });
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to compute linescore' });
    }
  });

  // GET /:id/season-context - get season batting/pitching averages for all players in this game
  app.get<{ Params: { id: string } }>('/:id/season-context', async (request, reply) => {
    try {
      const id = positiveId(request.params.id);
      if (!id) return reply.status(400).send({ message: 'Invalid game id' });

      const [joined] = await db
        .select({ seasonId: leagues.seasonId })
        .from(games)
        .leftJoin(leagues, eq(games.leagueId, leagues.id))
        .where(eq(games.id, id))
        .limit(1);
      if (!joined) return reply.status(404).send({ message: 'Game not found' });
      if (joined.seasonId == null) return reply.send({ batting: [], pitching: [] });
      const seasonId = joined.seasonId;

      const lineupRows = await db.select({ playerId: gameLineups.playerId }).from(gameLineups).where(eq(gameLineups.gameId, id));
      const pids = [...new Set(lineupRows.map(r => r.playerId).filter((p): p is number => p != null))];
      if (pids.length === 0) return reply.send({ batting: [], pitching: [] });

      const pidArray = sqlIntArray(pids);
      const [batting, pitching] = await Promise.all([
        db
          .select({
            playerId: playerSeasonBatting.playerId,
            atBats: playerSeasonBatting.atBats,
            hits: playerSeasonBatting.hits,
            homeRuns: playerSeasonBatting.homeRuns,
            rbi: playerSeasonBatting.rbi,
            runs: playerSeasonBatting.runs,
            avg: playerSeasonBatting.battingAvg,
            obp: playerSeasonBatting.onBasePct,
            slg: playerSeasonBatting.sluggingPct,
            ops: playerSeasonBatting.ops,
            walks: playerSeasonBatting.walks,
            strikeouts: playerSeasonBatting.strikeouts,
            stolenBases: playerSeasonBatting.stolenBases,
            hitByPitch: playerSeasonBatting.hitByPitch,
            sacrificeFlies: playerSeasonBatting.sacrificeFlies,
            totalBases: playerSeasonBatting.totalBases,
          })
          .from(playerSeasonBatting)
          .where(
            and(
              eq(playerSeasonBatting.seasonId, seasonId),
              sql`${playerSeasonBatting.playerId} = ANY(${pidArray})`,
            ),
          ),
        db
          .select({
            playerId: playerSeasonPitching.playerId,
            inningsPitched: playerSeasonPitching.inningsPitched,
            wins: playerSeasonPitching.wins,
            losses: playerSeasonPitching.losses,
            era: playerSeasonPitching.era,
            strikeouts: playerSeasonPitching.strikeouts,
            walksAllowed: playerSeasonPitching.walksAllowed,
          })
          .from(playerSeasonPitching)
          .where(
            and(
              eq(playerSeasonPitching.seasonId, seasonId),
              sql`${playerSeasonPitching.playerId} = ANY(${pidArray})`,
            ),
          ),
      ]);

      return reply.send({ batting, pitching });
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch season context' });
    }
  });
}
