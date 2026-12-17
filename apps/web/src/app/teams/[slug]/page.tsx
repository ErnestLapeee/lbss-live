import type { Metadata } from 'next';
import Link from 'next/link';
import { cache } from 'react';
import { apiFetch } from '@/lib/api';
import { notFound } from 'next/navigation';
import { TeamMark } from '@/components/ui/team-mark';
import { RosterTable, type RosterPlayer } from './roster-table';
import { fill } from '@/lib/i18n/format';
import { getI18n } from '@/lib/i18n/server';

type Props = {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<{ season?: string }>;
};

type Team = { name: string; shortName: string | null; logoUrl: string | null; city: string | null; foundedYear: number | null };
type Season = { id: number; isActive: boolean };
const teamUrl = (slug: string) => '/api/public/teams/' + encodeURIComponent(slug);
const loadTeam = cache((slug: string) => apiFetch<Team>(teamUrl(slug)));

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  try {
    const team = await loadTeam(slug);
    return { title: team.name };
  } catch {
    const { messages } = await getI18n();
    return { title: messages.teams.fallback };
  }
}

export default async function TeamDetailPage({ params, searchParams }: Props) {
  const { messages: m } = await getI18n();
  const { slug } = await params;
  const [team, seasons, paramsSp] = await Promise.all([
    loadTeam(slug).catch((err: unknown) => {
      if (err instanceof Error && err.message.startsWith('API error: 404')) notFound();
      throw err;
    }),
    apiFetch<Season[]>('/api/public/stats/seasons').catch(() => null),
    searchParams,
  ]);
  const seasonFromUrl = paramsSp?.season;
  const teamReturnTo = '/teams/' + encodeURIComponent(slug)
    + (seasonFromUrl ? '?season=' + encodeURIComponent(seasonFromUrl) : '');
  const activeSeason = seasons?.find(s => String(s.id) === seasonFromUrl) || seasons?.find(s => s.isActive) || seasons?.[0];
  const roster = activeSeason
    ? await apiFetch<RosterPlayer[]>(teamUrl(slug) + '/roster?seasonId=' + activeSeason.id).catch(() => null)
    : seasons ? [] : null;

  return (
    <div>
      {/* Team header */}
      <div className="bg-white border-b border-[#ccc]">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-6">
          <Link href="/teams" className="text-xs text-[#666] hover:text-[#111] mb-4 inline-block">
            &larr; {m.teams.allTeams}
          </Link>
          <div className="flex items-center gap-4">
            <TeamMark variant="card" name={team.name} shortName={team.shortName} logoUrl={team.logoUrl} />
            <div>
              <h1 className="font-heading text-2xl font-bold text-[#111] tracking-tight">{team.name}</h1>
              <p className="text-sm text-[#666] mt-0.5">
                {[team.city, team.foundedYear && fill(m.teams.founded, { year: team.foundedYear })].filter(Boolean).join(' · ')}
              </p>
            </div>
          </div>
        </div>
      </div>

      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
        <h2 className="font-heading text-lg font-bold mb-4 flex items-center gap-2">
          <div className="w-1 h-5 rounded-full bg-accent" />
          {m.teams.roster}
        </h2>
        {!roster?.length ? (
          <div className="rounded-xl border border-dashed border-border bg-surface-alt p-8 text-center">
            <p className="text-sm text-text-muted">{roster ? m.teams.noRoster : m.teams.rosterUnavailable}</p>
          </div>
        ) : (
          <RosterTable roster={roster} returnTo={teamReturnTo} />
        )}
      </div>
    </div>
  );
}
