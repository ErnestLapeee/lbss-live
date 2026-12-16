'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { TeamMark } from '@/components/ui/team-mark';
import { usePollingWhenVisible } from '@/hooks/use-polling-when-visible';
import { useI18n } from '@/lib/i18n/locale-context';

type LiveGame = {
  id: number;
  awayTeamName: string | null;
  homeTeamName: string | null;
  awayTeamShort?: string | null;
  homeTeamShort?: string | null;
  awayTeamLogoUrl?: string | null;
  homeTeamLogoUrl?: string | null;
  awayScore: number;
  homeScore: number;
};

export function HomeLiveScores({
  initialGames,
  seasonId,
}: {
  initialGames: LiveGame[];
  seasonId: number | null;
}) {
  const { messages: m } = useI18n();
  const [games, setGames] = useState(initialGames);

  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    setGames(initialGames);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [initialGames, seasonId]);

  const refreshLive = useCallback(() => {
    const url = seasonId
      ? `/api/proxy/public/games?seasonId=${seasonId}&status=live`
      : '/api/proxy/public/games?status=live';
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const timeout = setTimeout(() => controller.abort(), 10_000);
    fetch(url, { cache: 'no-store', signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!controller.signal.aborted && Array.isArray(data)) setGames(data);
      })
      .catch(() => {}) // Keep the last scores and retry on the next poll.
      .finally(() => {
        clearTimeout(timeout);
        if (pending.current === controller) pending.current = null;
      });
  }, [seasonId]);

  useEffect(() => {
    if (games.length > 0) refreshLive();
  }, [games.length, refreshLive]);

  usePollingWhenVisible(refreshLive, 12000, games.length > 0);

  if (games.length === 0) return null;

  return (
    <section className="bg-[#0a7d0a]/5 border-b border-[#0a7d0a]/20">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-3">
        <div className="flex items-center gap-2 mb-2">
          <span className="text-[10px] font-bold uppercase tracking-wider text-[#0a7d0a] live-badge">
            {m.home.liveNow}
          </span>
          <Link href="/schedule" className="text-[11px] font-semibold text-accent hover:underline ml-auto">
            {m.home.fullScheduleLink} →
          </Link>
        </div>
        <div className="flex gap-2 overflow-x-auto scoreboard-scroll pb-1">
          {games.map((g) => (
            <Link
              key={g.id}
              href={`/games/${g.id}/live`}
              className="shrink-0 min-w-[140px] rounded-lg border border-[#0a7d0a]/30 bg-white px-3 py-2 hover:shadow-sm transition-shadow"
            >
              <div className="space-y-1">
                <div className="flex items-center gap-1.5 justify-between">
                  <div className="flex items-center gap-1 min-w-0">
                    <TeamMark
                      variant="tableSm"
                      name={g.awayTeamName || m.common.tbd}
                      shortName={g.awayTeamShort}
                      logoUrl={g.awayTeamLogoUrl}
                    />
                    <span className="text-[11px] font-semibold truncate">{g.awayTeamName || m.common.tbd}</span>
                  </div>
                  <span className="text-sm font-bold tabular-nums">{g.awayScore ?? 0}</span>
                </div>
                <div className="flex items-center gap-1.5 justify-between">
                  <div className="flex items-center gap-1 min-w-0">
                    <TeamMark
                      variant="tableSm"
                      name={g.homeTeamName || m.common.tbd}
                      shortName={g.homeTeamShort}
                      logoUrl={g.homeTeamLogoUrl}
                    />
                    <span className="text-[11px] font-semibold truncate">{g.homeTeamName || m.common.tbd}</span>
                  </div>
                  <span className="text-sm font-bold tabular-nums">{g.homeScore ?? 0}</span>
                </div>
              </div>
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}
