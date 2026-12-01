import type { Metadata } from 'next';
import { apiFetch, API_REVALIDATE_GAMES, API_REVALIDATE_SEASONS, API_REVALIDATE_STANDINGS } from '@/lib/api';
import { buildRecordByTeamIdFromStandings } from '@/lib/standings-records';
import { redirect } from 'next/navigation';
import { ScheduleClient } from './schedule-client';
import { defaultPublicSeason } from '@/lib/season-label';
import { isYouthSeason } from '../stats/load-stats-page';
import { getI18n } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const { messages } = await getI18n();
  return { title: messages.schedule.title };
}

/** ISR for initial schedule; client polls with no-store when live games exist. */
export const revalidate = 20;

type SchedulePageProps = { searchParams: Promise<{ season?: string }> };

export default async function SchedulePage({ searchParams }: SchedulePageProps) {
  const params = await searchParams;
  let seasons: { id: number; name: string; year: number; isActive?: boolean; seasonKind?: string; leagueLevel?: string }[] = [];
  let initialGames: any[] = [];
  try {
    seasons = await apiFetch('/api/public/stats/seasons', { revalidate: API_REVALIDATE_SEASONS });
    seasons = Array.isArray(seasons) ? seasons : [];
  } catch {}
  const rawSeason = params.season;
  if (rawSeason && rawSeason !== 'all') {
    const sid = parseInt(rawSeason, 10);
    if (!isNaN(sid) && seasons.some((season) => season.id === sid && isYouthSeason(season))) {
      redirect(`/junioriem/${sid}/schedule`);
    }
  }
  seasons = seasons.filter((season) => !isYouthSeason(season));
  const activeSeason = defaultPublicSeason(seasons);
  let defaultSeasonId: number | null = activeSeason?.id ?? null;
  if (rawSeason === 'all') {
    defaultSeasonId = null;
  } else if (rawSeason) {
    const sid = parseInt(rawSeason, 10);
    if (!isNaN(sid) && seasons.some((s) => s.id === sid)) {
      defaultSeasonId = sid;
    }
  }
  let initialRecordByTeamId: Record<string, string> = {};
  try {
    const url = defaultSeasonId
      ? `/api/public/games?seasonId=${defaultSeasonId}`
      : '/api/public/games';
    const data = await apiFetch(url, { revalidate: API_REVALIDATE_GAMES });
    if (Array.isArray(data)) initialGames = data;
  } catch {}
  if (defaultSeasonId) {
    try {
      const standings = await apiFetch<{ leagues?: Array<{ rows?: Array<{ teamId: number; wins?: number; losses?: number }> }> }>(
        `/api/public/standings/by-season/${defaultSeasonId}?includeZeroGames=1`,
        { revalidate: API_REVALIDATE_STANDINGS },
      );
      initialRecordByTeamId = buildRecordByTeamIdFromStandings(standings);
    } catch {}
  }

  return (
    <ScheduleClient
      initialGames={initialGames}
      seasons={seasons}
      defaultSeasonId={defaultSeasonId}
      initialRecordByTeamId={initialRecordByTeamId}
    />
  );
}
