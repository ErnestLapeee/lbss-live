export type SeasonLeagueLink = {
  leagueName: string;
  seasonYear: number;
  seasonName: string;
  leagueLevel: string;
};

export type SeasonMembershipUpdate =
  | { action: 'skip' }
  | { action: 'error'; message: string }
  | { action: 'set'; seasonId: number; leagueId: number | null };

/** Read an optional season-membership change from a team update body. */
export function readSeasonMembership(body: object | null | undefined): SeasonMembershipUpdate {
  if (!body) return { action: 'skip' };
  const record = body as Record<string, unknown>;
  const hasSeason = Object.prototype.hasOwnProperty.call(record, 'seasonId');
  const hasLeague = Object.prototype.hasOwnProperty.call(record, 'leagueId');
  if (!hasSeason && !hasLeague) return { action: 'skip' };
  if (!hasSeason || !hasLeague) {
    return {
      action: 'error',
      message: 'Provide both the season and the league. Clear the league to remove the club from that season.',
    };
  }

  const seasonId = parseInt(String(record.seasonId), 10);
  if (!Number.isFinite(seasonId)) {
    return { action: 'error', message: 'Invalid season' };
  }
  if (record.leagueId === null) {
    return { action: 'set', seasonId, leagueId: null };
  }
  const leagueId = parseInt(String(record.leagueId), 10);
  if (!Number.isFinite(leagueId)) {
    return { action: 'error', message: 'Invalid league' };
  }
  return { action: 'set', seasonId, leagueId };
}

function placeLabel(link: SeasonLeagueLink): string {
  const kind = link.leagueLevel === 'youth' ? 'age group' : 'league';
  return `the ${link.leagueName} ${kind} (${link.seasonYear} ${link.seasonName})`;
}

function joinAnd(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

/**
 * Why an organization-wide deactivate must be refused.
 * Returns null when nothing is blocking it.
 */
export function deactivationBlockedMessage(input: {
  games: boolean;
  roster: boolean;
  leagues: SeasonLeagueLink[];
}): string | null {
  const leagues = [...input.leagues].sort((a, b) => {
    if (a.seasonYear !== b.seasonYear) return a.seasonYear - b.seasonYear;
    const bySeason = a.seasonName.localeCompare(b.seasonName);
    if (bySeason !== 0) return bySeason;
    return a.leagueName.localeCompare(b.leagueName, undefined, { numeric: true, sensitivity: 'base' });
  });
  const parts: string[] = [];
  if (input.games) {
    parts.push('This club is on scheduled or recorded games, so it cannot be deactivated.');
  }
  if (input.roster) {
    parts.push('This club still has players on a roster. Remove those players from the team before deactivating it.');
  }
  if (leagues.length > 0) {
    const list = joinAnd(leagues.map(placeLabel));
    const youth = leagues.some((link) => link.leagueLevel === 'youth');
    if (input.games) {
      parts.push(
        youth
          ? `It is also still in ${list}. You can still change its age group on the team form.`
          : `It is also still in ${list}.`,
      );
    } else {
      const action = youth
        ? 'Open the team and move it to another age group, or remove it from that season.'
        : 'Open the team and remove it from that season.';
      parts.push(
        `This club is still in ${list}. ${action} It cannot be deactivated while it belongs to a league.`,
      );
    }
  }
  if (parts.length === 0) return null;
  return parts.join(' ');
}
