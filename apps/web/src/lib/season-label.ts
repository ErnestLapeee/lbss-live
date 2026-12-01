export type SeasonLabelInput = {
  id?: number;
  name?: string | null;
  year?: number | null;
  seasonKind?: string | null;
  leagueLevel?: string | null;
  isActive?: boolean;
};

export type SeasonTagLabels = {
  playoffs: string;
  youth: string;
  season: string;
};

const DEFAULT_SEASON_TAGS: SeasonTagLabels = {
  playoffs: 'Playoffs',
  youth: 'Jaunieši',
  season: 'Season',
};

export function seasonOptionLabel(
  season: SeasonLabelInput,
  tags: SeasonTagLabels = DEFAULT_SEASON_TAGS,
): string {
  const base =
    (season.name ?? '').trim() ||
    (season.year != null ? String(season.year) : season.id != null ? `${tags.season} ${season.id}` : tags.season);
  const parts = [
    season.seasonKind === 'playoff' ? tags.playoffs : '',
    season.leagueLevel === 'youth' ? tags.youth : '',
  ].filter(Boolean);
  return parts.length ? `${base} (${parts.join(', ')})` : base;
}

export function defaultPublicSeason<T extends { isActive?: boolean; leagueLevel?: string | null }>(
  seasons: T[],
): T | null {
  if (seasons.length === 0) return null;
  return (
    seasons.find((season) => season.isActive && season.leagueLevel !== 'youth') ??
    seasons.find((season) => season.leagueLevel !== 'youth') ??
    seasons.find((season) => season.isActive) ??
    seasons[0] ??
    null
  );
}
