/** Rebuild each finalized scorebook once. The diff and Apply use the same rows. */
import { and, eq, inArray } from 'drizzle-orm';
import { eraFromEarnedRuns, inningsFromOuts, outsFromInnings } from '@lbss/shared';
import { db } from '../db/index.js';
import { lockScoringGame } from '../lib/scoring-game-lock.js';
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
  prepareGameLines, replaceGameLines, type GameLines,
  recomputeSeasonBatting, recomputeSeasonFielding, recomputeSeasonPitching, recomputeStandings,
} from './finalize-game.js';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Input = { seasonId?: number | null; gameIds?: number[] | null; dryRun: boolean; userId: number | null };
type Value = number | string | boolean | null;
interface LineChange {
  category: keyof GameLines;
  field: string;
  before: Value;
  after: Value;
}

export interface StatTotals {
  er: number;
  era: number | null;
  ip: number;
  r: number;
  h: number;
  bb: number;
  k: number;
  rbi: number;
  homeRunsAllowed: number;
  wins: number;
  losses: number;
  fieldingInnings: number;
  putouts: number;
  assists: number;
  errors: number;
  doublePlays: number;
  triplePlays: number;
  passedBalls: number;
  catcherStolenBases: number;
  catcherCaughtStealing: number;
  pickoffs: number;
}

export interface RecomputePlayerDiff {
  playerId: number;
  name: string;
  changes: LineChange[];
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
  seasonKind: string;
  playoffSeriesId: number | null;
}

function emptyTotals(): StatTotals {
  return {
    er: 0, era: 0, ip: 0, r: 0, h: 0, bb: 0, k: 0, rbi: 0, homeRunsAllowed: 0, wins: 0, losses: 0,
    fieldingInnings: 0, putouts: 0, assists: 0, errors: 0, doublePlays: 0, triplePlays: 0,
    passedBalls: 0, catcherStolenBases: 0, catcherCaughtStealing: 0, pickoffs: 0,
  };
}

function addTotals(total: StatTotals, part: StatTotals) {
  const outs = outsFromInnings(total.ip) + outsFromInnings(part.ip);
  const fieldingOuts = outsFromInnings(total.fieldingInnings) + outsFromInnings(part.fieldingInnings);
  for (const key of Object.keys(total) as (keyof StatTotals)[]) {
    if (key !== 'ip' && key !== 'fieldingInnings' && key !== 'era') total[key] += part[key];
  }
  total.ip = inningsFromOuts(outs);
  total.fieldingInnings = inningsFromOuts(fieldingOuts);
  total.era = eraFromEarnedRuns(total.er, outs);
  return total;
}

type PlayerLines = { [K in keyof GameLines]?: GameLines[K][number] };
function totals({ pitching: p, batting: b, fielding: f }: PlayerLines): StatTotals {
  const er = p?.earnedRuns ?? 0;
  const ip = Number(p?.inningsPitched ?? 0);
  return {
    er, ip, era: eraFromEarnedRuns(er, outsFromInnings(ip)),
    r: p?.runsAllowed ?? 0, h: p?.hitsAllowed ?? 0, bb: p?.walksAllowed ?? 0, k: p?.strikeouts ?? 0,
    rbi: b?.rbi ?? 0, homeRunsAllowed: p?.homeRunsAllowed ?? 0,
    wins: Number(p?.decision === 'W'), losses: Number(p?.decision === 'L'),
    fieldingInnings: Number(f?.innings ?? 0), putouts: f?.putouts ?? 0, assists: f?.assists ?? 0,
    errors: f?.errors ?? 0, doublePlays: f?.doublePlays ?? 0, triplePlays: f?.triplePlays ?? 0,
    passedBalls: f?.passedBalls ?? 0, catcherStolenBases: f?.catcherStolenBases ?? 0,
    catcherCaughtStealing: f?.catcherCaughtStealing ?? 0, pickoffs: f?.pickoffs ?? 0,
  };
}

