/**
 * One stat engine for a finalized game: play log in, batter and pitcher rows out.
 * Finalization and the admin recompute both call this. It does not write to the database.
 */

import {
  computePlayerGameBattingLinesFromEvents,
  type PlayerGameBattingCounts,
} from './batting-from-events.js';
import {
  aggregatePitchingStatsByPitcher,
  inningsFromOuts,
  type PitchingAggregate,
} from './pitching-from-events.js';

export interface GameStatEvent {
  id?: number | null;
  eventNumber: number;
  eventType: string;
  inning: number;
  half: string;
  isDeleted?: boolean | null;
  pitcherId?: number | null;
  batterId?: number | null;
  runsScored?: number | null;
  rbi?: number | null;
  outsRecorded?: number | null;
  errorsOnPlay?: number | null;
  eventDetail?: string | null;
  hitType?: string | null;
  runnerFirstId?: number | null;
  runnerSecondId?: number | null;
  runnerThirdId?: number | null;
  runnersScored?: unknown;
  runnerScoredReasons?: unknown;
}

export interface GameStatBuild {
  batting: Map<number, PlayerGameBattingCounts>;
  pitching: Map<number, PitchingAggregate>;
  playScore: { home: number; away: number };
  storedScore: { home: number; away: number } | null;
  manualAdjustment: boolean;
  /** Stored final score is not the sum of the play log. The score itself is left unchanged. */
  scoreMismatch: boolean;
}

function asNumberList(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const ids: number[] = [];
  for (const item of value) {
    const id = Number(item);
    if (Number.isFinite(id)) ids.push(id);
  }
  return ids;
}

function asStringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.map((item) => String(item));
}

/** Outs implied by a baseball innings figure (5.0 → 15, 5.1 → 16, 2.0 → 6). */
export function outsFromInnings(inningsPitched: number): number {
  if (!Number.isFinite(inningsPitched) || inningsPitched <= 0) return 0;
  const whole = Math.trunc(inningsPitched);
  const tenths = Math.round((inningsPitched - whole) * 10);
  return whole * 3 + tenths;
}

export function eraFromEarnedRuns(earnedRuns: number, outs: number): number | null {
  if (outs <= 0) return earnedRuns === 0 ? 0 : null;
  return Math.round((earnedRuns * 27 / outs) * 100) / 100;
}

export function pitchingInnings(line: Pick<PitchingAggregate, 'outsRecorded'>): number {
  return inningsFromOuts(line.outsRecorded);
}

/**
 * Build the batter and pitcher lines a finalization would store.
 * Calling it twice on the same play log returns the same rows.
 */
export function buildGameStatRows(input: {
  events: readonly GameStatEvent[];
  homeTeamId: number;
  awayTeamId: number;
  playerTeamMap: Map<number, number>;
  storedScore?: { home: number; away: number } | null;
}): GameStatBuild {
  const events = input.events
    .filter((event) => !event.isDeleted)
    .map((event) => ({
      ...event,
      id: event.id ?? null,
      runnersScored: asNumberList(event.runnersScored),
      runnerScoredReasons: asStringList(event.runnerScoredReasons),
    }));

  const batting = computePlayerGameBattingLinesFromEvents({
    events,
    homeTeamId: input.homeTeamId,
    awayTeamId: input.awayTeamId,
    playerTeamMap: input.playerTeamMap,
  });
  const pitching = aggregatePitchingStatsByPitcher(events);

  let home = 0;
  let away = 0;
  let manualAdjustment = false;
  for (const event of events) {
    if (event.eventType === 'adjust_score') {
      manualAdjustment = true;
      continue;
    }
    const runs = event.runsScored ?? 0;
    if (runs <= 0) continue;
    if (event.half === 'top') away += runs;
    else home += runs;
  }

  const stored = input.storedScore ?? null;
  const scoreMismatch = stored != null && (stored.home !== home || stored.away !== away);
  return {
    batting,
    pitching,
    playScore: { home, away },
    storedScore: stored,
    manualAdjustment,
    scoreMismatch,
  };
}
