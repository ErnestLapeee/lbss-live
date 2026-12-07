import { useEffect, useState } from 'react';
import { parseManualStatValue } from '@lbss/shared';
import { apiGet, apiPut } from '@/lib/api';

type Kind = 'batting' | 'pitching' | 'fielding';
type StatValue = number | string | boolean | null;
type StatRow = { playerId: number; teamId: number } & Record<string, StatValue>;
type GameStats = Record<Kind, StatRow[]>;
type Field = [key: string, label: string, short: string];
type Draft = Record<string, string>;

const categories: Record<Kind, { label: string; summary: string[]; fields: Field[] }> = {
  batting: {
    label: 'Batting', summary: ['atBats', 'hits', 'runs', 'rbi'],
    fields: [
      ['plateAppearances', 'Plate appearances', 'PA'], ['atBats', 'At-bats', 'AB'],
      ['hits', 'Hits', 'H'], ['runs', 'Runs', 'R'], ['rbi', 'Runs batted in', 'RBI'],
      ['singles', 'Singles', '1B'], ['doubles', 'Doubles', '2B'], ['triples', 'Triples', '3B'],
      ['homeRuns', 'Home runs', 'HR'], ['totalBases', 'Total bases', 'TB'],
      ['walks', 'Walks', 'BB'], ['strikeouts', 'Strikeouts', 'SO'], ['hitByPitch', 'Hit by pitch', 'HBP'],
      ['sacrificeFlies', 'Sacrifice flies', 'SF'], ['sacrificeBunts', 'Sacrifice bunts', 'SH'],
      ['stolenBases', 'Stolen bases', 'SB'], ['caughtStealing', 'Caught stealing', 'CS'],
    ],
  },
  pitching: {
    label: 'Pitching', summary: ['inningsPitched', 'hitsAllowed', 'earnedRuns', 'strikeouts'],
    fields: [
      ['inningsPitched', 'Innings pitched', 'IP'], ['runsAllowed', 'Runs allowed', 'R'],
      ['earnedRuns', 'Earned runs', 'ER'], ['hitsAllowed', 'Hits allowed', 'H'],
      ['walksAllowed', 'Walks allowed', 'BB'], ['strikeouts', 'Strikeouts', 'SO'],
      ['wildPitches', 'Wild pitches', 'WP'], ['decision', 'Decision', 'Dec'],
      ['battersFaced', 'Batters faced', 'BF'], ['pitchesThrown', 'Pitches thrown', 'P'],
      ['homeRunsAllowed', 'Home runs allowed', 'HR'], ['hitBatters', 'Hit batters', 'HBP'], ['balks', 'Balks', 'BK'],
    ],
  },
  fielding: {
    label: 'Fielding', summary: ['innings', 'putouts', 'assists', 'errors'],
    fields: [
      ['innings', 'Innings fielded', 'INN'], ['putouts', 'Putouts', 'PO'], ['assists', 'Assists', 'A'],
      ['errors', 'Errors', 'E'], ['passedBalls', 'Passed balls', 'PB'],
      ['doublePlays', 'Double plays', 'DP'], ['triplePlays', 'Triple plays', 'TP'],
      ['catcherStolenBases', 'Stolen bases allowed', 'SB'], ['catcherCaughtStealing', 'Caught stealing', 'CS'],
      ['pickoffs', 'Pickoffs', 'PK'],
    ],
  },
};
const kinds = Object.keys(categories) as Kind[];
const fallback: Draft = {};
const control = 'min-h-10 rounded-lg border border-white/15 bg-scoring-input px-3 text-sm text-white focus:border-sky-400 focus:outline-none';
const button = 'min-h-10 rounded-lg bg-white/10 px-3 text-sm font-semibold text-white hover:bg-white/15 disabled:opacity-40';

function rowKey(kind: Kind, id: number) {
  return `${kind}:${id}`;
}

function parseDraft(row: StatRow, draft: Draft) {
  const patch: Record<string, StatValue> = {};
  const errors: Record<string, string> = {};
  for (const [key, value] of Object.entries(draft)) {
    const parsed = parseManualStatValue(key, value);
    if (!parsed.ok) errors[key] = parsed.message;
    else if (parsed.value !== row[key]) patch[key] = parsed.value;
  }
  return { patch, errors };
}

interface Props {
  gameId: number;
  teams: { id: number; name: string }[];
  playerName: (id: number) => string;
  canEdit: boolean;
  onStatus: (dirty: number, saving: boolean) => void;
  onRefresh: () => Promise<void>;
}

