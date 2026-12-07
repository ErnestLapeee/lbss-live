import { useEffect, useRef, useState, type ReactNode } from 'react';
import { applyEvent, isPlateAppearanceEvent, PLATE_APPEARANCE_EVENTS, RUNNER_ONLY_EVENTS, type GameEvent, type GameState } from '@lbss/shared';
import { apiGet, apiPut } from '@/lib/api';
import {
  baseFields, creditFields, changePlayOutcome, changedPlayFields, displayEventType, makePlayDraft,
  readScoreAdjustment, setPlayScorers, setScorerReason, summarizePlayChanges, validatePlayDraft, type EditablePlay, type EditSection, type PlayDraft,
} from '@/lib/scoring-play-edit';
import { pitchLabel } from '@/lib/scoring-log';

type Player = { id: number; name: string };
export type PlayContext = { before: GameState; state: GameState };
type Tab = EditSection | 'Review';

const fieldClass = 'mt-1 min-h-10 w-full rounded-lg border border-white/15 bg-scoring-input px-3 py-2 text-sm text-white focus:border-sky-400 focus:outline-none';
const buttonClass = 'min-h-10 rounded-lg bg-white/10 px-3 py-2 text-sm font-semibold text-white hover:bg-white/20 disabled:opacity-40';
const SCORE_REASONS = [
  ['on_play', 'On play'], ['wild_pitch', 'Wild pitch'], ['passed_ball', 'Passed ball'],
  ['error', 'Error'], ['advance_on_error', 'Advance on error'], ['obstruction', 'Obstruction'],
  ['defensive_indifference', 'Defensive indifference'], ['stolen_base', 'Stolen base'],
  ['on_throw', 'On throw'], ['held', 'Held up'], ['other', 'Other'],
] as const;
const PITCH_RESULTS = ['ball', 'called_strike', 'swinging_strike', 'strike', 'foul'];
const SYSTEM_PLAYS = new Set(['pitch', 'end_half_inning', 'adjust_score', 'place_runner_second']);

export function usePlayContext(gameId: number, eventNumber: number) {
  const [context, setContext] = useState<PlayContext | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    apiGet<PlayContext>(`/admin/scoring/${gameId}/state-at/${eventNumber}`)
      .then((result) => {
        if (!active) return;
        if (result.before && result.state) setContext(result);
        else setError(true);
      })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [gameId, eventNumber]);
  return { context, error };
}

