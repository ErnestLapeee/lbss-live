import { useEffect, useState } from 'react';
import { apiPost } from '@/lib/api';

const columns = [
  ['er', 'ER'], ['era', 'ERA'], ['ip', 'IP'], ['r', 'R'], ['h', 'H'], ['bb', 'BB'], ['k', 'K'],
  ['rbi', 'RBI'], ['homeRunsAllowed', 'HR allowed'], ['wins', 'W'], ['losses', 'L'],
  ['putouts', 'PO'], ['assists', 'A'], ['errors', 'E'], ['fieldingInnings', 'Fielding innings'],
  ['doublePlays', 'DP'], ['triplePlays', 'TP'], ['passedBalls', 'PB'],
  ['catcherStolenBases', 'SB allowed'], ['catcherCaughtStealing', 'CS'], ['pickoffs', 'Pickoffs'],
] as const;
type StatTotals = Record<typeof columns[number][0], number | null>;
type Value = number | string | boolean | null;
interface Change { category: string; field: string; before: Value; after: Value }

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
    players: Array<{ playerId: number; name: string; before: StatTotals; after: StatTotals; changes: Change[] }>;
  }>;
}

function cell(before: Value, after: Value): string {
  const left = before == null ? '—' : String(before);
  const right = after == null ? '—' : String(after);
  return left === right ? left : `${left} → ${right}`;
}

function flagLabel(flag: string): string {
  if (flag === 'stored_ip_vs_recomputed_outs') return 'Stored IP differs from recomputed outs';
  if (flag === 'score_mismatch') return 'Score differs from play log';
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
    setPreviewSeasonId(null);
    setReport(null);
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
      {report && previewSeasonId === seasonId && (
        <div className="mt-4 space-y-4">
          {report.applied && <p className="text-sm font-semibold text-green-700">Applied. Backup {report.backupId}.</p>}
          <div className="overflow-auto">
            <table className="w-full whitespace-nowrap text-sm tabular-nums">
              <thead><tr className="text-left text-text-muted">
                <th className="py-1 pr-3 font-medium">Season</th>
                {columns.map(([key, title]) => <th key={key} className="py-1 pr-3 font-medium">{title}</th>)}
              </tr></thead>
              <tbody>
                {report.seasons.map((season) => (
                  <tr key={season.seasonId} className="border-t border-border">
                    <td className="py-1.5 pr-3">{season.year} {season.name}</td>
                    {columns.map(([key]) => <td key={key} className="py-1.5 pr-3">{cell(season.before[key], season.after[key])}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {report.games.length === 0 ? (
            <p className="text-sm text-text-muted">No stored lines would change.</p>
          ) : (
            <div className="max-h-96 overflow-auto rounded-lg border border-border">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-surface">
                  <tr className="text-left text-text-muted">
                    <th className="px-2 py-1 font-medium">Game</th>
                    <th className="px-2 py-1 font-medium">Player</th>
                    <th className="px-2 py-1 font-medium">Changes</th>
                    <th className="px-2 py-1 font-medium">Flags</th>
                  </tr>
                </thead>
                <tbody>
                  {report.games.flatMap((game) => {
                    const rows = game.players.length ? game.players : [null];
                    return rows.map((player) => (
                      <tr key={`${game.gameId}-${player?.playerId ?? 0}`} className="border-t border-border align-top">
                        <td className="px-2 py-1 whitespace-nowrap">#{game.gameId} {game.label}</td>
                        <td className="px-2 py-1 whitespace-nowrap">{player?.name ?? '—'}</td>
                        <td className="px-2 py-1 tabular-nums">
                          {player && player.before.era !== player.after.era && <div>ERA {cell(player.before.era, player.after.era)}</div>}
                          {player?.changes.map(({ category, field, before, after }) => (
                            <div key={category + field} className="whitespace-nowrap">
                              <span className="capitalize text-text-muted">{category} · </span>
                              {field === 'line' ? (after ? 'Line added' : 'Line removed') : (
                                <>{field.replace(/([A-Z])/g, ' $1').toLowerCase()} {cell(before, after)}</>
                              )}
                            </div>
                          ))}
                        </td>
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
