import type { Metadata } from 'next';
import { apiFetch } from '@/lib/api';
import { tryExtractEventArray } from '@/lib/normalize-game-events';
import { LiveGameClient } from './live-client';
import { getI18n } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const { messages } = await getI18n();
  return { title: messages.game.title };
}
/** Always load fresh game + events (avoid prerendering empty PBP). */
export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function LiveGamePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gameId = parseInt(id, 10);

  const opts = { noCache: true };
  const game = apiFetch<{ status?: string }>(`/api/public/games/${gameId}`, opts).catch(() => null);
  const [initialData, initialEvents, initialLineups, initialBatting, initialSeasonCtx] =
    await Promise.all([
      game,
      apiFetch(`/api/public/games/${gameId}/events`, opts).catch(() => null),
      apiFetch(`/api/public/games/${gameId}/lineups`, opts).catch(() => null),
      // The final scoreboard uses official hit totals. Live hit totals come from the plays.
      game.then((data) => data?.status === 'final'
        ? apiFetch(`/api/public/games/${gameId}/boxscore`, opts).catch(() => null)
        : []),
      apiFetch(`/api/public/games/${gameId}/season-context`, opts).catch(() => ({ batting: [], pitching: [] })),
    ]);

  const eventsList = tryExtractEventArray(initialEvents);

  return (
    <LiveGameClient
      key={gameId}
      gameId={gameId}
      initialData={initialData}
      initialEvents={eventsList}
      initialLineups={Array.isArray(initialLineups) ? initialLineups : null}
      initialBatting={Array.isArray(initialBatting) ? initialBatting : null}
      initialSeasonCtx={initialSeasonCtx && typeof initialSeasonCtx === 'object' ? initialSeasonCtx as any : { batting: [], pitching: [] }}
    />
  );
}
