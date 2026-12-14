import { useEffect, useState } from 'react';
import { apiPost } from '@/lib/api';

interface StatTotals {
  er: number;
  era: number | null;
  ip: number;
  r: number;
  h: number;
  bb: number;
  k: number;
  rbi: number;
}

interface RecomputeReport {
  dryRun: boolean;
  applied: boolean;
  backupId: number | null;
  seasons: Array<{ seasonId: number; year: number; name: string; before: StatTotals; after: StatTotals }>;
  games: Array<{
    gameId: number;
    label: string;
    flags: string[];
    score: { storedHome: number; storedAway: number; playHome: number; playAway: number } | null;
    players: Array<{ playerId: number; name: string; before: StatTotals; after: StatTotals }>;
  }>;
}

function cell(before: number | null, after: number | null): string {
  const left = before == null ? '—' : String(before);
  const right = after == null ? '—' : String(after);
  return left === right ? left : `${left} → ${right}`;
}

function flagLabel(flag: string): string {
  if (flag === 'ip_outs_mismatch') return 'IP ≠ outs';
  if (flag === 'manual_score_adjustment') return 'Score adjusted';
  return flag;
}

export function RecomputeStatsCard({ seasonId }: { seasonId: number | null }) {
  const [report, setReport] = useState<RecomputeReport | null>(null);
  const [previewSeasonId, setPreviewSeasonId] = useState<number | null>(null);
  const [busy, setBusy] = useState<'preview' | 'apply' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setReport(null);
    setPreviewSeasonId(null);
    setError(null);
  }, [seasonId]);

  async function run(dryRun: boolean) {
    if (seasonId == null) return;
    setBusy(dryRun ? 'preview' : 'apply');
    setError(null);
    try {
      const next = await apiPost<RecomputeReport>('/admin/stats/recompute', { seasonId, dryRun });
      setReport(next);
      setPreviewSeasonId(seasonId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not recompute stats');
    } finally {
      setBusy(null);
    }
  }

  const changes = report?.games.reduce((sum, game) => sum + game.players.length, 0) ?? 0;

  return (
    <div className="bg-surface rounded-xl border border-border p-6">
      <h2 className="font-heading text-lg font-semibold mb-4">Recompute stats from play log</h2>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={seasonId == null || busy != null}
          onClick={() => void run(true)}
          className="rounded px-4 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50"
        >
          {busy === 'preview' ? 'Previewing…' : 'Preview'}
        </button>
        <button
          type="button"
          disabled={seasonId == null || busy != null || previewSeasonId !== seasonId || !report || report.applied || changes === 0}
          onClick={() => {
            if (!confirm('Apply the previewed stat changes for this season?')) return;
            void run(false);
          }}
          className="rounded px-4 py-2 text-sm font-semibold text-white bg-amber-600 hover:bg-amber-500 disabled:opacity-50"
        >
          {busy === 'apply' ? 'Applying…' : 'Apply'}
        </button>
      </div>
      {seasonId == null && <p className="mt-3 text-sm text-text-muted">Choose a season first.</p>}
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      {report && (
        <div className="mt-4 space-y-4">
          {report.applied && <p className="text-sm font-semibold text-green-700">Applied. Backup {report.backupId}.</p>}
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-text-muted">
                <th className="py-1 pr-3 font-medium">Season</th>
                <th className="py-1 pr-3 font-medium">ER</th>
                <th className="py-1 pr-3 font-medium">ERA</th>
                <th className="py-1 pr-3 font-medium">IP</th>
                <th className="py-1 pr-3 font-medium">R</th>
                <th className="py-1 pr-3 font-medium">H</th>
                <th className="py-1 pr-3 font-medium">BB</th>
                <th className="py-1 pr-3 font-medium">K</th>
                <th className="py-1 font-medium">RBI</th>
              </tr>
            </thead>
            <tbody>
              {report.seasons.map((season) => (
                <tr key={season.seasonId} className="border-t border-border">
                  <td className="py-1.5 pr-3">{season.year} {season.name}</td>
                  <td className="py-1.5 pr-3 tabular-nums">{cell(season.before.er, season.after.er)}</td>
                  <td className="py-1.5 pr-3 tabular-nums">{cell(season.before.era, season.after.era)}</td>
                  <td className="py-1.5 pr-3 tabular-nums">{cell(season.before.ip, season.after.ip)}</td>
                  <td className="py-1.5 pr-3 tabular-nums">{cell(season.before.r, season.after.r)}</td>
                  <td className="py-1.5 pr-3 tabular-nums">{cell(season.before.h, season.after.h)}</td>
                  <td className="py-1.5 pr-3 tabular-nums">{cell(season.before.bb, season.after.bb)}</td>
                  <td className="py-1.5 pr-3 tabular-nums">{cell(season.before.k, season.after.k)}</td>
                  <td className="py-1.5 tabular-nums">{cell(season.before.rbi, season.after.rbi)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {report.games.length === 0 ? (
            <p className="text-sm text-text-muted">No stored lines would change.</p>
          ) : (
            <div className="max-h-96 overflow-auto rounded-lg border border-border">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-surface">
                  <tr className="text-left text-text-muted">
                    <th className="px-2 py-1 font-medium">Game</th>
                    <th className="px-2 py-1 font-medium">Player</th>
                    <th className="px-2 py-1 font-medium">ER</th>
                    <th className="px-2 py-1 font-medium">ERA</th>
                    <th className="px-2 py-1 font-medium">IP</th>
                    <th className="px-2 py-1 font-medium">R</th>
                    <th className="px-2 py-1 font-medium">H</th>
                    <th className="px-2 py-1 font-medium">BB</th>
                    <th className="px-2 py-1 font-medium">K</th>
                    <th className="px-2 py-1 font-medium">RBI</th>
                    <th className="px-2 py-1 font-medium">Flags</th>
                  </tr>
                </thead>
                <tbody>
                  {report.games.flatMap((game) => {
                    const rows = game.players.length > 0 ? game.players : [{ playerId: 0, name: '—', before: emptyLine(), after: emptyLine() }];
                    return rows.map((player) => (
                      <tr key={`${game.gameId}-${player.playerId}`} className="border-t border-border">
                        <td className="px-2 py-1 whitespace-nowrap">{game.label}</td>
                        <td className="px-2 py-1 whitespace-nowrap">{player.name}</td>
                        <td className="px-2 py-1 tabular-nums">{cell(player.before.er, player.after.er)}</td>
                        <td className="px-2 py-1 tabular-nums">{cell(player.before.era, player.after.era)}</td>
                        <td className="px-2 py-1 tabular-nums">{cell(player.before.ip, player.after.ip)}</td>
                        <td className="px-2 py-1 tabular-nums">{cell(player.before.r, player.after.r)}</td>
                        <td className="px-2 py-1 tabular-nums">{cell(player.before.h, player.after.h)}</td>
                        <td className="px-2 py-1 tabular-nums">{cell(player.before.bb, player.after.bb)}</td>
                        <td className="px-2 py-1 tabular-nums">{cell(player.before.k, player.after.k)}</td>
                        <td className="px-2 py-1 tabular-nums">{cell(player.before.rbi, player.after.rbi)}</td>
                        <td className="px-2 py-1 whitespace-nowrap">
                          {game.flags.map(flagLabel).join(', ')}
                          {game.score ? ` ${game.score.storedAway}-${game.score.storedHome} stored, ${game.score.playAway}-${game.score.playHome} from plays` : ''}
                        </td>
                      </tr>
                    ));
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function emptyLine(): StatTotals {
  return { er: 0, era: 0, ip: 0, r: 0, h: 0, bb: 0, k: 0, rbi: 0 };
}
