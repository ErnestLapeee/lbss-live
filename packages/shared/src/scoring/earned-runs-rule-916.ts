/**
 * Earned run allocation aligned with MLB Official Baseball Rules (Rule 9.16).
 *
 * Strategy:
 * 1. When `runnerScoredReasons` has one entry per run, trust a specific tag. The generic
 *    `on_play` tag is what the scorer saves when no reason was chosen, so a passed ball,
 *    error, or advance on error still makes that run unearned.
 * 2. Otherwise infer using errorsOnPlay and event type, and the inning-reconstruction
 *    cutoff: plays strictly after the point where the defense would have recorded three outs
 *    absent prolonging errors score no earned runs.
 *
 * This replaces simpler heuristics while staying compatible with existing event fields.
 */

import { isPlateAppearanceEvent } from '../constants/event-types.js';
import { remapBasesForSubstitutionDetail } from '../game-engine/remap-bases-for-substitution.js';

const ERROR_EVENT_TYPES = new Set(['error', 'sac_bunt_error', 'sac_fly_error']);

/** Per-run reasons that mark the run as unearned (scorer tags). */
const UNEARNED_REASONS = new Set([
  'passed_ball',
  'advance_on_error',
  'error',
  'defensive_indifference',
  'obstruction',
  'catcher_obstruction',
  'catcher_interference',
]);

const NON_PA_UNEARNED_WITHOUT_REASONS = new Set([
  'passed_ball',
  'advance_on_error',
  'defensive_indifference',
]);

/** Event types whose runs are unearned unless the scorer picked a more specific earned tag. */
const UNEARNED_EVENT_TYPES = new Set<string>([
  ...UNEARNED_REASONS,
  ...ERROR_EVENT_TYPES,
  ...NON_PA_UNEARNED_WITHOUT_REASONS,
]);

function isGenericRunReason(reason: string | null | undefined): boolean {
  const tag = (reason ?? '').trim();
  return tag === '' || tag === 'on_play';
}

/** A blank or "on the play" tag inherits the event. A chosen tag is kept. */
export function effectiveRunReason(reason: string | null | undefined, eventType: string): string {
  if (!isGenericRunReason(reason) && reason) return reason.trim();
  return UNEARNED_EVENT_TYPES.has(eventType) ? eventType : 'on_play';
}

export function defaultRunnerScoredReasons(eventType: string, count: number): string[] {
  return Array.from({ length: count }, () => effectiveRunReason('on_play', eventType));
}

function runIsUnearned(reason: string | null | undefined, eventType: string): boolean {
  return UNEARNED_REASONS.has(effectiveRunReason(reason, eventType)) || (
    isGenericRunReason(reason) && ERROR_EVENT_TYPES.has(eventType)
  );
}

export interface EventLike916 {
  eventNumber: number;
  inning: number;
  half: string;
  eventType: string;
  runsScored?: number | null;
  outsRecorded?: number | null;
  errorsOnPlay?: number | null;
  runnerScoredReasons?: string[] | null;
  batterId?: number | null;
  runnerFirstId?: number | null;
  runnerSecondId?: number | null;
  runnerThirdId?: number | null;
  runnersScored?: number[] | null;
  eventDetail?: string | null;
}

export interface EarnedRunAllocation {
  earned: number;
  /** One flag per run, aligned with `runnersScored` when that list names every run. */
  flags: boolean[];
}

function earnedRunsFromPlayFallback(
  runsScored: number,
  runnerScoredReasons: string[] | null | undefined,
  errorsOnPlay: number | null | undefined,
  ctx: { isPlateAppearance: boolean; eventType: string },
): number {
  if (runsScored <= 0) return 0;
  const reasons = runnerScoredReasons || [];
  if (reasons.length > 0) {
    let earned = 0;
    for (let i = 0; i < runsScored; i++) {
      if (!runIsUnearned(reasons[i], ctx.eventType)) earned++;
    }
    return earned;
  }

  if (!ctx.isPlateAppearance && NON_PA_UNEARNED_WITHOUT_REASONS.has(ctx.eventType)) return 0;

  const errs = errorsOnPlay ?? 0;
  return Math.max(0, runsScored - Math.min(runsScored, errs));
}

/**
 * First event number in this half-inning at which reconstructed outs reach 3
 * (pitch / substitution events skipped). Used for “would the inning have ended?”
 */
function thirdOutCutoffEventNumber(hi: EventLike916[]): number | null {
  let outsSim = 0;
  const sorted = [...hi].sort((a, b) => a.eventNumber - b.eventNumber);
  for (const e of sorted) {
    if (e.eventType === 'pitch' || e.eventType === 'substitution') continue;

    let delta = (e.outsRecorded ?? 0) + (e.errorsOnPlay ?? 0);
    if (ERROR_EVENT_TYPES.has(e.eventType) && (e.errorsOnPlay ?? 0) === 0 && (e.outsRecorded ?? 0) === 0) {
      delta += 1;
    }
    outsSim += delta;
    if (outsSim >= 3) return e.eventNumber;
  }
  return null;
}

