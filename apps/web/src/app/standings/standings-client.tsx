'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { PageHeader } from '@/components/ui/page-header';
import { PlayoffBracket } from '@/components/playoffs/playoff-bracket';
import { TeamMark } from '@/components/ui/team-mark';
import { defaultPublicSeason, seasonOptionLabel } from '@/lib/season-label';
import { useI18n } from '@/lib/i18n/locale-context';

type Season = {
  id: number;
  name?: string;
  year?: number;
  isActive?: boolean;
  hasPlayoffs?: boolean;
  playoffSettings?: any;
  seasonKind?: string;
  leagueLevel?: string;
};
type StandingsRow = {
  id: number;
  teamId?: number;
  teamSlug?: string;
  teamName: string;
  teamShortName?: string | null;
  teamLogoUrl?: string | null;
  wins: number;
  losses: number;
  gamesPlayed: number;
  winPct?: string;
  gamesBehind?: string;
  runsScored?: number;
  runsAllowed?: number;
  rank?: number;
};
export type LeagueStandings = { leagueName: string; leagueId: number; rows: StandingsRow[] };

type StandingsClientProps = {
  initialSeasons?: Season[];
  initialSeasonId?: number | null;
  initialStandings?: LeagueStandings[];
  /** Rendered inside Junioriem, which already has the page title and group switcher. */
  embedded?: boolean;
};
type PlayoffsData = {
  seasonId: number;
  playoffs: { id: number; name: string; isActive: boolean; config: any } | null;
  leagues: Array<{
    leagueId: number;
    leagueName: string;
    seeds: Array<{
      seed: number;
      teamId: number;
      teamName: string;
      shortName?: string | null;
      logoUrl?: string | null;
      wins: number;
      losses: number;
      winPct: number;
      gamesBehind: number;
    }>;
    bracket: {
      rounds: Array<{
        roundNumber: number;
        name: string;
        series: Array<{
          id: number | null;
          label: string;
          bestOf: number;
          higherSeed: number | null;
          lowerSeed: number | null;
          higherTeamId?: number | null;
          lowerTeamId?: number | null;
          higherTeamName: string;
          lowerTeamName: string;
          higherTeamShortName?: string | null;
          lowerTeamShortName?: string | null;
          higherTeamLogoUrl?: string | null;
          lowerTeamLogoUrl?: string | null;
          wins: { higher: number; lower: number };
          winnerTeamId: number | null;
        }>;
      }>;
    };
  }>;
};

