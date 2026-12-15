import { useEffect, useRef, useState } from 'react';
import { parseManualStatValue } from '@lbss/shared';
import { ApiError, apiGet, apiPost, apiPut } from '@/lib/api';

type Kind = 'batting' | 'pitching' | 'fielding';
type StatValue = number | string | boolean | null;
type StatRow = { playerId: number; teamId: number } & Record<string, StatValue>;
type Revision = {
  id: number; editorId: number; createdAt: string; reason: string | null;
  releasedAt: string | null; releasedBy: number | null;
  changes: { kind: Kind; playerId: number; field: string; before: StatValue; after: StatValue }[];
};
type GameStats = Record<Kind, StatRow[]> & { history?: Revision[] };
type Field = [key: string, label: string, short: string];
type Draft = Record<string, string>;

const categories: Record<Kind, { label: string; summary: string[]; fields: Field[] }> = {
  batting: {
    label: 'Batting', summary: ['atBats', 'runs', 'hits', 'rbi', 'walks', 'strikeouts'],
    fields: [
      ['plateAppearances', 'Plate appearances', 'PA'], ['atBats', 'At-bats', 'AB'],
      ['hits', 'Hits', 'H'], ['runs', 'Runs', 'R'], ['rbi', 'Runs batted in', 'RBI'],
      ['singles', 'Singles', '1B'], ['doubles', 'Doubles', '2B'], ['triples', 'Triples', '3B'],
      ['homeRuns', 'Home runs', 'HR'], ['totalBases', 'Total bases', 'TB'],
      ['walks', 'Walks', 'BB'], ['strikeouts', 'Strikeouts', 'SO'], ['hitByPitch', 'Hit by pitch', 'HBP'],
      ['sacrificeFlies', 'Sacrifice flies', 'SF'], ['sacrificeBunts', 'Sacrifice bunts', 'SH'],
      ['stolenBases', 'Stolen bases', 'SB'], ['caughtStealing', 'Caught stealing', 'CS'],
      ['strikeoutsLooking', 'Strikeouts looking', 'KL'], ['strikeoutsSwinging', 'Strikeouts swinging', 'KS'],
      ['intentionalWalks', 'Intentional walks', 'IBB'], ['buntSingles', 'Bunt singles', 'BU'],
      ['groundOuts', 'Ground outs', 'GO'], ['flyOuts', 'Fly outs', 'FO'],
      ['groundedIntoDoublePlays', 'Grounded into DP', 'GIDP'], ['groundedIntoTriplePlay', 'Grounded into TP', 'GITP'],
      ['reachedOnError', 'Reached on error', 'ROE'], ['fieldersChoice', 'Fielder’s choice', 'FC'],
      ['pickedOff', 'Picked off', 'PO'], ['catcherInterference', 'Catcher interference', 'CI'],
    ],
  },
  pitching: {
    label: 'Pitching', summary: ['inningsPitched', 'hitsAllowed', 'runsAllowed', 'earnedRuns', 'walksAllowed', 'strikeouts'],
    fields: [
      ['inningsPitched', 'Innings pitched', 'IP'], ['runsAllowed', 'Runs allowed', 'R'],
      ['earnedRuns', 'Earned runs', 'ER'], ['hitsAllowed', 'Hits allowed', 'H'],
      ['walksAllowed', 'Walks allowed', 'BB'], ['strikeouts', 'Strikeouts', 'SO'],
      ['wildPitches', 'Wild pitches', 'WP'], ['decision', 'Decision', 'Dec'],
      ['battersFaced', 'Batters faced', 'BF'], ['pitchesThrown', 'Pitches thrown', 'P'],
      ['homeRunsAllowed', 'Home runs allowed', 'HR'], ['hitBatters', 'Hit batters', 'HBP'], ['balks', 'Balks', 'BK'],
      ['strikeoutsLooking', 'Strikeouts looking', 'KL'], ['strikeoutsSwinging', 'Strikeouts swinging', 'KS'],
      ['intentionalWalks', 'Intentional walks', 'IBB'], ['groundOuts', 'Ground outs', 'GO'], ['flyOuts', 'Fly outs', 'FO'],
      ['inheritedRunners', 'Inherited runners', 'IR'], ['inheritedRunnersScored', 'Inherited scored', 'IRS'],
      ['isStarter', 'Role', 'Role'], ['holds', 'Holds', 'HLD'], ['saveOpportunities', 'Save chances', 'SVO'],
      ['blownSaves', 'Blown saves', 'BS'], ['completeGames', 'Complete games', 'CG'], ['gameScore', 'Game score', 'GSc'],
      ['qualityStarts', 'Quality starts', 'QS'], ['shutouts', 'Shutouts', 'SHO'],
    ],
  },
  fielding: {
    label: 'Fielding', summary: ['innings', 'putouts', 'assists', 'errors', 'doublePlays', 'passedBalls'],
    fields: [
      ['innings', 'Innings fielded', 'INN'], ['putouts', 'Putouts', 'PO'], ['assists', 'Assists', 'A'],
      ['errors', 'Errors', 'E'], ['passedBalls', 'Passed balls', 'PB'],
      ['doublePlays', 'Double plays', 'DP'], ['triplePlays', 'Triple plays', 'TP'],
      ['catcherStolenBases', 'Stolen bases allowed', 'SB'], ['catcherCaughtStealing', 'Caught stealing', 'CS'],
      ['pickoffs', 'Pickoffs', 'PK'], ['position', 'Position number', 'POS'],
    ],
  },
};
const kinds = Object.keys(categories) as Kind[];
const fallback: Draft = {};
const fieldGroups: Record<Kind, [number, string][]> = {
  batting: [[0, 'At the plate'], [5, 'Hits and bases'], [10, 'Plate discipline and running'], [17, 'Strikeout splits and other results']],
  pitching: [[0, 'Pitching line'], [8, 'Workload and outcomes'], [13, 'Splits and inherited runners'], [20, 'Decisions and milestones']],
  fielding: [[0, 'Defense'], [7, 'Running game and position']],
};
const display = (v: StatValue) => typeof v === 'boolean' ? (v ? 'Starter' : 'Reliever') : String(v ?? '—');
const normalize = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const choices: Record<string, [string, string][]> = {
  decision: [['', 'No decision'], ['W', 'Win'], ['L', 'Loss'], ['S', 'Save'], ['H', 'Hold']],
  isStarter: [['true', 'Starter'], ['false', 'Reliever']],
};