function earnedRunsOneEvent(
  e: EventLike916,
  cutoff: number | null,
): number {
  const runs = e.runsScored ?? 0;
  if (runs <= 0) return 0;

  const reasons = e.runnerScoredReasons || [];
  const isPa = isPlateAppearanceEvent(e.eventType);

  // Fully tagged — highest precision
  if (reasons.length === runs) {
    let earned = 0;
    for (let i = 0; i < runs; i++) {
      if (!runIsUnearned(reasons[i], e.eventType)) earned++;
    }
    // After reconstruction third out, no runs can be earned (inning over without the mistake chain).
    if (cutoff != null && e.eventNumber > cutoff) return 0;
    return earned;
  }

  // Inning would already be over in clean reconstruction before this play’s runs
  if (cutoff != null && e.eventNumber > cutoff) return 0;

  // Batter reached only on error — runs scored on this PA are unearned unless fully tagged above
  if (ERROR_EVENT_TYPES.has(e.eventType)) {
    return 0;
  }

  return earnedRunsFromPlayFallback(runs, reasons, e.errorsOnPlay, {
    isPlateAppearance: isPa,
    eventType: e.eventType,
  });
}

function flagsFromCount(runs: number, earned: number): boolean[] {
  const flags = Array<boolean>(Math.max(0, runs)).fill(false);
  for (let i = 0; i < earned && i < flags.length; i++) flags[i] = true;
  return flags;
}

function scoredRunnerIds(e: EventLike916): number[] | null {
  const runs = e.runsScored ?? 0;
  if (runs <= 0) return null;
  if (!Array.isArray(e.runnersScored)) return null;
  const ids = e.runnersScored.map(Number).filter((id) => Number.isFinite(id) && id !== 0);
  return ids.length === runs ? ids : null;
}

function snapshotProvided(e: EventLike916): boolean {
  return e.runnerFirstId !== undefined || e.runnerSecondId !== undefined || e.runnerThirdId !== undefined;
}

/** A reached-on-error (or sac bunt error) with no out recorded should have been an out. */
function missedOuts(e: EventLike916): number {
  const outs = e.outsRecorded ?? 0;
  if (outs === 0 && (e.eventType === 'error' || e.eventType === 'sac_bunt_error')) return 1;
  return 0;
}

function reachedUnearnedOnPlay(e: EventLike916): boolean {
  return e.eventType === 'error'
    || e.eventType === 'sac_bunt_error'
    || e.eventType === 'catcher_interference'
    || e.eventType === 'catcher_obstruction';
}

function isWildPitchScore(e: EventLike916, index: number): boolean {
  const reason = e.runnerScoredReasons?.[index];
  if (reason === 'wild_pitch') return true;
  if (e.eventType === 'wild_pitch' || e.eventType === 'wild_pitch_third_strike') {
    return reason == null || isGenericRunReason(reason) || reason === 'on_play';
  }
  return false;
}

interface TrackedRunner {
  id: number;
  earned: boolean;
}

interface TrackedBases {
  first: TrackedRunner | null;
  second: TrackedRunner | null;
  third: TrackedRunner | null;
}

function emptyTracked(): TrackedBases {
  return { first: null, second: null, third: null };
}

function findTracked(bases: TrackedBases, id: number): TrackedRunner | null {
  return [bases.first, bases.second, bases.third].find((runner) => runner?.id === id) ?? null;
}

function freshRunner(e: EventLike916, id: number, inningOver: boolean): TrackedRunner {
  const batterReachedUnearned = id === e.batterId && reachedUnearnedOnPlay(e);
  return { id, earned: !inningOver && !batterReachedUnearned };
}

function adoptSnapshot(previous: TrackedBases, e: EventLike916, inningOver: boolean): TrackedBases {
  const place = (id: number | null | undefined): TrackedRunner | null => {
    if (id == null || id === 0) return null;
    const existing = findTracked(previous, id);
    if (existing) return { id: existing.id, earned: existing.earned };
    return freshRunner(e, id, inningOver);
  };
  return {
    first: place(e.runnerFirstId),
    second: place(e.runnerSecondId),
    third: place(e.runnerThirdId),
  };
}

function remapTracked(bases: TrackedBases, eventDetail: string | null | undefined): TrackedBases {
  const next = remapBasesForSubstitutionDetail(
    {
      first: bases.first?.id ?? null,
      second: bases.second?.id ?? null,
      third: bases.third?.id ?? null,
    },
    eventDetail,
  );
  const retarget = (runner: TrackedRunner | null, id: number | null): TrackedRunner | null => {
    if (id == null || runner == null) return null;
    return { id, earned: runner.earned };
  };
  return {
    first: retarget(bases.first, next.first),
    second: retarget(bases.second, next.second),
    third: retarget(bases.third, next.third),
  };
}

