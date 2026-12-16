/**
 * Earned run allocation aligned with MLB Official Baseball Rules (Rule 9.16).
 *
 * Strategy:
 * 1. When `runnerScoredReasons` has one entry per run, trust a specific tag. The generic
 *    `on_play` tag is what the scorer saves when no reason was chosen, so a passed ball,
 *    error, or advance on error still makes that run unearned.
 * 2. Count runs already credited on a clean third-out play. A missed out on
 *    that play or an inning already over in the reconstruction cuts them off.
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

/** Estimate runs for older plays that don't identify everyone who scored. */
function earnedRunsOneEvent(e: EventLike916): number {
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
    return earned;
  }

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

/** A real out and a missed chance can belong to different runners.
 * A fielding error count alone doesn't say how many outs were missed.
 */
function missedOuts(e: EventLike916): number {
  const hasOut = (e.outsRecorded ?? 0) > 0;
  if (e.eventType === 'dropped_third_strike') {
    // Older books also used this code for a catcher-to-first putout.
    if (!hasOut || !snapshotProvided(e)) return 1;
    const batterSafe = e.batterId != null && (
      [e.runnerFirstId, e.runnerSecondId, e.runnerThirdId].includes(e.batterId)
      || e.runnersScored?.includes(e.batterId)
    );
    return batterSafe ? 1 : 0;
  }
  if (e.eventType === 'error' || e.eventType === 'sac_bunt_error') return 1;
  if (!hasOut || !(e.errorsOnPlay && e.errorsOnPlay > 0)) return 0;
  // A mixed play can also be logged under the out (e.g. a fielder's choice).
  // Avoid inventing an additional out when nobody reached or scored.
  return !snapshotProvided(e) || e.runnerFirstId || e.runnerSecondId || e.runnerThirdId || e.runsScored ? 1 : 0;
}

function reachedUnearnedOnPlay(e: EventLike916): boolean {
  return e.eventType === 'error'
    || e.eventType === 'sac_bunt_error'
    || e.eventType === 'dropped_third_strike'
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

    if (e.eventType === 'pitch') continue;
    // The book decides whether a run scored before a real third out. Here we
    // decide only whether that recorded run would survive the reconstruction.
    const missed = missedOuts(e);
    const outsAfter = reconOuts + (e.outsRecorded ?? 0) + missed;
    const cutoff = reconOuts >= 3 || (missed > 0 && outsAfter >= 3);
    const scored = scoredRunnerIds(e);
    if (scored) {
      const flags = scored.map((id, index) => {
        const runner = findTracked(bases, id);
        const reachedUnearned = runner
          ? !runner.earned
          : id === e.batterId && !freshRunner(e, id, cutoff).earned;
        if (cutoff || reachedUnearned) return false;
        if (isWildPitchScore(e, index)) return true;
        return !runIsUnearned(e.runnerScoredReasons?.[index], e.eventType);
      });
      out.set(e.eventNumber, flags);
    } else if (e.runsScored) {
      out.set(e.eventNumber, flagsFromCount(e.runsScored, cutoff ? 0 : earnedRunsOneEvent(e)));
    }

    reconOuts = outsAfter;
    if (snapshotProvided(e)) bases = adoptSnapshot(bases, e, reconOuts >= 3);
    else if (scored) bases = removeScored(bases, scored);
  }

  return out;
}

/**
 * Per-event earned-run flags. Plays that name the runners who scored use the
 * half-inning reconstruction. Plays that do not keep the tag-and-cutoff count.
 */
export function computeEarnedRunAllocations(events: EventLike916[]): Map<number, EarnedRunAllocation> {
  const list = [...events].sort((a, b) => a.eventNumber - b.eventNumber);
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
    const flags = reconstructed.get(e.eventNumber) ?? [];
    result.set(e.eventNumber, { earned: flags.filter(Boolean).length, flags });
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