function rowKey(kind: Kind, id: number) {
  return `${kind}:${id}`;
}

function parseDraft(row: StatRow, draft: Draft) {
  const patch: Record<string, StatValue> = {};
  const errors: Record<string, string> = {};
  for (const [key, value] of Object.entries(draft)) {
    const candidate = key === 'isStarter' && value !== '' ? value === 'true' : key.startsWith('innings') ? value.replace(',', '.') : value;
    const parsed = parseManualStatValue(key, candidate);
    if (!parsed.ok) errors[key] = parsed.message;
    else if (parsed.value !== row[key]) patch[key] = parsed.value;
  }
  return { patch, errors };
}

// Flag related totals only when they were touched. Historical games can have
// incomplete detail, so the scorer decides whether to keep an override.
function reviewNotes(kind: Kind, row: StatRow, patch: Record<string, StatValue>) {
  const values = { ...row, ...patch };
  const notes: string[] = [];
  function check(total: string, parts: string[], label: string, exact = false) {
    const keys = [total, ...parts];
    if (!keys.some((key) => key in patch) || !keys.every((key) => typeof values[key] === 'number')) return;
    const sum = parts.reduce((n, key) => n + Number(values[key]), 0);
    if (exact ? sum !== values[total] : sum > Number(values[total])) notes.push(label);
  }
  if (kind === 'batting') {
    check('plateAppearances', ['atBats'], 'At-bats exceed plate appearances.');
    check('atBats', ['hits'], 'Hits exceed at-bats.');
    check('hits', ['singles', 'doubles', 'triples', 'homeRuns'], 'The hit types do not add up to hits.', true);
    check('walks', ['intentionalWalks'], 'Intentional walks exceed walks.');
  }
  if (kind === 'pitching') {
    check('runsAllowed', ['earnedRuns'], 'Earned runs exceed runs allowed.');
    check('hitsAllowed', ['homeRunsAllowed'], 'Home runs exceed hits allowed.');
    check('walksAllowed', ['intentionalWalks'], 'Intentional walks exceed walks allowed.');
    check('inheritedRunners', ['inheritedRunnersScored'], 'More inherited runners scored than were inherited.');
  }
  if (kind !== 'fielding') {
    check('strikeouts', ['strikeoutsLooking', 'strikeoutsSwinging'], 'Looking and swinging strikeouts exceed total strikeouts.');
  }
  return notes;
}