function byPlayer(lines: GameLines) {
  const players = new Map<number, PlayerLines>();
  for (const category of ['batting', 'pitching', 'fielding'] as const) {
    for (const row of lines[category]) {
      players.set(row.playerId, { ...players.get(row.playerId), [category]: row });
    }
  }
  return players;
}

function compareLines(previous: PlayerLines, next: PlayerLines): LineChange[] {
  const changes: LineChange[] = [];
  for (const category of ['batting', 'pitching', 'fielding'] as const) {
    const a: Record<string, Value> | undefined = previous[category];
    const b: Record<string, Value> | undefined = next[category];
    if (!a && !b) continue;
    if (!a || !b) changes.push({ category, field: 'line', before: !!a, after: !!b });
    for (const field of Object.keys(b ?? a!)) {
      if (field === 'id' || field === 'playerId' || field === 'gameId') continue;
      const before = a?.[field] ?? null;
      const after = b?.[field] ?? null;
      if (before === after) continue;
      if ((field === 'innings' || field === 'inningsPitched') && before != null && after != null && Number(before) === Number(after)) continue;
      if ((!a || !b) && (before ?? after) === 0) continue;
      changes.push({ category, field, before, after });
    }
  }
  return changes;
}

function byGame<T extends { gameId: number }>(rows: T[]) {
  const map = new Map<number, T[]>();
  for (const row of rows) {
    const list = map.get(row.gameId);
    if (list) list.push(row);
    else map.set(row.gameId, [row]);
  }
  return map;
}

export class RecomputeFailure extends Error {
  constructor(public readonly gameId: number, cause: unknown) {
    super(`Could not rebuild game #${gameId}. No stat changes were committed.`, { cause });
  }
}

export async function recomputeStoredStats(input: Input): Promise<RecomputeReport> {
  try {
    // All requested seasons share one transaction. This also keeps the backup
    // and successful audit on the same snapshot as the rows being replaced.
    return await db.transaction((tx) => run(tx, input), {
      isolationLevel: input.dryRun ? 'repeatable read' : 'serializable',
    });
  } catch (error) {
    // Record a failed attempt only after the transaction (including any backup)
    // has rolled back. An audit failure must not mask the original game error.
    if (!input.dryRun) {
      await db.insert(statRecomputeAudits).values({
        userId: input.userId, dryRun: false, backupId: null,
        scope: { seasonId: input.seasonId, gameIds: input.gameIds, applyFailed: true,
          failedGameId: error instanceof RecomputeFailure ? error.gameId : null },
        totalsBefore: {}, totalsAfter: {},
      }).catch(() => undefined);
    }
    throw error;
  }
}

