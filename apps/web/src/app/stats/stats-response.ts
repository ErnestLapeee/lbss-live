/** A partial or malformed response must never appear as an empty season. */
export function requireOverview(value: unknown): void {
  if (!value || typeof value !== 'object') throw new Error('Missing overview');
  const data = value as Record<string, unknown>;
  for (const key of ['batting', 'pitching', 'fielding']) {
    const rows = data[key];
    if (!Array.isArray(rows) || rows.some(row => !row || !Number.isInteger(row.playerId))) {
      throw new Error('Invalid stats rows');
    }
  }
  for (const key of ['battingLeaders', 'pitchingLeaders']) {
    const leaders = data[key];
    if (!leaders || typeof leaders !== 'object' || Array.isArray(leaders)
      || Object.values(leaders).some(group => !Array.isArray(group?.players))) {
      throw new Error('Invalid leaderboard');
    }
  }
}

export async function readStatRows(response: Response) {
  if (!response.ok) throw new Error('Stats unavailable');
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error('Invalid stats response');
  return rows;
}
