import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import {
  games,
  leagues,
  playoffs,
  playoffSeries,
  playerSeasons,
  seasons,
  playerAccolades,
  standings,
  teams,
} from '../db/schema/index.js';
import { annotateFinish, placesForRoster, playoffPodium, type FinishPlace, type PlayoffSeriesResult } from './finish-places.js';
import { mergeManualAccolades, normalizeHonor, type PlayerAccolade } from './honor-merge.js';
import { getSeasonsColumnFlagsCached } from './seasons-playoff-columns-cache.js';

export type { PlayerAccolade } from './honor-merge.js';

const HONOR_BY_PLACE: Record<FinishPlace, 'champion' | 'runner_up' | 'third'> = {
  1: 'champion',
  2: 'runner_up',
  3: 'third',
};

type RosterRow = {
  seasonId: number;
  teamId: number;
  year: number;
  seasonName: string;
  seasonKind: string;
  parentSeasonId: number | null;
  teamName: string;
};

// Cancelled fixtures never hold a table open. An unknown status still does.
// IS TRUE and IS NOT DISTINCT FROM also handle nullable legacy rows.
const tableComplete = sql<boolean>`
  bool_or(${games.isFinalized} IS TRUE)
  AND bool_and(${games.isFinalized} IS TRUE OR ${games.status} IS NOT DISTINCT FROM 'cancelled')
`;

export async function leagueTablesComplete(leagueIds: number[]): Promise<Map<number, boolean>> {
  const complete = new Map(leagueIds.map(id => [id, false]));
  if (!leagueIds.length) return complete;
  const rows = await db.select({ leagueId: games.leagueId, complete: tableComplete })
    .from(games)
    .where(inArray(games.leagueId, leagueIds))
    .groupBy(games.leagueId);
  for (const row of rows) complete.set(row.leagueId, row.complete);
  return complete;
}

// Only completed leagues without a bracket can award places from the table.
// Group games before joining standings, so each team appears exactly once.
async function finalStandings(seasonIds: number[]) {
  if (!seasonIds.length) return [];
  const completed = db.select({ leagueId: games.leagueId, seasonId: leagues.seasonId })
    .from(games)
    .innerJoin(leagues, eq(games.leagueId, leagues.id))
    .where(inArray(leagues.seasonId, seasonIds))
    .groupBy(games.leagueId, leagues.seasonId)
    .having(tableComplete)
    .as('completed');

  return db.select({
    seasonId: completed.seasonId,
    leagueId: standings.leagueId,
    teamId: standings.teamId,
    teamName: teams.name,
    wins: standings.wins,
    losses: standings.losses,
    winPct: standings.winPct,
  })
    .from(standings)
    .innerJoin(completed, eq(standings.leagueId, completed.leagueId))
    .innerJoin(teams, eq(standings.teamId, teams.id))
    .where(gt(standings.gamesPlayed, 0));
}

