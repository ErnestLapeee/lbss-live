import { db } from '../db/index.js';
import {
  games,
  gameEvents,
  gameLineups,
  playerGameBatting,
  playerGamePitching,
  playerGameFielding,
  playerSeasonBatting,
  playerSeasonPitching,
  playerSeasonFielding,
  standings,
  teams,
  leagues,
} from '../db/schema/index.js';
import { eq, and, sql, desc, inArray, notInArray } from 'drizzle-orm';
import {
  buildGameStatRows,
  inningsFromOuts,
  isNumberedFielder,
  pickoffCreditPlayerId,
} from '@lbss/shared';
import { firstRowFromExecute, rowsFromExecute } from '../lib/pg-result.js';
import { lockScoringGame } from '../lib/scoring-game-lock.js';
import { gameTransitionError } from '../lib/game-lifecycle.js';

export type ScoringDbConnection = any;

export class FinalizeGameError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

/* ═══════════════════════════════════════════════════════════════
   Event-type classification helpers (MLB Rules 9.02 – 9.16)
   ═══════════════════════════════════════════════════════════════ */

const GROUND_BALL_OUTS = new Set(['ground_out', 'bunt_out']);
const FLY_BALL_OUTS = new Set(['fly_out', 'line_out', 'pop_out', 'infield_fly', 'foul_out']);

/** Third strike caught by catcher — credit PO(2) when scorer did not enter fielding IDs / sequence. */
const CATCHER_PUTOUT_STRIKEOUT_TYPES = new Set([
  'strikeout',
  'strikeout_swinging',
  'strikeout_looking',
  'caught_foul_tip',
  'bunt_foul',
]);

/** Avoid `select *` on `games`: DBs without migration 0012 have no `umpire` / `official_scorer`. */
const finalizeGameRowSelect = {
  id: games.id,
  leagueId: games.leagueId,
  homeTeamId: games.homeTeamId,
  awayTeamId: games.awayTeamId,
  status: games.status,
  homeScore: games.homeScore,
  awayScore: games.awayScore,
  isFinalized: games.isFinalized,
} as const;

const standingsFinalGameSelect = {
  homeTeamId: games.homeTeamId,
  awayTeamId: games.awayTeamId,
  homeScore: games.homeScore,
  awayScore: games.awayScore,
} as const;

function inningHalfOrder(inn: number | null | undefined, half: string | null | undefined): number {
  const i = inn ?? 1;
  const h = (half || 'top').toLowerCase() === 'bot' ? 1 : 0;
  return i * 2 + h;
}

/**
 * When exited_inning was not stored (pre-migration), infer sub-out time from the next player
 * in the same batting-order slot on the same team.
 */
function inferExitFromReplacement<
  T extends {
    id: number;
    teamId: number;
    battingOrder: number;
    enteredInning: number | null;
    enteredHalf: string | null;
  },
>(row: T, all: T[]): { exitedInning: number; exitedHalf: string } | null {
  const start = inningHalfOrder(row.enteredInning, row.enteredHalf);
  let best: T | null = null;
  let bestKey = Infinity;
  for (const o of all) {
    if (o.teamId !== row.teamId || o.battingOrder !== row.battingOrder || o.id === row.id) continue;
    const k = inningHalfOrder(o.enteredInning, o.enteredHalf);
    if (k > start && k < bestKey) {
      bestKey = k;
      best = o;
    }
  }
  if (!best) return null;
  return { exitedInning: best.enteredInning ?? 1, exitedHalf: best.enteredHalf || 'top' };
}

function maxInningInSet(s: Set<number>): number {
  let m = 0;
  for (const v of s) if (v > m) m = v;
  return m;
}

/** Defensive half-innings in this game where inning index is in [first, last] inclusive. */
function countHalvesInRange(inningsPresent: Set<number>, first: number, last: number): number {
  let n = 0;
  for (const inn of inningsPresent) {
    if (inn >= first && inn <= last) n++;
  }
  return n;
}

/**
 * Defensive innings for one lineup stint (sums to player game total across multiple stints).
 * Uses half-innings present in the event log (any game length / extras). Exit fields stop credit after sub-out.
 */
function defensiveInningsForStint(
  row: {
    teamId: number;
    position: number | null;
    enteredInning: number | null;
    enteredHalf: string | null;
    isActive: boolean | null;
    exitedInning: number | null;
    exitedHalf: string | null;
  },
  homeTopInnings: Set<number>,
  awayBottomInnings: Set<number>,
  homeTeamId: number,
  awayTeamId: number,
): number {
  // DH and youth "bats only" slots do not receive defensive innings.
  if (row.position == null || row.position === 10) return 0;
  const ei = row.enteredInning ?? 1;
  const eh = (row.enteredHalf || 'top').toLowerCase();

  if (row.teamId === homeTeamId) {
    const firstTop = eh === 'bot' ? ei + 1 : ei;
    let lastTop: number;
    if (row.isActive) {
      lastTop = maxInningInSet(homeTopInnings);
    } else if (row.exitedInning != null) {
      const exh = (row.exitedHalf || 'top').toLowerCase();
      lastTop = exh === 'bot' ? row.exitedInning : row.exitedInning - 1;
    } else {
      lastTop = maxInningInSet(homeTopInnings);
    }
    if (lastTop < firstTop) return 0;
    return countHalvesInRange(homeTopInnings, firstTop, lastTop);
  }

  if (row.teamId === awayTeamId) {
    const firstBottom = ei;
    let lastBottom: number;
    if (row.isActive) {
      lastBottom = maxInningInSet(awayBottomInnings);
    } else if (row.exitedInning != null) {
      lastBottom = row.exitedInning - 1;
    } else {
      lastBottom = maxInningInSet(awayBottomInnings);
    }
    if (lastBottom < firstBottom) return 0;
    return countHalvesInRange(awayBottomInnings, firstBottom, lastBottom);
  }

  return 0;
}

type EventPositionMap = Map<number, Map<number, number>>;

function cloneEventPositionMap(src: EventPositionMap): EventPositionMap {
  const out: EventPositionMap = new Map();
  for (const [teamId, posMap] of src) out.set(teamId, new Map(posMap));
  return out;
}

function removePlayerFromTeamPositions(posMap: Map<number, number>, playerId: number) {
  for (const [pos, pid] of [...posMap.entries()]) {
    if (pid === playerId) posMap.delete(pos);
  }
}

function setPlayerPosition(current: EventPositionMap, teamId: number | undefined, playerId: number | undefined, position: number | undefined) {
  if (!teamId || !playerId || !position) return;
  const posMap = current.get(teamId) ?? new Map<number, number>();
  removePlayerFromTeamPositions(posMap, playerId);
  posMap.set(position, playerId);
  current.set(teamId, posMap);
}

export function buildPositionMapsByEvent(events: any[], lineups: any[]): Map<number, EventPositionMap> {
  const playerTeam = new Map<number, number>();
  const current: EventPositionMap = new Map();
  for (const row of lineups) {
    if (row.playerId != null) {
      playerTeam.set(row.playerId, row.teamId);
    }
    if (!row.isActive || row.position == null || row.playerId == null) continue;
    const posMap = current.get(row.teamId) ?? new Map<number, number>();
    posMap.set(row.position, row.playerId);
    current.set(row.teamId, posMap);
  }

  const byEventId = new Map<number, EventPositionMap>();
  const descEvents = [...events].sort((a, b) => (b.eventNumber ?? 0) - (a.eventNumber ?? 0));
  for (const event of descEvents) {
    if (event.id != null) byEventId.set(event.id, cloneEventPositionMap(current));
    if (event.eventType !== 'substitution' || !event.eventDetail) continue;

    let detail: {
      kind?: string;
      teamId?: number;
      position?: number;
      outPlayerId?: number;
      inPlayerId?: number;
      changes?: Array<{ playerId?: number; oldPosition?: number; newPosition?: number }>;
    } = {};
    try {
      detail = JSON.parse(event.eventDetail || '{}');
    } catch {
      continue;
    }

    if (detail.kind === 'position_swap' && Array.isArray(detail.changes)) {
      for (const change of detail.changes) {
        const playerId = Number(change.playerId);
        const teamId = playerTeam.get(playerId);
        const oldPosition = Number(change.oldPosition);
        if (!Number.isFinite(playerId) || !Number.isFinite(oldPosition)) continue;
        setPlayerPosition(current, teamId, playerId, oldPosition);
      }
    } else if (detail.kind === 'player_change') {
      const teamId = Number(detail.teamId);
      const inPlayerId = Number(detail.inPlayerId);
      const outPlayerId = Number(detail.outPlayerId);
      const position = Number(detail.position);
      if (Number.isFinite(teamId) && Number.isFinite(inPlayerId)) {
        const posMap = current.get(teamId);
        if (posMap) removePlayerFromTeamPositions(posMap, inPlayerId);
      }
      if (Number.isFinite(teamId) && Number.isFinite(outPlayerId) && Number.isFinite(position)) {
        setPlayerPosition(current, teamId, outPlayerId, position);
      }
    }
  }

  return byEventId;
}

