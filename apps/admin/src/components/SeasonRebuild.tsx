import { useState } from 'react';
import { apiPost } from '@/lib/api';

type Kind = 'pitching' | 'batting' | 'fielding';
type Stats = Record<string, number | null>;
type Total = { playerId: number | null; teamId: number; stats: Stats };
type Totals = Record<'players' | 'teams', Record<Kind, Total[]>>;
type Value = number | string | boolean | null;
type Change = {
  gameId: number; playerId: number; teamId: number; kind: Kind; field: string; before: Value; after: Value;
};
type Report = {
  season: { id: number; name: string };
  gameIds: number[];
  changedGameIds: number[];
  changes: Change[];
  protectedFields: Change[];
  skipped: { gameId: number; reason: string }[];
  players: Record<number, string>;
  teams: Record<number, string>;
  before: Totals;
  after: Totals;
  dryRun: boolean;
  hasChanges: boolean;
  previewHash: string;
  backupId?: number;
  auditId?: number;
};

const label = (name: string) => ({
  era: 'ERA', whip: 'WHIP', fip: 'FIP', ops: 'OPS', babip: 'BABIP', rbi: 'RBI', k9: 'K/9', bb9: 'BB/9', h9: 'H/9',
} as Record<string, string>)[name] ?? name.replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase());
const display = (value: Value | undefined) => value == null ? '—' : String(value);
const button = 'rounded-lg border border-border px-3 py-2 text-sm font-semibold hover:bg-surface-alt disabled:opacity-50';
const cell = 'px-3 py-2 text-left';

function GameChanges({ report, protectedOnly = false }: { report: Report; protectedOnly?: boolean }) {
  const rows = protectedOnly ? report.protectedFields : report.changes;
  if (!rows.length) return null;
  return <details className="rounded-lg border border-border" open={protectedOnly}>
    <summary className="cursor-pointer p-3 font-semibold">
      {protectedOnly ? 'Protected edits kept' : 'Game stat changes'} · {rows.length}
    </summary>
    <div className="max-h-80 overflow-auto">
      <table className="w-full whitespace-nowrap text-sm tabular-nums">
        <thead className="sticky top-0 bg-surface-alt text-text-muted">
          <tr>{['Game', 'Player', 'Team', 'Stat', protectedOnly ? 'Kept' : 'Stored', protectedOnly ? 'Skipped' : 'Rebuilt']
            .map(title => <th className={cell} key={title}>{title}</th>)}</tr>
        </thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="border-t border-border-light">
          <td className={cell}>#{r.gameId}</td>
          <td className={cell}>{report.players[r.playerId] ?? '#' + r.playerId}</td>
          <td className={cell}>{report.teams[r.teamId] ?? '#' + r.teamId}</td>
          <td className={cell}>{label(r.kind)} · {label(r.field)}</td>
          <td className={cell}>{display(r.before)}</td>
          <td className={cell}>{display(r.after)}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </details>;
}

