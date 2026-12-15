import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { db } from '../../db/index.js';
import {
  games,
  gameEvents,
  gameLineups,
  playerSeasons,
  players,
  teams,
  licenses,
  leagues,
  seasons,
  playerSeasonBatting,
  playerGameFielding,
} from '../../db/schema/index.js';
import { eq, ne, and, or, asc, desc, gt, max, sql, inArray } from 'drizzle-orm';
import type { InferSelectModel } from 'drizzle-orm';
import { getIO } from '../../app.js';
import { finalizeGame, finalizeGameInTransaction, FinalizeGameError } from '../../services/finalize-game.js';
import { firstRowFromExecute } from '../../lib/pg-result.js';
import { gamesTableHasOfficialColumns } from '../../lib/games-official-columns.js';
import { slugify } from '../../utils/slugify.js';
import { lockScoringGame } from '../../lib/scoring-game-lock.js';
import { gameTransitionError } from '../../lib/game-lifecycle.js';
import {
  applyEvent,
  defaultRunnerScoredReasons,
  inferBattingRunnerActors,
  initialGameState,
  isNumberedFielder,
  isKnownEventType,
  isPlateAppearanceEvent,
  lineupRulesForSeason,
  reduceGameState,
  validateLineupEntries,
  type EventType,
  type GameEvent,
  type GameState,
  type LineupRules,
} from '@lbss/shared';
import { getSeasonsColumnFlagsCached } from '../../lib/seasons-playoff-columns-cache.js';
import { isStatistician } from '../../lib/statistician-guards.js';

/** JSONB array columns — normalize without `as any` on DB rows. */
function jsonbNumberArray(v: unknown): number[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => Number(x)).filter((n) => Number.isFinite(n));
}

async function lineupRulesForLeague(leagueId: number, conn: any = db): Promise<LineupRules> {
  const flags = await getSeasonsColumnFlagsCached();
  if (!flags.hasLeagueLevel) return lineupRulesForSeason('adult', null);
  const [row] = await conn
    .select({ leagueLevel: seasons.leagueLevel, youthRules: seasons.youthRules })
    .from(leagues)
    .innerJoin(seasons, eq(seasons.id, leagues.seasonId))
    .where(eq(leagues.id, leagueId))
    .limit(1);
  return lineupRulesForSeason(row?.leagueLevel, row?.youthRules);
}

function jsonbStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => String(x));
}

function uniqueNumberArray(v: unknown): number[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.map((x) => Number(x)).filter((n) => Number.isFinite(n)))];
}

function normalizeHalf(h: string | undefined): 'top' | 'bot' {
  const s = String(h ?? 'top').trim().toLowerCase();
  if (s === 'bottom' || s === 'bot') return 'bot';
  return 'top';
}

/** Same rules as PUT /event — keeps box score / state from bad client payloads. */
function normalizeIncomingRunScoring(body: {
  eventType?: string;
  runsScored?: number;
  runnersScored?: number[];
  runnerScoredReasons?: string[];
}):
  | { ok: true; runsScored: number; runnersScored: number[]; runnerScoredReasons: string[] }
  | { ok: false; message: string } {
  const rs = Array.isArray(body.runnersScored) ? body.runnersScored.map(Number).filter((n) => !Number.isNaN(n)) : [];
  const rr = Array.isArray(body.runnerScoredReasons) ? body.runnerScoredReasons.map(String) : [];
  const runsScored = Number(body.runsScored ?? 0);

  if (rr.length !== 0 && rr.length !== rs.length) {
    return { ok: false, message: 'runnerScoredReasons length must match runnersScored length (or be empty)' };
  }
  if (new Set(rs).size !== rs.length) {
    return { ok: false, message: 'The same runner cannot score more than once on one event' };
  }
  if (rs.length !== runsScored) {
    return { ok: false, message: `runsScored (${runsScored}) must equal runnersScored length (${rs.length})` };
  }
  const runnerScoredReasons = rr.length === 0 && rs.length > 0
    ? defaultRunnerScoredReasons(String(body.eventType ?? ''), rs.length)
    : rr;
  return { ok: true, runsScored, runnersScored: rs, runnerScoredReasons };
}

function duplicateBaseRunnerMessage(bases: Array<number | null | undefined>): string | null {
  const seen = new Set<number>();
  for (const raw of bases) {
    if (raw == null) continue;
    const id = Number(raw);
    if (!Number.isFinite(id)) return 'Base runner IDs must be valid numbers';
    if (seen.has(id)) return 'The same runner cannot occupy multiple bases';
    seen.add(id);
  }
  return null;
}

function validateScoringEventPayload(
  payload: {
    eventType?: string;
    inning?: number;
    half?: string;
    outsRecorded?: number;
    runsScored?: number;
    eventDetail?: string | null;
    runnersScored?: number[];
    runnerScoredReasons?: string[];
    runnerFirstId?: number | null;
    runnerSecondId?: number | null;
    runnerThirdId?: number | null;
    errorFielderIds?: number[];
    errorsOnPlay?: number;
    putoutFielderIds?: number[];
  },
  options?: { expectedState?: GameState; strictState?: boolean; requirePickoffPutout?: boolean },
): { ok: true; normalizedErrorsOnPlay: number } | { ok: false; message: string } {
  const eventType = String(payload.eventType ?? '').trim();
  if (!eventType || !isKnownEventType(eventType)) return { ok: false, message: `Unknown event type: ${eventType || '(empty)'}` };
  if (eventType === 'substitution') {
    return { ok: false, message: 'Use the substitution endpoint so lineup state and event log stay synchronized' };
  }

  const inning = Math.max(1, Math.floor(Number(payload.inning ?? options?.expectedState?.inning ?? 1)) || 1);
  const half = normalizeHalf(payload.half);
  if (options?.strictState && options.expectedState) {
    if (inning !== options.expectedState.inning || half !== options.expectedState.half) {
      return { ok: false, message: `Event inning/half (${half} ${inning}) does not match current state (${options.expectedState.half} ${options.expectedState.inning})` };
    }
  }

  const outsRecorded = Number(payload.outsRecorded ?? 0);
  if (!Number.isInteger(outsRecorded) || outsRecorded < 0 || outsRecorded > 3) {
    return { ok: false, message: 'outsRecorded must be an integer between 0 and 3' };
  }
  if (options?.strictState && options.expectedState && eventType !== 'end_half_inning' && options.expectedState.outs + outsRecorded > 3) {
    return { ok: false, message: 'outsRecorded would exceed three outs in the half-inning' };
  }
  if (options?.strictState && options.expectedState && eventType === 'end_half_inning') {
    const expectedOuts = Math.max(0, 3 - options.expectedState.outs);
    const runLimitEnd = outsRecorded === 0;
    if (!runLimitEnd && outsRecorded !== expectedOuts) {
      return { ok: false, message: `end_half_inning must record exactly ${expectedOuts} out${expectedOuts === 1 ? '' : 's'}` };
    }
    if (Number(payload.runsScored ?? 0) !== 0) {
      return { ok: false, message: 'end_half_inning cannot score runs' };
    }
    if (payload.runnerFirstId != null || payload.runnerSecondId != null || payload.runnerThirdId != null) {
      return { ok: false, message: 'end_half_inning must clear the bases' };
    }
  }
  if (eventType === 'pitch') {
    const detail = payload.eventDetail?.toLowerCase();
    if (!detail || !['ball', 'strike', 'called_strike', 'swinging_strike', 'foul'].includes(detail) ||
        outsRecorded !== 0 || Number(payload.runsScored ?? 0) !== 0) {
      return { ok: false, message: 'A pitch needs a valid result and cannot record runs or outs' };
    }
    const state = options?.expectedState;
    if (state && ((detail === 'ball' && state.balls >= 3) ||
        (detail.endsWith('strike') && state.strikes >= 2))) {
      return { ok: false, message: 'Record the walk or strikeout as the result of the at-bat' };
    }
  }
  if (eventType === 'place_runner_second') {
    if (outsRecorded !== 0) {
      return { ok: false, message: 'place_runner_second must record zero outs' };
    }
    if (Number(payload.runsScored ?? 0) !== 0) {
      return { ok: false, message: 'place_runner_second cannot score runs' };
    }
    const r2 = payload.runnerSecondId;
    if (r2 == null || !Number.isFinite(Number(r2))) {
      return { ok: false, message: 'place_runner_second requires runnerSecondId (runner on second base)' };
    }
  }
  if (eventType === 'double_play') {
    if (outsRecorded !== 2) return { ok: false, message: 'double_play must record exactly two outs' };
    if (options?.strictState && options.expectedState && options.expectedState.outs > 1) {
      return { ok: false, message: 'double_play is not possible with two outs already recorded' };
    }
  }
  if (eventType === 'triple_play') {
    if (outsRecorded !== 3) return { ok: false, message: 'triple_play must record exactly three outs' };
    if (options?.strictState && options.expectedState && options.expectedState.outs !== 0) {
      return { ok: false, message: 'triple_play is only possible with no outs' };
    }
  }
  if (options?.requirePickoffPutout && eventType === 'picked_off') {
    const putouts = Array.isArray(payload.putoutFielderIds) ? payload.putoutFielderIds : [];
    const hasPutout = putouts.some((id) => Number.isFinite(Number(id)) && Number(id) > 0);
    if (!hasPutout) {
      return { ok: false, message: 'A pickoff needs the fielder who recorded the putout' };
    }
  }

  const baseErr = duplicateBaseRunnerMessage([payload.runnerFirstId, payload.runnerSecondId, payload.runnerThirdId]);
  if (baseErr) return { ok: false, message: baseErr };

  const runNorm = normalizeIncomingRunScoring(payload);
  if (!runNorm.ok) return { ok: false, message: runNorm.message };

  const uniqueErrors = uniqueNumberArray(payload.errorFielderIds);
  const providedErrors = Number(payload.errorsOnPlay ?? 0);
  const normalizedErrorsOnPlay = uniqueErrors.length > 0 ? uniqueErrors.length : Math.max(0, Math.floor(providedErrors) || 0);
  if (uniqueErrors.length > 0 && providedErrors !== 0 && providedErrors !== uniqueErrors.length) {
    return { ok: false, message: 'errorsOnPlay must match unique errorFielderIds length' };
  }

  return { ok: true, normalizedErrorsOnPlay };
}

function toSharedGameEvent(row: any): GameEvent {
  return {
    id: Number(row.id ?? 0),
    gameId: Number(row.gameId ?? 0),
    eventNumber: Number(row.eventNumber ?? 0),
    inning: Number(row.inning ?? 1),
    half: normalizeHalf(row.half),
    batterId: row.batterId ?? null,
    pitcherId: row.pitcherId ?? null,
    eventType: String(row.eventType ?? 'other') as EventType,
    eventDetail: row.eventDetail ?? null,
    rbi: Number(row.rbi ?? 0),
    runsScored: Number(row.runsScored ?? 0),
    outsRecorded: Number(row.outsRecorded ?? 0),
    errorsOnPlay: Number(row.errorsOnPlay ?? 0),
    balls: Number(row.balls ?? 0),
    strikes: Number(row.strikes ?? 0),
    runnerFirstId: row.runnerFirstId ?? null,
    runnerSecondId: row.runnerSecondId ?? null,
    runnerThirdId: row.runnerThirdId ?? null,
    runnersScored: jsonbNumberArray(row.runnersScored),
    isDeleted: Boolean(row.isDeleted),
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt ?? ''),
    createdBy: row.createdBy ?? null,
  };
}

export function computeGameState(events: any[]): GameState {
  return reduceGameState(events.map(toSharedGameEvent));
}

type StoredGameEvent = typeof gameEvents.$inferSelect;

/** Snapshot-based runner fields can otherwise silently reintroduce a removed runner. */
function unavailableRunners(event: GameEvent, state: GameState): number[] {
  if (['pitch', 'substitution', 'adjust_score', 'end_half_inning', 'place_runner_second'].includes(event.eventType)) return [];
  const eligible = new Set([state.bases.first, state.bases.second, state.bases.third]);
  if (isPlateAppearanceEvent(event.eventType)) eligible.add(event.batterId);
  return [...new Set([event.runnerFirstId, event.runnerSecondId, event.runnerThirdId, ...event.runnersScored])]
    .filter((id): id is number => id != null && !eligible.has(id)).sort((a, b) => a - b);
}

function scoringTimelineIssues(events: StoredGameEvent[], from: number) {
  const issues = new Map<number, string[]>();
  let state = initialGameState();
  for (const row of events) {
    const event = toSharedGameEvent(row);
    const reasons: string[] = [];
    if (event.eventNumber >= from && event.eventType !== 'substitution') {
      const validation = validateScoringEventPayload({
        ...event,
        runnerScoredReasons: jsonbStringArray(row.runnerScoredReasons),
        errorFielderIds: uniqueNumberArray(row.errorFielderIds),
      }, { expectedState: state, strictState: true });
      if (!validation.ok) reasons.push(validation.message);
      for (const id of unavailableRunners(event, state)) {
        reasons.push(`A runner recorded on this play (player ID ${id}) is no longer available on the bases`);
      }
      if (event.runnersScored.some((id) => [event.runnerFirstId, event.runnerSecondId, event.runnerThirdId].includes(id))) {
        reasons.push('A runner who scored is still on base after the play');
      }
    }
    const next = applyEvent(state, event);
    if (event.eventNumber >= from && (next.homeScore < 0 || next.awayScore < 0)) {
      reasons.push('A team’s score would be negative');
    }
    if (reasons.length > 0) issues.set(row.eventNumber, reasons);
    state = next;
  }
  return { issues, state };
}

/** Permit old irregular records to remain, but never make a later play newly invalid. */
function validateCorrection(before: StoredGameEvent[], after: StoredGameEvent[], eventNumber: number) {
  const replay = scoringTimelineIssues(after, eventNumber);
  const oldIssues = replay.issues.size ? scoringTimelineIssues(before, eventNumber).issues : undefined;
  const oldActors = inferBattingRunnerActors(before);
  const newActors = inferBattingRunnerActors(after);
  for (const row of after) {
    const number = row.eventNumber;
    if (number < eventNumber) continue;
    const newIssue = replay.issues.get(number)?.find((reason) => !oldIssues?.get(number)?.includes(reason));
    // A later CS or pickoff can have the same valid, empty base snapshot even when
    // removing an earlier play changes which runner the stat line would credit.
    const actorChanged = number > eventNumber && oldActors.get(row.id) !== newActors.get(row.id);
    const message = newIssue ?? (actorChanged ? 'The runner credited for this baserunning play would change' : undefined);
    if (message) {
      throw new ScoringAbortReply(number === eventNumber ? 400 : 409, `Play #${number}: ${message}. ${number === eventNumber
        ? 'Check the correction and try again.'
        : 'This play conflicts with the correction. No changes were saved.'}`);
    }
  }
  return replay.state;
}

