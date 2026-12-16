import type { Metadata } from 'next';
import { cache, Suspense } from 'react';
import { apiFetch } from '@/lib/api';
import { notFound } from 'next/navigation';
import { derivePrimaryPositionLabel } from '@/lib/derive-primary-position';
import { PlayerProfileBackLink } from '@/components/player-profile-back-link';
import { PlayerProfileClient } from './player-profile-client';
import { ViewCount } from '@/components/view-count';
import { fill } from '@/lib/i18n/format';
import { getI18n } from '@/lib/i18n/server';

type Props = { params: Promise<{ slug: string }> };

// Metadata and the page share a request, including the same timeout and result.
const loadPlayer = cache((slug: string) => apiFetch<any>('/api/public/players/' + encodeURIComponent(slug)));

async function playerRows<T>(path: string): Promise<T[] | null> {
  const data = await apiFetch<T[]>(path).catch(() => null);
  return Array.isArray(data) ? data : null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  try {
    const player = await loadPlayer(slug);
    return { title: `${player.firstName} ${player.lastName}` };
  } catch {
    const { messages } = await getI18n();
    return { title: messages.players.fallback };
  }
}

export default async function PlayerProfilePage({ params }: Props) {
  const { messages: m } = await getI18n();
  const { slug } = await params;
  const player = await loadPlayer(slug).catch((error: unknown) => {
    if (error instanceof Error && error.message.startsWith('API error: 404')) notFound();
    throw error;
  });
  const base = '/api/public/players/' + encodeURIComponent(slug);
  const [seasons, battingStats, fieldingByPos] = await Promise.all([
    playerRows<{ id: number; name: string; year: number }>(base + '/seasons'),
    playerRows<any>(base + '/stats'),
    playerRows<{ position: number; games: number }>(base + '/fielding-by-position'),
  ]);
  const primaryPositionLabel = derivePrimaryPositionLabel(fieldingByPos ?? []);

  const accolades: Array<{ seasonYear?: number; seasonName?: string; teamName?: string; honor?: string }> =
    Array.isArray(player.accolades) ? player.accolades : [];

  const infoPills = [
    primaryPositionLabel && fill(m.players.position, { pos: primaryPositionLabel }),
    player.nationality,
    player.bats && fill(m.players.bats, { hand: player.bats }),
    player.throws && fill(m.players.throws, { hand: player.throws }),
    player.heightCm && `${player.heightCm} cm`,
    player.weightKg && `${player.weightKg} kg`,
  ].filter(Boolean);

  return (
    <div>
      {/* Player header */}
      <div className="bg-surface border-b border-border">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
          <Suspense fallback={null}>
            <PlayerProfileBackLink />
          </Suspense>
          <div className="flex flex-col sm:flex-row sm:items-start gap-6">
            {player.photoUrl ? (
              <img
                src={player.photoUrl}
                alt=""
                className="h-28 w-28 rounded-2xl object-cover border border-border bg-surface-alt shrink-0 shadow-sm"
              />
            ) : null}
            <div className="flex-1 min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
                <h1 className="min-w-0 break-words font-heading text-3xl font-bold text-text tracking-tight">
                  {player.firstName} {player.lastName}
                </h1>
                {Number.isSafeInteger(player.profileViews) && (
                  <ViewCount kind="profile" key={player.id} id={player.id} initialCount={player.profileViews} />
                )}
              </div>
              {infoPills.length > 0 && (
                <div className="flex flex-wrap gap-2 mt-3">
                  {infoPills.map((pill: string, i: number) => (
                    <span key={i} className="inline-flex px-2.5 py-0.5 rounded-md border border-border bg-surface-raised text-xs text-text-muted">
                      {pill}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
        <Suspense fallback={null}>
          <PlayerProfileClient
            key={slug}
            slug={slug}
            initialBattingStats={battingStats ?? []}
            initialFieldingByPos={fieldingByPos}
            seasons={seasons ?? []}
            accolades={accolades}
          />
        </Suspense>

        {player.bio && (
          <div className="mt-8">
            <h2 className="font-heading text-lg font-bold mb-3 flex items-center gap-2">
              <div className="w-1 h-5 rounded-full bg-gold" />
              {m.players.bio}
            </h2>
            <p className="text-sm text-text-muted leading-relaxed max-w-3xl">{player.bio}</p>
          </div>
        )}
      </div>
    </div>
  );
}