async function run(tx: Tx, input: Input): Promise<RecomputeReport> {
  const seasonId = input.seasonId ?? null;
  const gameIds = input.gameIds ?? null;
  const selected = gameIds ? new Set(gameIds) : null;
  const conditions = [eq(games.isFinalized, true)];
  if (seasonId != null) conditions.push(eq(leagues.seasonId, seasonId));
  // A game filter limits writes, never the other games contributing to totals.
  if (gameIds) conditions.push(inArray(leagues.seasonId,
    tx.select({ seasonId: leagues.seasonId }).from(games).innerJoin(leagues, eq(games.leagueId, leagues.id))
      .where(and(eq(games.isFinalized, true), inArray(games.id, gameIds)))));

  const gameRows: GameRow[] = await tx
    .select({
      id: games.id, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId,
      homeScore: games.homeScore, awayScore: games.awayScore, leagueId: games.leagueId,
      coachPitch: leagues.coachPitch, seasonId: leagues.seasonId, seasonYear: seasons.year,
      seasonName: seasons.name, seasonKind: seasons.seasonKind, playoffSeriesId: games.playoffSeriesId,
    })
    .from(games)
    .innerJoin(leagues, eq(games.leagueId, leagues.id))
    .innerJoin(seasons, eq(leagues.seasonId, seasons.id))
    .where(and(...conditions))
    .orderBy(games.id);

  const ids = gameRows.map((game) => game.id);
  const targets = selected ? ids.filter((id) => selected.has(id)) : ids;
  if (!input.dryRun) {
    // Use the same lock as the live scorer, in a consistent order across runs.
    for (const id of targets) await lockScoringGame(tx, id);
  }

  const [eventRows, lineupRows, pitchingRows, battingRows, fieldingRows, teamRows] = await Promise.all([
    tx.select().from(gameEvents).where(and(inArray(gameEvents.gameId, targets), eq(gameEvents.isDeleted, false)))
      .orderBy(gameEvents.gameId, gameEvents.eventNumber),
    tx.select().from(gameLineups).where(inArray(gameLineups.gameId, targets)).orderBy(gameLineups.id),
    tx.select().from(playerGamePitching).where(inArray(playerGamePitching.gameId, ids)),
    tx.select().from(playerGameBatting).where(inArray(playerGameBatting.gameId, ids)),
    tx.select().from(playerGameFielding).where(inArray(playerGameFielding.gameId, ids)),
    tx.select({ id: teams.id, name: teams.name }).from(teams),
  ]);
  const events = byGame(eventRows);
  const lineups = byGame(lineupRows);
  const pitching = byGame(pitchingRows);
  const batting = byGame(battingRows);
  const fielding = byGame(fieldingRows);
  const teamNames = new Map(teamRows.map((team) => [team.id, team.name]));
  const seasonsById = new Map<number, RecomputeSeasonDiff>();
  const reportGames: RecomputeGameDiff[] = [];
  const writes = new Map<number, GameLines>();
  const affectedSeasons = new Set<number>();
  const affectedLeagues = new Set<number>();

  for (const game of gameRows) {
    try {
      const id = game.id;
      const previous = byPlayer({
        batting: batting.get(id) ?? [], pitching: pitching.get(id) ?? [], fielding: fielding.get(id) ?? [],
      });
      const built = !selected || selected.has(id)
        ? prepareGameLines(game, events.get(id) ?? [], lineups.get(id) ?? [], game.coachPitch)
        : null;
      const next = built ? byPlayer(built.lines) : previous;
      const playersOut: RecomputePlayerDiff[] = [];
      const gameBefore = emptyTotals();
      const gameAfter = emptyTotals();
      let ipMismatch = false;

      for (const playerId of new Set([...previous.keys(), ...next.keys()])) {
        const oldLine = previous.get(playerId) ?? {};
        const newLine = next.get(playerId) ?? {};
        const before = totals(oldLine);
        const after = totals(newLine);
        addTotals(gameBefore, before);
        addTotals(gameAfter, after);
        if (!built) continue;
        if (outsFromInnings(before.ip) !== outsFromInnings(after.ip)) ipMismatch = true;
        const changes = compareLines(oldLine, newLine);
        if (changes.length) playersOut.push({ playerId, name: `Player ${playerId}`, before, after, changes });
      }

      // Match the eligibility condition in all three season aggregate queries.
      let season = seasonsById.get(game.seasonId);
      if (!season) {
        season = { seasonId: game.seasonId, year: game.seasonYear, name: game.seasonName,
          before: emptyTotals(), after: emptyTotals() };
        seasonsById.set(game.seasonId, season);
      }
      if (game.playoffSeriesId == null || game.seasonKind === 'playoff') {
        addTotals(season.before, gameBefore);
        addTotals(season.after, gameAfter);
      }

      if (!built) continue;
      const flags: string[] = [];
      if (ipMismatch) flags.push('stored_ip_vs_recomputed_outs');
      if (built.scoreMismatch) flags.push(built.manualAdjustment ? 'manual_score_adjustment' : 'score_mismatch');
      if (playersOut.length || flags.length) {
        reportGames.push({
          gameId: id,
          label: `${teamNames.get(game.awayTeamId) ?? 'Away'} at ${teamNames.get(game.homeTeamId) ?? 'Home'}`,
          flags,
          score: built.manualAdjustment || built.scoreMismatch ? {
            storedHome: game.homeScore ?? 0, storedAway: game.awayScore ?? 0,
            playHome: built.playScore.home, playAway: built.playScore.away,
          } : null,
          before: gameBefore, after: gameAfter, players: playersOut,
        });
      }
      if (playersOut.length) {
        writes.set(id, built.lines);
        affectedSeasons.add(game.seasonId);
        affectedLeagues.add(game.leagueId);
      }
    } catch (error) {
      throw new RecomputeFailure(game.id, error);
    }
  }

  const playerIds = new Set(reportGames.flatMap((game) => game.players.map((player) => player.playerId)));
  if (playerIds.size) {
    const nameRows = await tx.select({ id: players.id, firstName: players.firstName, lastName: players.lastName })
      .from(players).where(inArray(players.id, [...playerIds]));
    const names = new Map(nameRows.map((player) => [player.id, `${player.firstName} ${player.lastName}`]));
    for (const game of reportGames) {
      for (const player of game.players) player.name = names.get(player.playerId) ?? player.name;
      game.players.sort((a, b) => a.name.localeCompare(b.name));
    }
  }

  const seasonsOut = [...seasonsById.values()].sort((a, b) => a.year - b.year || a.name.localeCompare(b.name));
  reportGames.sort((a, b) => (b.before.er - b.after.er) - (a.before.er - a.after.er) || a.gameId - b.gameId);
  const scope = { seasonId, gameIds, games: targets.length, changedGames: writes.size };
  const applied = !input.dryRun && writes.size > 0;
  let backupId: number | null = null;
  if (applied) {
    backupId = await backupStatTables(tx, [...writes.keys()], [...affectedSeasons], [...affectedLeagues], input.userId, scope);
    for (const [gameId, lines] of writes) {
      try {
        await replaceGameLines(tx, gameId, lines);
      } catch (error) {
        throw new RecomputeFailure(gameId, error);
      }
    }
    for (const id of affectedSeasons) {
      await recomputeSeasonBatting(id, tx);
      await recomputeSeasonPitching(id, tx);
      await recomputeSeasonFielding(id, tx);
    }
    for (const id of affectedLeagues) await recomputeStandings(id, tx);
  }

  const [audit] = await tx.insert(statRecomputeAudits).values({
    userId: input.userId, dryRun: input.dryRun, scope, backupId,
    totalsBefore: seasonsOut.map((s) => s.before).reduce(addTotals, emptyTotals()),
    totalsAfter: seasonsOut.map((s) => s.after).reduce(addTotals, emptyTotals()),
  }).returning({ id: statRecomputeAudits.id });
  return { dryRun: input.dryRun, applied, backupId, auditId: audit.id, scope, seasons: seasonsOut, games: reportGames };
}