/** Positions charged with an error from one scorebook segment ("E6", "E56"). */
function errorPositionsFromSegment(seg: string): number[] {
  const s = seg.trim();
  if (!s.startsWith('E')) return [];
  const tail = s.slice(1).replace(/\D/g, '');
  const combined = Number(tail);
  // Junior extra-field positions are two digits (E11–E16), unlike a
  // compact sequence of standard positions such as E56.
  if (combined >= 11 && isNumberedFielder(combined)) return [combined];
  const positions: number[] = [];
  for (const ch of tail) {
    const p = Number(ch);
    if (!isNaN(p) && p >= 1 && p <= 9) positions.push(p);
  }
  return positions;
}

function scoreDeltasFromEvent(e: any): { home: number; away: number } {
  if (e.eventType === 'adjust_score') {
    try {
      const detail = JSON.parse(e.eventDetail || '{}') as { homeDelta?: number; awayDelta?: number };
      return {
        home: Number(detail.homeDelta) || 0,
        away: Number(detail.awayDelta) || 0,
      };
    } catch {
      return { home: 0, away: 0 };
    }
  }
  const runs = Number(e.runsScored ?? 0) || 0;
  if (runs <= 0) return { home: 0, away: 0 };
  return e.half === 'top' ? { home: 0, away: runs } : { home: runs, away: 0 };
}

/* ═══════════════════════════════════════════════════════════════
   Main finalize function
   ═══════════════════════════════════════════════════════════════ */

export function bookForStats<T extends { id: number; half: string; pitcherId: number | null }>(
  events: T[],
  lineups: Array<{ playerId: number | null; teamId: number; isActive: boolean | null; position?: number | null }>,
  homeTeamId: number,
  awayTeamId: number,
) {
  const playerTeamMap = new Map<number, number>();
  for (const entry of lineups) {
    if (!entry.isActive || entry.playerId == null) continue;
    playerTeamMap.set(entry.playerId, entry.teamId);
  }
  for (const entry of lineups) {
    if (entry.playerId == null) continue;
    if (!playerTeamMap.has(entry.playerId)) playerTeamMap.set(entry.playerId, entry.teamId);
  }
  const positionMapsByEvent = buildPositionMapsByEvent(events, lineups);
  const pitcherTeamById = new Map<number, number>();
  const eventsForPitching = events.map((event) => {
    const fieldingTeamId = event.half === 'top' ? homeTeamId : awayTeamId;
    const inferredPitcherId = event.pitcherId ?? positionMapsByEvent.get(event.id)?.get(fieldingTeamId)?.get(1) ?? null;
    if (inferredPitcherId) pitcherTeamById.set(inferredPitcherId, fieldingTeamId);
    return { ...event, pitcherId: inferredPitcherId };
  });
  return { playerTeamMap, pitcherTeamById, eventsForPitching, positionMapsByEvent };
}

export type FinalizeGameOptions = {
  recompute?: boolean;
  /**
   * Batch recompute updates every game, then refreshes season totals once.
   * A normal finalization still refreshes them before it returns.
   */
  skipAggregates?: boolean;
  /** Test-only hook invoked inside the transaction after derived rows & game lock, before season/standings recompute completes. */
  beforeCommitHook?: (conn: ScoringDbConnection) => Promise<void> | void;
};

export async function finalizeGame(gameId: number, userId?: number, options?: FinalizeGameOptions) {
  return db.transaction(async (tx) => {
    await lockScoringGame(tx, gameId);
    return finalizeGameInTransaction(tx, gameId, userId, options);
  });
}

