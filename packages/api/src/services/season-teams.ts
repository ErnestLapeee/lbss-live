import { and, asc, eq, sql } from 'drizzle-orm';
import { positiveId } from '../lib/positive-id.js';
import { db } from '../db/index.js';
import { teams } from '../db/schema/index.js';

// A club can participate through its league, its roster, or both. Keep the
// union in PostgreSQL so lists and dashboard totals use the same definition.
export function seasonTeamIds(seasonId: number) {
  return sql`
    SELECT lt.team_id FROM league_teams lt JOIN leagues l ON l.id = lt.league_id WHERE l.season_id = ${seasonId}
    UNION SELECT team_id FROM player_seasons WHERE season_id = ${seasonId}
  `;
}

export function listTeams(seasonId: number | undefined, visibility: 'active' | 'all') {
  return db.select().from(teams).where(and(
    visibility === 'active' ? eq(teams.isActive, true) : undefined,
    seasonId === undefined ? undefined : sql`${teams.id} IN (${seasonTeamIds(seasonId)})`,
  )).orderBy(asc(teams.name));
}

// Empty preserves the unfiltered list. A malformed filter must never expand it.
export function seasonFilter(raw?: string): number | undefined | null {
  if (raw === undefined || raw === '') return undefined;
  return positiveId(raw) || null;
}
