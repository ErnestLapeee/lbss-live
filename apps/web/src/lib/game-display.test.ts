import { describe, expect, it } from 'vitest';
import { battingRows, gameDisplay, officialPitching } from './game-display';

describe('public game display', () => {
  const single = {
    inning: 1, half: 'top', eventType: 'single', eventDetail: null, runsScored: 0, outsRecorded: 0,
    runnerFirstId: 7, runnerSecondId: null, runnerThirdId: null,
  };
  it('keeps runners when a correction or a pitch follows a hit while disconnected', () => {
    const correction = { ...single, eventType: 'adjust_score', eventDetail: '{"awayDelta":2}', runnerFirstId: null };
    const plays = [single, correction, { ...correction, eventType: 'pitch', eventDetail: 'ball' }];
    expect(gameDisplay(plays)).toMatchObject({ awayLineScore: [2], bases: { first: 7 } });
    const sub = { ...correction, eventType: 'substitution', eventDetail: '{"kind":"player_change","outPlayerId":7,"inPlayerId":8}' };
    expect(gameDisplay([...plays, sub]).bases.first).toBe(8);
    expect(gameDisplay([...plays, { ...single, eventType: 'triple_play', outsRecorded: 3 }]).bases.first).toBeNull();
  });
  it('counts each returning player once without dropping the substitute', () => {
    const rows = battingRows([{ playerId: 2, hits: 1 }, { playerId: 3, hits: 0 }, { playerId: 2, hits: 1 }]);
    expect(rows.map(p => p.playerId)).toEqual([2, 3]);
    expect(rows.reduce((n, p) => n + p.hits, 0)).toBe(1);
  });
  it('honors official totals, including zero, and fills only absent values', () => {
    const live = { np: 1, balls: 0, strikes: 1 };
    const saved = { pitchesThrown: 12, balls: 12, strikes: 0 };
    expect(officialPitching(saved, live)).toEqual(saved);
    expect(officialPitching({ ...saved, pitchesThrown: 0 }, live).pitchesThrown).toBe(0);
    expect(officialPitching({ ...saved, pitchesThrown: null }, live).pitchesThrown).toBe(1);
  });
});