async function clearRedoTail(gameId: number, conn: any = db) {
  const [activeTail] = await conn
    .select({ maxNum: max(gameEvents.eventNumber) })
    .from(gameEvents)
    .where(and(eq(gameEvents.gameId, gameId), eq(gameEvents.isDeleted, false)));
  const activeTailEventNumber = Number(activeTail?.maxNum ?? 0);
  await conn
    .delete(gameEvents)
    .where(and(
      eq(gameEvents.gameId, gameId),
      eq(gameEvents.isDeleted, true),
      sql`${gameEvents.eventNumber} > ${activeTailEventNumber}`,
    ));
}

/** Thrown inside a transaction to return a non-500 response after rollback. */
class ScoringAbortReply extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'ScoringAbortReply';
  }
}

function pgUniqueViolationCode(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === '23505' || e?.cause?.code === '23505';
}

// The pre-handler runs before a write can wait for another scorer or a finalization.
// Recheck permissions inside the same transaction that changes the book.
async function lockBookForWrite(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  gameId: number,
  scorer: boolean,
) {
  if (!Number.isSafeInteger(gameId) || gameId <= 0 || gameId > 2147483647) {
    throw new ScoringAbortReply(400, 'Invalid game id');
  }
  await lockScoringGame(tx, gameId);
  const [game] = await tx.select({
    leagueId: games.leagueId, isFinalized: games.isFinalized, status: games.status, bookRevision: games.bookRevision,
  }).from(games).where(eq(games.id, gameId)).limit(1);
  if (!game) throw new ScoringAbortReply(404, 'Game not found');
  if (scorer && (game.isFinalized || game.status === 'final')) {
    throw new ScoringAbortReply(403, 'The game has finished. Ask an admin to make corrections.');
  }
  return game;
}

/** First delivery wins. A phone retry of the same play returns false and must not be applied again. */
async function claimClientOp(
  conn: Pick<typeof db, 'execute' | 'update'>,
  gameId: number,
  revision: string,
  body: { clientOpId?: string; expectedRevision?: string } | undefined,
): Promise<boolean> {
  const clientOpId = body?.clientOpId;
  if (typeof clientOpId !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(clientOpId)) {
    throw new ScoringAbortReply(400, 'Invalid scoring operation ID');
  }
  const inserted = await conn.execute(sql`
    INSERT INTO scoring_client_ops (game_id, client_op_id)
    VALUES (${gameId}, ${clientOpId})
    ON CONFLICT (game_id, client_op_id) DO NOTHING
    RETURNING client_op_id
  `);
  // A retry can arrive after newer plays. Acknowledge it before comparing
  // revisions. Any failure below rolls back the claim along with the play.
  if (!firstRowFromExecute(inserted)) return false;
  if (body?.expectedRevision !== revision) {
    throw new ScoringAbortReply(409, 'The scorebook changed. Review the latest plays before making this change.');
  }
  // An offline phone can predict this token and use it for the next queued
  // action. Operation IDs are unique per game, even after an undo.
  await conn.update(games).set({ bookRevision: 'op:' + clientOpId }).where(eq(games.id, gameId));
  return true;
}