export function ManualStatsPanel({ gameId, teams, playerName, canEdit, onStatus, onRefresh }: Props) {
  const [stats, setStats] = useState<GameStats | null>(null);
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [kind, setKind] = useState<Kind>('batting');
  const [side, setSide] = useState('all');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [onlyDrafts, setOnlyDrafts] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(null);
  const dirtyCount = Object.keys(drafts).length;

  useEffect(() => { onStatus(dirtyCount, saving != null); }, [onStatus, dirtyCount, saving]);
  useEffect(() => {
    let active = true;
    apiGet<GameStats>(`/admin/games/${gameId}/stats`).then((data) => {
      if (active) setStats(data);
    }).catch((failure) => {
      if (active) setLoadError(failure instanceof Error ? failure.message : 'Could not load game stats.');
    });
    return () => { active = false; };
  }, [gameId, reload]);

  function edit(row: StatRow, key: string, value: string) {
    const id = rowKey(kind, row.playerId);
    setDrafts((previous) => {
      const next = { ...previous };
      const draft = { ...next[id] };
      if (value === String(row[key] ?? '')) delete draft[key];
      else draft[key] = value;
      if (Object.keys(draft).length) next[id] = draft;
      else delete next[id];
      return next;
    });
  }

  function discard(id: string) {
    setDrafts((previous) => {
      const next = { ...previous };
      delete next[id];
      return next;
    });
  }

  async function save(row: StatRow) {
    const id = rowKey(kind, row.playerId);
    const { patch, errors } = parseDraft(row, drafts[id] ?? fallback);
    if (saving || !canEdit || !Object.keys(patch).length || Object.keys(errors).length) return;
    setSaving(id);
    setFeedback(null);
    try {
      const result = await apiPut<{ row?: StatRow }>(`/admin/games/${gameId}/stats/${kind}/${row.playerId}`, patch);
      setStats((previous) => previous && ({
        ...previous,
        [kind]: previous[kind].map((current) => current.playerId === row.playerId
          ? result.row ?? { ...current, ...patch } : current),
      }));
      discard(id);
      const message = `${playerName(row.playerId)} · ${categories[kind].label.toLowerCase()} saved.`;
      setFeedback({ error: false, message });
      try { await onRefresh(); }
      catch { setFeedback({ error: true, message: `${message} The scoring view could not refresh.` }); }
    } catch (failure) {
      setFeedback({ error: true, message: failure instanceof Error ? failure.message : 'Could not save this stat line.' });
    } finally { setSaving(null); }
  }

  if (loadError) return <div className="space-y-3 p-4 text-white">
    <p role="alert">{loadError}</p>
    <button type="button" className={button} onClick={() => { setLoadError(''); setReload((n) => n + 1); }}>Retry loading stats</button>
  </div>;
  if (!stats) return <p role="status" className="p-4 text-sm text-white/70">Loading game stats…</p>;

  const category = categories[kind];
  const needle = query.trim().toLowerCase();
  const visible = stats[kind].filter((row) => (!onlyDrafts || drafts[rowKey(kind, row.playerId)]) &&
    (side === 'all' || row.teamId === Number(side)) && (!needle || playerName(row.playerId).toLowerCase().includes(needle)))
    .sort((a, b) => playerName(a.playerId).localeCompare(playerName(b.playerId)));
  const groups = [...teams, { id: 0, name: 'Other players' }];

  return <div className="text-white">
    <div className="sticky top-0 z-10 space-y-3 border-b border-white/10 bg-scoring-timeline px-4 py-3">
      <nav aria-label="Stat categories" className="flex gap-1.5">
        {kinds.map((key) => <button key={key} type="button" aria-pressed={kind === key}
          className={`${button} flex-1 px-2 aria-pressed:bg-sky-500/25 aria-pressed:text-sky-100`}
          onClick={() => setKind(key)}>
          {categories[key].label}
          {Object.keys(drafts).some((id) => id.startsWith(`${key}:`)) && <span aria-label="Unsaved edits" className="ml-1 text-amber-300">•</span>}
        </button>)}
      </nav>
      <div className="flex flex-wrap gap-2">
        <input type="search" aria-label="Find a player" placeholder="Find a player" value={query} onChange={(e) => setQuery(e.target.value)}
          className={`${control} min-w-32 flex-1 placeholder:text-white/50`} />
        <select aria-label="Filter stats by team" className={`${control} max-w-full sm:max-w-52`} value={side} onChange={(e) => setSide(e.target.value)}>
          <option value="all">Both teams</option>
          {teams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}
        </select>
        {(dirtyCount > 0 || onlyDrafts) && <button type="button" aria-pressed={onlyDrafts} className={`${button} aria-pressed:bg-amber-500/25`}
          onClick={() => { if (!onlyDrafts) { setQuery(''); setSide('all'); } setOnlyDrafts(!onlyDrafts); }}>Unsaved only</button>}
      </div>
      {feedback && <p role={feedback.error ? 'alert' : 'status'} className={`rounded-lg px-3 py-2 text-sm ${feedback.error ? 'bg-red-500/15 text-red-100' : 'bg-emerald-500/15 text-emerald-100'}`}>
        {feedback.message} <button type="button" aria-label="Dismiss message" className="ml-1 px-1" onClick={() => setFeedback(null)}>×</button>
      </p>}
    </div>
    <div className="space-y-4 p-4">
      <p className="text-sm text-white/70">{canEdit
        ? <>Use <strong>Plays</strong> to fix what happened on the field. Edits here change official totals only and can be overwritten when the game is recalculated.</>
        : 'Official stat lines are read-only here.'}</p>
      {!visible.length && <p className="rounded-xl border border-dashed border-white/20 p-5 text-center text-sm text-white/70">
        {stats[kind].length ? 'No stat lines match these filters.' : `No official ${category.label.toLowerCase()} lines for this game yet.`}
      </p>}
      {groups.map((team) => {
        const rows = visible.filter((row) => team.id ? row.teamId === team.id : !teams.some(({ id }) => id === row.teamId));
        if (!rows.length) return null;
        return <section key={team.id} aria-label={`${team.name} ${category.label.toLowerCase()}`} className="space-y-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-sky-200">{team.name} <span className="ml-1 text-white/55">· {rows.length}</span></h3>
          {rows.map((row) => {
            const id = rowKey(kind, row.playerId);
            const expanded = open === id;
            const draft = drafts[id] ?? fallback;
            const { patch, errors } = parseDraft(row, draft);
            const count = Object.keys(patch).length;
            return <article key={id} className={`rounded-xl border ${expanded ? 'border-sky-400/40 bg-sky-500/[0.05]' : 'border-white/10 bg-white/[0.04]'}`}>
              <button type="button" aria-expanded={expanded} aria-controls={`stat-${id}`} className="flex min-h-14 w-full flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2 text-left hover:bg-white/[0.05]"
                onClick={() => setOpen(expanded ? null : id)}>
                <span className="min-w-0 grow font-semibold">{playerName(row.playerId)}{drafts[id] && <span className="ml-2 text-xs text-amber-200">Unsaved</span>}</span>
                <span className="flex gap-2 text-xs tabular-nums text-white/65">{category.summary.map((key) =>
                  <span key={key}>{category.fields.find(([field]) => field === key)?.[2]} <strong className="text-white">{String(row[key] ?? '—')}</strong></span>)}</span>
                <span aria-hidden="true" className="text-sky-200">{expanded ? '▾' : '▸'}</span>
              </button>
              {expanded && <form id={`stat-${id}`} className="space-y-3 border-t border-white/10 p-3" onSubmit={(e) => { e.preventDefault(); void save(row); }}>
                <fieldset disabled={!canEdit || saving != null} className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {category.fields.map(([key, label]) => {
                    const inputId = `${id}-${key}`;
                    const changed = Object.hasOwn(draft, key);
                    return <label key={key} className="min-w-0 text-xs font-medium text-white/80">
                      {label}
                      {key === 'decision' ? <select aria-label={label} aria-describedby={changed ? inputId : undefined}
                        className={`${control} mt-1 w-full`} value={draft[key] ?? String(row[key] ?? '')}
                        onChange={(e) => edit(row, key, e.target.value)}>
                        <option value="">No decision</option><option value="W">Win</option><option value="L">Loss</option><option value="S">Save</option><option value="H">Hold</option>
                      </select> : <input aria-label={label} className={`${control} mt-1 w-full aria-invalid:border-red-400`} inputMode={key.startsWith('innings') ? 'decimal' : 'numeric'}
                        value={draft[key] ?? String(row[key] ?? '')} aria-invalid={Boolean(errors[key])}
                        aria-describedby={errors[key] || changed ? inputId : undefined} onChange={(e) => edit(row, key, e.target.value)} />}
                      {errors[key] ? <span id={inputId} className="mt-1 block text-red-200">{errors[key]}</span>
                        : changed ? <span id={inputId} className="mt-1 block text-amber-200">Recorded: {String(row[key] ?? '—')}</span>
                        : key.startsWith('innings') && <span className="mt-1 block text-white/55">.1 or .2 for outs (e.g. 4.2)</span>}
                    </label>;
                  })}
                </fieldset>
                {canEdit && drafts[id] && <div className="flex flex-wrap justify-end gap-2">
                  <button type="button" disabled={saving != null} className={button} onClick={() => discard(id)}>Reset line</button>
                  <button type="submit" disabled={!count || Object.keys(errors).length > 0 || saving != null}
                    className={`${button} bg-emerald-700 hover:bg-emerald-600`}>
                    {saving === id ? 'Saving…' : `Save line${count ? ` (${count})` : ''}`}
                  </button>
                </div>}
              </form>}
            </article>;
          })}
        </section>;
      })}
    </div>
  </div>;
}