interface Props {
  gameId: number;
  teams: { id: number; name: string }[];
  playerName: (id: number) => string;
  canEdit: boolean;
  onStatus: (dirty: number, saving: boolean) => void;
  jersey: (id: number) => string;
}

export function ManualStatsPanel({ gameId, teams, playerName, canEdit, onStatus, jersey }: Props) {
  const [stats, setStats] = useState<GameStats | null>(null);
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [kind, setKind] = useState<Kind>('batting');
  const [side, setSide] = useState('all');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [review, setReview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const focusRow = useRef<string | null>(null);
  const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(null);
  const dirtyCount = Object.keys(drafts).length;

  useEffect(() => {
    if (conflict && !dirtyCount) { setConflict(false); setFeedback(null); }
  }, [conflict, dirtyCount]);
  useEffect(() => { onStatus(dirtyCount, saving); }, [onStatus, dirtyCount, saving]);
  useEffect(() => {
    if (!dirtyCount) return;
    const guard = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirtyCount]);
  useEffect(() => {
    const target = focusRow.current;
    if (target) {
      focusRow.current = null;
      document.getElementById('stat-' + target)?.scrollIntoView({ block: 'start' });
    } else panel.current?.scrollTo(0, 0);
  }, [review, kind, query, side]);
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
    if (!conflict) setFeedback(null);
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

  if (loadError) return <div className="space-y-3 p-4 text-white">
    <p role="alert">{loadError}</p>
    <button type="button" className="book-button" onClick={() => { setLoadError(''); setReload((n) => n + 1); }}>Retry loading stats</button>
  </div>;
  if (!stats) return <p role="status" className="p-4 text-sm text-white/70">Loading game stats…</p>;

  const category = categories[kind];
  const needle = normalize(query.trim());
  const visible = stats[kind].filter((row) =>
    (side === 'all' || row.teamId === Number(side)) &&
    (!needle || normalize(playerName(row.playerId)).includes(needle) || (/^#?\d+$/.test(needle) && jersey(row.playerId).replace(/^#/, '') === needle.replace(/^#/, ''))))
    .sort((a, b) => playerName(a.playerId).localeCompare(playerName(b.playerId)));
  const groups = [...teams, { id: 0, name: 'Other players' }];
  const edits = kinds.flatMap((section) => stats[section].flatMap((row) => {
    const id = rowKey(section, row.playerId);
    if (!drafts[id]) return [];
    const parsed = parseDraft(row, drafts[id]);
    if (!Object.keys(parsed.patch).length && !Object.keys(parsed.errors).length) return [];
    return [{ id, kind: section, row, ...parsed }];
  }));
  const invalid = edits.some(({ errors }) => Object.keys(errors).length > 0);
  const patches = edits.filter(({ patch }) => Object.keys(patch).length > 0);

  async function reloadTotals() {
    setSaving(true);
    try {
      const current = await apiGet<GameStats>(`/admin/games/${gameId}/stats`);
      const next = { ...drafts };
      for (const edit of edits) {
        const row = current[edit.kind].find((item) => item.playerId === edit.row.playerId);
        if (!row || row.teamId !== edit.row.teamId) {
          setFeedback({ error: true, message: playerName(edit.row.playerId) + ' no longer has this stat line. Reset that line before reloading.' });
          return;
        }
        const { patch, errors } = parseDraft(row, drafts[edit.id]);
        const remaining = Object.entries(drafts[edit.id]).filter(([key]) => key in patch || key in errors);
        if (remaining.length) next[edit.id] = Object.fromEntries(remaining);
        else delete next[edit.id];
      }
      setDrafts(next);
      setStats(current);
      setConflict(false);
      setReview(Boolean(Object.keys(next).length));
      setFeedback({ error: false, message: Object.keys(next).length ? 'Latest totals loaded. Check each change before saving.' : 'The recorded totals already match your edits.' });
    } catch { setFeedback({ error: true, message: 'Could not reload totals. Your edits are still here.' }); }
    finally { setSaving(false); }
  }

  const history = stats.history ?? [];
  const active = history.filter(edit => !edit.releasedAt);
  async function releaseEdits() {
    if (!active.length || saving || !canEdit || dirtyCount) return;
    if (!window.confirm('Release protection on all manual edits for this game? Totals stay as they are until the next play correction. The edit history will remain available.')) return;
    setSaving(true);
    try {
      await apiPost(`/admin/games/${gameId}/stats/release`, { revision: active[0].id });
      setFeedback({ error: false, message: 'Protection released. The next play correction can replace these totals.' });
      setReload(value => value + 1);
    } catch (failure) {
      setFeedback({ error: true, message: failure instanceof Error ? failure.message : 'Release could not be confirmed.' });
      setReload(value => value + 1);
    } finally { setSaving(false); }
  }

  async function save() {
    if (!review || !canEdit || conflict || saving || invalid || !patches.length) return;
    setSaving(true);
    setFeedback(null);
    try {
      const lines = patches.map(({ kind, row, patch }) => ({ kind, playerId: row.playerId, original: row, patch }));
      const { rows, edit } = await apiPut<{ rows: { kind: Kind; row: StatRow }[]; edit?: Revision }>(
        `/admin/games/${gameId}/stats`, { lines, reason: reason.trim() });
      setStats((prev) => {
        if (!prev) return prev;
        const next = { ...prev };
        if (edit) next.history = [edit, ...(prev.history ?? [])];
        for (const { kind, row } of rows) {
          next[kind] = next[kind].map((current) => current.playerId === row.playerId ? row : current);
        }
        return next;
      });
      setDrafts({});
      setReason('');
      setReview(false);
      setFeedback({ error: false, message: `Saved ${rows.length} stat ${rows.length === 1 ? 'line' : 'lines'}. Season totals updated.` });
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409) setConflict(true);
      setFeedback({ error: true, message: failure instanceof Error ? failure.message : 'Save could not be confirmed. Your edits are still here.' });
    } finally { setSaving(false); }
  }

  function goToLine(section: Kind, id: string) {
    focusRow.current = id;
    setOpen(id);
    setQuery('');
    setSide('all');
    setKind(section);
    setReview(false);
  }

  return <div className="flex h-full flex-col text-white">
    {review ? <h3 className="book-heading">Review official totals</h3> : <>
      <nav aria-label="Stat categories" className="book-tabs book-subtabs">
        {kinds.map((key) => <button key={key} type="button" aria-pressed={kind === key}
          onClick={() => setKind(key)}>
          {categories[key].label}
          {edits.some((edit) => edit.kind === key) && <span className="ml-1 text-amber-300" aria-label="Unsaved edits">•</span>}
        </button>)}
      </nav>
      <div className="book-search">
        <input type="search" aria-label="Find a player" placeholder="Player or jersey number" value={query} onChange={(e) => setQuery(e.target.value)} />
        <select aria-label="Filter stats by team" value={side} onChange={(e) => setSide(e.target.value)}>
          <option value="all">Both teams</option>
          {teams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}
        </select>
      </div>
    </>}
    {feedback && <div role={feedback.error ? 'alert' : 'status'} className={'book-notice ' + (feedback.error ? 'text-red-200' : 'text-emerald-200')}>
      {feedback.message}
      {!conflict && <button type="button" aria-label="Dismiss message" className="ml-2 px-2" onClick={() => setFeedback(null)}>×</button>}
    </div>}
    <div ref={panel} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      {review ? <>
        <p className="book-note">Play corrections cannot replace these edits until you release them.</p>
        <label className="book-search">
          <input type="text" aria-label="Reason for edit" placeholder="Reason for edit (optional)" maxLength={240}
            value={reason} disabled={saving} onChange={event => setReason(event.target.value)} />
        </label>
        {edits.map(({ kind: section, id, row, patch, errors }) =>
          <section key={id} className="border-b border-white/15">
            <div className="book-band">
              <div><h4>{playerName(row.playerId)}</h4><span className="book-muted">{teams.find((team) => team.id === row.teamId)?.name} · {categories[section].label}</span></div>
              <button type="button" disabled={saving} className="book-link" onClick={() => goToLine(section, id)}>Edit</button>
            </div>
            {reviewNotes(section, row, patch).map((note) =>
              <p key={note} className="book-notice text-amber-200">Check totals · {note}</p>)}
            {categories[section].fields.filter(([key]) => key in patch || key in errors).map(([key, label]) =>
              <div key={key} className="book-diff">
                <span>{label}</span>
                <span className="book-muted">{display(row[key])}</span>
                <span aria-hidden="true">→</span>
                <strong className={errors[key] ? 'text-red-200' : 'text-amber-200'}>{errors[key] || display(patch[key])}</strong>
              </div>)}
          </section>)}
      </> : <>
        <p className="book-note">{canEdit ? 'Select a player to edit official totals. Use Plays to correct the game log.' : 'Official game totals · Read only'}</p>
        {canEdit && history.length > 0 && <details className="border-b border-white/15 px-4 py-2 text-sm">
          <summary className="cursor-pointer py-1 font-semibold">
            Edit history · {active.length ? active.length + ' protected' : 'Released'}
          </summary>
          {active.length > 0 && <div className="py-2">
            <p className="mb-2 text-white/75">A play correction that would change protected values will stop before saving.</p>
            <button type="button" className="book-button" disabled={saving || Boolean(dirtyCount)} onClick={() => void releaseEdits()}>
              Release protection for this game
            </button>
          </div>}
          {history.map(item => <section key={item.id} className="border-t border-white/10 py-2">
            <div className="book-muted">{new Date(item.createdAt).toLocaleString()} · User #{item.editorId}
              {item.releasedAt && ' · Released by #' + item.releasedBy}</div>
            {item.reason && <p className="break-words">{item.reason}</p>}
            {item.changes.map((change, index) => <div key={index} className="py-1">
              {playerName(change.playerId)} · {categories[change.kind].label} · {categories[change.kind].fields.find(([k]) => k === change.field)?.[1] ?? change.field}
              {' '}{display(change.before)} → {display(change.after)}
            </div>)}
          </section>)}
        </details>}
        {!visible.length && <div className="p-5 text-center text-sm text-white/75">
          {stats[kind].length ? 'No players match these filters.' : `No official ${category.label.toLowerCase()} lines yet.`}
          {stats[kind].length > 0 && <button className="book-link ml-2" type="button" onClick={() => { setQuery(''); setSide('all'); }}>Clear filters</button>}
        </div>}
        {groups.map((team) => {
          const rows = visible.filter((row) => team.id ? row.teamId === team.id : !teams.some(({ id }) => id === row.teamId));
          if (!rows.length) return null;
          return <section key={team.id} aria-label={team.name + ' ' + category.label.toLowerCase()}>
            <div className="book-line book-columns">
              <h3>{team.name}</h3>
              {category.summary.map((key) => {
                const field = category.fields.find(([name]) => name === key)!;
                return <abbr title={field[1]} key={key}>{field[2]}</abbr>;
              })}
              <span />
            </div>
            {rows.map((row) => {
              const id = rowKey(kind, row.playerId);
              const expanded = open === id;
              const draft = drafts[id] ?? fallback;
              const { patch, errors } = parseDraft(row, draft);
              return <article key={id} className="book-player" id={'stat-' + id}>
                <button type="button" aria-expanded={expanded} className="book-line"
                  onClick={() => {
                    setOpen(expanded ? null : id);
                    if (!expanded) requestAnimationFrame(() => document.getElementById('stat-' + id)?.scrollIntoView({ block: 'start' }));
                  }}>
                  <span>{jersey(row.playerId) && <span className="book-number">{jersey(row.playerId)} </span>}
                    {playerName(row.playerId)}
                    {drafts[id] && <span className="block text-xs text-amber-200">{Object.keys(errors).length ? 'Check values' : 'Unsaved'}</span>}
                  </span>
                  {category.summary.map((key) =>
                    <span key={key} className={key in draft ? 'text-amber-200' : ''}>
                      {errors[key] ? '!' : display(key in patch ? patch[key] : row[key])}
                    </span>)}
                  <span className="book-muted" aria-hidden="true">{expanded ? '−' : '+'}</span>
                </button>
                {expanded && <fieldset className="book-fields" disabled={!canEdit || saving}>
                  <legend className="sr-only">{playerName(row.playerId)} {category.label}</legend>
                  {fieldGroups[kind].map(([start, title], index) => <div key={title}>
                    <h4>{title}</h4>
                    <div className="book-field-grid">
                      {category.fields.slice(start, fieldGroups[kind][index + 1]?.[0]).map(([key, label]) => {
                        const inputId = id + '-' + key;
                        const changed = Object.hasOwn(draft, key);
                        const common = {
                          'aria-label': label,
                          'aria-describedby': changed || key.startsWith('innings') ? inputId : undefined,
                          'aria-invalid': Boolean(errors[key]),
                          value: draft[key] ?? String(row[key] ?? ''),
                        };
                        return <label key={key} data-changed={changed}>
                          <span>{label}</span>
                          {choices[key] ? <select {...common} onChange={(e) => edit(row, key, e.target.value)}>
                            {key === 'isStarter' && row[key] == null && <option value="">Unrecorded</option>}
                            {choices[key].map(([value, name]) => <option key={value} value={value}>{name}</option>)}
                          </select> : <input {...common} inputMode={key.startsWith('innings') ? 'decimal' : key === 'gameScore' ? 'text' : 'numeric'}
                            onChange={(e) => edit(row, key, e.target.value)}
                            onBlur={() => {
                              if (changed && !(key in patch) && !(key in errors)) edit(row, key, String(row[key] ?? ''));
                            }} />}
                          {errors[key] ? <small id={inputId} className="text-red-200">{errors[key]}</small> :
                            changed ? <small id={inputId} className="text-amber-200">Was {display(row[key])}</small> :
                            key.startsWith('innings') && <small id={inputId} className="book-muted">.1 or .2 for outs</small>}
                        </label>;
                      })}
                    </div>
                  </div>)}
                  {canEdit && drafts[id] && <button type="button" className="book-button" onClick={() => discard(id)}>Reset this line</button>}
                </fieldset>}
              </article>;
            })}
          </section>;
        })}
      </>}
    </div>
    {dirtyCount > 0 && <div className="book-actions">
      {review ? <button className="book-button" type="button" disabled={saving} onClick={() => setReview(false)}>Back</button>
        : <span className="text-sm">{dirtyCount} unsaved {dirtyCount === 1 ? 'line' : 'lines'}</span>}
      {conflict ? <button className="book-primary" type="button" disabled={!canEdit || saving} onClick={() => void reloadTotals()}>Reload totals</button>
        : review ? <button className="book-primary" type="button" disabled={!canEdit || saving || invalid || !patches.length} onClick={() => void save()}>
          {saving ? 'Saving…' : invalid ? 'Fix marked fields' : `Save ${patches.length} ${patches.length === 1 ? 'line' : 'lines'}`}
        </button> : <button className="book-primary" type="button" disabled={saving || !canEdit || !edits.length} onClick={() => { setFeedback(null); setReview(true); }}>Review changes</button>}
    </div>}
  </div>;
}
