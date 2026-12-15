import { describe, expect, it, vi } from 'vitest';
import { fetchStatsBundle } from './load-stats-page';
import { readStatRows } from './stats-response';

const empty = { batting: [], pitching: [], fielding: [], battingLeaders: {}, pitchingLeaders: {} };

describe('public stats', () => {
  it('handles outages or incomplete snapshots without five more requests or misleading empty totals', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ ...empty, pitching: null }))
      .mockResolvedValueOnce(Response.json({ ...empty, battingLeaders: null }))
      .mockResolvedValueOnce(Response.json({ ...empty, fielding: [null] }))
      .mockResolvedValueOnce(Response.json(empty));
    try {
      for (let i = 1; i <= 4; i++) {
        expect((await fetchStatsBundle(1, 2)).initialStatsError).toBe(true);
        expect(fetchSpy).toHaveBeenCalledTimes(i);
      }
      expect((await fetchStatsBundle(1, 2)).initialStatsError).toBe(false);
      expect(fetchSpy.mock.calls[0][0]).toContain('/overview?seasonId=1&leagueId=2');
      expect(fetchSpy.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    } finally { fetchSpy.mockRestore(); }
  });

  it('distinguishes empty filtered results from service failures', async () => {
    await expect(readStatRows(Response.json([]))).resolves.toEqual([]);
    await expect(readStatRows(Response.json([], { status: 503 }))).rejects.toThrow();
    await expect(readStatRows(Response.json({}))).rejects.toThrow();
  });
});