export async function finalizeGameInTransaction(
  conn: ScoringDbConnection,
  gameId: number,
  userId?: number,
  options?: FinalizeGameOptions,
) {
  const [game] = await conn
    .select(finalizeGameRowSelect)
    .from(games)
    .where(eq(games.id, gameId))
    .limit(1);
  if (!game) throw new FinalizeGameError(404, 'Game not found');

  if (options?.recompute) {
    if (!game.isFinalized) {
      throw new FinalizeGameError(409, 'Cannot recompute an unfinalized game');
    }
  } else {
    const transitionError = gameTransitionError({
      currentStatus: game.status,
      targetStatus: 'final',
      isFinalized: game.isFinalized,
      source: 'finalize',
    });
    if (transitionError) {
      throw new FinalizeGameError(409, transitionError);
    }
  }

  const events: Array<typeof gameEvents.$inferSelect> = await conn
    .select()
    .from(gameEvents)
    .where(and(eq(gameEvents.gameId, gameId), eq(gameEvents.isDeleted, false)))
    .orderBy(gameEvents.eventNumber);

  const lineups: Array<typeof gameLineups.$inferSelect> = await conn
    .select()
    .from(gameLineups)
    .where(eq(gameLineups.gameId, gameId));

  await conn.delete(playerGameBatting).where(eq(playerGameBatting.gameId, gameId));
  await conn.delete(playerGamePitching).where(eq(playerGamePitching.gameId, gameId));
  await conn.delete(playerGameFielding).where(eq(playerGameFielding.gameId, gameId));

  const { playerTeamMap, pitcherTeamById, eventsForPitching, positionMapsByEvent } = bookForStats(
    events,
    lineups,
    game.homeTeamId,
    game.awayTeamId,
  );

  /* ── Per-game BATTING + PITCHING from the shared stat engine ── */

  const built = buildGameStatRows({
    events: eventsForPitching,
    homeTeamId: game.homeTeamId,
    awayTeamId: game.awayTeamId,
    playerTeamMap,
    storedScore: { home: game.homeScore ?? 0, away: game.awayScore ?? 0 },
  });
  const battingLines = built.batting;

  for (const [batterId, line] of battingLines) {
    const {
      teamId,
      plateAppearances: pa,
      atBats: ab,
      hits,
      singles,
      doubles,
      triples,
      homeRuns,
      rbi,
      runs,
      walks,
      strikeouts,
      hitByPitch,
      sacrificeFlies,
      sacrificeBunts,
      stolenBases,
      caughtStealing,
      groundOuts,
      flyOuts,
      groundedIntoDoublePlays,
      intentionalWalks,
      reachedOnError,
      totalBases,
      buntSingles,
      strikeoutsLooking,
      strikeoutsSwinging,
      pickedOff,
      fieldersChoice,
      catcherInterference,
      groundedIntoTriplePlay,
    } = line;

    await conn
      .insert(playerGameBatting)
      .values({
        gameId,
        playerId: batterId,
        teamId,
        plateAppearances: pa,
        atBats: ab,
        hits,
        singles,
        doubles,
        triples,
        homeRuns,
        rbi,
        runs,
        walks,
        strikeouts,
        hitByPitch,
        sacrificeFlies,
        sacrificeBunts,
        stolenBases,
        caughtStealing,
        errors: 0,
        groundOuts,
        flyOuts,
        groundedIntoDoublePlays,
        intentionalWalks,
        reachedOnError,
        totalBases,
        buntSingles,
        strikeoutsLooking,
        strikeoutsSwinging,
        pickedOff,
        fieldersChoice,
        catcherInterference,
        groundedIntoTriplePlay,
      })
      .onConflictDoUpdate({
        target: [playerGameBatting.gameId, playerGameBatting.playerId],
        set: {
          plateAppearances: pa,
          atBats: ab,
          hits,
          singles,
          doubles,
          triples,
          homeRuns,
          rbi,
          runs,
          walks,
          strikeouts,
          hitByPitch,
          sacrificeFlies,
          sacrificeBunts,
          stolenBases,
          caughtStealing,
          errors: 0,
          groundOuts,
          flyOuts,
          groundedIntoDoublePlays,
          intentionalWalks,
          reachedOnError,
          totalBases,
          buntSingles,
          strikeoutsLooking,
          strikeoutsSwinging,
          pickedOff,
          fieldersChoice,
          catcherInterference,
          groundedIntoTriplePlay,
        },
      });
  }

  /* ── Per-game PITCHING stats ── */

  const pitcherAgg = built.pitching;

  const pitcherIds = new Set([...pitcherAgg.keys()]);
  const coachPitch = await leagueUsesCoachPitch(conn, game.leagueId);

  if (!coachPitch) for (const pitcherId of pitcherIds) {
    const a = pitcherAgg.get(pitcherId);
    if (!a) continue;
    const pitcherEvent = eventsForPitching.find((e) => e.pitcherId === pitcherId);
    const teamId =
      playerTeamMap.get(pitcherId) ??
      pitcherTeamById.get(pitcherId) ??
      (pitcherEvent?.half === 'bot' ? game.awayTeamId : game.homeTeamId);

    const outsRecorded = a.outsRecorded;
    const hitsAllowed = a.hitsAllowed;
    const runsAllowed = a.runsAllowed;
    const earnedRuns = a.earnedRuns;
    const walksAllowed = a.walksAllowed;
    const pStrikeouts = a.strikeouts;
    const homeRunsAllowed = a.homeRunsAllowed;
    const hitBatters = a.hitBatters;
    const wildPitches = a.wildPitches;
    const totalPitches = a.pitchesThrown;
    const pBalls = a.balls;
    const pStrikes = a.strikes;
    const firstPitchStrikes = a.firstPitchStrikes;
    const firstPitchTotal = a.firstPitchTotal;
    const battersFaced = a.battersFaced;
    const pBalks = a.balks;
    const pIntentionalWalks = a.intentionalWalks;
    const pGroundOuts = a.groundOuts;
    const pFlyOuts = a.flyOuts;
    const pStrikeoutsLooking = a.strikeoutsLooking;
    const pStrikeoutsSwinging = a.strikeoutsSwinging;
    const inheritedRunners = a.inheritedRunners;
    const inheritedRunnersScored = a.inheritedRunnersScored;

    const ip = inningsFromOuts(outsRecorded);

    const isStarter = lineups.some(l => l.playerId === pitcherId && l.isStarter && l.position === 1);
    const gameScoreVal = 50 + outsRecorded - 2 * (hitsAllowed + walksAllowed) - earnedRuns + pStrikeouts;

    await conn
      .insert(playerGamePitching)
      .values({
        gameId, playerId: pitcherId, teamId,
        inningsPitched: String(ip),
        hitsAllowed, runsAllowed, earnedRuns, walksAllowed,
        strikeouts: pStrikeouts, homeRunsAllowed, hitBatters, wildPitches,
        pitchesThrown: totalPitches || null,
        balls: pBalls,
        strikes: pStrikes,
        firstPitchStrikes,
        firstPitchTotal,
        isStarter,
        decision: null,
        battersFaced, balks: pBalks,
        intentionalWalks: pIntentionalWalks,
        groundOuts: pGroundOuts, flyOuts: pFlyOuts,
        strikeoutsLooking: pStrikeoutsLooking,
        strikeoutsSwinging: pStrikeoutsSwinging,
        inheritedRunners,
        inheritedRunnersScored,
        qualityStarts: 0,
        shutouts: 0,
        completeGames: 0,
        gameScore: Math.max(0, Math.round(gameScoreVal)),
      })
      .onConflictDoUpdate({
        target: [playerGamePitching.gameId, playerGamePitching.playerId],
        set: {
          inningsPitched: String(ip),
          hitsAllowed, runsAllowed, earnedRuns, walksAllowed,
          strikeouts: pStrikeouts, homeRunsAllowed, hitBatters, wildPitches,
          pitchesThrown: totalPitches || null,
          balls: pBalls,
          strikes: pStrikes,
          firstPitchStrikes,
          firstPitchTotal,
          isStarter,
          battersFaced, balks: pBalks,
          intentionalWalks: pIntentionalWalks,
          groundOuts: pGroundOuts, flyOuts: pFlyOuts,
          strikeoutsLooking: pStrikeoutsLooking,
          strikeoutsSwinging: pStrikeoutsSwinging,
          inheritedRunners,
          inheritedRunnersScored,
          qualityStarts: 0,
          shutouts: 0,
          completeGames: 0,
          gameScore: Math.max(0, Math.round(gameScoreVal)),
        },
      });
  }

  /* ── Pitcher Win / Loss decisions ── */
  if (!coachPitch) {
    await assignPitcherDecisions(conn, gameId, game, eventsForPitching, lineups, pitcherAgg, playerTeamMap);
  }

  /* ── Per-game FIELDING stats ── */

  const fielderPutouts = new Map<number, number>();
  const fielderAssists = new Map<number, number>();
  const fielderErrors = new Map<number, number>();
  const fielderDP = new Map<number, number>();
  const fielderTP = new Map<number, number>();
  const fielderPB = new Map<number, number>();
  const fielderCSB = new Map<number, number>(); // catcher: stolen bases allowed
  const fielderCCS = new Map<number, number>(); // catcher: caught stealing
  const fielderPickoffs = new Map<number, number>();

  for (const e of events) {
    let po = (e.putoutFielderIds as number[]) || [];
    let ast = (e.assistFielderIds as number[]) || [];
    let err = (e.errorFielderIds as number[]) || [];

    const isTopHalf = e.half === 'top';
    const fieldingTeamId = isTopHalf ? game.homeTeamId : game.awayTeamId;
    const posMap = positionMapsByEvent.get(e.id)?.get(fieldingTeamId) ?? new Map<number, number>();

    // Fallback: if no player IDs but fieldingSequence exists, parse it
    if (e.fieldingSequence) {
      const segments = e.fieldingSequence.trim().split('-').map((s: string) => s.trim()).filter(Boolean);
      const hasErrorSegment = segments.some(s => s.startsWith('E'));

      if (err.length === 0) {
        const errorPositions: number[] = [];
        for (const seg of segments) errorPositions.push(...errorPositionsFromSegment(seg));
        if (errorPositions.length > 0) {
          err = errorPositions.map(p => posMap.get(p)).filter((pid): pid is number => pid !== undefined);
        }
      }

      // Convention: last numeric position = putout, earlier = assists (e.g. "6-3").
      // Do not infer PO/A from a numeric-only trail when an E* segment is present (e.g. "5-E3").
      const numericPositions = segments
        .filter(seg => /^\d+$/.test(seg))
        .map(seg => Number(seg))
        .filter(n => !isNaN(n) && isNumberedFielder(n));
      if (!hasErrorSegment && numericPositions.length > 0 && po.length === 0 && ast.length === 0) {
        const lastPos = numericPositions[numericPositions.length - 1];
        const putoutPid = posMap.get(lastPos);
        if (putoutPid) po = [putoutPid];
        ast = numericPositions
          .slice(0, -1)
          .map(p => posMap.get(p))
          .filter((pid): pid is number => pid !== undefined);
      }
    }

    // Strikeout with an out but no putout recorded: catcher gets the putout (Rule 9.16).
    // Omit dropped-third / WP third-strike types where the out is often at first, not 2.
    if (
      po.length === 0 &&
      (e.outsRecorded ?? 0) >= 1 &&
      CATCHER_PUTOUT_STRIKEOUT_TYPES.has(e.eventType)
    ) {
      const catcherId = posMap.get(2);
      if (catcherId) po = [catcherId];
    }

    po = [...new Set(po)];
    ast = [...new Set(ast)];
    err = [...new Set(err)];

    for (const pid of po) fielderPutouts.set(pid, (fielderPutouts.get(pid) || 0) + 1);
    for (const pid of ast) fielderAssists.set(pid, (fielderAssists.get(pid) || 0) + 1);
    for (const pid of err) fielderErrors.set(pid, (fielderErrors.get(pid) || 0) + 1);

    const t = e.eventType;

    // Double / triple plays: avoid crediting DP on any 2-out play (e.g. fly out + tag)
    const outsOnPlay = e.outsRecorded ?? 0;
    if (t === 'triple_play' || (outsOnPlay >= 3 && (GROUND_BALL_OUTS.has(t) || t === 'fielders_choice'))) {
      for (const pid of [...po, ...ast]) {
        fielderTP.set(pid, (fielderTP.get(pid) || 0) + 1);
      }
    } else if (t === 'double_play' || (outsOnPlay === 2 && (GROUND_BALL_OUTS.has(t) || t === 'fielders_choice'))) {
      for (const pid of [...po, ...ast]) {
        fielderDP.set(pid, (fielderDP.get(pid) || 0) + 1);
      }
    }

    // Passed balls (credit to the catcher of the fielding team)
    if (t === 'passed_ball') {
      const catcherId = posMap.get(2);
      if (catcherId) fielderPB.set(catcherId, (fielderPB.get(catcherId) || 0) + 1);
    }

    // Stolen bases (charge to catcher)
    if (t === 'stolen_base') {
      const catcherId = posMap.get(2);
      if (catcherId) fielderCSB.set(catcherId, (fielderCSB.get(catcherId) || 0) + 1);
    }

    // Caught stealing (credit catcher)
    if (t === 'caught_stealing') {
      const catcherId = posMap.get(2);
      if (catcherId) fielderCCS.set(catcherId, (fielderCCS.get(catcherId) || 0) + 1);
    }

    // Fielding PK is the fielder who starts the throw (pitcher on 1-3, catcher on 2-3).
    if (t === 'picked_off') {
      const pickPid = pickoffCreditPlayerId({
        assistFielderIds: ast,
        putoutFielderIds: po,
        fieldingSequence: e.fieldingSequence,
        positionToPlayer: posMap,
      });
      if (pickPid) fielderPickoffs.set(pickPid, (fielderPickoffs.get(pickPid) || 0) + 1);
    }
  }

  // Compute defensive innings per team from events
  // Home team fields during "top" halves, away team fields during "bot" halves
  const halfInnings = new Set<string>();
  const homeTopInnings = new Set<number>();
  const awayBottomInnings = new Set<number>();
  for (const e of events) {
    if (e.inning && e.half) {
      halfInnings.add(`${e.inning}-${e.half}`);
      if (e.half === 'top') homeTopInnings.add(e.inning);
      else awayBottomInnings.add(e.inning);
    }
  }
  let homeDefensiveInnings = 0;
  let awayDefensiveInnings = 0;
  for (const hi of halfInnings) {
    const half = hi.split('-')[1];
    if (half === 'top') homeDefensiveInnings++;
    else awayDefensiveInnings++;
  }

  // Include ALL players who appeared in the lineup (so everyone gets a fielding record)
  const allFielders = new Set<number>();
  for (const l of lineups) {
    if (l.playerId != null) allFielders.add(l.playerId);
  }
  for (const pid of fielderPutouts.keys()) allFielders.add(pid);
  for (const pid of fielderAssists.keys()) allFielders.add(pid);
  for (const pid of fielderErrors.keys()) allFielders.add(pid);
  for (const pid of fielderDP.keys()) allFielders.add(pid);
  for (const pid of fielderTP.keys()) allFielders.add(pid);
  for (const pid of fielderPB.keys()) allFielders.add(pid);
  for (const pid of fielderCSB.keys()) allFielders.add(pid);
  for (const pid of fielderCCS.keys()) allFielders.add(pid);
  for (const pid of fielderPickoffs.keys()) allFielders.add(pid);

  for (const pid of allFielders) {
    const teamId = playerTeamMap.get(pid) || game.homeTeamId;
    const putouts = fielderPutouts.get(pid) || 0;
    const assists = fielderAssists.get(pid) || 0;
    const errCount = fielderErrors.get(pid) || 0;
    const doublePlays = fielderDP.get(pid) || 0;
    const triplePlays = fielderTP.get(pid) || 0;
    const passedBalls = fielderPB.get(pid) || 0;
    const catcherStolenBases = fielderCSB.get(pid) || 0;
    const catcherCaughtStealing = fielderCCS.get(pid) || 0;
    const pickoffs = fielderPickoffs.get(pid) || 0;
    const lineupEntry =
      lineups.find(l => l.playerId === pid && l.isActive) ?? lineups.find(l => l.playerId === pid);
    const hasFieldingActivity =
      putouts + assists + errCount + doublePlays + triplePlays + passedBalls + catcherStolenBases + catcherCaughtStealing + pickoffs > 0;

    const stintRows = lineups.filter(l => l.playerId === pid);
    let inningsVal: number;
    if (stintRows.length > 0) {
      inningsVal = stintRows.reduce((sum, row) => {
        const inferred =
          !row.isActive && row.exitedInning == null
            ? inferExitFromReplacement(row, lineups)
            : null;
        const exitedInning = row.exitedInning ?? inferred?.exitedInning ?? null;
        const exitedHalf = row.exitedHalf ?? inferred?.exitedHalf ?? null;
        return (
          sum +
          defensiveInningsForStint(
            {
              teamId: row.teamId,
              position: row.position,
              enteredInning: row.enteredInning,
              enteredHalf: row.enteredHalf,
              isActive: row.isActive,
              exitedInning,
              exitedHalf,
            },
            homeTopInnings,
            awayBottomInnings,
            game.homeTeamId,
            game.awayTeamId,
          )
        );
      }, 0);
    } else if (hasFieldingActivity) {
      inningsVal = teamId === game.homeTeamId ? homeDefensiveInnings : awayDefensiveInnings;
    } else {
      inningsVal = 0;
    }

    await conn
      .insert(playerGameFielding)
      .values({
        gameId, playerId: pid, teamId,
        position: lineupEntry?.position ?? null,
        innings: String(inningsVal),
        putouts, assists, errors: errCount,
        doublePlays, triplePlays, passedBalls,
        catcherStolenBases, catcherCaughtStealing, pickoffs,
      })
      .onConflictDoUpdate({
        target: [playerGameFielding.gameId, playerGameFielding.playerId],
        set: {
          teamId,
          position: lineupEntry?.position ?? null,
          innings: String(inningsVal),
          putouts, assists, errors: errCount,
          doublePlays, triplePlays, passedBalls,
          catcherStolenBases, catcherCaughtStealing, pickoffs,
        },
      });
  }

  /* ── Lock game before aggregate recompute so this game is included in season totals. ── */
  if (!options?.recompute) {
    await conn
      .update(games)
      .set({
        isFinalized: true,
        status: 'final',
        finalizedAt: new Date(),
        finalizedBy: userId ?? null,
        updatedAt: new Date(),
      })
      .where(eq(games.id, gameId));
  }

  /* ── Recompute season aggregates ── */
  const seasonResult = await conn.execute(
    sql`SELECT s.id FROM seasons s JOIN leagues l ON l.season_id = s.id WHERE l.id = ${game.leagueId} LIMIT 1`
  );
  const seasonIdVal = firstRowFromExecute<{ id: number }>(seasonResult)?.id;

  if (!options?.skipAggregates) {
    if (seasonIdVal) {
      await recomputeSeasonBatting(seasonIdVal, conn);
      await recomputeSeasonPitching(seasonIdVal, conn);
      await recomputeSeasonFielding(seasonIdVal, conn);
    } else {
      throw new Error(`Could not find seasonId for leagueId=${game.leagueId}. Season stats were not recomputed.`);
    }

    await recomputeStandings(game.leagueId, conn);
  }

  if (options?.beforeCommitHook) {
    await options.beforeCommitHook(conn);
  }

  return {
    success: true,
    gameId,
    seasonRecomputed: !!seasonIdVal,
    homeScore: game.homeScore ?? 0,
    awayScore: game.awayScore ?? 0,
  };
}

