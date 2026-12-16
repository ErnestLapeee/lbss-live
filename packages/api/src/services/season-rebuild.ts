import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { outsFromInnings } from '@lbss/shared';
import { db } from '../db/index.js';
import {
  games, gameEvents, gameLineups, gameStatEdits, leagues, seasons, players, teams,
  playerGameBatting, playerGamePitching, playerGameFielding,
  playerSeasonBatting, playerSeasonPitching, playerSeasonFielding,
  statRecomputeBackups, statRecomputeAudits, type StatEditChange,
} from '../db/schema/index.js';
import { lockScoringGame } from '../lib/scoring-game-lock.js';
import {
  FinalizeGameError, finalizeGameRowSelect, pitchingGameScore, prepareGameLines, replaceGameLines,
  recomputeSeasonBatting, recomputeSeasonPitching, recomputeSeasonFielding, type GameLines,
} from './finalize-game.js';
import { categories, compareTotals, gameChanges, storedTotals, type Change, type Tx } from './season-preview.js';

type Request = { season: number; dryRun: boolean; previewHash?: string };

async function seasonRows(tx: Tx, seasonId: number) {
  return {
    batting: await tx.select().from(playerSeasonBatting).where(eq(playerSeasonBatting.seasonId, seasonId))
      .orderBy(playerSeasonBatting.teamId, playerSeasonBatting.playerId),
    pitching: await tx.select().from(playerSeasonPitching).where(eq(playerSeasonPitching.seasonId, seasonId))
      .orderBy(playerSeasonPitching.teamId, playerSeasonPitching.playerId),
    fielding: await tx.select().from(playerSeasonFielding).where(eq(playerSeasonFielding.seasonId, seasonId))
      .orderBy(playerSeasonFielding.teamId, playerSeasonFielding.playerId),
  };
}

async function gameRows(tx: Tx, ids: number[]) {
  return {
    batting: await tx.select().from(playerGameBatting).where(inArray(playerGameBatting.gameId, ids))
      .orderBy(playerGameBatting.gameId, playerGameBatting.playerId),
    pitching: await tx.select().from(playerGamePitching).where(inArray(playerGamePitching.gameId, ids))
      .orderBy(playerGamePitching.gameId, playerGamePitching.playerId),
    fielding: await tx.select().from(playerGameFielding).where(inArray(playerGameFielding.gameId, ids))
      .orderBy(playerGameFielding.gameId, playerGameFielding.playerId),
  };
}

function selectGames(tx: Tx, seasonId: number) {
  return tx.select({ ...finalizeGameRowSelect, coachPitch: leagues.coachPitch, seriesId: games.playoffSeriesId })
    .from(games).innerJoin(leagues, eq(games.leagueId, leagues.id))
    .where(and(eq(leagues.seasonId, seasonId), eq(games.isFinalized, true))).orderBy(games.id);
}

async function loadScope(tx: Tx, request: Request) {
  // A calendar year can identify multiple workspaces. Never pick one arbitrarily.
  const key = request.season;
  const rows = await tx.select({ id: seasons.id, name: seasons.name, year: seasons.year, kind: seasons.seasonKind })
    .from(seasons).where(key >= 1900 && key <= 2199 ? eq(seasons.year, key) : eq(seasons.id, key));
  if (!rows.length) throw new FinalizeGameError(404, 'Season not found.');
  if (rows.length !== 1) throw new FinalizeGameError(409, 'Several seasons share this year. Select a season by ID.');
  const season = rows[0];
  const list = await selectGames(tx, season.id);
  if (!list.length) throw new FinalizeGameError(409, 'No finalized games in this season.');
  const ids = list.map(g => g.id);
  if (!request.dryRun) {
    // Match the game -> league -> season order used by scoring and manual edits.
    // Read again after the locks in case a finalization finished during the wait.
    await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
    for (const id of ids) await lockScoringGame(tx, id);
    await tx.select({ id: leagues.id }).from(leagues).where(eq(leagues.seasonId, season.id)).orderBy(leagues.id).for('share');
    const [locked] = await tx.select().from(seasons).where(eq(seasons.id, season.id)).for('no key update');
    if (!locked || locked.year !== season.year || locked.seasonKind !== season.kind ||
        !isDeepStrictEqual(list, await selectGames(tx, season.id))) {
      throw new FinalizeGameError(409, 'Season changed. Preview it again.');
    }
  }
  return { season, list, ids };
}

