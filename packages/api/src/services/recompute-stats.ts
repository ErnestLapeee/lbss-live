/**
 * Admin recompute of stored batter and pitcher lines from the play log.
 * The rows come from buildGameStatRows, the same function finalization uses.
 * A dry run writes nothing except an audit entry. Apply backs up the stat
 * tables it is about to rewrite, then finalizes each changed game in its own
 * transaction.
 */

import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  buildGameStatRows,
  eraFromEarnedRuns,
  inningsFromOuts,
  outsFromInnings,
  type PitchingAggregate,
} from '@lbss/shared';
import { db } from '../db/index.js';
import { rowsFromExecute } from '../lib/pg-result.js';
import {
  gameEvents,
  gameLineups,
  games,
  leagues,
  playerGameBatting,
  playerGameFielding,
  playerGamePitching,
  playerSeasonBatting,
  playerSeasonFielding,
  playerSeasonPitching,
  players,
  seasons,
  standings,
  statRecomputeAudits,
  statRecomputeBackups,
  teams,
} from '../db/schema/index.js';
import {
  bookForStats,
  finalizeGame,
  recomputeSeasonBatting,
  recomputeSeasonFielding,
  recomputeSeasonPitching,
  recomputeStandings,
} from './finalize-game.js';

export interface StatTotals {
  er: number;
  era: number | null;
  ip: number;
  r: number;
  h: number;
  bb: number;
  k: number;
  rbi: number;
}

export interface RecomputePlayerDiff {
  playerId: number;
  name: string;
  before: StatTotals;
  after: StatTotals;
}

export interface RecomputeGameDiff {
  gameId: number;
  label: string;
  flags: string[];
  score: { storedHome: number; storedAway: number; playHome: number; playAway: number } | null;
  before: StatTotals;
  after: StatTotals;
  players: RecomputePlayerDiff[];
}

export interface RecomputeSeasonDiff {
  seasonId: number;
  year: number;
  name: string;
  before: StatTotals;
  after: StatTotals;
}

export interface RecomputeReport {
  dryRun: boolean;
  applied: boolean;
  backupId: number | null;
  auditId: number | null;
  scope: { seasonId: number | null; gameIds: number[] | null; games: number };
  seasons: RecomputeSeasonDiff[];
  games: RecomputeGameDiff[];
}

interface GameRow {
  id: number;
  homeTeamId: number;
  awayTeamId: number;
  homeScore: number | null;
  awayScore: number | null;
  leagueId: number;
  coachPitch: boolean;
  seasonId: number;
  seasonYear: number;
  seasonName: string;
}

function emptyTotals(): StatTotals {
  return { er: 0, era: 0, ip: 0, r: 0, h: 0, bb: 0, k: 0, rbi: 0 };
}

function totalsFrom(er: number, outs: number, r: number, h: number, bb: number, k: number, rbi: number): StatTotals {
  return {
    er,
    era: eraFromEarnedRuns(er, outs),
    ip: inningsFromOuts(outs),
    r,
    h,
    bb,
    k,
    rbi,
  };
}

function sameTotals(a: StatTotals, b: StatTotals): boolean {
  return a.er === b.er && a.era === b.era && a.ip === b.ip && a.r === b.r && a.h === b.h && a.bb === b.bb && a.k === b.k && a.rbi === b.rbi;
}

function addInto(target: { er: number; outs: number; r: number; h: number; bb: number; k: number; rbi: number }, line: PitchingAggregate, rbi: number) {
  target.er += line.earnedRuns;
  target.outs += line.outsRecorded;
  target.r += line.runsAllowed;
  target.h += line.hitsAllowed;
  target.bb += line.walksAllowed;
  target.k += line.strikeouts;
  target.rbi += rbi;
}