/* ═══════════════════════════════════════════════════════════════
   Pitcher W/L assignment (simplified MLB Rule 9.17)
   ═══════════════════════════════════════════════════════════════ */

/** Pick a pitcher of record who actually has per-game pitching stats. */
function resolvePitcherOfRecord(
  candidateId: number | null,
  teamId: number,
  lineups: { teamId: number; playerId: number | null; isStarter: boolean | null; position: number | null }[],
  pitcherAgg: Map<number, { outsRecorded: number }>,
  playerTeamMap: Map<number, number>,
): number | null {
  if (
    candidateId != null &&
    pitcherAgg.has(candidateId) &&
    playerTeamMap.get(candidateId) === teamId
  ) {
    return candidateId;
  }
  const starter = lineups.find(
    (l) => l.teamId === teamId && l.isStarter && l.position === 1 && l.playerId != null,
  );
  if (starter?.playerId != null && pitcherAgg.has(starter.playerId)) {
    return starter.playerId;
  }
  let bestId: number | null = null;
  let bestOuts = -1;
  for (const [pid, a] of pitcherAgg) {
    if (playerTeamMap.get(pid) !== teamId) continue;
    if (a.outsRecorded > bestOuts) {
      bestOuts = a.outsRecorded;
      bestId = pid;
    }
  }
  return bestId;
}