function markUnearned(bases: TrackedBases): void {
  if (bases.first) bases.first.earned = false;
  if (bases.second) bases.second.earned = false;
  if (bases.third) bases.third.earned = false;
}

function removeScored(bases: TrackedBases, ids: number[]): TrackedBases {
  const gone = new Set(ids);
  const keep = (runner: TrackedRunner | null) => (runner && gone.has(runner.id) ? null : runner);
  return { first: keep(bases.first), second: keep(bases.second), third: keep(bases.third) };
}

/**
 * Replay one half-inning. Errors that should have been outs count as outs. Passed balls
 * and catcher's interference do not put an earned runner on base. Wild pitches stay earned
 * for runners who reached cleanly, until the reconstructed third out.
 */
function reconstructHalf(hi: EventLike916[]): Map<number, boolean[]> {
  const out = new Map<number, boolean[]>();
  const sorted = [...hi].sort((a, b) => a.eventNumber - b.eventNumber);
  let bases = emptyTracked();
  let reconOuts = 0;

  for (const e of sorted) {
    if (e.eventType === 'substitution') {
      bases = remapTracked(bases, e.eventDetail);
      continue;
    }

    const inningOver = reconOuts >= 3;
    const scored = scoredRunnerIds(e);
    if (scored) {
      const flags = scored.map((id, index) => {
        const runner = findTracked(bases, id);
        const reachedUnearned = runner
          ? !runner.earned
          : id === e.batterId && !freshRunner(e, id, inningOver).earned;
        if (inningOver || reachedUnearned) return false;
        if (isWildPitchScore(e, index)) return true;
        return !runIsUnearned(e.runnerScoredReasons?.[index], e.eventType);
      });
      out.set(e.eventNumber, flags);
    }

    reconOuts += (e.outsRecorded ?? 0) + missedOuts(e);
    if (snapshotProvided(e)) bases = adoptSnapshot(bases, e, inningOver);
    else if (scored) bases = removeScored(bases, scored);
    if (reconOuts >= 3) markUnearned(bases);
  }

  return out;
}

function legacyEarnedByEvent(events: EventLike916[]): Map<number, number> {
  const result = new Map<number, number>();
  const byHalf = new Map<string, EventLike916[]>();
  for (const e of events) {
    const key = `${e.inning}:${e.half}`;
    const arr = byHalf.get(key);
    if (arr) arr.push(e);
    else byHalf.set(key, [e]);
  }
  for (const hi of byHalf.values()) {
    const cutoff = thirdOutCutoffEventNumber(hi);
    for (const e of hi) result.set(e.eventNumber, earnedRunsOneEvent(e, cutoff));
  }
  return result;
}

/**
 * Per-event earned-run flags. Plays that name the runners who scored use the
 * half-inning reconstruction. Plays that do not keep the tag-and-cutoff count.
 */
export function computeEarnedRunAllocations(events: EventLike916[]): Map<number, EarnedRunAllocation> {
  const list = [...events].sort((a, b) => a.eventNumber - b.eventNumber);
  const legacy = legacyEarnedByEvent(list);
  const byHalf = new Map<string, EventLike916[]>();
  for (const e of list) {
    const key = `${e.inning}:${e.half}`;
    const arr = byHalf.get(key);
    if (arr) arr.push(e);
    else byHalf.set(key, [e]);
  }
  const reconstructed = new Map<number, boolean[]>();
  for (const hi of byHalf.values()) {
    for (const [eventNumber, flags] of reconstructHalf(hi)) reconstructed.set(eventNumber, flags);
  }

  const result = new Map<number, EarnedRunAllocation>();
  for (const e of list) {
    const runs = Math.max(0, e.runsScored ?? 0);
    const replay = reconstructed.get(e.eventNumber);
    const flags = replay && replay.length === runs
      ? replay
      : flagsFromCount(runs, legacy.get(e.eventNumber) ?? 0);
    result.set(e.eventNumber, { earned: flags.filter(Boolean).length, flags });
  }
  for (const e of list) {
    if (!result.has(e.eventNumber)) result.set(e.eventNumber, { earned: 0, flags: [] });
  }
  return result;
}

/**
 * Map eventNumber → earned runs charged on that event (0 if none).
 * Pass **all** game events in any order; events without runsScored get 0.
 */
export function computeEarnedRunsByEventNumber(events: EventLike916[]): Map<number, number> {
  const allocations = computeEarnedRunAllocations(events);
  const result = new Map<number, number>();
  for (const [eventNumber, allocation] of allocations) result.set(eventNumber, allocation.earned);
  return result;
}
