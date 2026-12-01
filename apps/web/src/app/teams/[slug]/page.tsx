import type { Metadata } from 'next';
import Link from 'next/link';
import { apiFetch } from '@/lib/api';
import { notFound } from 'next/navigation';
import { TeamMark } from '@/components/ui/team-mark';
import { RosterTable } from './roster-table';
import { fill } from '@/lib/i18n/format';
import { getI18n } from '@/lib/i18n/server';

type Props = {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<{ season?: string }>;
};

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  try {
    const team: any = await apiFetch(`/api/public/teams/${slug}`);
    return { title: team.name };
  } catch {
    const { messages } = await getI18n();
    return { title: messages.teams.fallback };
  }
}

export default async function TeamDetailPage({ params, searchParams }: Props) {
  const { messages: m } = await getI18n();
  const { slug } = await params;
  let team: any;
  let roster: any[] = [];

  try {
    team = await apiFetch(`/api/public/teams/${slug}`);
  } catch {
    notFound();
  }
  const paramsSp = searchParams ? await searchParams : undefined;
  const seasonFromUrl = paramsSp?.season;
  const teamReturnTo =
    seasonFromUrl != null && seasonFromUrl !== ''
      ? `/teams/${slug}?season=${encodeURIComponent(seasonFromUrl)}`
      : `/teams/${slug}`;

  try {
    const seasons: any[] = await apiFetch('/api/public/stats/seasons');
    const explicit = seasons.find((s: any) => String(s.id) === seasonFromUrl);
    const activeSeason = explicit || seasons.find((s: any) => s.isActive) || seasons[0];
    if (activeSeason?.id) {
      const res = await apiFetch(`/api/public/teams/${slug}/roster?seasonId=${activeSeason.id}`);
      roster = Array.isArray(res) ? res : [];
    }
  } catch {}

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
        {roster.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border bg-surface-alt p-8 text-center">
            <p className="text-sm text-text-muted">{m.teams.noRoster}</p>
          </div>
        ) : (
          <RosterTable roster={roster} returnTo={teamReturnTo} />
        )}
      </div>
    </div>
  );
}