export function PlayStateCards({ context, after, playerName }: {
  context: PlayContext;
  after?: GameState;
  playerName: (id: number) => string;
}) {
  const states: [string, GameState][] = [
    ['Before play', context.before],
    [after ? 'Recorded after' : 'After play', context.state],
  ];
  if (after) states.push(['Corrected after', after]);
  return (
    <div className={`grid gap-2 ${after ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`} aria-label="Game state around the play">
      {states.map(([label, state]) => (
        <div key={label} className="rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2">
          <div className="flex flex-wrap items-baseline justify-between gap-x-2">
            <span className="text-xs font-bold uppercase tracking-wide text-sky-200">{label}</span>
            <span className="text-sm font-bold tabular-nums text-white">{state.awayScore}–{state.homeScore}</span>
          </div>
          <div className="mt-1 text-xs text-white/75">
            {state.half === 'top' ? 'Top' : 'Bottom'} {state.inning} · {state.outs} {state.outs === 1 ? 'out' : 'outs'} · Count {state.balls}–{state.strikes}
          </div>
          <div className="mt-1 break-words text-xs text-white/60">
            {([['1B', state.bases.first], ['2B', state.bases.second], ['3B', state.bases.third]] as const)
              .flatMap(([base, id]) => id == null ? [] : [`${base}: ${playerName(id)}`]).join(' · ') || 'Bases empty'}
          </div>
        </div>
      ))}
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block min-w-0 text-xs font-semibold text-white/75">{label}{children}</label>;
}

function PlayerSelect({ value, options, onChange, empty = 'None' }: {
  value: number | null;
  options: Player[];
  onChange: (id: number | null) => void;
  empty?: string;
}) {
  return (
    <select value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)} className={fieldClass}>
      <option value="">{empty}</option>
      {value != null && !options.some((p) => p.id === value) && <option value={value}>#{value} (recorded player)</option>}
      {options.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
  );
}

function Credits({ label, values, options, playerName, onChange }: {
  label: string;
  values: number[];
  options: Player[];
  playerName: (id: number) => string;
  onChange: (ids: number[]) => void;
}) {
  return (
    <div className="min-w-0">
      <Field label={label}>
        <PlayerSelect value={null} options={options.filter((p) => !values.includes(p.id))} empty="Add player…" onChange={(id) => {
          if (id != null) onChange([...values, id]);
        }} />
      </Field>
      {values.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {values.map((id, i) => (
            <li key={`${id}:${i}`}>
              <button type="button" className="min-h-8 rounded-full bg-white/10 px-3 text-xs text-white hover:bg-red-500/20"
                aria-label={`Remove ${playerName(id)} from ${label.toLowerCase()}`}
                onClick={() => onChange(values.filter((_, index) => index !== i))}>
                {playerName(id)} <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface Props {
  gameId: number;
  event: EditablePlay;
  finalized: boolean;
  blocked: boolean;
  laterEvents: number;
  away: Player[];
  home: Player[];
  playerName: (id: number) => string;
  onBack: () => void;
  onSaved: () => void;
}

export function PlayEditor({ gameId, event, finalized, blocked, laterEvents, away, home, playerName, onBack, onSaved }: Props) {
  const [original] = useState(() => makePlayDraft(event));
  const [draft, setDraft] = useState(original);
  const [tab, setTab] = useState<Tab>('Play');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [discard, setDiscard] = useState(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const reviewHeadingRef = useRef<HTMLHeadingElement>(null);
  const { context, error: stateError } = usePlayContext(gameId, event.eventNumber);
  const patch = changedPlayFields(original, draft);
  const dirty = Object.keys(patch).length > 0;
  const invalid = validatePlayDraft(draft, patch);
  const isPitch = original.eventType === 'pitch';
  const isAdjustment = original.eventType === 'adjust_score';
  const isPlacedRunner = original.eventType === 'place_runner_second';
  const isSystem = SYSTEM_PLAYS.has(original.eventType);
  const tabs: Tab[] = isPlacedRunner ? ['Play', 'Runners', 'Details', 'Review']
    : isSystem ? ['Play', 'Details', 'Review'] : ['Play', 'Runners', 'Fielding', 'Details', 'Review'];
  const offence = draft.half === 'top' ? away : home;
  const defence = draft.half === 'top' ? home : away;
  const candidates = context && !isPlacedRunner && context.before.half === draft.half && context.before.inning === draft.inning
    ? [...new Set([...Object.values(context.before.bases), isPlateAppearanceEvent(draft.eventType) ? draft.batterId : null,
        ...baseFields.map(([key]) => original[key]), ...original.runnersScored])]
        .flatMap((id) => id == null ? [] : [offence.find((player) => player.id === id) ?? { id, name: playerName(id) }])
    : offence;
  const currentTitle = isPitch ? pitchLabel(original.eventDetail) : displayEventType(original.eventType);
  const recordedChange = Object.keys(changedPlayFields(original, makePlayDraft(event))).length > 0;
  const changes = summarizePlayChanges(original, draft, playerName);
  const showImpact = dirty && !invalid && [
    'inning', 'half', 'eventType', 'eventDetail', 'outsRecorded', 'runsScored',
    'runnerFirstId', 'runnerSecondId', 'runnerThirdId',
  ].some((key) => key in patch);
  const after = tab === 'Review' && context && showImpact && draft.inning <= Math.max(context.before.inning + 1, original.inning) ? applyEvent(context.before, {
    ...draft, id: event.id, gameId, eventNumber: event.eventNumber, eventType: draft.eventType as GameEvent['eventType'],
    isDeleted: false, createdAt: '', createdBy: null,
  }) : undefined;

  useEffect(() => { titleRef.current?.focus(); }, []);
  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    if (tab === 'Review') reviewHeadingRef.current?.focus({ preventScroll: true });
  }, [tab]);

  function update<K extends keyof PlayDraft>(key: K, value: PlayDraft[K]) {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setError('');
  }

  function cancel() {
    if (busy) return;
    if (dirty) setDiscard(true);
    else onBack();
  }

  async function save() {
    if (!dirty || busy || invalid || blocked || recordedChange) return;
    setBusy(true);
    setError('');
    try {
      await apiPut(`/admin/scoring/${gameId}/event/${event.id}`, patch);
      onSaved();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save this play.');
    } finally {
      setBusy(false);
    }
  }

  function numberField<K extends 'inning' | 'outsRecorded' | 'rbi' | 'balls' | 'strikes' | 'errorsOnPlay' | 'pitchCount'>(
    key: K, label: string, min = 0, max?: number,
  ) {
    return (
      <Field label={label}>
        <input type="number" step={1} min={min} max={max} inputMode="numeric" className={fieldClass} value={draft[key] ?? ''}
          onChange={(e) => update(key, key === 'pitchCount' && e.target.value === '' ? null as PlayDraft[K] : Number(e.target.value) as PlayDraft[K])} />
      </Field>
    );
  }

  return (
    <form noValidate onSubmit={(e) => {
      e.preventDefault();
      if (tab === 'Review') void save();
      else if (dirty) setTab('Review');
    }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') { e.stopPropagation(); if (discard) setDiscard(false); else cancel(); }
      }}
      className="flex min-h-0 flex-1 flex-col text-white">
      <header className="shrink-0 border-b border-white/10 bg-sky-500/[0.05] px-4 py-3">
        <button type="button" onClick={cancel} disabled={busy} className="mb-1 min-h-9 text-sm font-semibold text-sky-200 hover:text-white">← Game log</button>
        <p className="text-xs font-semibold text-white/60">Play #{event.eventNumber} · {original.half === 'top' ? 'Top' : 'Bottom'} {original.inning}</p>
        <h3 ref={titleRef} tabIndex={-1} className="text-xl font-bold outline-none">Edit {currentTitle}{original.batterId != null ? ` · ${playerName(original.batterId)}` : ''}</h3>
        <nav aria-label="Play edit sections" className="mt-3 flex gap-1 overflow-x-auto rounded-lg bg-black/15 p-1">
          {tabs.map((name) => (
            <button type="button" key={name} aria-pressed={tab === name} onClick={() => setTab(name)}
              className={`min-h-10 flex-1 whitespace-nowrap rounded-md px-2 text-sm font-semibold ${tab === name ? 'bg-sky-500/20 text-sky-100' : 'text-white/65 hover:bg-white/10'}`}>
              {name}{name !== 'Review' && changes.some((change) => change.section === name) && <span aria-label="Edited" className="ml-1 text-amber-300">•</span>}
            </button>
          ))}
        </nav>
      </header>

      <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto">
      <fieldset disabled={busy || blocked || recordedChange || discard} className="min-w-0 space-y-4 p-4">
        {tab === 'Play' && (
          <>
            {context ? <PlayStateCards context={context} playerName={playerName} /> :
              <p className="text-xs text-white/55">{stateError ? 'Game state preview unavailable.' : 'Loading game state…'}</p>}
            {isAdjustment ? (
              <div className="grid grid-cols-2 gap-3">
                {(['awayDelta', 'homeDelta'] as const).map((field) => (
                  <Field key={field} label={field === 'awayDelta' ? 'Away runs to add / remove' : 'Home runs to add / remove'}>
                    <input type="number" step={1} className={fieldClass} value={readScoreAdjustment(draft.eventDetail)[field]}
                      onChange={(e) => update('eventDetail', JSON.stringify({ ...readScoreAdjustment(draft.eventDetail), [field]: Number(e.target.value) }))} />
                  </Field>
                ))}
              </div>
            ) : isPitch ? (
              <Field label="Pitch result">
                <select className={fieldClass} value={draft.eventDetail ?? ''} onChange={(e) => update('eventDetail', e.target.value || null)}>
                  {!PITCH_RESULTS.includes(original.eventDetail ?? '') && <option value={original.eventDetail ?? ''}>{pitchLabel(original.eventDetail)} (recorded)</option>}
                  {PITCH_RESULTS.map((type) => <option key={type} value={type}>{pitchLabel(type)}</option>)}
                </select>
              </Field>
            ) : !isSystem ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Play result">
                  <select className={fieldClass} value={draft.eventType} onChange={(e) => {
                    const value = e.target.value;
                    setDraft((prev) => changePlayOutcome(prev, value, prev.batterId == null ? '' : playerName(prev.batterId)));
                    setError('');
                  }}>
                    <optgroup label="Plate appearance">{PLATE_APPEARANCE_EVENTS.map((type) => <option key={type} value={type}>{displayEventType(type)}</option>)}</optgroup>
                    <optgroup label="Runner play">{RUNNER_ONLY_EVENTS.map((type) => <option key={type} value={type}>{displayEventType(type)}</option>)}</optgroup>
                    <optgroup label="Other"><option value="interference">Interference</option><option value="other">Other</option>
                      {![...PLATE_APPEARANCE_EVENTS, ...RUNNER_ONLY_EVENTS, 'interference', 'other'].some((type) => type === original.eventType) &&
                        <option value={original.eventType}>{currentTitle} (recorded)</option>}
                    </optgroup>
                  </select>
                </Field>
                {numberField('outsRecorded', 'Outs on play', 0, 3)}
              </div>
            ) : isPlacedRunner ? (
              <p className="rounded-lg bg-white/[0.04] p-3 text-sm text-white/75">Choose the placed runner on the Runners tab.</p>
            ) : numberField('outsRecorded', 'Outs charged to end the half', 0, 3)}
            {(!isSystem || isPitch) && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Batter"><PlayerSelect value={draft.batterId} options={offence} onChange={(id) => {
                  setDraft((prev) => {
                    const prefix = prev.batterId == null ? '' : `${playerName(prev.batterId)}: `;
                    const detail = prefix && prev.eventDetail?.startsWith(prefix)
                      ? `${id == null ? '' : `${playerName(id)}: `}${prev.eventDetail.slice(prefix.length)}`
                      : prev.eventDetail;
                    return { ...prev, batterId: id, eventDetail: detail };
                  });
                  setError('');
                }} /></Field>
                <Field label="Pitcher"><PlayerSelect value={draft.pitcherId} options={defence} onChange={(id) => update('pitcherId', id)} /></Field>
              </div>
            )}
            {!isSystem && patch.eventType && (
              <p className="rounded-lg bg-sky-500/10 p-3 text-sm text-sky-100">Check the outs, runners and fielding credits for the new result. They don’t change automatically.</p>
            )}
          </>
        )}

        {tab === 'Runners' && (
          <>
            <section aria-label="Runners after the play" className="space-y-2">
              <h4 className="font-bold">Bases after this play</h4>
              {context && <p className="text-sm text-white/65">Before the play: {([
                ['1B', context.before.bases.first], ['2B', context.before.bases.second], ['3B', context.before.bases.third],
              ] as const).flatMap(([base, id]) => id == null ? [] : [`${base} ${playerName(id)}`]).join(' · ') || 'Bases empty'}.</p>}
              <div className="grid gap-3 sm:grid-cols-3">
                {baseFields.map(([key, label]) => (
                  <Field key={key} label={label}><PlayerSelect value={draft[key]} options={candidates} empty="Empty" onChange={(id) => update(key, id)} /></Field>
                ))}
              </div>
            </section>
            {!isPlacedRunner && (
              <section aria-label="Runs and RBI" className="space-y-3 rounded-xl border border-white/10 p-3">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="font-bold">Scoring</h4>
                  <span className="rounded-md bg-emerald-500/15 px-2 py-1 text-sm font-bold text-emerald-200">{draft.runsScored} {draft.runsScored === 1 ? 'run' : 'runs'}</span>
                </div>
                <p className="text-xs text-white/65">Adding or removing a scorer updates the run total. Set the RBI separately.</p>
                {draft.runsScored !== draft.runnersScored.length && <p className="text-xs text-amber-200">This play has runs without player credits. Add every runner who scored to correct the attribution.</p>}
                <Credits label="Runners who scored" values={draft.runnersScored} options={candidates} playerName={playerName}
                  onChange={(ids) => { setDraft((prev) => setPlayScorers(prev, ids)); setError(''); }} />
                {draft.runnersScored.map((id, i) => {
                  const reason = draft.runnerScoredReasons[i] || 'on_play';
                  return (
                    <Field key={`${id}:${i}`} label={`How ${playerName(id)} scored`}>
                      <select value={reason} className={fieldClass} onChange={(e) => {
                        const value = e.target.value;
                        setDraft((prev) => setScorerReason(prev, i, value));
                        setError('');
                      }}>
                        {!SCORE_REASONS.some(([key]) => key === reason) && <option value={reason}>{reason.replace(/_/g, ' ')}</option>}
                        {SCORE_REASONS.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
                      </select>
                    </Field>
                  );
                })}
                <div className="max-w-36">{numberField('rbi', 'Runs batted in', 0, draft.runsScored)}</div>
              </section>
            )}
          </>
        )}

        {tab === 'Fielding' && (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Fielding sequence"><input className={fieldClass} value={draft.fieldingSequence ?? ''} maxLength={30} placeholder="e.g. 6-4-3"
                onChange={(e) => update('fieldingSequence', e.target.value || null)} /></Field>
              {numberField('errorsOnPlay', 'Errors on play')}
            </div>
            {creditFields.map(([key, label]) => (
              <Credits key={key} label={label} values={draft[key]} options={defence} playerName={playerName} onChange={(ids) => {
                if (key === 'errorFielderIds') setDraft((prev) => ({ ...prev, errorFielderIds: ids, errorsOnPlay: ids.length }));
                else update(key, ids);
                setError('');
              }} />
            ))}
          </>
        )}

        {tab === 'Details' && (
          <>
            <div className="grid grid-cols-2 gap-3">
              {numberField('inning', 'Inning', 1)}
              <Field label="Half"><select className={fieldClass} value={draft.half} onChange={(e) => update('half', e.target.value === 'bot' ? 'bot' : 'top')}>
                <option value="top">Top</option><option value="bot">Bottom</option>
              </select></Field>
            </div>
            {!isPitch && !isAdjustment && (
              <Field label="Play-by-play description">
                <textarea className={fieldClass} rows={3} value={draft.eventDetail ?? ''} onChange={(e) => update('eventDetail', e.target.value || null)} />
              </Field>
            )}
            {(!isSystem || isPitch) && (
              <>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {numberField('balls', 'Recorded balls', 0, 3)}
                  {numberField('strikes', 'Recorded strikes', 0, 2)}
                  <Field label="Batting side"><select className={fieldClass} value={draft.batterSide ?? ''} onChange={(e) => update('batterSide', e.target.value || null)}>
                    <option value="">Not recorded</option><option value="L">Left</option><option value="R">Right</option>
                  </select></Field>
                  {numberField('pitchCount', 'Recorded pitch total')}
                  <Field label="Pitch sequence"><input className={fieldClass} value={draft.pitchSequence ?? ''} maxLength={50} onChange={(e) => update('pitchSequence', e.target.value || null)} /></Field>
                </div>
                {!isPitch && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Contact type"><select className={fieldClass} value={draft.hitType ?? ''} onChange={(e) => update('hitType', e.target.value || null)}>
                      <option value="">Not recorded</option>
                      {Array.from(new Set(['grounder', 'line_drive', 'fly_ball', 'pop_up', 'bunt', ...(original.hitType ? [original.hitType] : [])]))
                        .map((type) => <option key={type} value={type}>{type.replace(/_/g, ' ')}</option>)}
                    </select></Field>
                    <Field label="Contact strength"><select className={fieldClass} value={draft.hitHardness ?? ''} onChange={(e) => update('hitHardness', e.target.value || null)}>
                      <option value="">Not recorded</option><option value="soft">Soft</option><option value="medium">Medium</option><option value="hard">Hard</option>
                    </select></Field>
                    {(draft.hitLocationX != null || draft.hitLocationY != null) && (
                      <button type="button" className={buttonClass} onClick={() => {
                        setDraft((prev) => ({ ...prev, hitLocationX: null, hitLocationY: null }));
                        setError('');
                      }}>Remove hit location</button>
                    )}
                  </div>
                )}
              </>
            )}
          </>
        )}
        {tab === 'Review' && (
          <>
            <section aria-label="Correction preview" className="space-y-2">
              <h4 ref={reviewHeadingRef} tabIndex={-1} className="font-bold outline-none">Game state</h4>
              {context ? <PlayStateCards context={context} after={after} playerName={playerName} /> :
                <p className="text-sm text-white/65">{stateError ? 'Game state preview unavailable.' : 'Loading game state…'}</p>}
              <p className="text-xs text-white/65">{showImpact && context && !after
                ? 'A preview is unavailable for this inning change. The correction will still be checked when you save.'
                : `This preview stops at play #${event.eventNumber}. Later plays are checked when you save.`}</p>
            </section>
            <section aria-label="Changed play fields" className="space-y-2">
              <h4 className="font-bold">Changes to this play</h4>
              {changes.length ? <ul className="divide-y divide-white/10 overflow-hidden rounded-xl border border-white/10 bg-white/[0.03]">
                {changes.map(({ key, section, label, before, after: value }) => <li key={key} className="space-y-2 px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold">{label}</span>
                    <button type="button" className="min-h-8 rounded px-2 text-xs font-semibold text-sky-200 hover:bg-white/10"
                      onClick={() => setTab(section)} aria-label={`Edit ${label.toLowerCase()}`}>{section} ↗</button>
                  </div>
                  <div className="grid grid-cols-2 gap-3 break-words text-sm">
                    <div className="min-w-0 text-white/65"><span className="block text-xs">Recorded</span>{before}</div>
                    <div className="min-w-0 text-emerald-100"><span className="block text-xs">Correction</span>{value}</div>
                  </div>
                </li>)}
              </ul> : <p className="rounded-lg border border-dashed border-white/15 p-3 text-sm text-white/65">No changes yet.</p>}
            </section>
          </>
        )}
      </fieldset>
      </div>

      <footer className="shrink-0 space-y-2 border-t border-white/10 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {(error || invalid || blocked || recordedChange) && (
          <p role="alert" className="rounded-lg bg-red-500/15 px-3 py-2 text-sm text-red-100">
            {error || invalid || (blocked ? 'Upload pending plays before making corrections.' : 'Another update changed this play. Reopen it to get the latest version.')}
          </p>
        )}
        {discard ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="mr-auto text-sm text-white/80">Discard unsaved changes?</span>
            <button type="button" className={buttonClass} onClick={() => setDiscard(false)}>Keep editing</button>
            <button type="button" className={buttonClass} onClick={onBack}>Discard</button>
          </div>
        ) : (
          <>
            <p className="text-xs text-white/65">
              {finalized ? 'Saving recalculates official game stats.' : 'Saving recalculates game state.'}
              {laterEvents > 0 && ` ${laterEvents} later ${laterEvents === 1 ? 'record is' : 'records are'} checked before saving.`}
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" className={buttonClass} disabled={busy} onClick={cancel}>Cancel</button>
              {tab === 'Review' ? <button key="save" type="submit" className="min-h-11 rounded-lg bg-emerald-600 px-4 text-sm font-bold text-white hover:bg-emerald-500 disabled:opacity-40"
                disabled={!dirty || Boolean(invalid) || busy || blocked || recordedChange}>{busy ? 'Saving…' : 'Save correction'}</button>
                : <button key="review" type="button" className="min-h-11 rounded-lg bg-sky-700 px-4 text-sm font-bold text-white hover:bg-sky-600 disabled:opacity-40"
                  disabled={!dirty || busy} onClick={(e) => { e.preventDefault(); setTab('Review'); }}>Review changes ({changes.length})</button>}
            </div>
          </>
        )}
      </footer>
    </form>
  );
}