function Comparison({ report }: { report: Report }) {
  const [kind, setKind] = useState<Kind>('pitching');
  const [group, setGroup] = useState<keyof Totals>('teams');
  const [search, setSearch] = useState('');
  const [onlyChanges, setOnlyChanges] = useState(false);
  const items = new Map<string, { name: string; before?: Stats; after?: Stats }>();
  for (const side of ['before', 'after'] as const) {
    for (const row of report[side][group][kind]) {
      const team = report.teams[row.teamId] ?? '#' + row.teamId;
      const name = row.playerId == null ? team : (report.players[row.playerId] ?? '#' + row.playerId) + ' · ' + team;
      const key = row.teamId + '/' + row.playerId;
      items.set(key, { name, ...items.get(key), [side]: row.stats });
    }
  }
  const lines = [...items].map(([key, row]) => {
    const fields = Object.keys(row.before ?? row.after ?? {});
    const changed = fields.filter(f => row.before?.[f] !== row.after?.[f]);
    return { key, ...row, fields, changed };
  }).filter(row => (!onlyChanges || row.changed.length) && row.name.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => b.changed.length - a.changed.length || a.name.localeCompare(b.name));

  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-2">
      <select aria-label="Compare totals by" className={button} value={group} onChange={e => {
        setGroup(e.target.value as keyof Totals); setSearch('');
      }}>
        <option value="teams">Teams</option>
        <option value="players">Players</option>
      </select>
      <select aria-label="Stat category" className={button} value={kind} onChange={e => setKind(e.target.value as Kind)}>
        <option value="pitching">Pitching</option>
        <option value="batting">Batting</option>
        <option value="fielding">Fielding</option>
      </select>
      <input type="search" aria-label="Search totals" placeholder="Search" value={search}
        className="min-w-0 flex-1 rounded-lg border border-border px-3 py-2" onChange={e => setSearch(e.target.value)} />
      <label className="flex items-center gap-2"><input type="checkbox" checked={onlyChanges}
        onChange={e => setOnlyChanges(e.target.checked)} />Changes only</label>
    </div>
    <div className="max-h-[28rem] divide-y divide-border-light overflow-auto rounded-lg border border-border">
      {!lines.length && <p className="p-3 text-text-muted">No matching totals.</p>}
      {lines.map(row => <details key={group + kind + row.key}>
        <summary className="cursor-pointer px-3 py-2 font-semibold hover:bg-surface-alt">
          {row.name}
          {row.changed.length > 0 && <span className="ml-2 font-normal text-accent">
            {row.changed.map(f => label(f) + ' ' + display(row.before?.[f]) + ' → ' + display(row.after?.[f])).join(' · ')}
          </span>}
        </summary>
        <table className="w-full tabular-nums">
          <thead className="bg-surface-alt"><tr><th className={cell}>Stat</th><th className={cell}>Stored</th><th className={cell}>Rebuilt</th></tr></thead>
          <tbody>{(onlyChanges ? row.changed : row.fields).map(f => (
            <tr key={f} className={row.changed.includes(f) ? 'font-semibold text-accent' : ''}>
              <td className={cell}>{label(f)}</td>
              <td className={cell}>{display(row.before?.[f])}</td>
              <td className={cell}>{display(row.after?.[f])}</td>
            </tr>
          ))}</tbody>
        </table>
      </details>)}
    </div>
    <GameChanges report={report} />
    <GameChanges report={report} protectedOnly />
    {report.skipped.map(g => <p key={g.gameId} className="text-amber-800">Game #{g.gameId} skipped · {g.reason}</p>)}
  </div>;
}

export function SeasonRebuild({ season }: { season: { id: number; name: string } }) {
  const [report, setReport] = useState<Report>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  async function run(dryRun: boolean) {
    if (!dryRun && (!report?.dryRun || !report.hasChanges || report.season.id !== season.id ||
      !window.confirm('Apply the previewed stats for ' + season.name + '? A stats backup will be saved first.'))) return;
    setError('');
    setBusy(dryRun ? 'Calculating…' : 'Applying…');
    try {
      const result = await apiPost<Report>('/admin/stats/recompute', {
        season: season.id, dryRun, ...(!dryRun && { previewHash: report?.previewHash }),
      });
      setReport(result);
    } catch (e) {
      setReport(undefined);
      setError(e instanceof Error ? e.message : 'Could not rebuild season stats.');
    } finally { setBusy(''); }
  }

  return <section className="space-y-4 rounded-xl border border-border bg-surface p-4 text-sm sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="font-heading text-lg font-semibold">Rebuild season stats</h2>
        <span className="text-text-muted">{season.name}</span>
      </div>
      <div className="flex gap-2">
        <button type="button" className={button} disabled={!!busy} onClick={() => run(true)}>Preview</button>
        <button type="button" className="rounded-lg bg-accent px-4 py-2 font-semibold text-white disabled:opacity-40"
          disabled={!!busy || !report?.dryRun || !report.hasChanges} onClick={() => run(false)}>Apply</button>
      </div>
    </div>
    {busy && <p role="status">{busy}</p>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {report && <>
      <p role="status" className="font-semibold">
        {report.dryRun ? (report.hasChanges ? 'Preview' : 'Up to date') : 'Applied · Backup #' + report.backupId + ' · Audit #' + report.auditId}
        {' · '}{report.gameIds.length} finalized games · {report.changedGameIds.length} changed · {report.protectedFields.length} protected edits
      </p>
      <Comparison report={report} />
    </>}
  </section>;
}
