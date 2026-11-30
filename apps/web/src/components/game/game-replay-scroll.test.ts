import { describe, expect, it } from 'vitest';
import { nextReplayScrollTop } from './game-replay-scroll';

describe('replay play-list scroll', () => {
  const list = { viewport: 320, maxScroll: 4800, padding: 8 };

  it('leaves the list alone when the current row is already visible', () => {
    expect(nextReplayScrollTop({
      ...list,
      scrollTop: 400,
      rowOffset: 40,
      rowHeight: 36,
    })).toBe(400);
  });

  it('moves only enough to reveal a row below the list, not to the bottom', () => {
    const next = nextReplayScrollTop({
      ...list,
      scrollTop: 400,
      rowOffset: 360,
      rowHeight: 36,
    });
    expect(next).toBeGreaterThan(400);
    expect(next).toBeLessThan(500);
    expect(next).toBeLessThan(list.maxScroll);
  });

  it('moves only enough to reveal a row above the list', () => {
    const next = nextReplayScrollTop({
      ...list,
      scrollTop: 800,
      rowOffset: -20,
      rowHeight: 36,
    });
    expect(next).toBeLessThan(800);
    expect(next).toBeGreaterThan(700);
  });

  it('keeps the top of a tall row in view instead of aligning its bottom', () => {
    const next = nextReplayScrollTop({
      ...list,
      scrollTop: 100,
      rowOffset: 40,
      rowHeight: 900,
    });
    expect(next).toBe(132);
    expect(next).toBeLessThan(list.maxScroll);
  });

  it('does not scroll when the list itself cannot scroll', () => {
    expect(nextReplayScrollTop({
      scrollTop: 0,
      viewport: 800,
      maxScroll: 0,
      rowOffset: 2000,
      rowHeight: 36,
    })).toBe(0);
  });
});