function proxy(path: string) {
  return path.startsWith('/api/') ? path.replace(/^\/api\//, '/api/proxy/') : `/api/proxy${path}`;
}

export function StandingsClient({
  initialSeasons = [],
  initialSeasonId = null,
  initialStandings = [],
  embedded = false,
}: StandingsClientProps = {}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { messages: m } = useI18n();
  const [seasons, setSeasons] = useState<Season[]>(initialSeasons);
  const [selectedSeasonId, setSelectedSeasonId] = useState<number | null>(initialSeasonId);
  const [standings, setStandings] = useState<LeagueStandings[]>(initialStandings);
  const [loading, setLoading] = useState(initialSeasons.length === 0);
  const skipInitialStandingsFetch = useRef(initialStandings.length > 0);
  const [loadingStandings, setLoadingStandings] = useState(false);
  const [playoffs, setPlayoffs] = useState<PlayoffsData | null>(null);
  const [loadingPlayoffs, setLoadingPlayoffs] = useState(false);
  const [playoffsFetchError, setPlayoffsFetchError] = useState<string | null>(null);

  // Load seasons once (skip when SSR provided the list)
  useEffect(() => {
    if (initialSeasons.length > 0) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    fetch(proxy('/api/public/stats/seasons'))
      .then((r) => r.json())
      .then((data: Season[] | { message?: string }) => {
        if (cancelled) return;
        const list = Array.isArray(data) ? data : [];
        setSeasons(list);
        if (list.length > 0) {
          const fromUrl = searchParams?.get('season');
          const explicit = fromUrl ? list.find((s) => String(s.id) === fromUrl) : null;
          const active = explicit ?? defaultPublicSeason(list);
          if (active) setSelectedSeasonId(active.id);
        }
      })
      .catch(() => {
        if (!cancelled) setSeasons([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initialSeasons.length]);

  // Sync selected season from URL on mount and when URL changes
  useEffect(() => {
    const fromUrl = searchParams?.get('season');
    if (!fromUrl || seasons.length === 0) return;
    const id = parseInt(fromUrl, 10);
    if (!isNaN(id) && seasons.some((s) => s.id === id)) {
      setSelectedSeasonId(id);
    }
  }, [searchParams, seasons]);

  // When selected season changes, update URL and fetch standings
  const loadStandings = useCallback(
    async (seasonId: number | null) => {
      if (seasonId == null || seasons.length === 0) {
        setStandings([]);
        return;
      }
      const kind = seasons.find((s) => s.id === seasonId)?.seasonKind;
      if (kind === 'playoff') {
        setStandings([]);
        return;
      }
      setLoadingStandings(true);
      try {
        const res = await fetch(proxy(`/api/public/standings/by-season/${seasonId}`));
        if (res.ok) {
          const data: { leagues?: LeagueStandings[] } = await res.json();
          setStandings(Array.isArray(data.leagues) ? data.leagues : []);
        } else if (res.status === 404) {
          const seasonDetail: { leagues?: { id: number; name: string }[] } = await fetch(
            proxy(`/api/public/seasons/by-id/${seasonId}`),
          ).then((r) => (r.ok ? r.json() : { leagues: [] }));
          const leagueList = seasonDetail.leagues || [];
          const results: LeagueStandings[] = await Promise.all(
            leagueList.map(async (league) => {
              const rows: StandingsRow[] = await fetch(proxy(`/api/public/standings/${league.id}`)).then(
                (r) => (r.ok ? r.json() : []),
              );
              return { leagueName: league.name, leagueId: league.id, rows };
            }),
          );
          setStandings(results);
        } else {
          setStandings([]);
        }
      } catch {
        setStandings([]);
      } finally {
        setLoadingStandings(false);
      }
    },
    [seasons]
  );

  useEffect(() => {
    if (skipInitialStandingsFetch.current) {
      skipInitialStandingsFetch.current = false;
      return;
    }
    loadStandings(selectedSeasonId);
  }, [selectedSeasonId, loadStandings]);

  // Load playoffs picture/bracket for selected season
  useEffect(() => {
    if (selectedSeasonId == null) {
      setPlayoffs(null);
      const params = new URLSearchParams(searchParams?.toString() ?? '');
      if (params.get('view') === 'playoffs') {
        params.delete('view');
        const qs = params.toString();
        router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
      }
      return;
    }
    let cancelled = false;
    setLoadingPlayoffs(true);
    setPlayoffsFetchError(null);
    fetch(proxy(`/api/public/playoffs/season/${selectedSeasonId}`))
      .then(async (r) => {
        if (!r.ok) {
          const j = await r.json().catch(() => ({}));
          const msg = typeof j === 'object' && j && 'message' in j ? String((j as { message?: string }).message) : r.statusText;
          throw new Error(msg || `HTTP ${r.status}`);
        }
        return r.json();
      })
      .then((data: PlayoffsData | null) => {
        if (cancelled) return;
        const d = data && typeof data === 'object' ? data : null;
        setPlayoffs(d);
        if (!d?.playoffs) {
          const params = new URLSearchParams(searchParams?.toString() ?? '');
          params.delete('view');
          const qs = params.toString();
          router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setPlayoffs(null);
          setPlayoffsFetchError(err instanceof Error ? err.message : m.standings.loadError);
          const params = new URLSearchParams(searchParams?.toString() ?? '');
          params.delete('view');
          const qs = params.toString();
          router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPlayoffs(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedSeasonId, pathname, router, searchParams]);

  const handleSeasonChange = (value: string) => {
    const id = value === '' || value === 'all' ? null : parseInt(value, 10);
    const newId = id ?? seasons.find((s) => s.isActive)?.id ?? seasons[0]?.id ?? null;
    setSelectedSeasonId(newId);
    // When switching seasons, default to standings view; playoffs will be available if configured.
    const params = new URLSearchParams(searchParams?.toString() ?? '');
    if (newId != null) {
      params.set('season', String(newId));
    } else {
      params.delete('season');
    }
    params.delete('view');
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  const currentSeason = selectedSeasonId != null ? seasons.find((s) => s.id === selectedSeasonId) : null;
  const isPlayoffSeason = currentSeason?.seasonKind === 'playoff';
  const hasStandings = standings.some((s) => s.rows.length > 0);
  const hasPlayoffBracketData = !!playoffs && (
    !!playoffs.playoffs ||
    (playoffs.leagues ?? []).some((lg) => (lg.bracket?.rounds ?? []).length > 0)
  );
  const playoffsByLeagueId = new Map((playoffs?.leagues ?? []).map((lg) => [lg.leagueId, lg] as const));
  const leagueCount = (playoffs?.leagues ?? []).length;

  /** Playoff-type seasons: bracket only — drop stale `?view=` from URL. */
  useEffect(() => {
    if (selectedSeasonId == null) return;
    const season = seasons.find((s) => s.id === selectedSeasonId);
    if (season?.seasonKind !== 'playoff') return;
    const params = new URLSearchParams(searchParams?.toString() ?? '');
    if (!params.get('view')) return;
    params.delete('view');
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }, [selectedSeasonId, seasons, pathname, router, searchParams]);

  const pageTitle = isPlayoffSeason
    ? (currentSeason?.name?.trim() || m.standings.postseason)
    : m.standings.title;

  return (
    <div>
      {!embedded && <PageHeader title={pageTitle} description={isPlayoffSeason ? 'Postseason bracket' : 'League standings by season'} />}
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
        {!embedded && <div
          className={`mb-6 flex flex-wrap items-center gap-4 ${isPlayoffSeason ? 'rounded-xl border border-border bg-surface-alt p-4' : ''}`}
        >
          <span className="text-sm font-medium text-text-muted">{m.common.season}</span>
          {loading ? (
            <span className="text-text-faint text-sm">{m.standings.loadingSeasons}</span>
          ) : seasons.length === 0 ? (
            <span className="text-text-faint text-sm">{m.standings.noSeasons}</span>
          ) : (
            <select
              value={selectedSeasonId ?? ''}
              onChange={(e) => handleSeasonChange(e.target.value)}
              className="rounded-lg border border-border bg-surface px-4 py-2.5 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-accent/50"
              aria-label={m.standings.selectSeason}
            >
              {seasons.map((s) => (
                <option key={s.id} value={s.id}>
                  {seasonOptionLabel(s, m.seasonTags)}
                </option>
              ))}
            </select>
          )}
        </div>}

        {isPlayoffSeason ? (
          <div className="space-y-6">
            {playoffsFetchError && (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-700 dark:text-red-200">
                {playoffsFetchError}
              </div>
            )}
            {loadingPlayoffs ? (
              <div className="rounded-xl border border-border bg-surface-alt p-12 text-center">
                <p className="text-text-muted">{m.standings.loadingBracket}</p>
              </div>
            ) : !hasPlayoffBracketData ? (
              <div className="rounded-xl border border-dashed border-border bg-surface-alt p-12 text-center">
                <p className="text-lg font-medium text-text-muted">{m.standings.noPlayoffs}</p>
              </div>
            ) : (
              <>
                {(playoffs?.leagues ?? []).map((lg) => {
                  const recordFromSeeds = (teamName: string) => {
                    const s = lg.seeds.find((x) => String(x.teamName ?? '').trim() === String(teamName ?? '').trim());
                    if (!s) return '';
                    const gb =
                      typeof s.gamesBehind === 'number' && Number.isFinite(s.gamesBehind)
                        ? s.gamesBehind.toFixed(1)
                        : '—';
                    return `${s.wins}-${s.losses} • ${m.standings.gb} ${gb}`;
                  };
                  return (
                    <section key={lg.leagueId} className="mx-auto w-full max-w-5xl space-y-3">
                      {leagueCount > 1 ? (
                        <h2 className="text-center font-heading text-sm font-semibold text-text-muted md:text-left">
                          {lg.leagueName}
                        </h2>
                      ) : null}
                      <div>
                        {leagueCount > 1 ? (
                          <p className="mb-4 text-[11px] leading-relaxed text-text-faint">
                            {m.standings.seeding}
                          </p>
                        ) : null}
                        <PlayoffBracket rounds={lg.bracket?.rounds ?? []} recordText={recordFromSeeds} />
                      </div>
                    </section>
                  );
                })}
              </>
            )}
          </div>
        ) : loadingStandings ? (
          <div className="rounded-xl border border-border bg-surface-alt p-12 text-center">
            <p className="text-text-muted">{m.standings.loading}</p>
          </div>
        ) : !hasStandings && !(embedded && standings.length > 0) ? (
          <div className="rounded-xl border border-dashed border-border bg-surface-alt p-12 text-center">
            <p className="text-lg font-medium text-text-muted">
              {embedded ? m.standings.empty : m.standings.emptySeason}
            </p>
          </div>
        ) : (
          <div className="space-y-8">
            {standings.map((league) => (
              <div key={league.leagueId}>
                <h2 className="mb-3 text-lg font-bold">{league.leagueName}</h2>
                {league.rows.length === 0 ? (
                  <p className="text-sm text-text-muted">{m.standings.emptyShort}</p>
                ) : (
                <>
                <div className="overflow-x-auto overscroll-x-contain rounded-xl border border-border bg-surface">
                  <table className="w-full min-w-[36rem] text-sm">
                    <thead>
                      <tr className="border-b border-border bg-surface-alt">
                        <th className="w-8 px-4 py-3 text-left text-[11px] font-bold uppercase tracking-wider text-text-faint">
                          #
                        </th>
                        <th className="px-4 py-3 text-left text-[11px] font-bold uppercase tracking-wider text-text-faint">
                          {m.standings.colTeam}
                        </th>
                        <th title={m.standings.tipW} className="px-4 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-text-faint">
                          {m.standings.colW}
                        </th>
                        <th title={m.standings.tipL} className="px-4 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-text-faint">
                          {m.standings.colL}
                        </th>
                        <th title={m.standings.tipGp} className="px-4 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-text-faint">
                          {m.standings.colGp}
                        </th>
                        <th title={m.standings.tipPct} className="px-4 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-text-faint">
                          {m.standings.colPct}
                        </th>
                        <th title={m.standings.tipGb} className="px-4 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-text-faint">
                          {m.standings.colGb}
                        </th>
                        <th title={m.standings.tipRs} className="px-4 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-text-faint">
                          {m.standings.colRs}
                        </th>
                        <th title={m.standings.tipRa} className="px-4 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-text-faint">
                          {m.standings.colRa}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {league.rows.map((row, i) => (
                        <tr
                          key={row.id}
                          className="border-b border-border last:border-0 transition-colors hover:bg-surface-alt/50"
                        >
                          <td className="px-4 py-3 text-[11px] font-bold tabular-nums text-text-faint">
                            {row.rank ?? i + 1}
                          </td>
                          <td className="px-4 py-3 font-semibold">
                            <div className="flex items-center gap-2">
                              <TeamMark
                                name={row.teamName || '—'}
                                shortName={row.teamShortName}
                                logoUrl={row.teamLogoUrl}
                                variant="tableSm"
                              />
                              {row.teamSlug ? (
                                <Link href={`/teams/${row.teamSlug}`} className="hover:text-accent transition-colors">
                                  {row.teamName || '—'}
                                </Link>
                              ) : (
                                row.teamName || '—'
                              )}
                            </div>
                          </td>
                          <td className="stat-value px-4 py-3 text-right font-mono">{row.wins}</td>
                          <td className="stat-value px-4 py-3 text-right font-mono">{row.losses}</td>
                          <td className="stat-value px-4 py-3 text-right font-mono">{row.gamesPlayed}</td>
                          <td className="stat-value px-4 py-3 text-right font-mono font-semibold">
                            {row.winPct ?? '.000'}
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-text-muted">
                            {row.gamesBehind === '0' || row.gamesBehind === '0.0' ? '—' : row.gamesBehind ?? '—'}
                          </td>
                          <td className="stat-value px-4 py-3 text-right font-mono">{row.runsScored ?? 0}</td>
                          <td className="stat-value px-4 py-3 text-right font-mono">{row.runsAllowed ?? 0}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Playoff picture — only real bracket data (no full-league provisional seeding). */}
                {(() => {
                  const lg = playoffsByLeagueId.get(league.leagueId);
                  const bracket = lg?.bracket?.rounds?.length ? lg.bracket : null;
                  const rounds = bracket?.rounds ?? [];
                  if (rounds.length === 0) return null;

                  const rowByTeam = new Map((league.rows ?? []).map(r => [String(r.teamName || '').trim(), r] as const));
                  const recordText = (teamName: string) => {
                    const r = rowByTeam.get(String(teamName || '').trim());
                    if (!r) return '';
                    const gb = r.gamesBehind === '0' || r.gamesBehind === '0.0' ? '—' : (r.gamesBehind ?? '—');
                    return `${r.wins}-${r.losses} • ${m.standings.gb} ${gb}`;
                  };

                  return (
                    <div className="mt-4 rounded-xl border border-border bg-surface overflow-hidden">
                      <div className="px-4 py-3 border-b border-border bg-surface-alt">
                        <div className="flex items-center justify-between gap-3">
                          <div className="text-[11px] font-bold uppercase tracking-wider text-text-faint">
                            {m.standings.playoffPicture}
                          </div>
                          <div className="text-[11px] text-text-faint truncate">{m.standings.configuredBracket}</div>
                        </div>
                      </div>
                      <div className="p-4 md:p-5">
                        <PlayoffBracket rounds={rounds} recordText={recordText} />
                      </div>
                    </div>
                  );
                })()}
                </>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