export async function adminScoringRoutes(app: FastifyInstance) {
  app.addHook('preHandler', async (request, reply) => {
    if (!isStatistician(request)) return;
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return;

    const url = (request.raw.url ?? '').split('?')[0];
    if (url.includes('/finalize')) {
      return reply.status(403).send({
        message: 'Only staff accounts can finalize games from scoring.',
      });
    }

    const gidRaw = (request.params as { gameId?: string }).gameId;
    const gameId = gidRaw != null ? parseInt(String(gidRaw), 10) : NaN;
    if (!Number.isFinite(gameId)) return;

    const [row] = await db
      .select({ isFinalized: games.isFinalized, status: games.status })
      .from(games)
      .where(eq(games.id, gameId))
      .limit(1);

    if (!row) return;

    if (row.isFinalized || row.status === 'final') {
      return reply.status(403).send({
        message:
          'Scorer accounts cannot change completed or finalized games. Ask an admin if the book needs a correction.',
      });
    }
  });

  async function applyPlayerSubstitutionLineup(
    gameId: number,
    params: {
      outPlayerId: number;
      inPlayerId: number;
      teamId: number;
      position: number | null;
      inning: number;
      half: string;
    },
    conn: any = db,
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    const { outPlayerId, inPlayerId, teamId, position, inning, half } = params;
    const [outEntry] = await conn
      .select()
      .from(gameLineups)
      .where(
        and(
          eq(gameLineups.gameId, gameId),
          eq(gameLineups.playerId, outPlayerId),
          eq(gameLineups.isActive, true),
        ),
      )
      .limit(1);

    if (!outEntry) {
      return { ok: false, message: 'Outgoing player is not active in lineup' };
    }
    if (outEntry.teamId !== teamId) {
      return { ok: false, message: 'Outgoing player is active for a different team in this game' };
    }

    const [activeIncomingEntry] = await conn
      .select({ id: gameLineups.id, teamId: gameLineups.teamId })
      .from(gameLineups)
      .where(
        and(
          eq(gameLineups.gameId, gameId),
          eq(gameLineups.playerId, inPlayerId),
          eq(gameLineups.isActive, true),
        ),
      )
      .limit(1);

    if (activeIncomingEntry) {
      return {
        ok: false,
        message:
          activeIncomingEntry.teamId === teamId
            ? 'Incoming player is already active for this team'
            : 'Incoming player is already active for the other team in this game',
      };
    }

    const [gameContext] = await conn
      .select({ leagueId: games.leagueId, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId })
      .from(games)
      .where(eq(games.id, gameId))
      .limit(1);
    if (!gameContext) return { ok: false, message: 'Game not found' };
    if (teamId !== gameContext.homeTeamId && teamId !== gameContext.awayTeamId) {
      return { ok: false, message: 'Substitution team must be playing in this game' };
    }

    const [leagueContext] = await conn
      .select({ seasonId: leagues.seasonId })
      .from(leagues)
      .where(eq(leagues.id, gameContext.leagueId))
      .limit(1);
    if (!leagueContext?.seasonId) {
      return { ok: false, message: 'Game league has no season' };
    }
    const [incomingRosterEntry] = await conn
      .select({ id: playerSeasons.id })
      .from(playerSeasons)
      .where(and(
        eq(playerSeasons.playerId, inPlayerId),
        eq(playerSeasons.teamId, teamId),
        eq(playerSeasons.seasonId, leagueContext.seasonId),
      ))
      .limit(1);
    if (!incomingRosterEntry) {
      return { ok: false, message: 'Incoming player is not on this team roster for the game season' };
    }

    const activeTeamLineup = await conn
      .select({
        playerId: gameLineups.playerId,
        battingOrder: gameLineups.battingOrder,
        position: gameLineups.position,
      })
      .from(gameLineups)
      .where(and(
        eq(gameLineups.gameId, gameId),
        eq(gameLineups.teamId, teamId),
        eq(gameLineups.isActive, true),
      ));
    const resultingLineup = activeTeamLineup.map((entry: {
      playerId: number | null;
      battingOrder: number;
      position: number | null;
    }) => entry.playerId === outPlayerId
      ? { ...entry, playerId: inPlayerId, position }
      : entry);
    const resultingLineupError = validateLineupEntries(
      resultingLineup,
      await lineupRulesForLeague(gameContext.leagueId, conn),
    );
    if (resultingLineupError) return { ok: false, message: resultingLineupError };

    await conn
      .update(gameLineups)
      .set({
        isActive: false,
        exitedInning: inning,
        exitedHalf: half,
      })
      .where(eq(gameLineups.id, outEntry.id));

    await conn.insert(gameLineups).values({
      gameId,
      teamId,
      playerId: inPlayerId,
      battingOrder: outEntry.battingOrder,
      position,
      enteredInning: inning,
      enteredHalf: half,
      isStarter: false,
      isActive: true,
    });

    return { ok: true };
  }

  type PositionSwapChange = { playerId?: number; oldPosition?: number; newPosition?: number };

  async function applyPositionSwapChanges(
    gameId: number,
    changes: PositionSwapChange[] | undefined,
    direction: 'undo' | 'redo',
    conn: any = db,
  ) {
    if (!Array.isArray(changes)) return;
    for (const change of changes) {
      const playerId = Number(change.playerId);
      const position = direction === 'undo' ? Number(change.oldPosition) : Number(change.newPosition);
      if (!Number.isFinite(playerId) || !Number.isFinite(position)) continue;
      await conn.update(gameLineups)
        .set({ position })
        .where(and(
          eq(gameLineups.gameId, gameId),
          eq(gameLineups.playerId, playerId),
          eq(gameLineups.isActive, true),
        ));
    }
  }

  /** Undo DB lineup changes for substitution events (soft-deleted event must still be readable from `eventDetail`). */
  async function revertSubstitutionLineupChanges(
    gameId: number,
    eventDetail: string | null,
    conn: any = db,
  ) {
    let detail: {
      kind?: string;
      outPlayerId?: number;
      inPlayerId?: number;
      changes?: PositionSwapChange[];
    } = {};
    try {
      detail = JSON.parse(eventDetail || '{}');
    } catch {
      return;
    }
    if (detail.kind === 'position_swap') {
      await applyPositionSwapChanges(gameId, detail.changes, 'undo', conn);
      return;
    }
    if (detail.kind !== 'player_change' || !detail.outPlayerId || !detail.inPlayerId) return;

    const [inRow] = await conn
      .select({ id: gameLineups.id })
      .from(gameLineups)
      .where(
        and(
          eq(gameLineups.gameId, gameId),
          eq(gameLineups.playerId, detail.inPlayerId),
          eq(gameLineups.isActive, true),
        ),
      )
      .orderBy(desc(gameLineups.id))
      .limit(1);

    if (inRow) {
      await conn.delete(gameLineups).where(eq(gameLineups.id, inRow.id));
    }

    const [outRow] = await conn
      .select({ id: gameLineups.id })
      .from(gameLineups)
      .where(
        and(
          eq(gameLineups.gameId, gameId),
          eq(gameLineups.playerId, detail.outPlayerId),
          eq(gameLineups.isActive, false),
        ),
      )
      .orderBy(desc(gameLineups.id))
      .limit(1);

    if (outRow) {
      await conn
        .update(gameLineups)
        .set({
          isActive: true,
          exitedInning: null,
          exitedHalf: null,
        })
        .where(eq(gameLineups.id, outRow.id));
    }
  }

  async function redoSubstitutionLineupChanges(
    gameId: number,
    event: { eventDetail: string | null; inning: number | null; half: string | null },
    conn: any = db,
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    let detail: {
      kind?: string;
      outPlayerId?: number;
      inPlayerId?: number;
      teamId?: number;
      position?: number | null;
      changes?: PositionSwapChange[];
    } = {};
    try {
      detail = JSON.parse(event.eventDetail || '{}');
    } catch {
      return { ok: true };
    }

    if (detail.kind === 'position_swap') {
      await applyPositionSwapChanges(gameId, detail.changes, 'redo', conn);
      return { ok: true };
    }

    if (
      detail.kind === 'player_change' &&
      detail.outPlayerId != null &&
      detail.inPlayerId != null &&
      detail.teamId != null &&
      'position' in detail
    ) {
      return applyPlayerSubstitutionLineup(gameId, {
        outPlayerId: detail.outPlayerId,
        inPlayerId: detail.inPlayerId,
        teamId: detail.teamId,
        position: detail.position ?? null,
        inning: event.inning ?? 1,
        half: String(event.half ?? 'top'),
      }, conn);
    }

    return { ok: true };
  }

  async function rebuildSubstitutionLineupState(
    gameId: number,
    extraAppliedDeletedEventId?: number,
    conn: any = db,
  ) {
    const substitutions: Array<typeof gameEvents.$inferSelect> = await conn.select()
      .from(gameEvents)
      .where(and(eq(gameEvents.gameId, gameId), eq(gameEvents.eventType, 'substitution')))
      .orderBy(gameEvents.eventNumber);

    const appliedBeforeRebuild = substitutions.filter((event) => !event.isDeleted || event.id === extraAppliedDeletedEventId);
    for (const event of [...appliedBeforeRebuild].sort((a, b) => b.eventNumber - a.eventNumber)) {
      await revertSubstitutionLineupChanges(gameId, event.eventDetail, conn);
    }

    for (const event of substitutions.filter((event) => !event.isDeleted).sort((a, b) => a.eventNumber - b.eventNumber)) {
      const r = await redoSubstitutionLineupChanges(gameId, event, conn);
      if (!r.ok) {
        throw new ScoringAbortReply(409, `Substitution #${event.eventNumber} depends on this lineup: ${r.message}. No changes were saved.`);
      }
    }
  }

  /** Raw row shape from `getGameCore` SQL (camelCase aliases). */
  interface GameCoreRow extends Record<string, unknown> {
    id: number;
    leagueId: number;
    bookRevision: string;
    homeTeamId: number;
    awayTeamId: number;
    scheduledAt: Date | string;
    venue: string | null;
    umpire: string | null;
    officialScorer: string | null;
    status: string;
    homeScore: number;
    awayScore: number;
    inningsCount: number | null;
    currentInning: number | null;
    currentHalf: string | null;
    currentOuts: number | null;
    isFinalized: boolean;
    finalizedAt: Date | string | null;
    finalizedBy: number | null;
    createdAt: Date | string;
    updatedAt: Date | string;
  }

  async function getGameCore(gameId: number, conn: any = db): Promise<GameCoreRow | null> {
    const hasOfficialCols = await gamesTableHasOfficialColumns();
    const res = hasOfficialCols
      ? await conn.execute(sql`
        SELECT
          id,
          league_id as "leagueId",
          book_revision as "bookRevision",
          home_team_id as "homeTeamId",
          away_team_id as "awayTeamId",
          scheduled_at as "scheduledAt",
          venue,
          umpire,
          official_scorer as "officialScorer",
          status,
          home_score as "homeScore",
          away_score as "awayScore",
          innings_count as "inningsCount",
          current_inning as "currentInning",
          current_half as "currentHalf",
          current_outs as "currentOuts",
          is_finalized as "isFinalized",
          finalized_at as "finalizedAt",
          finalized_by as "finalizedBy",
          created_at as "createdAt",
          updated_at as "updatedAt"
        FROM games
        WHERE id = ${gameId}
        LIMIT 1
      `)
      : await conn.execute(sql`
        SELECT
          id,
          league_id as "leagueId",
          book_revision as "bookRevision",
          home_team_id as "homeTeamId",
          away_team_id as "awayTeamId",
          scheduled_at as "scheduledAt",
          venue,
          NULL::varchar as "umpire",
          NULL::varchar as "officialScorer",
          status,
          home_score as "homeScore",
          away_score as "awayScore",
          innings_count as "inningsCount",
          current_inning as "currentInning",
          current_half as "currentHalf",
          current_outs as "currentOuts",
          is_finalized as "isFinalized",
          finalized_at as "finalizedAt",
          finalized_by as "finalizedBy",
          created_at as "createdAt",
          updated_at as "updatedAt"
        FROM games
        WHERE id = ${gameId}
        LIMIT 1
      `);
    return firstRowFromExecute<GameCoreRow>(res);
  }

  // ── GET /:gameId/state ── Full game state
  app.get<{ Params: { gameId: string } }>('/:gameId/state', async (request, reply) => {
    try {
      const gameId = parseInt(request.params.gameId, 10);
      // Run metadata probes before reserving a connection for the snapshot.
      await Promise.all([gamesTableHasOfficialColumns(), getSeasonsColumnFlagsCached()]);
      // The revision, events and lineups must describe the same snapshot.
      const snapshot = await db.transaction(async tx => {
        const game = await getGameCore(gameId, tx);
        if (!game) return null;

        const events = await tx.select().from(gameEvents)
          .where(and(eq(gameEvents.gameId, gameId), eq(gameEvents.isDeleted, false)))
          .orderBy(gameEvents.eventNumber);

        const [league] = await tx
          .select({ seasonId: leagues.seasonId })
          .from(leagues)
          .where(eq(leagues.id, game.leagueId))
          .limit(1);
        const seasonId = league?.seasonId ?? null;

        const lineupRaw = await tx.select({
          id: gameLineups.id,
          teamId: gameLineups.teamId,
          playerId: gameLineups.playerId,
          battingOrder: gameLineups.battingOrder,
          position: gameLineups.position,
          enteredInning: gameLineups.enteredInning,
          enteredHalf: gameLineups.enteredHalf,
          exitedInning: gameLineups.exitedInning,
          exitedHalf: gameLineups.exitedHalf,
          isStarter: gameLineups.isStarter,
          isActive: gameLineups.isActive,
          firstName: players.firstName,
          lastName: players.lastName,
          bats: players.bats,
          jerseyNumber: playerSeasons.jerseyNumber,
        })
          .from(gameLineups)
          .leftJoin(players, eq(gameLineups.playerId, players.id))
          .leftJoin(
            playerSeasons,
            and(
              eq(playerSeasons.playerId, gameLineups.playerId),
              eq(playerSeasons.teamId, gameLineups.teamId),
              seasonId != null ? eq(playerSeasons.seasonId, seasonId) : sql`false`,
            ),
          )
          .where(eq(gameLineups.gameId, gameId))
          .orderBy(gameLineups.battingOrder);

        const lineupRows = lineupRaw.map((row) => ({
          ...row,
          firstName: row.firstName ?? '—',
          lastName: row.lastName ?? 'Vacant slot',
          bats: row.bats ?? null,
        }));

        const teamRows = await tx
          .select({ id: teams.id, name: teams.name })
          .from(teams)
          .where(inArray(teams.id, [game.homeTeamId, game.awayTeamId]));
        const teamById = new Map(teamRows.map((t) => [t.id, t]));
        const homeTeam = teamById.get(game.homeTeamId);
        const awayTeam = teamById.get(game.awayTeamId);

        const state = computeGameState(events);
        const rules = await lineupRulesForLeague(game.leagueId, tx);

        return {
          game: {
            ...game,
            homeTeamName: homeTeam?.name,
            awayTeamName: awayTeam?.name,
            leagueLevel: rules.youth ? 'youth' : 'adult',
            youthFielders: rules.youth ? rules.maxFielders : null,
            maxRunsPerInning: rules.maxRunsPerInning,
          },
          state,
          events,
          lineups: {
            home: lineupRows.filter(l => l.teamId === game.homeTeamId),
            away: lineupRows.filter(l => l.teamId === game.awayTeamId),
          },
        };
      }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
      if (!snapshot) return reply.status(404).send({ message: 'Game not found' });
      return reply.send(snapshot);
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to get game state' });
    }
  });

  // ── GET /:gameId/roster ── Available players for lineup
  app.get<{ Params: { gameId: string } }>('/:gameId/roster', async (request, reply) => {
    try {
      const gameId = parseInt(request.params.gameId, 10);
      const game = await getGameCore(gameId);
      if (!game) return reply.status(404).send({ message: 'Game not found' });

      // Get players on each team's roster for THIS game’s season, with license status.
      // A player can appear for the same team in multiple seasons; we only want the season that matches the league.
      const [league] = await db
        .select({ seasonId: leagues.seasonId })
        .from(leagues)
        .where(eq(leagues.id, game.leagueId))
        .limit(1);

      const seasonId = league?.seasonId ?? null;

      const rosterQuery = await db
        .select({
          playerId: playerSeasons.playerId,
          teamId: playerSeasons.teamId,
          firstName: players.firstName,
          lastName: players.lastName,
          bats: players.bats,
          jerseyNumber: playerSeasons.jerseyNumber,
          licensePaid: licenses.paymentStatus,
        })
        .from(playerSeasons)
        .innerJoin(players, eq(playerSeasons.playerId, players.id))
        .leftJoin(
          licenses,
          and(
            eq(licenses.playerId, playerSeasons.playerId),
            eq(licenses.seasonId, playerSeasons.seasonId),
          ),
        )
        .where(
          and(
            sql`${playerSeasons.teamId} IN (${game.homeTeamId}, ${game.awayTeamId})`,
            seasonId != null ? eq(playerSeasons.seasonId, seasonId) : sql`true`,
          ),
        );

      return reply.send({
        home: rosterQuery.filter(p => p.teamId === game.homeTeamId),
        away: rosterQuery.filter(p => p.teamId === game.awayTeamId),
      });
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to get roster' });
    }
  });

  // ── POST /:gameId/roster/player ── Create player + add to this game’s season roster (lineup setup shortcut)
  app.post<{
    Params: { gameId: string };
    Body: {
      teamId: number;
      firstName: string;
      lastName: string;
      jerseyNumber?: string;
      bats?: string;
      throws?: string;
    };
  }>('/:gameId/roster/player', async (request, reply) => {
    try {
      const gameId = parseInt(request.params.gameId, 10);
      if (Number.isNaN(gameId)) {
        return reply.status(400).send({ message: 'Invalid game id' });
      }

      const game = await getGameCore(gameId);
      if (!game) return reply.status(404).send({ message: 'Game not found' });

      const body = request.body ?? {};
      const teamId = Number(body.teamId);
      if (!Number.isFinite(teamId) || teamId <= 0) {
        return reply.status(400).send({ message: 'teamId is required' });
      }
      if (teamId !== game.homeTeamId && teamId !== game.awayTeamId) {
        return reply.status(400).send({ message: 'teamId must be the home or away team for this game' });
      }

      const firstName = String(body.firstName ?? '').trim();
      const lastName = String(body.lastName ?? '').trim();
      if (!firstName || !lastName) {
        return reply.status(400).send({ message: 'firstName and lastName are required' });
      }

      const jerseyRaw = body.jerseyNumber != null ? String(body.jerseyNumber).trim() : '';
      const jerseyNumber = jerseyRaw === '' ? null : jerseyRaw.slice(0, 5);

      const batsRaw = body.bats != null ? String(body.bats).trim().toUpperCase() : '';
      const bats =
        batsRaw === '' || batsRaw === '-'
          ? null
          : batsRaw === 'L' || batsRaw === 'R' || batsRaw === 'S'
            ? batsRaw
            : null;

      const throwsRaw = body.throws != null ? String(body.throws).trim().toUpperCase() : '';
      const throwsHand =
        throwsRaw === '' || throwsRaw === '-'
          ? null
          : throwsRaw === 'L' || throwsRaw === 'R'
            ? throwsRaw
            : null;

      const [leagueRow] = await db
        .select({ seasonId: leagues.seasonId })
        .from(leagues)
        .where(eq(leagues.id, game.leagueId))
        .limit(1);

      const seasonId = leagueRow?.seasonId ?? null;
      if (seasonId == null) {
        return reply.status(400).send({ message: 'League has no season; add the player from admin' });
      }

      const baseSlug = slugify(`${firstName}-${lastName}`) || 'player';
      let slug = baseSlug;
      let slugOk = false;
      for (let n = 0; n < 50; n++) {
        const candidate = n === 0 ? baseSlug : `${baseSlug}-${n}`;
        const [taken] = await db
          .select({ id: players.id })
          .from(players)
          .where(eq(players.slug, candidate))
          .limit(1);
        if (!taken) {
          slug = candidate;
          slugOk = true;
          break;
        }
      }
      if (!slugOk) {
        slug = `${baseSlug}-${Date.now()}`;
      }

      const result = await db.transaction(async (tx) => {
        const [player] = await tx
          .insert(players)
          .values({
            firstName,
            lastName,
            slug,
            nationality: 'LV',
            bats,
            throws: throwsHand,
          })
          .returning({ id: players.id });

        if (!player?.id) {
          throw new Error('PLAYER_INSERT_FAILED');
        }

        await tx.insert(playerSeasons).values({
          playerId: player.id,
          teamId,
          seasonId,
          jerseyNumber,
          position: null,
        });

        await tx
          .insert(licenses)
          .values({
            playerId: player.id,
            seasonId,
            status: 'pending',
            paymentStatus: 'unpaid',
          })
          .onConflictDoNothing();

        return { playerId: player.id };
      });

      return reply.status(201).send({
        playerId: result.playerId,
        teamId,
        firstName,
        lastName,
        jerseyNumber: jerseyNumber ?? undefined,
        licensePaid: 'unpaid',
      });
    } catch (err) {
      request.log.error(err);
      const msg = err instanceof Error ? err.message : 'Failed to create roster player';
      if (msg === 'PLAYER_INSERT_FAILED') {
        return reply.status(500).send({ message: 'Failed to create player' });
      }
      return reply.status(500).send({ message: 'Failed to create roster player' });
    }
  });

  // ── PATCH /:gameId/roster/jersey ── Update jersey on season roster (lineup setup)
  app.patch<{
    Params: { gameId: string };
    Body: { playerId?: number; teamId?: number; jerseyNumber?: string | null };
  }>('/:gameId/roster/jersey', async (request, reply) => {
    try {
      const gameId = parseInt(request.params.gameId, 10);
      if (Number.isNaN(gameId)) {
        return reply.status(400).send({ message: 'Invalid game id' });
      }
      const game = await getGameCore(gameId);
      if (!game) return reply.status(404).send({ message: 'Game not found' });

      const body = request.body ?? {};
      const playerId = Number(body.playerId);
      const teamId = Number(body.teamId);
      if (!Number.isFinite(playerId) || playerId <= 0) {
        return reply.status(400).send({ message: 'playerId is required' });
      }
      if (!Number.isFinite(teamId) || teamId <= 0) {
        return reply.status(400).send({ message: 'teamId is required' });
      }
      if (teamId !== game.homeTeamId && teamId !== game.awayTeamId) {
        return reply.status(400).send({ message: 'teamId must be home or away for this game' });
      }

      const jerseyRaw = body.jerseyNumber != null ? String(body.jerseyNumber).trim() : '';
      if (jerseyRaw !== '' && !/^\d{1,5}$/.test(jerseyRaw)) {
        return reply.status(400).send({ message: 'Jersey number must be digits only (max 5)' });
      }
      const jerseyNumber = jerseyRaw === '' ? null : jerseyRaw.slice(0, 5);

      const [leagueRow] = await db
        .select({ seasonId: leagues.seasonId })
        .from(leagues)
        .where(eq(leagues.id, game.leagueId))
        .limit(1);
      const seasonId = leagueRow?.seasonId ?? null;
      if (seasonId == null) {
        return reply.status(400).send({ message: 'League has no season' });
      }

      const updated = await db
        .update(playerSeasons)
        .set({ jerseyNumber })
        .where(
          and(
            eq(playerSeasons.playerId, playerId),
            eq(playerSeasons.teamId, teamId),
            eq(playerSeasons.seasonId, seasonId),
          ),
        )
        .returning({ id: playerSeasons.id, jerseyNumber: playerSeasons.jerseyNumber });

      if (updated.length === 0) {
        return reply.status(404).send({ message: 'Player not on roster for this game season' });
      }

      return reply.send({
        playerId,
        teamId,
        jerseyNumber: updated[0]!.jerseyNumber ?? undefined,
      });
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to update jersey' });
    }
  });

  // ── GET /:gameId/most-common-lineup/:teamId ── Mode starter lineup (same season) for quick entry
  app.get<{ Params: { gameId: string; teamId: string } }>(
    '/:gameId/most-common-lineup/:teamId',
    async (request, reply) => {
      try {
        const gameId = parseInt(request.params.gameId, 10);
        const teamId = parseInt(request.params.teamId, 10);
        if (Number.isNaN(gameId) || Number.isNaN(teamId)) {
          return reply.status(400).send({ message: 'Invalid game or team id' });
        }

        const game = await getGameCore(gameId);
        if (!game) return reply.status(404).send({ message: 'Game not found' });

        const [leagueRow] = await db
          .select({ seasonId: leagues.seasonId })
          .from(leagues)
          .where(eq(leagues.id, game.leagueId))
          .limit(1);

        const seasonId = leagueRow?.seasonId ?? null;
        if (seasonId == null) {
          return reply.send({ lineup: null, gamesSampled: 0, message: 'No season for league' });
        }

        const seasonGames = await db
          .select({ id: games.id })
          .from(games)
          .innerJoin(leagues, eq(games.leagueId, leagues.id))
          .where(
            and(
              eq(leagues.seasonId, seasonId),
              or(eq(games.homeTeamId, teamId), eq(games.awayTeamId, teamId)),
              sql`${games.status} IN ('final', 'live', 'suspended')`,
            ),
          );

        const gameIds = seasonGames.map((g) => g.id).filter((id) => id !== gameId);
        if (gameIds.length === 0) {
          return reply.send({ lineup: null, gamesSampled: 0, message: 'No other games in season yet' });
        }

        const rows = await db
          .select({
            gameId: gameLineups.gameId,
            battingOrder: gameLineups.battingOrder,
            playerId: gameLineups.playerId,
            position: gameLineups.position,
          })
          .from(gameLineups)
          .where(
            and(
              eq(gameLineups.teamId, teamId),
              eq(gameLineups.isStarter, true),
              sql`${gameLineups.battingOrder} >= 1 AND ${gameLineups.battingOrder} <= 9`,
              inArray(gameLineups.gameId, gameIds),
            ),
          );

        const byGame = new Map<number, typeof rows>();
        for (const r of rows) {
          const arr = byGame.get(r.gameId) ?? [];
          arr.push(r);
          byGame.set(r.gameId, arr);
        }

        const counts = new Map<string, { count: number; slots: typeof rows }>();
        for (const [, slotRows] of byGame) {
          if (slotRows.length !== 9) continue;
          const bo = new Set(slotRows.map((s) => s.battingOrder));
          if (bo.size !== 9) continue;
          const sorted = [...slotRows].sort((a, b) => a.battingOrder - b.battingOrder);
          const sig = sorted.map((s) => `${s.playerId}:${s.position}`).join('|');
          const prev = counts.get(sig);
          if (prev) prev.count++;
          else counts.set(sig, { count: 1, slots: sorted });
        }

        let best: { count: number; slots: typeof rows } | null = null;
        for (const v of counts.values()) {
          if (!best || v.count > best.count) best = v;
        }

        if (!best) {
          return reply.send({ lineup: null, gamesSampled: 0, message: 'No full starter lineups found' });
        }

        const lineup = best.slots.map((s) => ({
          playerId: s.playerId,
          position: s.position,
          battingOrder: s.battingOrder,
        }));

        return reply.send({
          lineup,
          gamesSampled: best.count,
          gamesInSeason: gameIds.length,
        });
      } catch (err) {
        request.log.error(err);
        return reply.status(500).send({ message: 'Failed to compute most common lineup' });
      }
    },
  );

  // ── GET /:gameId/lineup-hints/:teamId — Season PA + defensive position usage (for lineup entry)
  app.get<{ Params: { gameId: string; teamId: string } }>(
    '/:gameId/lineup-hints/:teamId',
    async (request, reply) => {
      try {
        const gameId = parseInt(request.params.gameId, 10);
        const teamId = parseInt(request.params.teamId, 10);
        if (Number.isNaN(gameId) || Number.isNaN(teamId)) {
          return reply.status(400).send({ message: 'Invalid game or team id' });
        }

        const game = await getGameCore(gameId);
        if (!game) return reply.status(404).send({ message: 'Game not found' });

        const [leagueRow] = await db
          .select({ seasonId: leagues.seasonId })
          .from(leagues)
          .where(eq(leagues.id, game.leagueId))
          .limit(1);
        const seasonId = leagueRow?.seasonId ?? null;
        if (seasonId == null) {
          return reply.send({ players: {} });
        }

        const paRows = await db
          .select({
            playerId: playerSeasonBatting.playerId,
            plateAppearances: playerSeasonBatting.plateAppearances,
          })
          .from(playerSeasonBatting)
          .where(
            and(eq(playerSeasonBatting.seasonId, seasonId), eq(playerSeasonBatting.teamId, teamId)),
          );

        const posRows = await db
          .select({
            playerId: playerGameFielding.playerId,
            position: playerGameFielding.position,
            innings: sql<string>`coalesce(sum(${playerGameFielding.innings}::numeric), 0)::text`.as('innings'),
          })
          .from(playerGameFielding)
          .innerJoin(games, eq(playerGameFielding.gameId, games.id))
          .innerJoin(leagues, eq(games.leagueId, leagues.id))
          .where(
            and(
              eq(leagues.seasonId, seasonId),
              eq(playerGameFielding.teamId, teamId),
              eq(games.isFinalized, true),
              sql`${playerGameFielding.position} is not null`,
            ),
          )
          .groupBy(playerGameFielding.playerId, playerGameFielding.position);

        const byPlayer = new Map<
          number,
          { pa: number; positionInnings: Array<{ position: number; innings: number }> }
        >();

        for (const r of paRows) {
          const pid = r.playerId;
          const cur = byPlayer.get(pid) ?? { pa: 0, positionInnings: [] };
          cur.pa = Math.max(0, Number(r.plateAppearances) || 0);
          byPlayer.set(pid, cur);
        }

        for (const r of posRows) {
          const pos = Number(r.position);
          if (!Number.isInteger(pos) || (!isNumberedFielder(pos) && pos !== 10)) continue;
          const inn = parseFloat(r.innings || '0') || 0;
          const cur = byPlayer.get(r.playerId) ?? { pa: 0, positionInnings: [] };
          cur.positionInnings.push({ position: pos, innings: inn });
          byPlayer.set(r.playerId, cur);
        }

        const players: Record<string, { pa: number; positions: number[] }> = {};
        for (const [playerId, v] of byPlayer) {
          v.positionInnings.sort((a, b) => b.innings - a.innings);
          const seen = new Set<number>();
          const positions: number[] = [];
          for (const { position: p } of v.positionInnings) {
            if (seen.has(p)) continue;
            seen.add(p);
            positions.push(p);
          }
          players[String(playerId)] = { pa: v.pa, positions };
        }

        return reply.send({ players });
      } catch (err) {
        request.log.error(err);
        return reply.status(500).send({ message: 'Failed to load lineup hints' });
      }
    },
  );

  // ── POST /:gameId/lineup ── Set lineup for a team
  app.post<{
    Params: { gameId: string };
    Body: {
      teamId: number;
      lineup: Array<{ playerId: number | null; battingOrder: number; position: number | null }>;
    };
  }>('/:gameId/lineup', async (request, reply) => {
    try {
      const gameId = parseInt(request.params.gameId, 10);
      const { teamId, lineup } = request.body;
      if (Number.isNaN(gameId)) return reply.status(400).send({ message: 'Invalid game id' });

      await db.transaction(async (tx) => {
      await lockScoringGame(tx, gameId);
      const [game] = await tx
        .select({
          status: games.status,
          isFinalized: games.isFinalized,
          homeTeamId: games.homeTeamId,
          awayTeamId: games.awayTeamId,
          leagueId: games.leagueId,
        })
        .from(games)
        .where(eq(games.id, gameId))
        .limit(1);
      if (!game) throw new ScoringAbortReply(404, 'Game not found');
      if (game.isFinalized || game.status === 'live' || game.status === 'suspended') {
        throw new ScoringAbortReply(400, 'Lineups cannot be rewritten after a game is live or finalized. Use substitutions or event edits so stats can replay correctly.');
      }
      if (teamId !== game.homeTeamId && teamId !== game.awayTeamId) {
        throw new ScoringAbortReply(400, 'Lineup team must be one of the two teams in this game');
      }

      const entries = lineup ?? [];
      const lineupError = validateLineupEntries(entries, await lineupRulesForLeague(game.leagueId, tx));
      if (lineupError) throw new ScoringAbortReply(400, lineupError);
      const lineupPlayerIds = entries
        .map((entry) => (entry.playerId == null ? null : Number(entry.playerId)))
        .filter((id): id is number => id != null);

      if (lineupPlayerIds.length > 0) {
        const [leagueContext] = await tx
          .select({ seasonId: leagues.seasonId })
          .from(leagues)
          .where(eq(leagues.id, game.leagueId))
          .limit(1);
        if (!leagueContext?.seasonId) {
          throw new ScoringAbortReply(400, 'Game league has no season');
        }
        const rosterRows = await tx
          .select({ playerId: playerSeasons.playerId })
          .from(playerSeasons)
          .where(and(
            eq(playerSeasons.teamId, teamId),
            eq(playerSeasons.seasonId, leagueContext.seasonId),
            inArray(playerSeasons.playerId, lineupPlayerIds),
          ));
        const rosterPlayerIds = new Set(rosterRows.map((row) => row.playerId));
        const nonRosterPlayer = lineupPlayerIds.find((id) => !rosterPlayerIds.has(id));
        if (nonRosterPlayer != null) {
          throw new ScoringAbortReply(400, `Player #${nonRosterPlayer} is not on this team roster for the game season`);
        }

        const opponentTeamId = teamId === game.homeTeamId ? game.awayTeamId : game.homeTeamId;
        const [opponentConflict] = await tx
          .select({ playerId: gameLineups.playerId })
          .from(gameLineups)
          .where(and(
            eq(gameLineups.gameId, gameId),
            eq(gameLineups.teamId, opponentTeamId),
            eq(gameLineups.isActive, true),
            inArray(gameLineups.playerId, lineupPlayerIds),
          ))
          .limit(1);

        if (opponentConflict) {
          throw new ScoringAbortReply(400, 'The same player cannot be active for both teams in one game');
        }
      }

      // Delete existing lineup for this team in this game
      await tx.delete(gameLineups).where(
        and(eq(gameLineups.gameId, gameId), eq(gameLineups.teamId, teamId))
      );

      // Insert new lineup
      if (entries.length > 0) {
        await tx.insert(gameLineups).values(
          entries.map(entry => {
            const pidRaw = entry.playerId;
            const vacant = pidRaw == null;
            return {
              gameId,
              teamId,
              playerId: vacant ? null : Number(pidRaw),
              battingOrder: entry.battingOrder,
              position: vacant || entry.position == null ? null : Number(entry.position),
              isStarter: true,
              isActive: true,
            };
          })
        );
      }
      await tx.update(games).set({ bookRevision: randomUUID(), updatedAt: new Date() }).where(eq(games.id, gameId));
      });

      return reply.send({ success: true });
    } catch (err) {
      if (err instanceof ScoringAbortReply || err instanceof FinalizeGameError) {
        return reply.status(err.statusCode).send({ message: err.message });
      }
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to set lineup' });
    }
  });

  // ── POST /:gameId/start ── Start the game
  app.post<{
    Params: { gameId: string };
    Body?: { umpire?: string; officialScorer?: string };
  }>('/:gameId/start', async (request, reply) => {
    try {
      const gameId = parseInt(request.params.gameId, 10);
      if (Number.isNaN(gameId)) return reply.status(400).send({ message: 'Invalid game id' });
      const umpire = String(request.body?.umpire ?? '').trim();
      const officialScorer = String(request.body?.officialScorer ?? '').trim();
      const hasOfficialCols = await gamesTableHasOfficialColumns();

      /** Bare `returning()` lists all schema columns; DBs without migration 0012 lack `umpire` / `official_scorer`. */
      const baseReturning = {
        id: games.id,
        status: games.status,
        currentInning: games.currentInning,
        currentHalf: games.currentHalf,
        currentOuts: games.currentOuts,
        homeScore: games.homeScore,
        awayScore: games.awayScore,
        updatedAt: games.updatedAt,
      } as const;

      const game = await db.transaction(async (tx) => {
        await lockScoringGame(tx, gameId);
        const [current] = await tx.select({
          status: games.status,
          isFinalized: games.isFinalized,
          homeTeamId: games.homeTeamId,
          awayTeamId: games.awayTeamId,
        }).from(games).where(eq(games.id, gameId)).limit(1);
        if (!current) throw new ScoringAbortReply(404, 'Game not found');
        const transitionError = gameTransitionError({
          currentStatus: current.status,
          targetStatus: 'live',
          isFinalized: current.isFinalized,
          source: 'start',
        });
        if (transitionError) throw new ScoringAbortReply(409, transitionError);
        const lineupTeams = await tx.select({ teamId: gameLineups.teamId })
          .from(gameLineups)
          .where(and(eq(gameLineups.gameId, gameId), eq(gameLineups.isActive, true)));
        const lineupTeamIds = new Set(lineupTeams.map((row) => row.teamId));
        if (!lineupTeamIds.has(current.homeTeamId) || !lineupTeamIds.has(current.awayTeamId)) {
          throw new ScoringAbortReply(400, 'Both teams need an active lineup before the game can start');
        }

        const [updated] = hasOfficialCols
        ? await tx
            .update(games)
            .set({
              status: 'live',
              bookRevision: randomUUID(),
              currentInning: 1,
              currentHalf: 'top',
              currentOuts: 0,
              umpire: umpire || null,
              officialScorer: officialScorer || null,
              updatedAt: new Date(),
            })
            .where(eq(games.id, gameId))
            .returning({
              ...baseReturning,
              umpire: games.umpire,
              officialScorer: games.officialScorer,
            })
        : await tx
            .update(games)
            .set({
              status: 'live',
              bookRevision: randomUUID(),
              currentInning: 1,
              currentHalf: 'top',
              currentOuts: 0,
              updatedAt: new Date(),
            })
            .where(eq(games.id, gameId))
            .returning(baseReturning);
        if (!updated) throw new ScoringAbortReply(404, 'Game not found');
        return updated;
      });

      try { getIO().to(`game:${gameId}`).emit('game:update', { status: 'live', inning: 1, half: 'top' }); } catch {}

      return reply.send(game);
    } catch (err) {
      if (err instanceof ScoringAbortReply || err instanceof FinalizeGameError) {
        return reply.status(err.statusCode).send({ message: err.message });
      }
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to start game' });
    }
  });

  // ── POST /:gameId/pause ──
  app.post<{ Params: { gameId: string } }>('/:gameId/pause', async (request, reply) => {
    try {
      const gameId = parseInt(request.params.gameId, 10);
      if (Number.isNaN(gameId)) return reply.status(400).send({ message: 'Invalid game id' });
      await db.transaction(async (tx) => {
        await lockScoringGame(tx, gameId);
        const [game] = await tx.select({ status: games.status, isFinalized: games.isFinalized })
          .from(games)
          .where(eq(games.id, gameId))
          .limit(1);
        if (!game) throw new ScoringAbortReply(404, 'Game not found');
        const transitionError = gameTransitionError({
          currentStatus: game.status,
          targetStatus: 'suspended',
          isFinalized: game.isFinalized,
          source: 'pause',
        });
        if (transitionError) throw new ScoringAbortReply(409, transitionError);
        await tx.update(games)
          .set({ status: 'suspended', bookRevision: randomUUID(), updatedAt: new Date() })
          .where(eq(games.id, gameId));
      });
      try { getIO().to(`game:${gameId}`).emit('game:update', { status: 'suspended' }); } catch {}
      return reply.send({ success: true });
    } catch (err) {
      if (err instanceof ScoringAbortReply || err instanceof FinalizeGameError) {
        return reply.status(err.statusCode).send({ message: err.message });
      }
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to pause game' });
    }
  });

  // ── POST /:gameId/resume ──
  app.post<{ Params: { gameId: string } }>('/:gameId/resume', async (request, reply) => {
    try {
      const gameId = parseInt(request.params.gameId, 10);
      if (Number.isNaN(gameId)) return reply.status(400).send({ message: 'Invalid game id' });
      await db.transaction(async (tx) => {
        await lockScoringGame(tx, gameId);
        const [game] = await tx.select({ status: games.status, isFinalized: games.isFinalized })
          .from(games)
          .where(eq(games.id, gameId))
          .limit(1);
        if (!game) throw new ScoringAbortReply(404, 'Game not found');
        const transitionError = gameTransitionError({
          currentStatus: game.status,
          targetStatus: 'live',
          isFinalized: game.isFinalized,
          source: 'resume',
        });
        if (transitionError) throw new ScoringAbortReply(409, transitionError);
        await tx.update(games)
          .set({ status: 'live', bookRevision: randomUUID(), updatedAt: new Date() })
          .where(eq(games.id, gameId));
      });
      try { getIO().to(`game:${gameId}`).emit('game:update', { status: 'live' }); } catch {}
      return reply.send({ success: true });
    } catch (err) {
      if (err instanceof ScoringAbortReply || err instanceof FinalizeGameError) {
        return reply.status(err.statusCode).send({ message: err.message });
      }
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to resume game' });
    }
  });

  // ── POST /:gameId/event ── Record a play (the core endpoint)
  app.post<{
    Params: { gameId: string };
    Body: {
      clientOpId?: string;
      expectedRevision?: string;
      expectedLastEventNumber?: number;
      expectedLastEventId?: number;
      eventType: string;
      batterId?: number;
      pitcherId?: number;
      inning: number;
      half: string;
      rbi?: number;
      runsScored?: number;
      outsRecorded?: number;
      errorsOnPlay?: number;
      balls?: number;
      strikes?: number;
      runnerFirstId?: number | null;
      runnerSecondId?: number | null;
      runnerThirdId?: number | null;
      runnersScored?: number[];
      runnerScoredReasons?: string[];
      fieldingSequence?: string;
      putoutFielderIds?: number[];
      assistFielderIds?: number[];
      errorFielderIds?: number[];
      pitchCount?: number;
      pitchSequence?: string;
      eventDetail?: string;
      hitLocationX?: number | null;
      hitLocationY?: number | null;
      hitType?: string | null;
      hitHardness?: string | null;
      /** Switch hitter: L or R — box side for this PA (stored on events with this batter). */
      batterSide?: 'L' | 'R' | null;
    };
  }>('/:gameId/event', async (request, reply) => {
    try {
      const gameId = parseInt(request.params.gameId, 10);
      if (Number.isNaN(gameId)) {
        return reply.status(400).send({ message: 'Invalid game id' });
      }
      const body = request.body;
      if (!body || typeof body !== 'object' || !Number.isInteger(body.inning) || body.inning < 1 ||
          !['top', 'bot', 'bottom'].includes(body.half) || typeof body.eventType !== 'string' ||
          body.eventType !== body.eventType.trim() || (body.eventDetail != null && typeof body.eventDetail !== 'string')) {
        return reply.status(400).send({ message: 'A valid inning, half and event type are required' });
      }
      if (body.eventType === 'adjust_score') {
        return reply.status(400).send({ message: 'Use the score adjustment action to change the score' });
      }
      if ((body.balls !== undefined && (!Number.isInteger(body.balls) || body.balls < 0 || body.balls > 3)) ||
          (body.strikes !== undefined && (!Number.isInteger(body.strikes) || body.strikes < 0 || body.strikes > 2))) {
        return reply.status(400).send({ message: 'Invalid count before the play' });
      }
      const user = request.user;

      const rawSide = body.batterSide;
      const batterSideNorm =
        rawSide === 'L' || rawSide === 'R' ? rawSide : null;

      const runNorm = normalizeIncomingRunScoring(body);
      if (!runNorm.ok) return reply.status(400).send({ message: runNorm.message });

      const outsRecorded = Number(body.outsRecorded ?? 0);

      let result: { event: InferSelectModel<typeof gameEvents>; state: GameState } | { duplicate: true };
      try {
        result = await db.transaction(async (tx) => {
          const lockedBook = await lockBookForWrite(tx, gameId, isStatistician(request));
          if (!(await claimClientOp(tx, gameId, lockedBook.bookRevision, request.body))) {
            return { duplicate: true as const };
          }
          if (lockedBook.status !== 'live' && lockedBook.status !== 'suspended' && lockedBook.status !== 'final') {
            throw new ScoringAbortReply(409, 'Start the game before recording plays.');
          }

          // Only the fields consumed by the reducer and the append checks.
          const priorEvents = await tx
            .select({
              id: gameEvents.id, eventNumber: gameEvents.eventNumber,
              eventType: gameEvents.eventType, eventDetail: gameEvents.eventDetail,
              inning: gameEvents.inning, half: gameEvents.half,
              runsScored: gameEvents.runsScored, outsRecorded: gameEvents.outsRecorded,
              runnerFirstId: gameEvents.runnerFirstId, runnerSecondId: gameEvents.runnerSecondId,
              runnerThirdId: gameEvents.runnerThirdId,
            })
            .from(gameEvents)
            .where(and(eq(gameEvents.gameId, gameId), eq(gameEvents.isDeleted, false)))
            .orderBy(gameEvents.eventNumber);
          const tail = priorEvents[priorEvents.length - 1];
          const lastNumber = tail?.eventNumber ?? 0;
          if ((body.expectedLastEventNumber !== undefined && body.expectedLastEventNumber !== lastNumber) ||
              (body.expectedLastEventId !== undefined && body.expectedLastEventId !== tail?.id)) {
            throw new ScoringAbortReply(409, 'The game changed on another device. Review the latest plays before scoring again.');
          }
          const priorState = priorEvents.reduce(
            (state, row) => applyEvent(state, toSharedGameEvent(row)), initialGameState(),
          );
          if (body.eventType === 'pitch' && (
            (body.balls !== undefined && body.balls !== priorState.balls) ||
            (body.strikes !== undefined && body.strikes !== priorState.strikes)
          )) {
            throw new ScoringAbortReply(409, 'The pitch count changed. Review the latest plays before scoring again.');
          }
          if (body.eventType === 'end_half_inning' && outsRecorded === 0) {
            if (!(await lineupRulesForLeague(lockedBook.leagueId, tx)).youth) {
              throw new ScoringAbortReply(400, 'Only Jaunieši games can end a half-inning without recording the remaining outs');
            }
          }
          const eventValidation = validateScoringEventPayload(body, {
            expectedState: priorState,
            strictState: true,
            requirePickoffPutout: true,
          });
          if (!eventValidation.ok) {
            throw new ScoringAbortReply(400, eventValidation.message);
          }
          const requestedRbi = Number(body.rbi ?? 0);
          if (!Number.isInteger(requestedRbi) || requestedRbi < 0 || requestedRbi > runNorm.runsScored) {
            throw new ScoringAbortReply(400, 'RBI cannot be negative or greater than the runs scored on the play');
          }
          const candidate = toSharedGameEvent({
            id: 0,
            gameId,
            eventNumber: 0,
            inning: body.inning,
            half: normalizeHalf(body.half),
            batterId: body.batterId ?? null,
            pitcherId: body.pitcherId ?? null,
            eventType: body.eventType,
            runsScored: runNorm.runsScored,
            outsRecorded,
            runnerFirstId: body.runnerFirstId ?? null,
            runnerSecondId: body.runnerSecondId ?? null,
            runnerThirdId: body.runnerThirdId ?? null,
            runnersScored: runNorm.runnersScored,
            balls: body.balls ?? 0,
            strikes: body.strikes ?? 0,
            isDeleted: false,
            createdAt: new Date().toISOString(),
            createdBy: user?.id ?? null,
          });
          const unavailable = unavailableRunners(candidate, priorState);
          if (unavailable.length > 0) {
            throw new ScoringAbortReply(400, `A runner recorded on this play (player ID ${unavailable[0]}) is not on base`);
          }
          if (candidate.runnersScored.some((id) => [candidate.runnerFirstId, candidate.runnerSecondId, candidate.runnerThirdId].includes(id))) {
            throw new ScoringAbortReply(400, 'A runner who scored is still listed on base after the play');
          }
          const pitchContext = new Set(['stolen_base', 'caught_stealing', 'wild_pitch', 'passed_ball', 'balk', 'defensive_indifference']);
          const previous = [...priorEvents].reverse().find((row) => row.eventType !== 'substitution');
          if (previous && pitchContext.has(body.eventType)) {
            const sameHalf = previous.inning === Number(body.inning)
              && normalizeHalf(previous.half ?? undefined) === normalizeHalf(body.half);
            if (sameHalf && isPlateAppearanceEvent(previous.eventType)) {
              throw new ScoringAbortReply(400, 'A stolen base, wild pitch, passed ball, balk, or defensive indifference cannot follow a batted ball');
            }
          }

          // Active rows are sorted and protected by the game lock. Only a
          // deleted redo suffix may occupy numbers above the active tail.
          await tx.delete(gameEvents).where(and(
            eq(gameEvents.gameId, gameId), eq(gameEvents.isDeleted, true), gt(gameEvents.eventNumber, lastNumber),
          ));
          const nextEventNumber = lastNumber + 1;

          const [event] = await tx
            .insert(gameEvents)
            .values({
              gameId,
              eventNumber: nextEventNumber,
              inning: body.inning,
              half: normalizeHalf(body.half),
              batterId: body.batterId ?? null,
              batterSide: batterSideNorm,
              pitcherId: body.pitcherId ?? null,
              eventType: body.eventType,
              eventDetail: body.eventDetail ?? null,
              rbi: requestedRbi,
              runsScored: runNorm.runsScored,
              outsRecorded,
              errorsOnPlay: eventValidation.normalizedErrorsOnPlay,
              balls: body.balls ?? 0,
              strikes: body.strikes ?? 0,
              runnerFirstId: body.runnerFirstId ?? null,
              runnerSecondId: body.runnerSecondId ?? null,
              runnerThirdId: body.runnerThirdId ?? null,
              runnersScored: runNorm.runnersScored,
              runnerScoredReasons: runNorm.runnerScoredReasons,
              fieldingSequence: body.fieldingSequence ?? null,
              putoutFielderIds: uniqueNumberArray(body.putoutFielderIds),
              assistFielderIds: uniqueNumberArray(body.assistFielderIds),
              errorFielderIds: uniqueNumberArray(body.errorFielderIds),
              pitchCount: body.pitchCount ?? null,
              pitchSequence: body.pitchSequence ?? null,
              hitLocationX: body.hitLocationX != null ? String(body.hitLocationX) : null,
              hitLocationY: body.hitLocationY != null ? String(body.hitLocationY) : null,
              hitType: body.hitType ?? null,
              hitHardness: body.hitHardness ?? null,
              createdBy: user?.id ?? null,
            })
            .returning();

          const state = applyEvent(priorState, toSharedGameEvent(event));

          await tx
            .update(games)
            .set({
              homeScore: state.homeScore,
              awayScore: state.awayScore,
              currentInning: state.inning,
              currentHalf: state.half,
              currentOuts: state.outs,
              updatedAt: new Date(),
            })
            .where(eq(games.id, gameId));

          if (lockedBook.isFinalized) {
            await finalizeGameInTransaction(tx, gameId, user?.id, { recompute: true });
          }

          return { event, state };
        });
      } catch (err) {
        if (err instanceof ScoringAbortReply || err instanceof FinalizeGameError) {
          return reply.status(err.statusCode).send({ message: err.message });
        }
        if (pgUniqueViolationCode(err)) {
          return reply.status(409).send({
            message:
              'A play was saved at the same moment as yours (duplicate event number). Refresh the game and try again.',
          });
        }
        throw err;
      }

      if ('duplicate' in result) {
        return reply.send({ success: true, duplicate: true });
      }
      const { event, state } = result;

      try {
        getIO().to(`game:${gameId}`).emit('game:update', {
          state,
          event: {
            eventNumber: event.eventNumber,
            eventType: body.eventType,
            batterId: body.batterId,
            pitcherId: body.pitcherId,
            eventDetail: body.eventDetail,
          },
        });
      } catch {}

      return reply.send({ event, state });
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to record event' });
    }
  });

  // ── POST /:gameId/undo ── Soft-delete last event
  app.post<{ Params: { gameId: string }; Body: { clientOpId?: string; expectedRevision?: string; targetEventNumber?: number } }>('/:gameId/undo', async (request, reply) => {
    try {
      const gameId = parseInt(request.params.gameId, 10);
      if (Number.isNaN(gameId)) return reply.status(400).send({ message: 'Invalid game id' });
      const targetEventNumber = Number(request.body?.targetEventNumber);
      const user = request.user;
      const result = await db.transaction(async (tx) => {
        const lockedBook = await lockBookForWrite(tx, gameId, isStatistician(request));
        if (!(await claimClientOp(tx, gameId, lockedBook.bookRevision, request.body))) {
          return { duplicate: true as const };
        }

        const [lastEvent] = await tx.select()
          .from(gameEvents)
          .where(and(eq(gameEvents.gameId, gameId), eq(gameEvents.isDeleted, false)))
          .orderBy(desc(gameEvents.eventNumber))
          .limit(1);

        if (!lastEvent) throw new ScoringAbortReply(400, 'No events to undo');
        if (lastEvent.eventNumber !== targetEventNumber) {
          throw new ScoringAbortReply(409, 'The last play does not match this phone. Refresh the game.');
        }

        await tx.update(gameEvents).set({ isDeleted: true }).where(eq(gameEvents.id, lastEvent.id));
        if (lastEvent.eventType === 'substitution' && lastEvent.eventDetail) {
          await revertSubstitutionLineupChanges(gameId, lastEvent.eventDetail, tx);
        }

        const allEvents = await tx.select().from(gameEvents)
          .where(and(eq(gameEvents.gameId, gameId), eq(gameEvents.isDeleted, false)))
          .orderBy(gameEvents.eventNumber);
        const state = computeGameState(allEvents);
        await tx.update(games).set({
          homeScore: state.homeScore,
          awayScore: state.awayScore,
          currentInning: state.inning,
          currentHalf: state.half,
          currentOuts: state.outs,
          updatedAt: new Date(),
        }).where(eq(games.id, gameId));
        if (lockedBook.isFinalized) {
          await finalizeGameInTransaction(tx, gameId, user?.id, { recompute: true });
        }
        return {
          lastEvent,
          state,
        };
      });
      if ('duplicate' in result) return reply.send({ success: true, duplicate: true });

      try { getIO().to(`game:${gameId}`).emit('game:update', { state: result.state }); } catch {}

      return reply.send({
        undone: result.lastEvent.eventNumber,
        undoneType: result.lastEvent.eventType,
        state: result.state,
      });
    } catch (err) {
      if (err instanceof ScoringAbortReply || err instanceof FinalizeGameError) {
        return reply.status(err.statusCode).send({ message: err.message });
      }
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to undo' });
    }
  });

  // ── POST /:gameId/redo ── Un-delete last soft-deleted event
  app.post<{ Params: { gameId: string }; Body: { clientOpId?: string; expectedRevision?: string; targetEventNumber?: number } }>('/:gameId/redo', async (request, reply) => {
    try {
      const gameId = parseInt(request.params.gameId, 10);
      if (Number.isNaN(gameId)) return reply.status(400).send({ message: 'Invalid game id' });
      const targetEventNumber = Number(request.body?.targetEventNumber);
      const user = request.user;
      const result = await db.transaction(async (tx) => {
        const lockedBook = await lockBookForWrite(tx, gameId, isStatistician(request));
        if (!(await claimClientOp(tx, gameId, lockedBook.bookRevision, request.body))) {
          return { duplicate: true as const };
        }
        const [activeTail] = await tx.select({ maxNumber: sql<number | null>`MAX(${gameEvents.eventNumber})` })
          .from(gameEvents)
          .where(and(eq(gameEvents.gameId, gameId), eq(gameEvents.isDeleted, false)));
        const activeMax = activeTail?.maxNumber != null ? Number(activeTail.maxNumber) : 0;
        const [lastDeleted] = await tx.select()
          .from(gameEvents)
          .where(and(
            eq(gameEvents.gameId, gameId),
            eq(gameEvents.isDeleted, true),
            gt(gameEvents.eventNumber, activeMax),
          ))
          .orderBy(asc(gameEvents.eventNumber))
          .limit(1);
        if (!lastDeleted) throw new ScoringAbortReply(400, 'No events to redo');
        if (request.body?.targetEventNumber !== undefined && lastDeleted.eventNumber !== targetEventNumber) {
          throw new ScoringAbortReply(409, 'The next redo does not match this phone. Refresh the game.');
        }

        if (lastDeleted.eventType === 'substitution' && lastDeleted.eventDetail) {
          const replayed = await redoSubstitutionLineupChanges(gameId, lastDeleted, tx);
          if (!replayed.ok) {
            throw new ScoringAbortReply(400, replayed.message || 'Cannot redo substitution');
          }
        }
        await tx.update(gameEvents)
          .set({ isDeleted: false })
          .where(eq(gameEvents.id, lastDeleted.id));

        const allEvents = await tx.select().from(gameEvents)
          .where(and(eq(gameEvents.gameId, gameId), eq(gameEvents.isDeleted, false)))
          .orderBy(gameEvents.eventNumber);
        const state = computeGameState(allEvents);
        await tx.update(games).set({
          homeScore: state.homeScore,
          awayScore: state.awayScore,
          currentInning: state.inning,
          currentHalf: state.half,
          currentOuts: state.outs,
          updatedAt: new Date(),
        }).where(eq(games.id, gameId));
        if (lockedBook.isFinalized) {
          await finalizeGameInTransaction(tx, gameId, user?.id, { recompute: true });
        }
        return {
          lastDeleted,
          state,
        };
      });
      if ('duplicate' in result) return reply.send({ success: true, duplicate: true });

      try { getIO().to(`game:${gameId}`).emit('game:update', { state: result.state }); } catch {}

      return reply.send({
        redone: result.lastDeleted.eventNumber,
        redoneType: result.lastDeleted.eventType,
        state: result.state,
      });
    } catch (err) {
      if (err instanceof ScoringAbortReply || err instanceof FinalizeGameError) {
        return reply.status(err.statusCode).send({ message: err.message });
      }
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to redo' });
    }
  });

  // ── PUT /:gameId/event/:eventId ── Edit an existing event
  app.put<{
    Params: { gameId: string; eventId: string };
    Body: Record<string, any>;
  }>('/:gameId/event/:eventId', async (request, reply) => {
    try {
      const gameId = parseInt(request.params.gameId, 10);
      const eventId = parseInt(request.params.eventId, 10);
      const body = request.body;
      if (Number.isNaN(gameId) || Number.isNaN(eventId) || !body || typeof body !== 'object' || Array.isArray(body)) {
        return reply.status(400).send({ message: 'Invalid game or event id' });
      }

      const result = await db.transaction(async (tx) => {
      const lockedBook = await lockBookForWrite(tx, gameId, isStatistician(request));
      const [existing] = await tx.select().from(gameEvents)
        .where(and(eq(gameEvents.id, eventId), eq(gameEvents.gameId, gameId)))
        .limit(1);
      if (!existing) throw new ScoringAbortReply(404, 'Event not found');
      if (existing.isDeleted) throw new ScoringAbortReply(400, 'Deleted events cannot be edited; redo the event first');

      const allowedFields: Record<string, (v: any) => any> = {
        inning: (v) => Math.max(1, Math.floor(Number(v)) || 1),
        half: (v) => normalizeHalf(v),
        eventType: (v) => v,
        eventDetail: (v) => v == null ? null : String(v),
        rbi: (v) => v ?? 0,
        runsScored: (v) => v ?? 0,
        outsRecorded: (v) => v ?? 0,
        errorsOnPlay: (v) => v ?? 0,
        balls: (v) => Math.max(0, Math.min(3, Math.floor(Number(v) || 0))),
        strikes: (v) => Math.max(0, Math.min(2, Math.floor(Number(v) || 0))),
        fieldingSequence: (v) => v ?? null,
        putoutFielderIds: (v) => uniqueNumberArray(v),
        assistFielderIds: (v) => uniqueNumberArray(v),
        errorFielderIds: (v) => uniqueNumberArray(v),
        pitchCount: (v) => (v == null || v === '' ? null : Number(v)),
        pitchSequence: (v) => v ?? null,
        hitLocationX: (v) => v != null ? String(v) : null,
        hitLocationY: (v) => v != null ? String(v) : null,
        hitType: (v) => v ?? null,
        hitHardness: (v) => v ?? null,
        runnerFirstId: (v) => v ?? null,
        runnerSecondId: (v) => v ?? null,
        runnerThirdId: (v) => v ?? null,
        runnersScored: (v) => v ?? [],
        runnerScoredReasons: (v) => v ?? [],
        batterId: (v) => v ?? null,
        batterSide: (v) => {
          if (v === '' || v == null) return null;
          const c = String(v).trim().toUpperCase().charAt(0);
          return c === 'L' || c === 'R' ? c : null;
        },
        pitcherId: (v) => v ?? null,
      };

      const updates: Record<string, any> = {};
      for (const [key, transform] of Object.entries(allowedFields)) {
        if (key in body) updates[key] = transform(body[key]);
      }

      if (Object.keys(updates).length === 0) {
        throw new ScoringAbortReply(400, 'No valid fields to update');
      }
      if (existing.eventType === 'substitution' || updates.eventType === 'substitution') {
        throw new ScoringAbortReply(400, 'Substitution events cannot be edited here; delete and re-enter the substitution so lineup state stays synchronized');
      }

      const candidate = {
        eventType: 'eventType' in updates ? updates.eventType : existing.eventType,
        eventDetail: 'eventDetail' in updates ? updates.eventDetail : existing.eventDetail,
        inning: 'inning' in updates ? updates.inning : existing.inning,
        half: 'half' in updates ? updates.half : existing.half,
        outsRecorded: 'outsRecorded' in updates ? updates.outsRecorded : existing.outsRecorded,
        runsScored: 'runsScored' in updates ? updates.runsScored : existing.runsScored,
        runnersScored: 'runnersScored' in updates ? updates.runnersScored : jsonbNumberArray(existing.runnersScored),
        runnerScoredReasons: 'runnerScoredReasons' in updates ? updates.runnerScoredReasons : jsonbStringArray(existing.runnerScoredReasons),
        runnerFirstId: 'runnerFirstId' in updates ? updates.runnerFirstId : existing.runnerFirstId,
        runnerSecondId: 'runnerSecondId' in updates ? updates.runnerSecondId : existing.runnerSecondId,
        runnerThirdId: 'runnerThirdId' in updates ? updates.runnerThirdId : existing.runnerThirdId,
        errorFielderIds: 'errorFielderIds' in updates ? updates.errorFielderIds : uniqueNumberArray(existing.errorFielderIds),
        errorsOnPlay: 'errorsOnPlay' in updates ? updates.errorsOnPlay : existing.errorsOnPlay,
        putoutFielderIds: 'putoutFielderIds' in updates ? updates.putoutFielderIds : uniqueNumberArray(existing.putoutFielderIds),
      };
      if (candidate.eventType === 'end_half_inning' && Number(candidate.outsRecorded) === 0) {
        const [eventGame] = await tx
          .select({ leagueId: games.leagueId })
          .from(games)
          .where(eq(games.id, gameId))
          .limit(1);
        if (!eventGame) throw new ScoringAbortReply(404, 'Game not found');
        if (!(await lineupRulesForLeague(eventGame.leagueId, tx)).youth) {
          throw new ScoringAbortReply(400, 'Only Jaunieši games can end a half-inning without recording the remaining outs');
        }
      }
      const activeEventsBeforeUpdate = await tx.select().from(gameEvents)
        .where(and(eq(gameEvents.gameId, gameId), eq(gameEvents.isDeleted, false)))
        .orderBy(gameEvents.eventNumber);
      const previous = computeGameState(activeEventsBeforeUpdate.filter((e) => e.eventNumber < existing.eventNumber));
      const validationOptions = { expectedState: previous, strictState: true, requirePickoffPutout: true };
      const eventValidation = validateScoringEventPayload(candidate, validationOptions);
      if (!eventValidation.ok) {
        const oldValidation = validateScoringEventPayload({
          ...toSharedGameEvent(existing),
          runnerScoredReasons: jsonbStringArray(existing.runnerScoredReasons),
          errorFielderIds: uniqueNumberArray(existing.errorFielderIds),
          putoutFielderIds: uniqueNumberArray(existing.putoutFielderIds),
        }, validationOptions);
        // Legacy plays can lack runner attribution. A description-only correction
        // changes the replayed state only for pitch outcomes and score adjustments.
        const detailAffectsState = candidate.eventType === 'pitch' || candidate.eventType === 'adjust_score';
        const replayFieldsChanged = Object.keys(candidate).some((key) =>
          key in updates && (key !== 'eventDetail' || detailAffectsState),
        );
        if (replayFieldsChanged || oldValidation.ok || oldValidation.message !== eventValidation.message) {
          throw new ScoringAbortReply(400, eventValidation.message);
        }
      }
      if ('errorFielderIds' in updates || 'errorsOnPlay' in updates) {
        if (eventValidation.ok) updates.errorsOnPlay = eventValidation.normalizedErrorsOnPlay;
      }

      if (candidate.eventType === 'adjust_score' && ('eventDetail' in updates || 'eventType' in updates)) {
        let detail: { homeDelta?: number; awayDelta?: number } | null = null;
        try { detail = JSON.parse(String('eventDetail' in updates ? updates.eventDetail : existing.eventDetail)); } catch {}
        if (!detail || !Number.isSafeInteger(detail.homeDelta) || !Number.isSafeInteger(detail.awayDelta)) {
          throw new ScoringAbortReply(400, 'Score adjustments require a whole-number change for each team');
        }
      }

      // Basic validation / normalization for scorer attribution.
      if ('runnersScored' in updates || 'runnerScoredReasons' in updates || 'runsScored' in updates) {
        const nextRunners: number[] = 'runnersScored' in updates
          ? updates.runnersScored
          : jsonbNumberArray(existing.runnersScored);
        const nextReasons: string[] = 'runnerScoredReasons' in updates
          ? updates.runnerScoredReasons
          : jsonbStringArray(existing.runnerScoredReasons);
        const nextRunsScored: number = 'runsScored' in updates
          ? updates.runsScored
          : Number(existing.runsScored ?? 0);

        const rs = Array.isArray(nextRunners) ? nextRunners : [];
        const rr = Array.isArray(nextReasons) ? nextReasons : [];

        if (rr.length !== 0 && rr.length !== rs.length) {
          throw new ScoringAbortReply(400, 'runnerScoredReasons length must match runnersScored length (or be empty)');
        }
        // Enforce consistency: runsScored should match the number of scorers when provided.
        if (rs.length !== nextRunsScored) {
          throw new ScoringAbortReply(400, `runsScored (${nextRunsScored}) must equal runnersScored length (${rs.length})`);
        }
        // If reasons omitted, default to on_play for each scorer.
        if (rr.length === 0 && rs.length > 0 && 'runnerScoredReasons' in updates) {
          const eventType = String('eventType' in updates ? updates.eventType : existing.eventType ?? '');
          updates.runnerScoredReasons = defaultRunnerScoredReasons(eventType, rs.length);
        }
      }

      const activeEventsAfterUpdate = activeEventsBeforeUpdate.map((event) =>
        event.id === eventId ? { ...event, ...updates } : event,
      );
      const state = validateCorrection(activeEventsBeforeUpdate, activeEventsAfterUpdate, existing.eventNumber);
      await tx.update(gameEvents).set(updates).where(eq(gameEvents.id, eventId));

      await tx.update(games).set({
        bookRevision: randomUUID(),
        homeScore: state.homeScore,
        awayScore: state.awayScore,
        currentInning: state.inning,
        currentHalf: state.half,
        currentOuts: state.outs,
        updatedAt: new Date(),
      }).where(eq(games.id, gameId));

      if (lockedBook.isFinalized) {
        await finalizeGameInTransaction(tx, gameId, request.user?.id, { recompute: true });
      }
      return { state };
      });

      try { getIO().to(`game:${gameId}`).emit('game:update', { state: result.state }); } catch {}
      return reply.send({ updated: eventId, state: result.state });
    } catch (err) {
      if (err instanceof ScoringAbortReply || err instanceof FinalizeGameError) {
        return reply.status(err.statusCode).send({ message: err.message });
      }
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to edit event' });
    }
  });

  // ── DELETE /:gameId/event/:eventId ── Soft-delete a specific event
  app.delete<{ Params: { gameId: string; eventId: string } }>('/:gameId/event/:eventId', async (request, reply) => {
    try {
      const gameId = parseInt(request.params.gameId, 10);
      const eventId = parseInt(request.params.eventId, 10);
      if (Number.isNaN(gameId) || Number.isNaN(eventId)) {
        return reply.status(400).send({ message: 'Invalid game or event id' });
      }

      const result = await db.transaction(async (tx) => {
        const lockedBook = await lockBookForWrite(tx, gameId, isStatistician(request));
        const [existing] = await tx.select().from(gameEvents)
          .where(and(eq(gameEvents.id, eventId), eq(gameEvents.gameId, gameId)))
          .limit(1);
        if (!existing) throw new ScoringAbortReply(404, 'Event not found');

        const before = await tx.select().from(gameEvents)
          .where(and(eq(gameEvents.gameId, gameId), eq(gameEvents.isDeleted, false)))
          .orderBy(gameEvents.eventNumber);
        if (existing.isDeleted) return { state: computeGameState(before) };
        const state = validateCorrection(before, before.filter((event) => event.id !== eventId), existing.eventNumber);
        await tx.update(gameEvents)
          .set({ isDeleted: true })
          .where(eq(gameEvents.id, eventId));
        if (existing.eventType === 'substitution') {
          await rebuildSubstitutionLineupState(gameId, existing.id, tx);
        }

        await tx.update(games).set({
          bookRevision: randomUUID(),
          homeScore: state.homeScore,
          awayScore: state.awayScore,
          currentInning: state.inning,
          currentHalf: state.half,
          currentOuts: state.outs,
          updatedAt: new Date(),
        }).where(eq(games.id, gameId));
        if (lockedBook.isFinalized) {
          await finalizeGameInTransaction(tx, gameId, request.user?.id, { recompute: true });
        }
        return { state };
      });

      try { getIO().to(`game:${gameId}`).emit('game:update', { state: result.state }); } catch {}

      return reply.send({ deleted: eventId, state: result.state });
    } catch (err) {
      if (err instanceof ScoringAbortReply || err instanceof FinalizeGameError) {
        return reply.status(err.statusCode).send({ message: err.message });
      }
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to delete event' });
    }
  });

  // ── GET /:gameId/state-at/:eventNumber ── Time-travel preview
  app.get<{ Params: { gameId: string; eventNumber: string } }>('/:gameId/state-at/:eventNumber', async (request, reply) => {
    try {
      const gameId = parseInt(request.params.gameId, 10);
      const upTo = parseInt(request.params.eventNumber, 10);
      if (!Number.isInteger(gameId) || gameId <= 0 || !Number.isInteger(upTo) || upTo < 0) {
        return reply.status(400).send({ message: 'Invalid game or event number' });
      }

      const events = await db.select().from(gameEvents)
        .where(and(eq(gameEvents.gameId, gameId), eq(gameEvents.isDeleted, false), sql`${gameEvents.eventNumber} <= ${upTo}`))
        .orderBy(gameEvents.eventNumber);

      const last = events.at(-1);
      const before = computeGameState(last?.eventNumber === upTo ? events.slice(0, -1) : events);
      const state = last?.eventNumber === upTo ? applyEvent(before, toSharedGameEvent(last)) : before;
      return reply.send({ before, state, eventCount: events.length });
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to get state at event' });
    }
  });

  // ── PUT /:gameId/substitute ── Substitute a player
  app.put<{
    Params: { gameId: string };
    Body: {
      outPlayerId: number;
      inPlayerId: number;
      teamId: number;
      position: number | null;
      inning: number;
      half: string;
      /** Distinguishes pinch-hit / pinch-run style subs from defensive replacements in play-by-play. */
      subKind?: 'offensive' | 'defensive';
      clientOpId?: string;
      expectedRevision?: string;
    };
  }>('/:gameId/substitute', async (request, reply) => {
    try {
      const gameId = parseInt(request.params.gameId, 10);
      const { outPlayerId, inPlayerId, teamId, position, inning, half } = request.body;
      const subKind =
        request.body.subKind === 'offensive' || request.body.subKind === 'defensive'
          ? request.body.subKind
          : 'defensive';

      const user = request.user;
      const halfNorm = normalizeHalf(half);
      const inningNum = Math.max(1, Math.floor(Number(inning)) || 1);
      const newState = await db.transaction(async (tx) => {
        const lockedBook = await lockBookForWrite(tx, gameId, isStatistician(request));
        if (!(await claimClientOp(tx, gameId, lockedBook.bookRevision, request.body))) return { duplicate: true as const };

        const substitutionRules = await lineupRulesForLeague(lockedBook.leagueId, tx);
        if (substitutionRules.youth) {
          // A player can re-enter for their own team, but can't switch sides mid-game.
          const [opponentEntry] = await tx.select({ id: gameLineups.id })
            .from(gameLineups)
            .where(and(
              eq(gameLineups.gameId, gameId),
              eq(gameLineups.playerId, inPlayerId),
              ne(gameLineups.teamId, teamId),
            ))
            .limit(1);
          if (opponentEntry) {
            throw new ScoringAbortReply(400, 'Incoming player is already in the other team’s lineup for this game');
          }
        }
        const normalizedPosition = position == null ? null : Number(position);
        if (
          (normalizedPosition == null && !substitutionRules.youth) ||
          (normalizedPosition != null &&
            (substitutionRules.youth
              ? !isNumberedFielder(normalizedPosition)
              : !Number.isInteger(normalizedPosition) || normalizedPosition < 1 || normalizedPosition > 10))
        ) {
          throw new ScoringAbortReply(
            400,
            substitutionRules.youth
              ? 'Jaunieši substitutions use positions 1–9, an extra fielder spot, or bats only'
              : 'Substitutions require a defensive position 1–10',
          );
        }

        const nameRows = await tx.select({
          id: players.id,
          firstName: players.firstName,
          lastName: players.lastName,
        }).from(players).where(inArray(players.id, [outPlayerId, inPlayerId]));
        const outRow = nameRows.find((r) => r.id === outPlayerId);
        const inRow = nameRows.find((r) => r.id === inPlayerId);
        const outName = `${outRow?.firstName ?? ''} ${outRow?.lastName ?? ''}`.trim() || `Player #${outPlayerId}`;
        const inName = `${inRow?.firstName ?? ''} ${inRow?.lastName ?? ''}`.trim() || `Player #${inPlayerId}`;

        const detail = JSON.stringify({
          kind: 'player_change',
          subKind,
          position: normalizedPosition,
          teamId,
          outPlayerId,
          inPlayerId,
          outName,
          inName,
        });

        await clearRedoTail(gameId, tx);

        const allEventsBefore = await tx.select().from(gameEvents)
          .where(and(eq(gameEvents.gameId, gameId), eq(gameEvents.isDeleted, false)))
          .orderBy(gameEvents.eventNumber);
        const stateBefore = computeGameState(allEventsBefore);

        const applied = await applyPlayerSubstitutionLineup(gameId, {
          outPlayerId,
          inPlayerId,
          teamId,
          position: normalizedPosition,
          inning: inningNum,
          half: halfNorm,
        }, tx);
        if (!applied.ok) throw new Error(`SUBSTITUTION_VALIDATION:${applied.message}`);

        const [maxEvt] = await tx
          .select({ maxNum: max(gameEvents.eventNumber) })
          .from(gameEvents)
          .where(eq(gameEvents.gameId, gameId));
        const eventNumber = ((maxEvt?.maxNum as number) || 0) + 1;

        await tx.insert(gameEvents).values({
          gameId,
          eventNumber,
          inning: inningNum,
          half: halfNorm,
          batterId: null,
          pitcherId: null,
          eventType: 'substitution',
          eventDetail: detail,
          rbi: 0,
          runsScored: 0,
          outsRecorded: 0,
          errorsOnPlay: 0,
          balls: 0,
          strikes: 0,
          runnerFirstId: stateBefore.bases.first,
          runnerSecondId: stateBefore.bases.second,
          runnerThirdId: stateBefore.bases.third,
          runnersScored: [],
          runnerScoredReasons: [],
          createdBy: user?.id ?? null,
        });

        const allAfter = await tx.select().from(gameEvents)
          .where(and(eq(gameEvents.gameId, gameId), eq(gameEvents.isDeleted, false)))
          .orderBy(gameEvents.eventNumber);
        const state = computeGameState(allAfter);

        await tx.update(games).set({
          homeScore: state.homeScore,
          awayScore: state.awayScore,
          currentInning: state.inning,
          currentHalf: state.half,
          currentOuts: state.outs,
          updatedAt: new Date(),
        }).where(eq(games.id, gameId));

        if (lockedBook.isFinalized) {
          await finalizeGameInTransaction(tx, gameId, user?.id, { recompute: true });
        }
        return { state };
      });

      if ('duplicate' in newState) return reply.send({ success: true, duplicate: true });

      try {
        getIO().to(`game:${gameId}`).emit('game:update', { state: newState.state });
      } catch {}

      return reply.send({ success: true });
    } catch (err) {
      if (err instanceof ScoringAbortReply || err instanceof FinalizeGameError) {
        return reply.status(err.statusCode).send({ message: err.message });
      }
      if (err instanceof Error && err.message.startsWith('SUBSTITUTION_VALIDATION:')) {
        return reply.status(400).send({ message: err.message.replace('SUBSTITUTION_VALIDATION:', '') });
      }
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to substitute' });
    }
  });

  // ── PUT /:gameId/swap-positions ── Swap defensive positions between active players
  app.put<{
    Params: { gameId: string };
    Body: {
      changes: Array<{ playerId: number; newPosition: number }>;
      clientOpId?: string;
      expectedRevision?: string;
    };
  }>('/:gameId/swap-positions', async (request, reply) => {
    try {
      const gameId = parseInt(request.params.gameId, 10);
      const { changes } = request.body;

      if (!changes || changes.length === 0) {
        return reply.status(400).send({ message: 'No changes provided' });
      }
      const normalizedChanges = changes.map((change) => ({
        playerId: Number(change.playerId),
        newPosition: Number(change.newPosition),
      }));
      if (new Set(normalizedChanges.map((change) => change.playerId)).size !== normalizedChanges.length) {
        return reply.status(400).send({ message: 'Each player can only appear once in a position change' });
      }

      const user = request.user;
      const newState = await db.transaction(async (tx) => {
        const lockedBook = await lockBookForWrite(tx, gameId, isStatistician(request));
        if (!(await claimClientOp(tx, gameId, lockedBook.bookRevision, request.body))) return { duplicate: true as const };

        const [swapGame] = await tx
          .select({ leagueId: games.leagueId })
          .from(games)
          .where(eq(games.id, gameId))
          .limit(1);
        if (!swapGame) throw new ScoringAbortReply(404, 'Game not found');
        const swapRules = await lineupRulesForLeague(swapGame.leagueId, tx);
        if (normalizedChanges.some((change) =>
          !Number.isInteger(change.playerId) ||
          !Number.isInteger(change.newPosition) ||
          (swapRules.youth
            ? !isNumberedFielder(change.newPosition)
            : change.newPosition < 1 || change.newPosition > 10)
        )) {
          throw new ScoringAbortReply(400, 'Position changes must include valid player IDs and positions');
        }
        const snapshots: Array<{
          playerId: number;
          teamId: number;
          oldPosition: number;
          newPosition: number;
          firstName: string;
          lastName: string;
        }> = [];

        for (const change of normalizedChanges) {
          const [row] = await tx.select({
            teamId: gameLineups.teamId,
            position: gameLineups.position,
            playerId: gameLineups.playerId,
            firstName: players.firstName,
            lastName: players.lastName,
          })
            .from(gameLineups)
            .innerJoin(players, eq(players.id, gameLineups.playerId))
            .where(and(
              eq(gameLineups.gameId, gameId),
              eq(gameLineups.playerId, change.playerId),
              eq(gameLineups.isActive, true),
            ))
            .limit(1);

          if (!row) throw new Error(`POSITION_SWAP_VALIDATION:Player #${change.playerId} is not active in this game`);
          if (row.position == null) {
            throw new Error(`POSITION_SWAP_VALIDATION:Player #${change.playerId} has no defensive position (vacant slot)`);
          }
          snapshots.push({
            playerId: change.playerId,
            teamId: row.teamId,
            oldPosition: row.position,
            newPosition: change.newPosition,
            firstName: row.firstName,
            lastName: row.lastName,
          });
        }

        const changeByPlayerId = new Map(normalizedChanges.map((change) => [change.playerId, change.newPosition]));
        const changedTeamIds = [...new Set(snapshots.map((snapshot) => snapshot.teamId))];
        const activeRows = await tx.select({
          playerId: gameLineups.playerId,
          teamId: gameLineups.teamId,
          position: gameLineups.position,
        })
          .from(gameLineups)
          .where(and(
            eq(gameLineups.gameId, gameId),
            eq(gameLineups.isActive, true),
            inArray(gameLineups.teamId, changedTeamIds),
          ));
        const finalPositionsByTeam = new Map<number, Set<number>>();
        for (const row of activeRows) {
          if (row.playerId == null || row.position == null) continue;
          const finalPosition = changeByPlayerId.get(row.playerId) ?? row.position;
          const positions = finalPositionsByTeam.get(row.teamId) ?? new Set<number>();
          if (positions.has(finalPosition)) {
            throw new Error('POSITION_SWAP_VALIDATION:Two active players on the same team cannot be assigned the same position');
          }
          positions.add(finalPosition);
          finalPositionsByTeam.set(row.teamId, positions);
        }

        await clearRedoTail(gameId, tx);

        const allEventsBefore = await tx.select().from(gameEvents)
          .where(and(eq(gameEvents.gameId, gameId), eq(gameEvents.isDeleted, false)))
          .orderBy(gameEvents.eventNumber);
        const stateBefore = computeGameState(allEventsBefore);

        for (const change of normalizedChanges) {
          await tx.update(gameLineups)
            .set({ position: change.newPosition })
            .where(and(
              eq(gameLineups.gameId, gameId),
              eq(gameLineups.playerId, change.playerId),
              eq(gameLineups.isActive, true),
            ));
        }

        const [maxEvt] = await tx
          .select({ maxNum: max(gameEvents.eventNumber) })
          .from(gameEvents)
          .where(eq(gameEvents.gameId, gameId));
        const eventNumber = ((maxEvt?.maxNum as number) || 0) + 1;

        const detail = JSON.stringify({
          kind: 'position_swap',
          changes: snapshots.map((s) => ({
            playerId: s.playerId,
            firstName: s.firstName,
            lastName: s.lastName,
            oldPosition: s.oldPosition,
            newPosition: s.newPosition,
          })),
        });

        await tx.insert(gameEvents).values({
          gameId,
          eventNumber,
          inning: stateBefore.inning,
          half: stateBefore.half,
          batterId: null,
          pitcherId: null,
          eventType: 'substitution',
          eventDetail: detail,
          rbi: 0,
          runsScored: 0,
          outsRecorded: 0,
          errorsOnPlay: 0,
          balls: 0,
          strikes: 0,
          runnerFirstId: stateBefore.bases.first,
          runnerSecondId: stateBefore.bases.second,
          runnerThirdId: stateBefore.bases.third,
          runnersScored: [],
          runnerScoredReasons: [],
          createdBy: user?.id ?? null,
        });

        const allAfter = await tx.select().from(gameEvents)
          .where(and(eq(gameEvents.gameId, gameId), eq(gameEvents.isDeleted, false)))
          .orderBy(gameEvents.eventNumber);
        const stateAfter = computeGameState(allAfter);

        await tx.update(games).set({
          homeScore: stateAfter.homeScore,
          awayScore: stateAfter.awayScore,
          currentInning: stateAfter.inning,
          currentHalf: stateAfter.half,
          currentOuts: stateAfter.outs,
          updatedAt: new Date(),
        }).where(eq(games.id, gameId));

        if (lockedBook.isFinalized) {
          await finalizeGameInTransaction(tx, gameId, user?.id, { recompute: true });
        }
        return { state: stateAfter };
      });

      if ('duplicate' in newState) return reply.send({ success: true, duplicate: true });

      try {
        getIO().to(`game:${gameId}`).emit('game:update', { state: newState.state });
      } catch {}

      return reply.send({ success: true });
    } catch (err) {
      if (err instanceof ScoringAbortReply || err instanceof FinalizeGameError) {
        return reply.status(err.statusCode).send({ message: err.message });
      }
      if (err instanceof Error && err.message.startsWith('POSITION_SWAP_VALIDATION:')) {
        return reply.status(400).send({ message: err.message.replace('POSITION_SWAP_VALIDATION:', '') });
      }
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to swap positions' });
    }
  });


  // ── PUT /:gameId/adjust-score ── Manually adjust the score
  app.put<{
    Params: { gameId: string };
    Body: { homeScore: number; awayScore: number; clientOpId?: string; expectedRevision?: string };
  }>('/:gameId/adjust-score', async (request, reply) => {
    try {
      const gameId = parseInt(request.params.gameId, 10);
      if (Number.isNaN(gameId)) return reply.status(400).send({ message: 'Invalid game id' });
      const user = request.user;
      const targetHome = request.body?.homeScore;
      const targetAway = request.body?.awayScore;
      if (![targetHome, targetAway].every(n => Number.isInteger(n) && n >= 0 && n <= 99)) {
        return reply.status(400).send({ message: 'Both scores must be whole numbers from 0 to 99' });
      }

      const result = await db.transaction(async (tx) => {
        const lockedBook = await lockBookForWrite(tx, gameId, isStatistician(request));
        if (!(await claimClientOp(tx, gameId, lockedBook.bookRevision, request.body))) {
          return { duplicate: true as const };
        }
        const allEvents = await tx.select().from(gameEvents)
          .where(and(eq(gameEvents.gameId, gameId), eq(gameEvents.isDeleted, false)))
          .orderBy(gameEvents.eventNumber);
        const state = computeGameState(allEvents);
        const homeDelta = targetHome - state.homeScore;
        const awayDelta = targetAway - state.awayScore;
        if (homeDelta === 0 && awayDelta === 0) {
          return { noOp: true as const, state };
        }

        await clearRedoTail(gameId, tx);
        const [maxEvt] = await tx
          .select({ maxNum: max(gameEvents.eventNumber) })
          .from(gameEvents)
          .where(eq(gameEvents.gameId, gameId));
        const eventNumber = ((maxEvt?.maxNum as number) || 0) + 1;
        const detail = JSON.stringify({ homeDelta, awayDelta });
        await tx.insert(gameEvents).values({
          gameId,
          eventNumber,
          inning: state.inning,
          half: state.half,
          batterId: null,
          pitcherId: null,
          eventType: 'adjust_score',
          eventDetail: detail,
          rbi: 0,
          runsScored: 0,
          outsRecorded: 0,
          errorsOnPlay: 0,
          balls: 0,
          strikes: 0,
          runnerFirstId: null,
          runnerSecondId: null,
          runnerThirdId: null,
          runnersScored: [],
          runnerScoredReasons: [],
          createdBy: user?.id ?? null,
        });
        const allAfter = await tx.select().from(gameEvents)
          .where(and(eq(gameEvents.gameId, gameId), eq(gameEvents.isDeleted, false)))
          .orderBy(gameEvents.eventNumber);
        const newState = computeGameState(allAfter);
        await tx.update(games).set({
          homeScore: newState.homeScore,
          awayScore: newState.awayScore,
          currentInning: newState.inning,
          currentHalf: newState.half,
          currentOuts: newState.outs,
          updatedAt: new Date(),
        }).where(eq(games.id, gameId));
        if (lockedBook.isFinalized) {
          await finalizeGameInTransaction(tx, gameId, user?.id, { recompute: true });
        }
        return { state: newState };
      });
      if ('duplicate' in result) return reply.send({ success: true, duplicate: true });
      if ('noOp' in result) return reply.send({ success: true, noOp: true, state: result.state });

      try {
        getIO().to(`game:${gameId}`).emit('game:update', { state: result.state });
      } catch {}

      return reply.send({ success: true, state: result.state });
    } catch (err) {
      if (err instanceof ScoringAbortReply || err instanceof FinalizeGameError) {
        return reply.status(err.statusCode).send({ message: err.message });
      }
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to adjust score' });
    }
  });

  // ── PUT /:gameId/active-lineup ── Fix batting order / fielding positions for active players (incl. vacant/ejected slots)
  app.put<{
    Params: { gameId: string };
    Body: {
      home: Array<{ id: number; playerId: number | null; battingOrder: number; position: number | null }>;
      away: Array<{ id: number; playerId: number | null; battingOrder: number; position: number | null }>;
    };
  }>('/:gameId/active-lineup', async (request, reply) => {
    try {
      const gameId = parseInt(request.params.gameId, 10);
      if (Number.isNaN(gameId)) {
        return reply.status(400).send({ message: 'Invalid game id' });
      }

      const body = request.body ?? {};
      const homeRows = Array.isArray(body.home) ? body.home : [];
      const awayRows = Array.isArray(body.away) ? body.away : [];

      const homePlayerIds = homeRows
        .map((row) => row.playerId == null ? null : Number(row.playerId))
        .filter((id): id is number => id != null);
      const awayPlayerIds = awayRows
        .map((row) => row.playerId == null ? null : Number(row.playerId))
        .filter((id): id is number => id != null);
      const homePlayerSet = new Set(homePlayerIds);
      const crossTeamPlayer = awayPlayerIds.find((id) => homePlayerSet.has(id));
      if (crossTeamPlayer != null) {
        return reply.status(400).send({ message: 'The same player cannot be active for both teams in one game' });
      }

      const bodyHomeIds = new Set(homeRows.map((r) => Number(r.id)));
      const bodyAwayIds = new Set(awayRows.map((r) => Number(r.id)));

      await db.transaction(async (tx) => {
        await lockScoringGame(tx, gameId);
        const [lockedGame] = await tx.select({
          status: games.status,
          isFinalized: games.isFinalized,
          homeTeamId: games.homeTeamId,
          awayTeamId: games.awayTeamId,
          leagueId: games.leagueId,
        }).from(games).where(eq(games.id, gameId)).limit(1);
        if (!lockedGame) throw new ScoringAbortReply(404, 'Game not found');
        if (lockedGame.isFinalized) {
          throw new ScoringAbortReply(400, 'Cannot change lineup after the game is finalized');
        }
        if (lockedGame.status !== 'live' && lockedGame.status !== 'suspended') {
          throw new ScoringAbortReply(400, 'Active lineup can only be edited while the game is live or suspended');
        }

        const rules = await lineupRulesForLeague(lockedGame.leagueId, tx);

        function validateSide(
          label: string,
          rows: Array<{ id: number; playerId: number | null; battingOrder: number; position: number | null }>,
        ): string | null {
          if (rows.length === 0) return `${label}: lineup cannot be empty`;
          const ids = rows.map((r) => Number(r.id));
          if (ids.some((id) => !Number.isInteger(id) || id <= 0)) return `${label}: invalid lineup row id`;
          if (new Set(ids).size !== ids.length) return `${label}: duplicate lineup row id`;

          const realPids: number[] = [];
          for (const r of rows) {
            if (r.playerId == null) continue;
            const pid = Number(r.playerId);
            if (!Number.isInteger(pid) || pid <= 0) return `${label}: invalid player id`;
            realPids.push(pid);
          }
          if (new Set(realPids).size !== realPids.length) return `${label}: duplicate player in payload`;

          const lineupError = validateLineupEntries(rows, rules);
          return lineupError ? `${label}: ${lineupError}` : null;
        }

        const errH = validateSide('Home', homeRows);
        if (errH) throw new ScoringAbortReply(400, errH);
        const errA = validateSide('Away', awayRows);
        if (errA) throw new ScoringAbortReply(400, errA);

        const [leagueContext] = await tx
          .select({ seasonId: leagues.seasonId })
          .from(leagues)
          .where(eq(leagues.id, lockedGame.leagueId))
          .limit(1);
        if (!leagueContext?.seasonId) {
          throw new ScoringAbortReply(400, 'Game league has no season');
        }
        const requestedPlayerIds = [...homePlayerIds, ...awayPlayerIds];
        if (requestedPlayerIds.length > 0) {
          const rosterRows = await tx
            .select({ playerId: playerSeasons.playerId, teamId: playerSeasons.teamId })
            .from(playerSeasons)
            .where(and(
              eq(playerSeasons.seasonId, leagueContext.seasonId),
              inArray(playerSeasons.playerId, requestedPlayerIds),
              inArray(playerSeasons.teamId, [lockedGame.homeTeamId, lockedGame.awayTeamId]),
            ));
          const rosterKeys = new Set(rosterRows.map((row) => `${row.teamId}:${row.playerId}`));
          const invalidHome = homePlayerIds.find((id) => !rosterKeys.has(`${lockedGame.homeTeamId}:${id}`));
          if (invalidHome != null) {
            throw new ScoringAbortReply(400, `Home player #${invalidHome} is not on the game-season roster`);
          }
          const invalidAway = awayPlayerIds.find((id) => !rosterKeys.has(`${lockedGame.awayTeamId}:${id}`));
          if (invalidAway != null) {
            throw new ScoringAbortReply(400, `Away player #${invalidAway} is not on the game-season roster`);
          }
        }

        const lineupEntries = await tx.select({
          id: gameLineups.id,
          teamId: gameLineups.teamId,
          playerId: gameLineups.playerId,
          isActive: gameLineups.isActive,
        }).from(gameLineups).where(eq(gameLineups.gameId, gameId));
        const homeEntries = lineupEntries.filter((row) => row.teamId === lockedGame.homeTeamId);
        const awayEntries = lineupEntries.filter((row) => row.teamId === lockedGame.awayTeamId);
        const lockedHome = homeEntries.filter((row) => row.isActive);
        const lockedAway = awayEntries.filter((row) => row.isActive);
        const lockedHomeIds = new Set(lockedHome.map((row) => row.id));
        const lockedAwayIds = new Set(lockedAway.map((row) => row.id));
        if (lockedHomeIds.size !== bodyHomeIds.size || ![...lockedHomeIds].every((id) => bodyHomeIds.has(id))) {
          throw new ScoringAbortReply(409, 'Home lineup changed while this form was open. Refresh and try again.');
        }
        if (lockedAwayIds.size !== bodyAwayIds.size || ![...lockedAwayIds].every((id) => bodyAwayIds.has(id))) {
          throw new ScoringAbortReply(409, 'Away lineup changed while this form was open. Refresh and try again.');
        }
        if (rules.youth) {
          const homeAssigned = new Set(homeEntries.map((row) => row.playerId));
          const awayAssigned = new Set(awayEntries.map((row) => row.playerId));
          // Don't introduce a new cross-team assignment when editing an existing lineup.
          const addsOpposingPlayer = (
            ids: number[],
            own: typeof lockedHome,
            opponent: Set<number | null>,
          ) => ids.some((id) => opponent.has(id) && !own.some((row) => row.playerId === id));
          if (addsOpposingPlayer(homePlayerIds, lockedHome, awayAssigned) ||
              addsOpposingPlayer(awayPlayerIds, lockedAway, homeAssigned)) {
            throw new ScoringAbortReply(400, 'A player cannot switch teams during the same game');
          }
        }
        for (const row of homeRows) {
          await tx
            .update(gameLineups)
            .set({
              playerId: row.playerId == null ? null : Number(row.playerId),
              battingOrder: row.battingOrder,
              position: row.playerId == null || row.position == null ? null : Number(row.position),
            })
            .where(
              and(
                eq(gameLineups.id, row.id),
                eq(gameLineups.gameId, gameId),
                eq(gameLineups.teamId, lockedGame.homeTeamId),
                eq(gameLineups.isActive, true),
              ),
            );
        }
        for (const row of awayRows) {
          await tx
            .update(gameLineups)
            .set({
              playerId: row.playerId == null ? null : Number(row.playerId),
              battingOrder: row.battingOrder,
              position: row.playerId == null || row.position == null ? null : Number(row.position),
            })
            .where(
              and(
                eq(gameLineups.id, row.id),
                eq(gameLineups.gameId, gameId),
                eq(gameLineups.teamId, lockedGame.awayTeamId),
                eq(gameLineups.isActive, true),
              ),
            );
        }
        await tx.update(games).set({ bookRevision: randomUUID(), updatedAt: new Date() }).where(eq(games.id, gameId));
      });

      try {
        getIO().to(`game:${gameId}`).emit('game:update', { lineupAdjusted: true });
      } catch {}

      return reply.send({ success: true });
    } catch (err) {
      if (err instanceof ScoringAbortReply || err instanceof FinalizeGameError) {
        return reply.status(err.statusCode).send({ message: err.message });
      }
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to update active lineup' });
    }
  });

  // ── POST /:gameId/finalize ── Finalize the game
  app.post<{ Params: { gameId: string } }>('/:gameId/finalize', async (request, reply) => {
    try {
      const gameId = parseInt(request.params.gameId, 10);
      if (Number.isNaN(gameId)) return reply.status(400).send({ message: 'Invalid game id' });
      const user = request.user;

      const result = await finalizeGame(gameId, user?.id);

      try {
        getIO().to(`game:${gameId}`).emit('game:final', {
          gameId,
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
}