export async function accoladesForPlayer(playerId: number): Promise<PlayerAccolade[]> {
  const flags = await getSeasonsColumnFlagsCached();
  const roster = await db
    .select({
      seasonId: playerSeasons.seasonId,
      teamId: playerSeasons.teamId,
      year: seasons.year,
      seasonName: seasons.name,
      seasonKind: seasons.seasonKind,
      parentSeasonId: seasons.parentSeasonId,
      teamName: teams.name,
      ...(flags.hasLeagueLevel ? { leagueLevel: seasons.leagueLevel } : {}),
    })
    .from(playerSeasons)
    .innerJoin(seasons, eq(playerSeasons.seasonId, seasons.id))
    .innerJoin(teams, eq(playerSeasons.teamId, teams.id))
    .where(eq(playerSeasons.playerId, playerId));

  const regular = roster.filter(
    (row) => row.seasonKind !== 'playoff' && row.leagueLevel !== 'youth',
  );
  const playoffMembership = roster.filter(
    (row) => row.seasonKind === 'playoff' && row.parentSeasonId != null && row.leagueLevel !== 'youth',
  );
  const seasonIds = [
    ...new Set([
      ...regular.map((row) => row.seasonId),
      ...playoffMembership.map((row) => row.parentSeasonId as number),
    ]),
  ];
  if (seasonIds.length === 0) return [];

  const playoffOnly = playoffMembership.filter(row =>
    !regular.some(item => item.seasonId === row.parentSeasonId && item.teamId === row.teamId));
  const parentMeta = playoffOnly.length
    ? await db.select({ id: seasons.id, year: seasons.year, name: seasons.name })
      .from(seasons)
      .where(inArray(seasons.id, playoffOnly.map(row => row.parentSeasonId!)))
    : [];
  const playoffSeasons = await db
    .select({
      id: seasons.id,
      parentSeasonId: seasons.parentSeasonId,
    })
    .from(seasons)
    .where(and(eq(seasons.seasonKind, 'playoff'), inArray(seasons.parentSeasonId, seasonIds)));

  const playoffSeasonIds = playoffSeasons.map((row) => row.id);
  const playoffByParent = new Map<number, number[]>();
  for (const row of playoffSeasons) {
    if (row.parentSeasonId == null) continue;
    const list = playoffByParent.get(row.parentSeasonId) ?? [];
    list.push(row.id);
    playoffByParent.set(row.parentSeasonId, list);
  }

  const membership = new Set(roster.map((row) => `${row.seasonId}:${row.teamId}`));
  const playoffRosterTeams = new Set<string>();
  if (playoffSeasonIds.length > 0) {
    const playoffRoster = await db
      .selectDistinct({ seasonId: playerSeasons.seasonId, teamId: playerSeasons.teamId })
      .from(playerSeasons)
      .where(and(
        inArray(playerSeasons.seasonId, playoffSeasonIds),
        inArray(playerSeasons.teamId, [...new Set(roster.map(row => row.teamId))]),
      ));
    for (const row of playoffRoster) playoffRosterTeams.add(`${row.seasonId}:${row.teamId}`);
  }

  const seriesByParent = new Map<number, PlayoffSeriesResult[]>();
  if (playoffSeasonIds.length > 0) {
    const seriesRows = await db
      .select({
        seasonId: playoffs.seasonId,
        roundNumber: playoffSeries.roundNumber,
        label: playoffSeries.label,
        higherTeamId: playoffSeries.higherTeamId,
        lowerTeamId: playoffSeries.lowerTeamId,
        winnerTeamId: playoffSeries.winnerTeamId,
      })
      .from(playoffSeries)
      .innerJoin(playoffs, eq(playoffSeries.playoffsId, playoffs.id))
      .where(inArray(playoffs.seasonId, playoffSeasonIds));
    for (const row of seriesRows) {
      const parent = playoffSeasons.find((season) => season.id === row.seasonId)?.parentSeasonId;
      if (parent == null) continue;
      const list = seriesByParent.get(parent) ?? [];
      list.push(row);
      seriesByParent.set(parent, list);
    }
  }

  const standingRows = await finalStandings(seasonIds.filter(id => !seriesByParent.has(id)));
  const byLeague = new Map<number, typeof standingRows>();
  for (const row of standingRows) {
    const group = byLeague.get(row.leagueId) ?? [];
    group.push(row);
    byLeague.set(row.leagueId, group);
  }
  const seasonLeagueRows: { id: number; seasonId: number }[] = [];
  const placeByLeagueTeam = new Map<string, FinishPlace>();
  for (const [leagueId, rows] of byLeague) {
    seasonLeagueRows.push({ id: leagueId, seasonId: rows[0]!.seasonId });
    const ranked = annotateFinish(rows.map(row => ({
      ...row, wins: row.wins ?? 0, losses: row.losses ?? 0,
    })), true);
    for (const row of ranked) {
      if (row.place != null) placeByLeagueTeam.set(`${leagueId}:${row.teamId}`, row.place);
    }
  }

  const accolades: PlayerAccolade[] = [];
  const seen = new Set<string>();
  const push = (row: RosterRow, honor: PlayerAccolade['honor']) => {
    const key = `${row.seasonId}:${honor}:${row.teamId}`;
    if (seen.has(key)) return;
    seen.add(key);
    accolades.push({
      seasonYear: row.year,
      seasonName: row.seasonName,
      teamName: row.teamName,
      honor,
    });
  };

  const onClub = (teamId: number, regularSeasonId: number) => {
    const childIds = playoffByParent.get(regularSeasonId) ?? [];
    const playoffListsThisClub = childIds.some((seasonId) => playoffRosterTeams.has(`${seasonId}:${teamId}`));
    if (playoffListsThisClub) {
      return childIds.some((seasonId) => membership.has(`${seasonId}:${teamId}`));
    }
    return membership.has(`${regularSeasonId}:${teamId}`);
  };

  const rowsToScore: RosterRow[] = [...regular];
  for (const row of playoffOnly) {
    const parentId = row.parentSeasonId as number;
    const parent = parentMeta.find((item) => item.id === parentId);
    if (!parent) continue;
    rowsToScore.push({
      seasonId: parentId,
      teamId: row.teamId,
      year: parent.year,
      seasonName: parent.name,
      seasonKind: 'regular',
      parentSeasonId: null,
      teamName: row.teamName,
    });
  }

  for (const row of rowsToScore) {
    const podium = playoffPodium(seriesByParent.get(row.seasonId) ?? []);
    if (podium.hasBracket) {
      if (!podium.decided || !onClub(row.teamId, row.seasonId)) continue;
      if (podium.championTeamId === row.teamId) push(row, 'champion');
      if (podium.runnerUpTeamId === row.teamId) push(row, 'runner_up');
      if (podium.thirdTeamId === row.teamId) push(row, 'third');
      continue;
    }
    for (const hit of placesForRoster([row], seasonLeagueRows, placeByLeagueTeam)) {
      push(row, HONOR_BY_PLACE[hit.place]);
    }
  }

  let manual: PlayerAccolade[] = [];
  try {
    const rows = await db
      .select({
        seasonYear: playerAccolades.seasonYear,
        seasonName: seasons.name,
        teamName: teams.name,
        honor: playerAccolades.honor,
        label: playerAccolades.label,
      })
      .from(playerAccolades)
      .leftJoin(seasons, eq(playerAccolades.seasonId, seasons.id))
      .leftJoin(teams, eq(playerAccolades.teamId, teams.id))
      .where(eq(playerAccolades.playerId, playerId));
    manual = rows.map((row) => ({
      seasonYear: row.seasonYear,
      seasonName: row.seasonName ?? String(row.seasonYear),
      teamName: row.teamName ?? '',
      honor: normalizeHonor(row.honor),
      label: row.label,
    }));
  } catch {
    manual = [];
  }

  return mergeManualAccolades(accolades, manual);
}
