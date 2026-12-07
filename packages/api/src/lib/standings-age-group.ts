export type AgeGroupStanding = {
  leagueId: number;
  teamId: number;
  gamesPlayed: number | null;
};

export type AgeGroupLeague = {
  id: number;
  seasonId: number;
  leagueLevel: string | null;
};

/**
 * A youth club that has already played in one age group should not also sit,
 * with no games, in another age group's table. That row is a membership leftover,
 * not a result.
 */
export function omitIdleYouthRowsFromOtherGroups<T extends AgeGroupStanding>(
  rows: T[],
  leagues: AgeGroupLeague[],
  playedRows: AgeGroupStanding[] = rows,
): T[] {
  const leagueById = new Map(leagues.map((league) => [league.id, league]));
  const playedLeagueIds = new Map<string, Set<number>>();
  for (const row of playedRows) {
    if ((row.gamesPlayed ?? 0) <= 0) continue;
    const league = leagueById.get(row.leagueId);
    if (!league || league.leagueLevel !== 'youth') continue;
    const key = `${row.teamId}:${league.seasonId}`;
    const ids = playedLeagueIds.get(key) ?? new Set<number>();
    ids.add(row.leagueId);
    playedLeagueIds.set(key, ids);
  }

  return rows.filter((row) => {
    const league = leagueById.get(row.leagueId);
    if (!league || league.leagueLevel !== 'youth' || (row.gamesPlayed ?? 0) > 0) return true;
    const played = playedLeagueIds.get(`${row.teamId}:${league.seasonId}`);
    if (!played) return true;
    for (const leagueId of played) {
      if (leagueId !== row.leagueId) return false;
    }
    return true;
  });
}
