import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ApiError, apiFetch, apiResponse } from '@/lib/api';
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
  if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647) notFound();
  const gameId = Number(id);

  const opts = { noCache: true };
  const game = apiFetch<{ status?: string }>(`/api/public/games/${gameId}`, opts).catch(error => {
    if (error instanceof ApiError && error.status === 404) notFound();
    return null;
  });
  const [initialData, initialEvents, initialLineups, initialBatting, initialSeasonCtx] =
    await Promise.all([
      game,
      apiResponse(`/api/public/games/${gameId}/events`, opts)
        .then(async res => ({ rows: tryExtractEventArray(await res.json()), tag: res.headers.get('etag') }))
        .catch(() => null),
      apiFetch(`/api/public/games/${gameId}/lineups`, opts).catch(() => null),
      // The final scoreboard uses official hit totals. Live hit totals come from the plays.
      game.then((data) => data?.status === 'final'
        ? apiFetch(`/api/public/games/${gameId}/boxscore`, opts).catch(() => null)
        : []),
      apiFetch(`/api/public/games/${gameId}/season-context`, opts).catch(() => ({ batting: [], pitching: [] })),
    ]);

  return (
    <LiveGameClient
      key={gameId}
      gameId={gameId}
      initialData={initialData}
      initialEvents={initialEvents?.rows ?? null}
      initialEventTag={initialEvents?.rows ? initialEvents.tag : null}
      initialLineups={Array.isArray(initialLineups) ? initialLineups : null}
      initialBatting={Array.isArray(initialBatting) ? initialBatting : null}
      initialSeasonCtx={initialSeasonCtx && typeof initialSeasonCtx === 'object' ? initialSeasonCtx as any : { batting: [], pitching: [] }}
    />
  );
}