async function leagueUsesCoachPitch(conn: ScoringDbConnection, leagueId: number | null | undefined): Promise<boolean> {
  if (leagueId == null) return false;
  const [row] = await conn
    .select({ coachPitch: leagues.coachPitch })
    .from(leagues)
    .where(eq(leagues.id, leagueId))
    .limit(1);
  return row?.coachPitch === true;
}

async function assignPitcherDecisions(
  conn: ScoringDbConnection,
  gameId: number,
  game: any,
  events: any[],
  lineups: any[],
  pitcherAgg: Map<number, { outsRecorded: number }>,
  playerTeamMap: Map<number, number>,
) {
  const homeScore = game.homeScore ?? 0;
  const awayScore = game.awayScore ?? 0;
  if (homeScore === awayScore) return; // tie, no decision

  // Clear any previous decisions for this game (important when re-finalizing / backfilling).
  await conn.update(playerGamePitching)
    .set({ decision: null })
    .where(eq(playerGamePitching.gameId, gameId));

  const winningTeamId = homeScore > awayScore ? game.homeTeamId : game.awayTeamId;
  const losingTeamId = homeScore > awayScore ? game.awayTeamId : game.homeTeamId;

  // Find the scoring event where the winning team took the lead FOR GOOD.
  //
  // Old logic incorrectly overwrote the decision every time the winning team scored while already ahead.
  // This version:
  // - Determines the last point at which the winning team was NOT leading (tied or trailing).
  // - Finds the first scoring event after that point that puts the winning team in the lead.
  //
  // half='top' → away bats, home pitches (curHomePitcher)
  // half='bot' → home bats, away pitches (curAwayPitcher)
  let runH = 0, runA = 0;
  let curHomePitcher: number | null = null; // pitches in top half
  let curAwayPitcher: number | null = null; // pitches in bot half

  // Pass 1: compute the last eventNumber where winning team was NOT leading.
  let lastNotLeadingEvtNum = 0;
  for (const e of events) {
    if (e.half === 'top' && e.pitcherId) curHomePitcher = e.pitcherId;
    if (e.half === 'bot' && e.pitcherId) curAwayPitcher = e.pitcherId;

    const delta = scoreDeltasFromEvent(e);
    runH += delta.home;
    runA += delta.away;

    const winningIsHome = winningTeamId === game.homeTeamId;
    const winningScore = winningIsHome ? runH : runA;
    const losingScore = winningIsHome ? runA : runH;
    if (winningScore <= losingScore) {
      lastNotLeadingEvtNum = e.eventNumber ?? lastNotLeadingEvtNum;
    }
  }

  // Pass 2: find the go-ahead-for-good scoring event and assign pitcher of record.
  runH = 0; runA = 0;
  curHomePitcher = null; curAwayPitcher = null;
  let winPitcherId: number | null = null;
  let losePitcherId: number | null = null;

  for (const e of events) {
    if (e.half === 'top' && e.pitcherId) curHomePitcher = e.pitcherId;
    if (e.half === 'bot' && e.pitcherId) curAwayPitcher = e.pitcherId;

    const prevH = runH, prevA = runA;
    const delta = scoreDeltasFromEvent(e);
    if (delta.home === 0 && delta.away === 0) continue;
    runH += delta.home;
    runA += delta.away;

    // Only consider scoring that occurs strictly after the last not-leading point.
    if ((e.eventNumber ?? 0) <= lastNotLeadingEvtNum) continue;

    const winningIsHome = winningTeamId === game.homeTeamId;
    const prevWinningScore = winningIsHome ? prevH : prevA;
    const prevLosingScore = winningIsHome ? prevA : prevH;
    const nextWinningScore = winningIsHome ? runH : runA;
    const nextLosingScore = winningIsHome ? runA : runH;

    // The go-ahead moment: winning team goes from tied/trailing to leading.
    if (prevWinningScore <= prevLosingScore && nextWinningScore > nextLosingScore) {
      if (winningIsHome) {
        // Home took the lead in bottom half; W goes to home pitcher of record (pitched top), L to away pitcher pitching now.
        winPitcherId = curHomePitcher;
        losePitcherId = curAwayPitcher;
      } else {
        // Away took the lead in top half; W goes to away pitcher of record (pitched bottom), L to home pitcher pitching now.
        winPitcherId = curAwayPitcher;
        losePitcherId = curHomePitcher;
      }
      break;
    }
  }

  // Ensure W/L attach to pitchers who actually threw (lineup P slot can differ from scorer pitcherId).
  winPitcherId = resolvePitcherOfRecord(
    winPitcherId,
    winningTeamId,
    lineups,
    pitcherAgg,
    playerTeamMap,
  );
  losePitcherId = resolvePitcherOfRecord(
    losePitcherId,
    losingTeamId,
    lineups,
    pitcherAgg,
    playerTeamMap,
  );

  if (winPitcherId) {
    await conn.update(playerGamePitching)
      .set({ decision: 'W' })
      .where(and(
        eq(playerGamePitching.gameId, gameId),
        eq(playerGamePitching.playerId, winPitcherId)
      ));
  }
  if (losePitcherId) {
    await conn.update(playerGamePitching)
      .set({ decision: 'L' })
      .where(and(
        eq(playerGamePitching.gameId, gameId),
        eq(playerGamePitching.playerId, losePitcherId)
      ));
  }
}

/* ═══════════════════════════════════════════════════════════════
   Season aggregate recomputation
   ═══════════════════════════════════════════════════════════════ */