// Newest unreleased edit wins for each field. Never copy a value across teams.
// An incompatible book is left intact and named in the preview.
function preserveEdits(gameId: number, stored: GameLines, proposed: GameLines,
  edits: StatEditChange[], protectedFields: Change[]) {
  const seen = new Set<string>();
  let conflict = false;
  for (const edit of edits) {
    const { kind, playerId, teamId, field } = edit;
    const key = [kind, playerId, teamId, field].join(':');
    if (seen.has(key)) continue;
    seen.add(key);
    const matches = (row: { playerId: number; teamId: number }) => row.playerId === playerId && row.teamId === teamId;
    const prior = stored[kind].find(matches) as Record<string, unknown> | undefined;
    const next = proposed[kind].find(matches) as Record<string, unknown> | undefined;
    protectedFields.push({ gameId, kind, teamId, playerId, field,
      before: (prior?.[field] ?? null) as Change['before'], after: (next?.[field] ?? null) as Change['after'] });
    if (!prior || !next || !Object.hasOwn(next, field) || prior[field] !== edit.after) {
      conflict = true;
      continue;
    }
    next[field] = prior[field];
  }
  if (edits.length) {
    // A protected denominator can conflict with the new counts. Keep the
    // existing game intact in that case, just like a missing protected row.
    for (const row of proposed.pitching) {
      if (Number(row.earnedRuns) > Number(row.runsAllowed) || Number(row.homeRunsAllowed) > Number(row.hitsAllowed) ||
          Number(row.inheritedRunnersScored) > Number(row.inheritedRunners) || Number(row.intentionalWalks) > Number(row.walksAllowed)) return true;
      if (!seen.has(['pitching', row.playerId, row.teamId, 'gameScore'].join(':'))) {
        row.gameScore = pitchingGameScore(outsFromInnings(Number(row.inningsPitched)), row);
      }
    }
    for (const row of proposed.batting) {
      if (Number(row.hits) > Number(row.atBats) || Number(row.atBats) > Number(row.plateAppearances) || Number(row.intentionalWalks) > Number(row.walks)) return true;
    }
  }
  return conflict;
}

function byGame<T extends { gameId: number }>(rows: T[]) {
  const index = new Map<number, T[]>();
  for (const row of rows) {
    const group = index.get(row.gameId);
    if (group) group.push(row);
    else index.set(row.gameId, [row]);
  }
  return (id: number) => index.get(id) ?? [];
}

// Fetch a few books at a time to avoid both per-game round trips and
// retaining a season's entire pitch history in memory.
async function* gameBooks(tx: Tx, games: Awaited<ReturnType<typeof selectGames>>) {
  const batchSize = 8;
  for (let i = 0; i < games.length; i += batchSize) {
    const batch = games.slice(i, i + batchSize);
    const ids = batch.map(g => g.id);
    const events = byGame(await tx.select().from(gameEvents)
      .where(and(inArray(gameEvents.gameId, ids), eq(gameEvents.isDeleted, false)))
      .orderBy(gameEvents.gameId, gameEvents.eventNumber));
    const lineups = byGame(await tx.select().from(gameLineups).where(inArray(gameLineups.gameId, ids))
      .orderBy(gameLineups.gameId, gameLineups.id));
    for (const game of batch) yield { game, events: events(game.id), lineups: lineups(game.id) };
  }
}

