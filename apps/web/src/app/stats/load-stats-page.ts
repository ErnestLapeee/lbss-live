import { requireOverview } from './stats-response';
import { apiFetch, API_REVALIDATE_SEASONS, API_REVALIDATE_STANDINGS } from '@/lib/api';

export type PublicSeason = {
  id: number;
  name?: string;
  year?: number;
  isActive?: boolean;
  seasonKind?: string;
  leagueLevel?: string;
};

export type StatsOverview = {
  batting?: unknown[];
  battingLeaders?: unknown;
  pitching?: unknown[];
  pitchingLeaders?: unknown;
  fielding?: unknown[];
};

export function isYouthSeason(season: { leagueLevel?: string | null }): boolean {
  return season.leagueLevel === 'youth';
}

export async function fetchPublicSeasons(): Promise<PublicSeason[]> {
  try {
    const data = await apiFetch('/api/public/stats/seasons', { revalidate: API_REVALIDATE_SEASONS });
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export async function fetchStatsBundle(seasonId: number | null, leagueId?: number | null) {
  const seasonPart = seasonId != null ? `seasonId=${seasonId}` : 'seasonId=all';
  const initialSeasonParam = leagueId != null ? `${seasonPart}&leagueId=${leagueId}` : seasonPart;
  let initialStatsError = false;
  let initialBatting: any[] = [];
  let initialPitching: any[] = [];
  let initialFielding: any[] = [];
  let initialBattingLeaders: any = null;
  let initialPitchingLeaders: any = null;

  try {
    const overview = await apiFetch<StatsOverview>(
      `/api/public/stats/overview?${initialSeasonParam}`,
      { revalidate: API_REVALIDATE_STANDINGS },
    );
    requireOverview(overview);
    initialBatting = overview.batting!;
    initialPitching = overview.pitching!;
    initialFielding = overview.fielding!;
    initialBattingLeaders = overview.battingLeaders;
    initialPitchingLeaders = overview.pitchingLeaders;
  } catch {
    initialStatsError = true;
  }

  return {
    initialStatsError,
    initialBatting,
    initialPitching,
    initialFielding,
    initialBattingLeaders,
    initialPitchingLeaders,
  };
}