export async function recomputeSeasonBatting(seasonId: number, conn: ScoringDbConnection = db) {
  await conn.execute(sql`
    INSERT INTO player_season_batting (
      player_id, team_id, season_id, games, plate_appearances, at_bats,
      hits, singles, doubles, triples, home_runs, rbi, runs, walks, strikeouts,
      hit_by_pitch, stolen_bases, caught_stealing, sacrifice_flies, sacrifice_bunts,
      ground_outs, fly_outs, grounded_into_double_plays,
      intentional_walks, reached_on_error, total_bases,
      bunt_singles, strikeouts_looking, strikeouts_swinging, picked_off,
      fielders_choice, catcher_interference, grounded_into_triple_play,
      batting_avg, on_base_pct, slugging_pct, ops, babip, last_computed_at)
    SELECT
      pgb.player_id, pgb.team_id, l.season_id,
      COUNT(DISTINCT pgb.game_id),
      SUM(pgb.plate_appearances), SUM(pgb.at_bats),
      SUM(pgb.hits), SUM(pgb.singles), SUM(pgb.doubles), SUM(pgb.triples), SUM(pgb.home_runs),
      SUM(pgb.rbi), SUM(pgb.runs), SUM(pgb.walks), SUM(pgb.strikeouts),
      SUM(pgb.hit_by_pitch), SUM(pgb.stolen_bases), SUM(pgb.caught_stealing),
      SUM(pgb.sacrifice_flies), SUM(pgb.sacrifice_bunts),
      COALESCE(SUM(pgb.ground_outs), 0),
      COALESCE(SUM(pgb.fly_outs), 0),
      COALESCE(SUM(pgb.grounded_into_double_plays), 0),
      COALESCE(SUM(pgb.intentional_walks), 0),
      COALESCE(SUM(pgb.reached_on_error), 0),
      COALESCE(SUM(pgb.total_bases), 0),
      COALESCE(SUM(pgb.bunt_singles), 0),
      COALESCE(SUM(pgb.strikeouts_looking), 0),
      COALESCE(SUM(pgb.strikeouts_swinging), 0),
      COALESCE(SUM(pgb.picked_off), 0),
      COALESCE(SUM(pgb.fielders_choice), 0),
      COALESCE(SUM(pgb.catcher_interference), 0),
      COALESCE(SUM(pgb.grounded_into_triple_play), 0),
      -- AVG
      CASE WHEN SUM(pgb.at_bats) > 0
        THEN ROUND(SUM(pgb.hits)::numeric / SUM(pgb.at_bats), 3) ELSE 0 END,
      -- OBP
      CASE WHEN (SUM(pgb.at_bats) + SUM(pgb.walks) + SUM(pgb.hit_by_pitch) + SUM(pgb.sacrifice_flies)) > 0
        THEN ROUND(
          (SUM(pgb.hits) + SUM(pgb.walks) + SUM(pgb.hit_by_pitch))::numeric /
          (SUM(pgb.at_bats) + SUM(pgb.walks) + SUM(pgb.hit_by_pitch) + SUM(pgb.sacrifice_flies)), 3)
        ELSE 0 END,
      -- SLG
      CASE WHEN SUM(pgb.at_bats) > 0
        THEN ROUND(COALESCE(SUM(pgb.total_bases), 0)::numeric / SUM(pgb.at_bats), 3)
        ELSE 0 END,
      -- OPS = OBP + SLG
      CASE WHEN (SUM(pgb.at_bats) + SUM(pgb.walks) + SUM(pgb.hit_by_pitch) + SUM(pgb.sacrifice_flies)) > 0
        THEN ROUND(
          (SUM(pgb.hits) + SUM(pgb.walks) + SUM(pgb.hit_by_pitch))::numeric /
            (SUM(pgb.at_bats) + SUM(pgb.walks) + SUM(pgb.hit_by_pitch) + SUM(pgb.sacrifice_flies)) +
          COALESCE(COALESCE(SUM(pgb.total_bases), 0)::numeric / NULLIF(SUM(pgb.at_bats), 0), 0)
        , 3)
        ELSE 0 END,
      -- BABIP = (H - HR) / (AB - SO - HR + SF)
      CASE WHEN (SUM(pgb.at_bats) - SUM(pgb.strikeouts) - SUM(pgb.home_runs) + SUM(pgb.sacrifice_flies)) > 0
        THEN ROUND(
          (SUM(pgb.hits) - SUM(pgb.home_runs))::numeric /
          (SUM(pgb.at_bats) - SUM(pgb.strikeouts) - SUM(pgb.home_runs) + SUM(pgb.sacrifice_flies)), 3)
        ELSE NULL END,
      NOW()
    FROM player_game_batting pgb
    JOIN games g ON pgb.game_id = g.id
    JOIN leagues l ON g.league_id = l.id
    WHERE l.season_id = ${seasonId} AND g.is_finalized = true
      AND (
        g.playoff_series_id IS NULL
        OR EXISTS (
          SELECT 1 FROM seasons s
          WHERE s.id = l.season_id AND s.season_kind = 'playoff'
        )
      )
    GROUP BY pgb.player_id, pgb.team_id, l.season_id
    ON CONFLICT (player_id, team_id, season_id) DO UPDATE SET
      games = EXCLUDED.games,
      plate_appearances = EXCLUDED.plate_appearances,
      at_bats = EXCLUDED.at_bats,
      hits = EXCLUDED.hits,
      singles = EXCLUDED.singles,
      doubles = EXCLUDED.doubles,
      triples = EXCLUDED.triples,
      home_runs = EXCLUDED.home_runs,
      rbi = EXCLUDED.rbi,
      runs = EXCLUDED.runs,
      walks = EXCLUDED.walks,
      strikeouts = EXCLUDED.strikeouts,
      hit_by_pitch = EXCLUDED.hit_by_pitch,
      stolen_bases = EXCLUDED.stolen_bases,
      caught_stealing = EXCLUDED.caught_stealing,
      sacrifice_flies = EXCLUDED.sacrifice_flies,
      sacrifice_bunts = EXCLUDED.sacrifice_bunts,
      ground_outs = EXCLUDED.ground_outs,
      fly_outs = EXCLUDED.fly_outs,
      grounded_into_double_plays = EXCLUDED.grounded_into_double_plays,
      intentional_walks = EXCLUDED.intentional_walks,
      reached_on_error = EXCLUDED.reached_on_error,
      total_bases = EXCLUDED.total_bases,
      bunt_singles = EXCLUDED.bunt_singles,
      strikeouts_looking = EXCLUDED.strikeouts_looking,
      strikeouts_swinging = EXCLUDED.strikeouts_swinging,
      picked_off = EXCLUDED.picked_off,
      fielders_choice = EXCLUDED.fielders_choice,
      catcher_interference = EXCLUDED.catcher_interference,
      grounded_into_triple_play = EXCLUDED.grounded_into_triple_play,
      batting_avg = EXCLUDED.batting_avg,
      on_base_pct = EXCLUDED.on_base_pct,
      slugging_pct = EXCLUDED.slugging_pct,
      ops = EXCLUDED.ops,
      babip = EXCLUDED.babip,
      last_computed_at = NOW()
  `);
  await conn.execute(sql`
    DELETE FROM player_season_batting psb
    WHERE psb.season_id = ${seasonId}
      AND NOT EXISTS (
        SELECT 1
        FROM player_game_batting pgb
        JOIN games g ON pgb.game_id = g.id
        JOIN leagues l ON g.league_id = l.id
        WHERE l.season_id = psb.season_id
          AND g.is_finalized = true
      AND (
        g.playoff_series_id IS NULL
        OR EXISTS (
          SELECT 1 FROM seasons s
          WHERE s.id = l.season_id AND s.season_kind = 'playoff'
        )
      )
          AND pgb.player_id = psb.player_id
          AND pgb.team_id = psb.team_id
      )
  `);
}