async function plan(tx: Tx, request: Request) {
  const { season, list, ids } = await loadScope(tx, request);
  const oldGames = await gameRows(tx, ids);
  const oldSeasons = await seasonRows(tx, season.id);
  const edits = await tx.select({ gameId: gameStatEdits.gameId, changes: gameStatEdits.changes })
    .from(gameStatEdits).where(and(inArray(gameStatEdits.gameId, ids), isNull(gameStatEdits.releasedAt)))
    .orderBy(desc(gameStatEdits.id));
  const protectedFields: Change[] = [];
  const skipped: { gameId: number; reason: string }[] = [];
  const changes: Change[] = [];
  const replacements = new Map<number, GameLines>();
  const proposed: GameLines = { batting: [], pitching: [], fielding: [] };
  const batting = byGame(oldGames.batting);
  const pitching = byGame(oldGames.pitching);
  const fielding = byGame(oldGames.fielding);
  const editsByGame = byGame(edits);
  for await (const { game, events, lineups } of gameBooks(tx, list)) {
    const id = game.id;
    const stored: GameLines = { batting: batting(id), pitching: pitching(id), fielding: fielding(id) };
    const built = prepareGameLines(game, events, lineups, game.coachPitch === true);
    const protectedConflict = preserveEdits(id, stored, built,
      editsByGame(id).flatMap(edit => edit.changes), protectedFields);
    const missingBook = !events.length || categories.some(kind => stored[kind].length && !built[kind].length);
    const keep = missingBook || protectedConflict;
    if (keep) {
      skipped.push({ gameId: id, reason: missingBook ? 'Missing or incomplete play log' : 'Protected line does not match the book' });
    } else {
      const diff = gameChanges(id, stored, built);
      if (diff.length) {
        changes.push(...diff);
        replacements.set(id, built);
      }
    }
    const lines = keep ? stored : built;
    proposed.batting.push(...lines.batting);
    proposed.pitching.push(...lines.pitching);
    proposed.fielding.push(...lines.fielding);
  }
  const totals = await compareTotals(tx, season.id, storedTotals(oldSeasons), proposed);
  const scope = { season, gameIds: ids, changedGameIds: [...replacements.keys()], skipped, protectedFields };
  const previewHash = createHash('sha256').update(JSON.stringify({ scope, changes, totals })).digest('hex');
  if (request.previewHash && previewHash !== request.previewHash) {
    throw new FinalizeGameError(409, 'Stats changed since the preview. Preview this season again.');
  }

  const teamIds = new Set<number>();
  const playerIds = new Set<number>();
  for (const snapshot of [totals.before, totals.after]) {
    for (const kind of categories) {
      for (const row of snapshot.players[kind]) {
        teamIds.add(row.teamId);
        if (row.playerId != null) playerIds.add(row.playerId);
      }
    }
  }
  for (const row of [...changes, ...protectedFields]) {
    playerIds.add(row.playerId);
    teamIds.add(row.teamId);
  }
  const playerNames = await tx.select({ id: players.id, first: players.firstName, last: players.lastName })
    .from(players).where(inArray(players.id, [...playerIds]));
  const teamNames = await tx.select({ id: teams.id, name: teams.name }).from(teams).where(inArray(teams.id, [...teamIds]));
  const result = {
    ...scope, ...totals, previewHash, changes,
    hasChanges: !!changes.length || !isDeepStrictEqual(totals.before, totals.after),
    players: Object.fromEntries(playerNames.map(p => [p.id, p.first + ' ' + p.last])),
    teams: Object.fromEntries(teamNames.map(t => [t.id, t.name])),
  };
  return { result, scope, replacements, backup: {
    playerGameBatting: oldGames.batting, playerGamePitching: oldGames.pitching, playerGameFielding: oldGames.fielding,
    playerSeasonBatting: oldSeasons.batting, playerSeasonPitching: oldSeasons.pitching, playerSeasonFielding: oldSeasons.fielding,
  } };
}

export async function rebuildSeason(request: Request, adminId: number) {
  return db.transaction(tx => rebuildSeasonInTransaction(tx, request, adminId),
    request.dryRun ? { isolationLevel: 'repeatable read', accessMode: 'read only' } : undefined);
}

export async function rebuildSeasonInTransaction(tx: Tx, request: Request, adminId: number) {
  const { result, scope, replacements, backup } = await plan(tx, request);
  if (request.dryRun) return { ...result, dryRun: true };
  const seasonId = scope.season.id;
  const [saved] = await tx.insert(statRecomputeBackups).values({ createdBy: adminId, scope, payload: backup })
    .returning({ id: statRecomputeBackups.id });
  for (const [gameId, lines] of replacements) await replaceGameLines(tx, gameId, lines);
  await recomputeSeasonBatting(seasonId, tx);
  await recomputeSeasonPitching(seasonId, tx);
  await recomputeSeasonFielding(seasonId, tx);
  const actual = storedTotals(await seasonRows(tx, seasonId));
  if (!isDeepStrictEqual(actual, result.after.players)) {
    throw new FinalizeGameError(409, 'Season totals differed from the preview. No changes were saved.');
  }
  const [audit] = await tx.insert(statRecomputeAudits).values({
    userId: adminId, scope, backupId: saved.id, dryRun: false, totalsBefore: result.before, totalsAfter: result.after,
  }).returning({ id: statRecomputeAudits.id });
  return { ...result, dryRun: false, backupId: saved.id, auditId: audit.id };
}
