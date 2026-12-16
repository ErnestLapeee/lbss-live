import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiFetch } from '@/lib/api';
import { SeasonRebuild } from '@/components/SeasonRebuild';
import { useAdminSeason } from '@/context/AdminSeasonContext';
import { useAuth } from '@/lib/auth';
import { formatShortDateTime } from '@/lib/localeDisplay';

function getApiBase(): string {
  const raw = typeof window !== 'undefined' ? (window as any).__LBSS_API_URL__ : undefined;
  return (raw && raw.replace(/\/$/, '')) || '/api';
}

interface Summary {
  seasonId: number;
  teams: number;
  players: number;
  games: DashGame[];
}

interface DashGame {
  id: number;
  homeName: string;
  awayName: string;
  scheduledAt: string;
  status: string;
  homeScore: number;
  awayScore: number;
}

export function Dashboard() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const { selectedSeasonId, selectedSeason, seasons, seasonsLoading, seasonsError } = useAdminSeason();
  const [response, setResponse] = useState<Summary | null>(null);
  const [failed, setFailed] = useState<number | null>(null);
  const [backupLoading, setBackupLoading] = useState(false);
  const summary = response?.seasonId === selectedSeasonId ? response : null;
  const error = seasonsError || (failed && failed === selectedSeasonId ? 'Could not load the dashboard.' : null);
  const loading = seasonsLoading || (!!selectedSeasonId && !summary && !error);

  useEffect(() => {
    setFailed(null);
    setResponse(null);
    if (seasonsLoading || !selectedSeasonId) return;
    const controller = new AbortController();
    const { signal } = controller;
    apiFetch<Summary>('/admin/seasons/' + selectedSeasonId + '/summary', { signal })
      .then(data => { if (!signal.aborted) setResponse(data); })
      .catch(() => { if (!signal.aborted) setFailed(selectedSeasonId); });
    return () => controller.abort();
  }, [selectedSeasonId, seasonsLoading]);

  const handleBackup = async () => {
    setBackupLoading(true);
    try {
      const res = await fetch(`${getApiBase()}/admin/backup/export`, { credentials: 'include' });
      const buf = await res.arrayBuffer();
      if (!res.ok) {
        let msg = `Export failed (${res.status})`;
        try {
          const j = JSON.parse(new TextDecoder().decode(buf)) as { message?: string };
          if (j?.message) msg = j.message;
        } catch {
          /* ignore */
        }
        throw new Error(msg);
      }
      const blob = new Blob([buf], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `lbss-backup-${new Date().toISOString().replace(/[:]/g, '-').replace(/\.\d{3}Z$/, 'Z')}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : 'Backup failed');
    } finally {
      setBackupLoading(false);
    }
  };

  const cards = [
    { label: 'Seasons (total)', value: seasons.length },
    { label: 'Teams (workspace)', value: summary?.teams ?? 0 },
    { label: 'Players rostered (workspace)', value: summary?.players ?? 0 },
    { label: 'Games (workspace)', value: summary?.games.length ?? 0 },
  ];

  return (
    <div>
      <h1 className="font-heading text-2xl font-bold mb-6">Dashboard</h1>
      {error ? <p role="alert" className="mb-6 text-red-500">{error}</p> :
        <SeasonGames games={summary?.games ?? []} loading={loading} />}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        {cards.map((card) => (
          <div key={card.label} className="bg-surface rounded-xl border border-border p-5">
            <div className="text-sm text-text-muted">{card.label}</div>
            <div className="mt-1 font-heading text-3xl font-bold">
              {loading ? '...' : error ? '—' : card.value}
            </div>
          </div>
        ))}
      </div>
      {isAdmin && (
        <div className="space-y-6">
          {selectedSeason && !seasonsLoading && <SeasonRebuild key={selectedSeason.id} season={selectedSeason} />}
          <div className="bg-surface rounded-xl border border-border p-6">
            <h2 className="font-heading text-lg font-semibold mb-4">Data backup</h2>
            <button
              type="button"
              onClick={() => void handleBackup()}
              disabled={backupLoading}
              className="rounded px-4 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50"
            >
              {backupLoading ? 'Exporting…' : 'Download backup'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function SeasonGames({ games, loading }: { games: DashGame[]; loading: boolean }) {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const live = games.filter((game) => game.status === 'live' || game.status === 'warmup' || game.status === 'suspended');
  const upcoming = games
    .filter((game) => {
      if (game.status !== 'scheduled' && game.status !== 'postponed') return false;
      return new Date(game.scheduledAt).getTime() >= startOfToday.getTime();
    })
    .sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime());
  const active = [...live, ...upcoming];
  const rows = active.length > 0 ? active.slice(0, 8) : games.slice(0, 6);
  const showingRecent = active.length === 0 && rows.length > 0;

  return (
    <div className="mb-8 bg-surface rounded-xl border border-border">
      <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
        <h2 className="font-heading text-lg font-semibold">{showingRecent ? 'Recent games' : 'Games'}</h2>
        <Link to="/games" className="text-sm font-semibold text-accent hover:text-accent-light">All games</Link>
      </div>
      {loading ? (
        <p className="px-5 py-6 text-sm text-text-muted">Loading games…</p>
      ) : rows.length === 0 ? (
        <p className="px-5 py-6 text-sm text-text-muted">No live or upcoming games in this season.</p>
      ) : (
        <ul className="divide-y divide-border">
          {rows.map((game) => (
            <li key={game.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
              <div className="min-w-0">
                <div className="font-medium">
                  {game.awayName} <span className="text-text-muted">at</span> {game.homeName}
                </div>
                <div className="mt-0.5 text-sm text-text-muted">
                  {formatShortDateTime(game.scheduledAt)}
                  <span className="mx-2">·</span>
                  <span className="capitalize">{game.status}</span>
                  {(showingRecent || game.status === 'live' || game.status === 'final' || game.status === 'warmup' || game.status === 'suspended') && (
                    <span className="ml-2 tabular-nums">{game.awayScore}–{game.homeScore}</span>
                  )}
                </div>
              </div>
              <Link
                to={`/scoring/${game.id}`}
                className="rounded bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-500"
              >
                {game.status === 'final' ? 'Edit score' : 'Score'}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