export async function recomputeSeasonPitching(seasonId: number, conn: ScoringDbConnection = db) {
  // IP is stored in baseball notation (7.1 = 7⅓ innings, 6.2 = 6⅔).
  // We must convert to total outs before summing, then convert back.
  // total_outs = TRUNC(ip)*3 + ROUND((ip - TRUNC(ip))*10)
  // ip_display  = TRUNC(total_outs/3) + (total_outs%3)*0.1
  // For rate stats: actual_innings = total_outs / 3.0
  await conn.execute(sql`
    WITH pitcher_agg AS (
      SELECT
        pgp.player_id, pgp.team_id, l.season_id,
        COUNT(DISTINCT pgp.game_id) AS games,
        COUNT(DISTINCT CASE WHEN pgp.is_starter THEN pgp.game_id END) AS games_started,
        COALESCE(SUM(CASE WHEN pgp.decision = 'W' THEN 1 ELSE 0 END), 0) AS wins,
        COALESCE(SUM(CASE WHEN pgp.decision = 'L' THEN 1 ELSE 0 END), 0) AS losses,
        COALESCE(SUM(CASE WHEN pgp.decision = 'S' THEN 1 ELSE 0 END), 0) AS saves,
        SUM(
          TRUNC(pgp.innings_pitched::numeric) * 3 +
          ROUND((pgp.innings_pitched::numeric - TRUNC(pgp.innings_pitched::numeric)) * 10)
        ) AS total_outs,
        SUM(pgp.hits_allowed) AS hits_allowed,
        SUM(pgp.runs_allowed) AS runs_allowed,
        SUM(pgp.earned_runs) AS earned_runs,
        SUM(pgp.walks_allowed) AS walks_allowed,
        SUM(pgp.strikeouts) AS strikeouts,
        SUM(pgp.home_runs_allowed) AS home_runs_allowed,
        SUM(pgp.hit_batters) AS hit_batters,
        SUM(pgp.wild_pitches) AS wild_pitches,
        COALESCE(SUM(pgp.batters_faced), 0) AS batters_faced,
        COALESCE(SUM(pgp.balks), 0) AS balks,
        COALESCE(SUM(pgp.intentional_walks), 0) AS intentional_walks,
        COALESCE(SUM(pgp.ground_outs), 0) AS ground_outs,
        COALESCE(SUM(pgp.fly_outs), 0) AS fly_outs,
        COALESCE(SUM(pgp.holds), 0) AS holds,
        COALESCE(SUM(pgp.save_opportunities), 0) AS save_opportunities,
        COALESCE(SUM(pgp.blown_saves), 0) AS blown_saves,
        COALESCE(SUM(pgp.complete_games), 0) AS complete_games,
        SUM(pgp.game_score) AS game_score_sum,
        COALESCE(SUM(pgp.quality_starts), 0) AS quality_starts,
        COALESCE(SUM(pgp.shutouts), 0) AS shutouts,
        COALESCE(SUM(pgp.inherited_runners), 0) AS inherited_runners,
        COALESCE(SUM(pgp.inherited_runners_scored), 0) AS inherited_runners_scored,
        COALESCE(SUM(pgp.strikeouts_looking), 0) AS strikeouts_looking,
        COALESCE(SUM(pgp.strikeouts_swinging), 0) AS strikeouts_swinging,
        COALESCE(SUM(pgp.balls), 0) AS balls,
        COALESCE(SUM(pgp.strikes), 0) AS strikes,
        COALESCE(SUM(pgp.first_pitch_strikes), 0) AS first_pitch_strikes,
        COALESCE(SUM(pgp.first_pitch_total), 0) AS first_pitch_total
      FROM player_game_pitching pgp
      JOIN games g ON pgp.game_id = g.id
      JOIN leagues l ON g.league_id = l.id
      WHERE l.season_id = ${seasonId} AND g.is_finalized = true
      AND (
        g.playoff_series_id IS NULL
        OR EXISTS (
          SELECT 1 FROM seasons s
          WHERE s.id = l.season_id AND s.season_kind = 'playoff'
        )
      )
      GROUP BY pgp.player_id, pgp.team_id, l.season_id
    )
    INSERT INTO player_season_pitching (
      player_id, team_id, season_id, games, games_started,
      wins, losses, saves,
      innings_pitched, hits_allowed, runs_allowed, earned_runs, walks_allowed,
      strikeouts, home_runs_allowed, hit_batters, wild_pitches,
      batters_faced, balks, intentional_walks, ground_outs, fly_outs,
      holds, save_opportunities, blown_saves, complete_games, game_score,
      quality_starts, shutouts, inherited_runners, inherited_runners_scored,
      strikeouts_looking, strikeouts_swinging,
      balls, strikes,
      first_pitch_strikes, first_pitch_total,
      era, whip, strikeout_rate, walk_rate, fip, k9, bb9, h9, babip,
      last_computed_at)
    SELECT
      player_id, team_id, season_id, games, games_started, wins, losses, saves,
      -- Convert total_outs back to baseball IP notation
      TRUNC(total_outs / 3) + (total_outs % 3) * 0.1,
      hits_allowed, runs_allowed, earned_runs, walks_allowed,
      strikeouts, home_runs_allowed, hit_batters, wild_pitches,
      batters_faced, balks, intentional_walks, ground_outs, fly_outs,
      holds, save_opportunities, blown_saves, complete_games,
      CASE WHEN games > 0 THEN ROUND(game_score_sum::numeric / games, 0)::int ELSE NULL END,
      quality_starts, shutouts, inherited_runners, inherited_runners_scored,
      strikeouts_looking, strikeouts_swinging,
      balls, strikes,
      first_pitch_strikes, first_pitch_total,
      -- ERA = ER * 27 / total_outs  (equivalent to ER * 9 / actual_IP)
      CASE WHEN total_outs > 0
        THEN ROUND(earned_runs::numeric * 27 / total_outs, 2) ELSE 0 END,
      -- WHIP = (BB + H) * 3 / total_outs
      CASE WHEN total_outs > 0
        THEN ROUND((walks_allowed + hits_allowed)::numeric * 3 / total_outs, 2) ELSE 0 END,
      -- K rate (K/9) = K * 27 / total_outs
      CASE WHEN total_outs > 0
        THEN ROUND(strikeouts::numeric * 27 / total_outs, 1) ELSE 0 END,
      -- BB rate (BB/9) = BB * 27 / total_outs
      CASE WHEN total_outs > 0
        THEN ROUND(walks_allowed::numeric * 27 / total_outs, 1) ELSE 0 END,
      -- FIP = (13*HR + 3*(BB+HBP) - 2*K) * 3 / total_outs + 3.10
      CASE WHEN total_outs > 0
        THEN ROUND(
          (13 * home_runs_allowed + 3 * (walks_allowed + hit_batters) - 2 * strikeouts)::numeric
          * 3 / total_outs + 3.10, 2) ELSE NULL END,
      -- K/9 (same as strikeout_rate)
      CASE WHEN total_outs > 0
        THEN ROUND(strikeouts::numeric * 27 / total_outs, 1) ELSE 0 END,
      -- BB/9 (same as walk_rate)
      CASE WHEN total_outs > 0
        THEN ROUND(walks_allowed::numeric * 27 / total_outs, 1) ELSE 0 END,
      -- H/9
      CASE WHEN total_outs > 0
        THEN ROUND(hits_allowed::numeric * 27 / total_outs, 1) ELSE 0 END,
      -- BABIP = (H - HR) / (BF - K - HR - BB - HBP)
      CASE WHEN (batters_faced - strikeouts - home_runs_allowed - walks_allowed - hit_batters) > 0
        THEN ROUND(
          (hits_allowed - home_runs_allowed)::numeric /
          (batters_faced - strikeouts - home_runs_allowed - walks_allowed - hit_batters), 3)
        ELSE NULL END,
      NOW()
    FROM pitcher_agg
    ON CONFLICT (player_id, team_id, season_id) DO UPDATE SET
      games = EXCLUDED.games,
      games_started = EXCLUDED.games_started,
      wins = EXCLUDED.wins,
      losses = EXCLUDED.losses,
      saves = EXCLUDED.saves,
      innings_pitched = EXCLUDED.innings_pitched,
      hits_allowed = EXCLUDED.hits_allowed,
      runs_allowed = EXCLUDED.runs_allowed,
      earned_runs = EXCLUDED.earned_runs,
      walks_allowed = EXCLUDED.walks_allowed,
      strikeouts = EXCLUDED.strikeouts,
      home_runs_allowed = EXCLUDED.home_runs_allowed,
      hit_batters = EXCLUDED.hit_batters,
      wild_pitches = EXCLUDED.wild_pitches,
      batters_faced = EXCLUDED.batters_faced,
      balks = EXCLUDED.balks,
      intentional_walks = EXCLUDED.intentional_walks,
      ground_outs = EXCLUDED.ground_outs,
      fly_outs = EXCLUDED.fly_outs,
      holds = EXCLUDED.holds,
      save_opportunities = EXCLUDED.save_opportunities,
      blown_saves = EXCLUDED.blown_saves,
      complete_games = EXCLUDED.complete_games,
      game_score = EXCLUDED.game_score,
      quality_starts = EXCLUDED.quality_starts,
      shutouts = EXCLUDED.shutouts,
      inherited_runners = EXCLUDED.inherited_runners,
      inherited_runners_scored = EXCLUDED.inherited_runners_scored,
      strikeouts_looking = EXCLUDED.strikeouts_looking,
      strikeouts_swinging = EXCLUDED.strikeouts_swinging,
      balls = EXCLUDED.balls,
      strikes = EXCLUDED.strikes,
      first_pitch_strikes = EXCLUDED.first_pitch_strikes,
      first_pitch_total = EXCLUDED.first_pitch_total,
      era = EXCLUDED.era,
      whip = EXCLUDED.whip,
      strikeout_rate = EXCLUDED.strikeout_rate,
      walk_rate = EXCLUDED.walk_rate,
      fip = EXCLUDED.fip,
      k9 = EXCLUDED.k9,
      bb9 = EXCLUDED.bb9,
      h9 = EXCLUDED.h9,
      babip = EXCLUDED.babip,
      last_computed_at = NOW()
  `);
  await conn.execute(sql`
    DELETE FROM player_season_pitching psp
    WHERE psp.season_id = ${seasonId}
      AND NOT EXISTS (
        SELECT 1
        FROM player_game_pitching pgp
        JOIN games g ON pgp.game_id = g.id
        JOIN leagues l ON g.league_id = l.id
        WHERE l.season_id = psp.season_id
          AND g.is_finalized = true
      AND (
        g.playoff_series_id IS NULL
        OR EXISTS (
          SELECT 1 FROM seasons s
          WHERE s.id = l.season_id AND s.season_kind = 'playoff'
        )
      )
          AND pgp.player_id = psp.player_id
          AND pgp.team_id = psp.team_id
      )
  `);
}