async function backupStatTables(
  tx: Tx,
  gameIds: number[],
  seasonIds: number[],
  leagueIds: number[],
  userId: number | null,
  scope: unknown,
): Promise<number> {
  const [batting, pitching, fielding, seasonBatting, seasonPitching, seasonFielding, standingRows] = await Promise.all([
    tx.select().from(playerGameBatting).where(inArray(playerGameBatting.gameId, gameIds)),
    tx.select().from(playerGamePitching).where(inArray(playerGamePitching.gameId, gameIds)),
    tx.select().from(playerGameFielding).where(inArray(playerGameFielding.gameId, gameIds)),
    seasonIds.length ? tx.select().from(playerSeasonBatting).where(inArray(playerSeasonBatting.seasonId, seasonIds)) : Promise.resolve([]),
    seasonIds.length ? tx.select().from(playerSeasonPitching).where(inArray(playerSeasonPitching.seasonId, seasonIds)) : Promise.resolve([]),
    seasonIds.length ? tx.select().from(playerSeasonFielding).where(inArray(playerSeasonFielding.seasonId, seasonIds)) : Promise.resolve([]),
    leagueIds.length ? tx.select().from(standings).where(inArray(standings.leagueId, leagueIds)) : Promise.resolve([]),
  ]);
  const [saved] = await tx.insert(statRecomputeBackups).values({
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
