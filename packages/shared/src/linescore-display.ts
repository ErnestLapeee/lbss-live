/**
 * Legacy numeric marker in homeLineScore when the home team does not bat the bottom
 * of an inning (e.g. visitor wins in top of 9). Render as "X" in the UI.
 */
export const LINE_SCORE_X_MARKER = -1;

export type HalfInningBounds = { maxTop: number; maxBot: number };

/** Derive completed half-innings from official `end_half_inning` markers. */
export function boundsFromEvents(
  evts: ReadonlyArray<{ inning: number | null; half: string | null; eventType: string }>,
): HalfInningBounds {
  let maxTop = 0;
  let maxBot = 0;
  for (const e of evts) {
    if (e.eventType !== 'end_half_inning' || e.inning == null || !e.half) continue;
    if (e.half === 'top') maxTop = Math.max(maxTop, e.inning);
    else maxBot = Math.max(maxBot, e.inning);
  }
  return { maxTop, maxBot };
}

/** Last inning (1-based) with a non-zero total. Trailing zeros are padding, not extra innings. */
function lastScoringInning(scores: readonly number[]): number {
  let last = 0;
  for (let i = 0; i < scores.length; i++) {
    if (Number(scores[i]) !== 0) last = i + 1;
  }
  return last;
}

/**
 * Public line-score columns.
 *
 * A cell is 0 when that half has started and produced no runs: every completed
 * half, and the half the team is batting now. A half that has not been reached
 * is omitted (formatLineScoreCell renders that as blank). Completed 0-run
 * innings stay 0 — they are not trimmed just because both teams were scoreless.
 */
export function buildPublicLineScores(input: {
  awayScoring: number[];
  homeScoring: number[];
  bounds: HalfInningBounds;
  gameStatus: string;
  isFinalized: boolean;
  awayRuns: number;
  homeRuns: number;
  currentInning: number | null;
  currentHalf: string | null;
}): { awayLineScore: number[]; homeLineScore: number[]; homeSkippedLast: boolean } {
  const isFinal = input.gameStatus === 'final' || input.isFinalized;
  const inProgress = !isFinal && (input.gameStatus === 'live' || input.gameStatus === 'suspended');

  let maxTop = input.bounds.maxTop;
  let maxBot = input.bounds.maxBot;
  const inning = input.currentInning;
  const half = input.currentHalf;

  if (inProgress && inning != null && inning >= 1) {
    maxTop = Math.max(maxTop, inning);
    const botThrough = half === 'bot' ? inning : inning - 1;
    maxBot = Math.max(maxBot, botThrough);
  }

  if (maxTop === 0 && maxBot === 0) {
    const scoringLen = Math.max(input.awayScoring.length, input.homeScoring.length, isFinal ? 1 : 0);
    if (scoringLen > 0) {
      maxTop = scoringLen;
      maxBot = scoringLen;
    }
  }

  if (
    isFinal &&
    maxTop === maxBot &&
    input.awayRuns > input.homeRuns &&
    half === 'top' &&
    inning != null &&
    inning >= 1
  ) {
    maxTop = Math.max(maxTop, inning);
    maxBot = Math.max(0, inning - 1);
  }

  maxTop = Math.max(maxTop, lastScoringInning(input.awayScoring));
  maxBot = Math.max(maxBot, lastScoringInning(input.homeScoring));

  const away = Array.from({ length: Math.max(0, maxTop) }, (_, i) => Number(input.awayScoring[i] ?? 0));

  const homeSkippedLast =
    isFinal && maxTop > maxBot && maxTop >= 1 && input.awayRuns > input.homeRuns;
  const homeLen = homeSkippedLast ? maxTop : Math.max(0, maxBot);
  const home = Array.from({ length: homeLen }, (_, i) => Number(input.homeScoring[i] ?? 0));
  if (homeSkippedLast) home[maxTop - 1] = LINE_SCORE_X_MARKER;

  return { awayLineScore: away, homeLineScore: home, homeSkippedLast };
}

/**
 * "0" is a half that has started, including the one at bat, with no runs.
 * Null or undefined is a half that has not been reached.
 * A team-only correction can also produce -1. Only a skipped bottom should
 * display X. Support old responses that only provided the numeric marker.
 */
export function formatLineScoreCell(value: number | null | undefined, allowSkipMarker = true): string {
  if (value == null) return '';
  if (allowSkipMarker && value === LINE_SCORE_X_MARKER) return 'X';
  return String(value);
}

type RunEvent = {
  eventType: string;
  half: string;
  eventDetail: string | null;
  runsScored: number | null;
};

/** A team-only correction can affect either side, regardless of who bats. */
export function scoreDeltasFromEvent(e: RunEvent) {
  if (e.eventType === 'adjust_score') {
    try {
      const detail = JSON.parse(e.eventDetail ?? '{}');
      const home = Number(detail?.homeDelta);
      const away = Number(detail?.awayDelta);
      return { home: Number.isSafeInteger(home) ? home : 0, away: Number.isSafeInteger(away) ? away : 0 };
    } catch {
      return { home: 0, away: 0 };
    }
  }
  if (['pitch', 'substitution', 'end_half_inning'].includes(e.eventType)) return { home: 0, away: 0 };
  const runs = e.runsScored ?? 0;
  return e.half === 'top' ? { home: 0, away: runs } : { home: runs, away: 0 };
}

/** Mutates the two arrays owned by this projection, leaving padding for display. */
export function addLineScoreEvent(
  score: { homeLineScore: number[]; awayLineScore: number[] },
  event: RunEvent & { inning: number },
) {
  const { home, away } = scoreDeltasFromEvent(event);
  const add = (line: number[], delta: number) => {
    if (!delta || !Number.isSafeInteger(event.inning) || event.inning < 1) return;
    while (line.length < event.inning) line.push(0);
    line[event.inning - 1] += delta;
  };
  add(score.homeLineScore, home);
  add(score.awayLineScore, away);
}
