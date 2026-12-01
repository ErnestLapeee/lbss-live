import type { Metadata } from 'next';
import { PageHeader } from '@/components/ui/page-header';
import { apiFetch } from '@/lib/api';
import { HitLocationsClient } from './hit-locations-client';
import { getI18n } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const { messages } = await getI18n();
  return {
    title: messages.hits.title,
    description: messages.hits.description,
  };
}

export default async function TeamHitLocationsPage() {
  let seasons: { id: number; name: string; year: number }[] = [];
  let teams: { id: number; name: string; shortName: string | null }[] = [];
  try {
    const [s, t] = await Promise.all([
      apiFetch('/api/public/stats/seasons').catch(() => []),
      apiFetch('/api/public/teams').catch(() => []),
    ]);
    seasons = Array.isArray(s) ? (s as { id: number; name: string; year: number }[]) : [];
    teams = Array.isArray(t) ? (t as { id: number; name: string; shortName: string | null }[]) : [];
  } catch {}

  const { messages } = await getI18n();

  return (
    <div>
      <PageHeader title={messages.hits.title} />
      <div className="mx-auto max-w-none px-4 sm:px-6 lg:px-10 py-6">
        <HitLocationsClient seasons={seasons} teams={teams} />
      </div>
    </div>
  );
}
