import { describe, expect, it } from 'vitest';
import { advanceReplay, findReplayEvent, reconcileReplay, replayPosition } from './game-replay-clock';
import type { ReplayBeat, ReplayPlay, ReplaySituation } from './game-replay';

const situation: ReplaySituation = {
  homeScore: 0, awayScore: 0, inning: 1, half: 'top', outs: 0, balls: 0, strikes: 0,
  bases: { first: null, second: null, third: null },
};

function play(...events: number[]): ReplayPlay {
  return {
    id: `play-${events[0]}`, inning: 1, half: 'top', title: '', eventIds: events,
    beats: events.map((eventId): ReplayBeat => ({
      eventId, caption: '', motion: 0.6, duration: 1, ball: { type: 'hidden' },
      situation: { before: situation, after: situation },
      runners: [], basesBefore: { first: null, second: null, third: null },
      basesAfter: { first: null, second: null, third: null }, fielders: [], fielderMoves: [],
      batter: null, batterStays: false, throws: [], ballArrival: 1,
    })),
  };
}

describe('replay clock', () => {
  const plays = [play(11, 12), play(21), play(31)];

  it('resumes from a pause during the gap between plays', () => {
    const gap = advanceReplay(plays, replayPosition(0, 1), 1.2);
    expect(gap).toEqual({ index: 0, beat: 1, elapsed: 1.2, finished: false });
    expect(advanceReplay(plays, gap, 0)).toBe(gap);
    const resumed = advanceReplay(plays, gap, 0.3);
    expect(resumed).toMatchObject({ index: 1, beat: 0, finished: false });
    expect(resumed.elapsed).toBeCloseTo(0.08);
  });

  it('carries frame time through beat boundaries and finishes on the final state', () => {
    const next = advanceReplay(plays, replayPosition(), 1.2);
    expect(next).toMatchObject({ index: 0, beat: 1 });
    expect(next.elapsed).toBeCloseTo(0.2);
    const last = advanceReplay(plays, next, 10);
    expect(last).toEqual({ index: 2, beat: 0, elapsed: 1, finished: true });
    expect(advanceReplay(plays, last, 1)).toBe(last);
  });

  it('finds an exact pitch, not just its at-bat', () => {
    expect(findReplayEvent(plays, 12)).toEqual(replayPosition(0, 1));
    expect(findReplayEvent(plays, 99)).toBeNull();
  });

  it('keeps the active event when a live correction regroups earlier plays', () => {
    const refreshed = [play(12), play(21), play(31)];
    expect(reconcileReplay(plays, refreshed, replayPosition(0, 1))).toEqual(replayPosition());
    expect(reconcileReplay(plays, [play(11)], replayPosition(2))).toEqual(replayPosition());
  });

  it('does not drop time in a gap on feed refresh or remain finished when new plays arrive', () => {
    const gap = advanceReplay(plays, replayPosition(0, 1), 1.2);
    expect(reconcileReplay(plays, plays.map((entry) => ({ ...entry })), gap)).toEqual(gap);
    const end = advanceReplay(plays, replayPosition(2), 1.1);
    expect(reconcileReplay(plays, [...plays, play(41)], end)).toMatchObject({
      index: 2, beat: 0, elapsed: 1, finished: false,
    });
  });
});