export async function recomputeSeasonFielding(seasonId: number, conn: ScoringDbConnection = db) {
  await conn.execute(sql`
    WITH fielding_agg AS (
      SELECT
        pgf.player_id,
        pgf.team_id,
        l.season_id,
        COUNT(DISTINCT pgf.game_id) AS games,
        SUM(
          TRUNC(COALESCE(pgf.innings, 0)::numeric) * 3 +
          ROUND((COALESCE(pgf.innings, 0)::numeric - TRUNC(COALESCE(pgf.innings, 0)::numeric)) * 10)
        ) AS total_outs,
        SUM(pgf.putouts) AS putouts,
        SUM(pgf.assists) AS assists,
        SUM(pgf.errors) AS errors,
        SUM(pgf.double_plays) AS double_plays,
        SUM(pgf.triple_plays) AS triple_plays,
        SUM(pgf.passed_balls) AS passed_balls,
        SUM(pgf.catcher_stolen_bases) AS catcher_stolen_bases,
        SUM(pgf.catcher_caught_stealing) AS catcher_caught_stealing,
        SUM(pgf.pickoffs) AS pickoffs
      FROM player_game_fielding pgf
      JOIN games g ON pgf.game_id = g.id
      JOIN leagues l ON g.league_id = l.id
      WHERE l.season_id = ${seasonId} AND g.is_finalized = true
      AND (
        g.playoff_series_id IS NULL
        OR EXISTS (
          SELECT 1 FROM seasons s
          WHERE s.id = l.season_id AND s.season_kind = 'playoff'
        )
      )
      GROUP BY pgf.player_id, pgf.team_id, l.season_id
    )
    INSERT INTO player_season_fielding (player_id, team_id, season_id, games,
      innings, putouts, assists, errors, double_plays, triple_plays,
      passed_balls, catcher_stolen_bases, catcher_caught_stealing, pickoffs,
      fielding_pct, last_computed_at)
    SELECT
      player_id, team_id, season_id, games,
      TRUNC(total_outs / 3) + (total_outs % 3) * 0.1,
      putouts, assists, errors,
      double_plays, triple_plays,
      passed_balls, catcher_stolen_bases,
      catcher_caught_stealing, pickoffs,
      CASE WHEN (putouts + assists + errors) > 0
        THEN ROUND((putouts + assists)::numeric / (putouts + assists + errors), 3)
        ELSE 1.000 END,
      NOW()
    FROM fielding_agg
    ON CONFLICT (player_id, team_id, season_id) DO UPDATE SET
      games = EXCLUDED.games,
      innings = EXCLUDED.innings,
      putouts = EXCLUDED.putouts,
      assists = EXCLUDED.assists,
      errors = EXCLUDED.errors,
      double_plays = EXCLUDED.double_plays,
      triple_plays = EXCLUDED.triple_plays,
      passed_balls = EXCLUDED.passed_balls,
      catcher_stolen_bases = EXCLUDED.catcher_stolen_bases,
      catcher_caught_stealing = EXCLUDED.catcher_caught_stealing,
      pickoffs = EXCLUDED.pickoffs,
      fielding_pct = EXCLUDED.fielding_pct,
      last_computed_at = NOW()
  `);
  await conn.execute(sql`
    DELETE FROM player_season_fielding psf
    WHERE psf.season_id = ${seasonId}
      AND NOT EXISTS (
        SELECT 1
        FROM player_game_fielding pgf
        JOIN games g ON pgf.game_id = g.id
        JOIN leagues l ON g.league_id = l.id
        WHERE l.season_id = psf.season_id
          AND g.is_finalized = true
      AND (
        g.playoff_series_id IS NULL
        OR EXISTS (
          SELECT 1 FROM seasons s
          WHERE s.id = l.season_id AND s.season_kind = 'playoff'
        )
      )
          AND pgf.player_id = psf.player_id
          AND pgf.team_id = psf.team_id
      )
  `);
}

export async function recomputeStandings(leagueId: number, conn: ScoringDbConnection = db) {
  const finalGames: Array<{
    homeTeamId: number;
    awayTeamId: number;
    homeScore: number | null;
    awayScore: number | null;
  }> = await conn
    .select(standingsFinalGameSelect)
    .from(games)
    .where(and(
      eq(games.leagueId, leagueId),
      eq(games.isFinalized, true),
      sql`(
        ${games.playoffSeriesId} IS NULL
        OR EXISTS (
          SELECT 1 FROM leagues l
          JOIN seasons s ON s.id = l.season_id
          WHERE l.id = ${leagueId} AND s.season_kind = 'playoff'
        )
      )`,
    ));

  const leagueTeams = await conn.execute(
    sql`SELECT t.id FROM teams t JOIN league_teams lt ON lt.team_id = t.id WHERE lt.league_id = ${leagueId}`
  );
  const teamIds = rowsFromExecute<{ id: number }>(leagueTeams).map((r) => r.id);

  if (teamIds.length === 0) {
    const gameTeams = new Set<number>();
    for (const g of finalGames) {
      gameTeams.add(g.homeTeamId);
      gameTeams.add(g.awayTeamId);
    }
    teamIds.push(...gameTeams);
  }

  const teamStats = new Map<number, { wins: number; losses: number; ties: number; rs: number; ra: number }>();
  for (const tid of teamIds) {
    teamStats.set(tid, { wins: 0, losses: 0, ties: 0, rs: 0, ra: 0 });
  }

  for (const g of finalGames) {
    const hs = g.homeScore ?? 0;
    const as_ = g.awayScore ?? 0;
    const home = teamStats.get(g.homeTeamId);
    const away = teamStats.get(g.awayTeamId);

    if (home) {
      home.rs += hs; home.ra += as_;
      if (hs > as_) home.wins++; else if (hs < as_) home.losses++; else home.ties++;
    }
    if (away) {
      away.rs += as_; away.ra += hs;
      if (as_ > hs) away.wins++; else if (as_ < hs) away.losses++; else away.ties++;
    }
  }

  let bestWins = 0, bestLosses = 0;
  for (const [, s] of teamStats) {
    const wp = (s.wins + s.losses) > 0 ? s.wins / (s.wins + s.losses) : 0;
    const bestWp = (bestWins + bestLosses) > 0 ? bestWins / (bestWins + bestLosses) : 0;
    if (wp > bestWp || (wp === bestWp && s.wins > bestWins)) {
      bestWins = s.wins; bestLosses = s.losses;
    }
  }

  for (const [teamId, s] of teamStats) {
    const gamesPlayed = s.wins + s.losses + s.ties;
    const winPct = gamesPlayed > 0 ? (s.wins / (s.wins + s.losses || 1)).toFixed(3) : '0.000';
    const gb = ((bestWins - s.wins) + (s.losses - bestLosses)) / 2;

    await conn
      .insert(standings)
      .values({
        leagueId, teamId,
        wins: s.wins, losses: s.losses, ties: s.ties,
        gamesPlayed, runsScored: s.rs, runsAllowed: s.ra,
        winPct, gamesBehind: gb === 0 ? '0' : gb.toFixed(1),
        lastComputedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [standings.leagueId, standings.teamId],
        set: {
          wins: s.wins, losses: s.losses, ties: s.ties,
          gamesPlayed, runsScored: s.rs, runsAllowed: s.ra,
          winPct, gamesBehind: gb === 0 ? '0' : gb.toFixed(1),
          lastComputedAt: new Date(),
        },
      });
  }

  // A club removed from the age group must leave the table. Upserts alone keep the old row.
  const keepIds = [...teamStats.keys()];
  if (keepIds.length === 0) {
    await conn.delete(standings).where(eq(standings.leagueId, leagueId));
    return;
  }
  const stale: Array<{ id: number }> = await conn
    .select({ id: standings.id })
    .from(standings)
    .where(and(eq(standings.leagueId, leagueId), notInArray(standings.teamId, keepIds)));
  if (stale.length > 0) {
    await conn.delete(standings).where(inArray(standings.id, stale.map((row) => row.id)));
  }
}
