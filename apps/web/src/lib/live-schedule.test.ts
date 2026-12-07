import { describe, expect, it } from 'vitest';
import { mergeLiveSchedule } from './live-schedule';

const row = (id: number, status: string, hour: number, score = 0) => ({
  id, status, scheduledAt: `2026-07-07T${String(hour).padStart(2, '0')}:00:00Z`, score,
});

describe('schedule live-only refresh', () => {
  it('updates current games, adds newly live games in order and leaves past/upcoming games alone', () => {
    const finished = row(1, 'final', 9);
    const upcoming = row(3, 'scheduled', 13);
    const anotherLive = row(4, 'live', 10);
    const liveUpdate = row(2, 'live', 11, 5);
    expect(mergeLiveSchedule([finished, row(2, 'live', 11), upcoming], [liveUpdate, anotherLive]))
      .toEqual([finished, anotherLive, liveUpdate, upcoming]);
    expect(mergeLiveSchedule([upcoming], [row(3, 'live', 13)]))
      .toEqual([row(3, 'live', 13)]);
  });

  it('requests a full refresh if a live game is missing, so its status and official stats are not guessed', () => {
    expect(mergeLiveSchedule([row(1, 'live', 9), row(2, 'live', 11)], [row(2, 'live', 11)])).toBeNull();
  });
});