function num(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

export async function recomputeStoredStats(input: {
  seasonId?: number | null;
  gameIds?: number[] | null;
  dryRun: boolean;
  userId: number | null;
}): Promise<RecomputeReport> {
  const seasonId = input.seasonId ?? null;
  const gameIds = input.gameIds?.length ? input.gameIds : null;
  const conditions = [eq(games.isFinalized, true)];
  if (seasonId != null) conditions.push(eq(leagues.seasonId, seasonId));
  if (gameIds) conditions.push(inArray(games.id, gameIds));

  const gameRows: GameRow[] = await db
    .select({
      id: games.id,
      homeTeamId: games.homeTeamId,
      awayTeamId: games.awayTeamId,
      homeScore: games.homeScore,
      awayScore: games.awayScore,
      leagueId: games.leagueId,
      coachPitch: leagues.coachPitch,
      seasonId: leagues.seasonId,
      seasonYear: seasons.year,
      seasonName: seasons.name,
    })
    .from(games)
    .innerJoin(leagues, eq(games.leagueId, leagues.id))
    .innerJoin(seasons, eq(leagues.seasonId, seasons.id))
    .where(and(...conditions))
    .orderBy(games.id);

  const ids = gameRows.map((game) => game.id);
  const seasonMeta = new Map<number, { year: number; name: string }>();
  for (const game of gameRows) seasonMeta.set(game.seasonId, { year: game.seasonYear, name: game.seasonName });

  const reportGames: RecomputeGameDiff[] = [];
  const changedIds: number[] = [];
  const seasonDelta = new Map<number, { er: number; outs: number; r: number; h: number; bb: number; k: number; rbi: number }>();

  if (ids.length > 0) {
    const [eventRows, lineupRows, pitchingRows, battingRows, teamRows] = await Promise.all([
      db.select({
        id: gameEvents.id,
        gameId: gameEvents.gameId,
        eventNumber: gameEvents.eventNumber,
        inning: gameEvents.inning,
        half: gameEvents.half,
        eventType: gameEvents.eventType,
        eventDetail: gameEvents.eventDetail,
        batterId: gameEvents.batterId,
        pitcherId: gameEvents.pitcherId,
        runsScored: gameEvents.runsScored,
        rbi: gameEvents.rbi,
        outsRecorded: gameEvents.outsRecorded,
        errorsOnPlay: gameEvents.errorsOnPlay,
        hitType: gameEvents.hitType,
        runnerFirstId: gameEvents.runnerFirstId,
        runnerSecondId: gameEvents.runnerSecondId,
        runnerThirdId: gameEvents.runnerThirdId,
        runnersScored: gameEvents.runnersScored,
        runnerScoredReasons: gameEvents.runnerScoredReasons,
        isDeleted: gameEvents.isDeleted,
      }).from(gameEvents).where(and(inArray(gameEvents.gameId, ids), eq(gameEvents.isDeleted, false))),
      db.select({
        gameId: gameLineups.gameId,
        playerId: gameLineups.playerId,
        teamId: gameLineups.teamId,
        isActive: gameLineups.isActive,
        position: gameLineups.position,
      }).from(gameLineups).where(inArray(gameLineups.gameId, ids)),
      db.select({
        gameId: playerGamePitching.gameId,
        playerId: playerGamePitching.playerId,
        inningsPitched: playerGamePitching.inningsPitched,
        earnedRuns: playerGamePitching.earnedRuns,
        runsAllowed: playerGamePitching.runsAllowed,
        hitsAllowed: playerGamePitching.hitsAllowed,
        walksAllowed: playerGamePitching.walksAllowed,
        strikeouts: playerGamePitching.strikeouts,
      }).from(playerGamePitching).where(inArray(playerGamePitching.gameId, ids)),
      db.select({
        gameId: playerGameBatting.gameId,
        playerId: playerGameBatting.playerId,
        rbi: playerGameBatting.rbi,
      }).from(playerGameBatting).where(inArray(playerGameBatting.gameId, ids)),
      db.select({ id: teams.id, name: teams.name }).from(teams),
    ]);

    const playerIds = new Set<number>();
    for (const row of pitchingRows) playerIds.add(row.playerId);
    for (const row of battingRows) playerIds.add(row.playerId);
    for (const row of eventRows) {
      if (row.batterId) playerIds.add(row.batterId);
      if (row.pitcherId) playerIds.add(row.pitcherId);
    }
    const nameRows = playerIds.size === 0
      ? []
      : await db.select({
        id: players.id,
        firstName: players.firstName,
        lastName: players.lastName,
      }).from(players).where(inArray(players.id, [...playerIds]));
    const names = new Map(nameRows.map((player) => [player.id, `${player.firstName} ${player.lastName}`]));
    const teamNames = new Map(teamRows.map((team) => [team.id, team.name]));

    const eventsByGame = new Map<number, typeof eventRows>();
    for (const event of eventRows) {
      const list = eventsByGame.get(event.gameId);
      if (list) list.push(event);
      else eventsByGame.set(event.gameId, [event]);
    }
    const lineupsByGame = new Map<number, typeof lineupRows>();
    for (const lineup of lineupRows) {
      const list = lineupsByGame.get(lineup.gameId);
      if (list) list.push(lineup);
      else lineupsByGame.set(lineup.gameId, [lineup]);
    }
    const pitchingByGame = new Map<number, typeof pitchingRows>();
    for (const row of pitchingRows) {
      const list = pitchingByGame.get(row.gameId);
      if (list) list.push(row);
      else pitchingByGame.set(row.gameId, [row]);
    }
    const battingByGame = new Map<number, typeof battingRows>();
    for (const row of battingRows) {
      const list = battingByGame.get(row.gameId);
      if (list) list.push(row);
      else battingByGame.set(row.gameId, [row]);
    }

    for (const game of gameRows) {
      const book = bookForStats(
        (eventsByGame.get(game.id) ?? []).slice().sort((a, b) => a.eventNumber - b.eventNumber),
        lineupsByGame.get(game.id) ?? [],
        game.homeTeamId,
        game.awayTeamId,
      );
      const built = buildGameStatRows({
        events: book.eventsForPitching,
        homeTeamId: game.homeTeamId,
        awayTeamId: game.awayTeamId,
        playerTeamMap: book.playerTeamMap,
        storedScore: { home: game.homeScore ?? 0, away: game.awayScore ?? 0 },
      });
      const nextPitching = game.coachPitch ? new Map<number, PitchingAggregate>() : built.pitching;
      const oldPitch = new Map((pitchingByGame.get(game.id) ?? []).map((row) => [row.playerId, row]));
      const oldRbi = new Map((battingByGame.get(game.id) ?? []).map((row) => [row.playerId, num(row.rbi)]));
      const nextRbi = new Map<number, number>();
      for (const [playerId, line] of built.batting) nextRbi.set(playerId, line.rbi);

      const playerIdsForGame = new Set<number>([
        ...oldPitch.keys(),
        ...nextPitching.keys(),
        ...oldRbi.keys(),
        ...nextRbi.keys(),
      ]);
      const playersOut: RecomputePlayerDiff[] = [];
      let ipMismatch = false;
      const beforeBag = { er: 0, outs: 0, r: 0, h: 0, bb: 0, k: 0, rbi: 0 };
      const afterBag = { er: 0, outs: 0, r: 0, h: 0, bb: 0, k: 0, rbi: 0 };

      for (const playerId of playerIdsForGame) {
        const stored = oldPitch.get(playerId);
        const next = nextPitching.get(playerId);
        const storedOuts = stored ? outsFromInnings(num(stored.inningsPitched)) : 0;
        const nextOuts = next?.outsRecorded ?? 0;
        if (stored && storedOuts !== nextOuts) ipMismatch = true;
        const before = totalsFrom(
          num(stored?.earnedRuns),
          storedOuts,
          num(stored?.runsAllowed),
          num(stored?.hitsAllowed),
          num(stored?.walksAllowed),
          num(stored?.strikeouts),
          oldRbi.get(playerId) ?? 0,
        );
        const after = totalsFrom(
          next?.earnedRuns ?? 0,
          nextOuts,
          next?.runsAllowed ?? 0,
          next?.hitsAllowed ?? 0,
          next?.walksAllowed ?? 0,
          next?.strikeouts ?? 0,
          nextRbi.get(playerId) ?? 0,
        );
        beforeBag.er += before.er;
        beforeBag.outs += storedOuts;
        beforeBag.r += before.r;
        beforeBag.h += before.h;
        beforeBag.bb += before.bb;
        beforeBag.k += before.k;
        beforeBag.rbi += before.rbi;
        afterBag.er += after.er;
        afterBag.outs += nextOuts;
        afterBag.r += after.r;
        afterBag.h += after.h;
        afterBag.bb += after.bb;
        afterBag.k += after.k;
        afterBag.rbi += after.rbi;
        if (!sameTotals(before, after)) {
          playersOut.push({
            playerId,
            name: names.get(playerId) ?? `Player ${playerId}`,
            before,
            after,
          });
        }
      }

      const flags: string[] = [];
      if (ipMismatch) flags.push('ip_outs_mismatch');
      if (built.manualAdjustment && built.scoreMismatch) flags.push('manual_score_adjustment');
      const gameBefore = totalsFrom(beforeBag.er, beforeBag.outs, beforeBag.r, beforeBag.h, beforeBag.bb, beforeBag.k, beforeBag.rbi);
      const gameAfter = totalsFrom(afterBag.er, afterBag.outs, afterBag.r, afterBag.h, afterBag.bb, afterBag.k, afterBag.rbi);
      if (playersOut.length > 0 || flags.length > 0) {
        reportGames.push({
          gameId: game.id,
          label: `${teamNames.get(game.awayTeamId) ?? 'Away'} at ${teamNames.get(game.homeTeamId) ?? 'Home'}`,
          flags,
          score: built.manualAdjustment || built.scoreMismatch
            ? {
              storedHome: game.homeScore ?? 0,
              storedAway: game.awayScore ?? 0,
              playHome: built.playScore.home,
              playAway: built.playScore.away,
            }
            : null,
          before: gameBefore,
          after: gameAfter,
          players: playersOut.sort((a, b) => a.name.localeCompare(b.name)),
        });
      }
      if (playersOut.length > 0) {
        changedIds.push(game.id);
        const delta = seasonDelta.get(game.seasonId) ?? { er: 0, outs: 0, r: 0, h: 0, bb: 0, k: 0, rbi: 0 };
        delta.er += gameAfter.er - gameBefore.er;
        delta.outs += afterBag.outs - beforeBag.outs;
        delta.r += gameAfter.r - gameBefore.r;
        delta.h += gameAfter.h - gameBefore.h;
        delta.bb += gameAfter.bb - gameBefore.bb;
        delta.k += gameAfter.k - gameBefore.k;
        delta.rbi += gameAfter.rbi - gameBefore.rbi;
        seasonDelta.set(game.seasonId, delta);
      }
    }
  }

  const seasonIds = [...seasonMeta.keys()];
  const seasonsOut = await seasonDiffs(seasonIds, seasonMeta, seasonDelta);
  reportGames.sort((a, b) => (b.before.er - b.after.er) - (a.before.er - a.after.er) || a.gameId - b.gameId);
  const scope = { seasonId, gameIds, games: gameRows.length, changedGames: changedIds.length };
  const totalsBefore = sumSeasons(seasonsOut, 'before');
  const totalsAfter = sumSeasons(seasonsOut, 'after');

  let backupId: number | null = null;
  let applied = false;
  let applyError: unknown = null;
  if (!input.dryRun && changedIds.length > 0) {
    backupId = await backupStatTables(changedIds, [...seasonDelta.keys()], gameRows, input.userId, scope);
    try {
      for (const gameId of changedIds) {
        await finalizeGame(gameId, input.userId ?? undefined, { recompute: true, skipAggregates: true });
      }
      const leagueIds = [...new Set(gameRows.filter((game) => changedIds.includes(game.id)).map((game) => game.leagueId))];
      for (const id of seasonDelta.keys()) {
        await recomputeSeasonBatting(id);
        await recomputeSeasonPitching(id);
        await recomputeSeasonFielding(id);
      }
      for (const leagueId of leagueIds) await recomputeStandings(leagueId);
      applied = true;
    } catch (err) {
      applyError = err;
    }
  }

  const [audit] = await db.insert(statRecomputeAudits).values({
    userId: input.userId,
    dryRun: input.dryRun || (!applied && applyError == null),
    scope: applyError == null ? scope : { ...scope, applyFailed: true },
    totalsBefore,
    totalsAfter,
    backupId,
  }).returning({ id: statRecomputeAudits.id });
  if (applyError) throw applyError;

  return {
    dryRun: input.dryRun || !applied,
    applied,
    backupId,
    auditId: audit?.id ?? null,
    scope: { seasonId, gameIds, games: gameRows.length },
    seasons: seasonsOut,
    games: reportGames,
  };
}

async function seasonDiffs(
  seasonIds: number[],
  meta: Map<number, { year: number; name: string }>,
  delta: Map<number, { er: number; outs: number; r: number; h: number; bb: number; k: number; rbi: number }>,
): Promise<RecomputeSeasonDiff[]> {
  if (seasonIds.length === 0) return [];
  const pitching = await db.execute(sql`
    SELECT l.season_id AS "seasonId",
      COALESCE(SUM(pgp.earned_runs), 0)::int AS er,
      COALESCE(SUM(pgp.runs_allowed), 0)::int AS r,
      COALESCE(SUM(pgp.hits_allowed), 0)::int AS h,
      COALESCE(SUM(pgp.walks_allowed), 0)::int AS bb,
      COALESCE(SUM(pgp.strikeouts), 0)::int AS k,
      COALESCE(SUM(
        TRUNC(pgp.innings_pitched::numeric) * 3
        + ROUND((pgp.innings_pitched::numeric - TRUNC(pgp.innings_pitched::numeric)) * 10)
      ), 0)::int AS outs
    FROM player_game_pitching pgp
    JOIN games g ON g.id = pgp.game_id
    JOIN leagues l ON l.id = g.league_id
    WHERE g.is_finalized = true AND l.season_id IN (${sql.join(seasonIds.map((id) => sql`${id}`), sql`, `)})
    GROUP BY l.season_id
  `);
  const batting = await db.execute(sql`
    SELECT l.season_id AS "seasonId", COALESCE(SUM(pgb.rbi), 0)::int AS rbi
    FROM player_game_batting pgb
    JOIN games g ON g.id = pgb.game_id
    JOIN leagues l ON l.id = g.league_id
    WHERE g.is_finalized = true AND l.season_id IN (${sql.join(seasonIds.map((id) => sql`${id}`), sql`, `)})
    GROUP BY l.season_id
  `);
  const pitchBySeason = new Map<number, { er: number; outs: number; r: number; h: number; bb: number; k: number }>();
  for (const row of rowsFromExecute<Record<string, unknown>>(pitching)) {
    pitchBySeason.set(num(row.seasonId), {
      er: num(row.er),
      outs: num(row.outs),
      r: num(row.r),
      h: num(row.h),
      bb: num(row.bb),
      k: num(row.k),
    });
  }
  const rbiBySeason = new Map<number, number>();
  for (const row of rowsFromExecute<Record<string, unknown>>(batting)) rbiBySeason.set(num(row.seasonId), num(row.rbi));

  return seasonIds.map((id) => {
    const base = pitchBySeason.get(id) ?? { er: 0, outs: 0, r: 0, h: 0, bb: 0, k: 0 };
    const rbi = rbiBySeason.get(id) ?? 0;
    const change = delta.get(id) ?? { er: 0, outs: 0, r: 0, h: 0, bb: 0, k: 0, rbi: 0 };
    const info = meta.get(id) ?? { year: 0, name: `Season ${id}` };
    return {
      seasonId: id,
      year: info.year,
      name: info.name,
      before: totalsFrom(base.er, base.outs, base.r, base.h, base.bb, base.k, rbi),
      after: totalsFrom(
        base.er + change.er,
        base.outs + change.outs,
        base.r + change.r,
        base.h + change.h,
        base.bb + change.bb,
        base.k + change.k,
        rbi + change.rbi,
      ),
    };
  }).sort((a, b) => a.year - b.year || a.name.localeCompare(b.name));
}

function sumSeasons(list: RecomputeSeasonDiff[], side: 'before' | 'after'): StatTotals {
  let er = 0;
  let outs = 0;
  let r = 0;
  let h = 0;
  let bb = 0;
  let k = 0;
  let rbi = 0;
  for (const season of list) {
    const totals = season[side];
    er += totals.er;
    outs += outsFromInnings(totals.ip);
    r += totals.r;
    h += totals.h;
    bb += totals.bb;
    k += totals.k;
    rbi += totals.rbi;
  }
  return totalsFrom(er, outs, r, h, bb, k, rbi);
}

async function backupStatTables(
  gameIds: number[],
  seasonIds: number[],
  gamesInScope: GameRow[],
  userId: number | null,
  scope: unknown,
): Promise<number> {
  const leagueIds = [...new Set(gamesInScope.filter((game) => gameIds.includes(game.id)).map((game) => game.leagueId))];
  const [batting, pitching, fielding, seasonBatting, seasonPitching, seasonFielding, standingRows] = await Promise.all([
    db.select().from(playerGameBatting).where(inArray(playerGameBatting.gameId, gameIds)),
    db.select().from(playerGamePitching).where(inArray(playerGamePitching.gameId, gameIds)),
    db.select().from(playerGameFielding).where(inArray(playerGameFielding.gameId, gameIds)),
    seasonIds.length ? db.select().from(playerSeasonBatting).where(inArray(playerSeasonBatting.seasonId, seasonIds)) : Promise.resolve([]),
    seasonIds.length ? db.select().from(playerSeasonPitching).where(inArray(playerSeasonPitching.seasonId, seasonIds)) : Promise.resolve([]),
    seasonIds.length ? db.select().from(playerSeasonFielding).where(inArray(playerSeasonFielding.seasonId, seasonIds)) : Promise.resolve([]),
    leagueIds.length ? db.select().from(standings).where(inArray(standings.leagueId, leagueIds)) : Promise.resolve([]),
  ]);
  const [saved] = await db.insert(statRecomputeBackups).values({
    createdBy: userId,
    scope,
    payload: {
      playerGameBatting: batting,
      playerGamePitching: pitching,
      playerGameFielding: fielding,
      playerSeasonBatting: seasonBatting,
      playerSeasonPitching: seasonPitching,
      playerSeasonFielding: seasonFielding,
      standings: standingRows,
    },
  }).returning({ id: statRecomputeBackups.id });
  if (!saved) throw new Error('Could not store the stat backup');
  return saved.id;
}
