import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('anonymous view counters', () => {
  const send = vi.fn();
  const store = new Map<string, string>();
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    store.clear();
    send.mockReset().mockImplementation(async () => Response.json({ profileViews: 1492 }));
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('fetch', send);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('keeps post counts separate from profiles and sends no credentials or referrer', async () => {
    const { recordMediaView, recordProfileView } = await import('./view-counts');
    send.mockResolvedValueOnce(Response.json({ views: 12 }));
    expect(await Promise.all([recordMediaView(7), recordMediaView(7)])).toEqual([12, 12]);
    expect(await recordProfileView(7)).toBe(1492);
    vi.resetModules();
    expect(await (await import('./view-counts')).recordMediaView(7)).toBe(12);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0]).toBe('/api/media-views/7');
    expect(send.mock.calls[0][1]).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
    expect(send.mock.calls[0][1].headers['X-LBSS-View-Id']).not.toBe(send.mock.calls[1][1].headers['X-LBSS-View-Id']);
  });

  it('coalesces mounts, survives reload and counts the next visit after 30 minutes', async () => {
    const { recordProfileView } = await import('./view-counts');
    expect(await Promise.all([recordProfileView(7), recordProfileView(7)])).toEqual([1492, 1492]);
    vi.resetModules();
    const reloaded = await import('./view-counts');
    vi.advanceTimersByTime(30 * 60_000 - 1);
    expect(await reloaded.recordProfileView(7)).toBe(1492);
    expect(send).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    await reloaded.recordProfileView(7);
    expect(send).toHaveBeenCalledTimes(2);
    const first = send.mock.calls[0][1].headers['X-LBSS-View-Id'];
    expect(send.mock.calls[1][1].headers['X-LBSS-View-Id']).not.toBe(first);
    expect([...store.values()].join('')).not.toContain(first);
  });

  it('retries an unconfirmed visit with the original ID, unique to this player', async () => {
    const { recordProfileView } = await import('./view-counts');
    send.mockRejectedValueOnce(new Error('Offline'));
    await expect(recordProfileView(8)).rejects.toThrow('Offline');
    await recordProfileView(8);
    await recordProfileView(9);
    const ids = send.mock.calls.map(([, options]) => options.headers['X-LBSS-View-Id']);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[1]).not.toBe(ids[2]);
    expect(send.mock.calls[2][0]).toBe('/api/profile-views/9');
    expect(send.mock.calls[2][1].credentials).toBe('omit');
  });

  it('retains the in-memory count when storage is disabled and rejects invalid totals', async () => {
    vi.stubGlobal('localStorage', undefined);
    const { recordProfileView } = await import('./view-counts');
    send.mockResolvedValueOnce(Response.json({ profileViews: -1 }));
    expect(await recordProfileView(1)).toBeUndefined();
    expect(await recordProfileView(1)).toBe(1492);
    expect(await recordProfileView(1)).toBe(1492);
    expect(send).toHaveBeenCalledTimes(2);
  });
});
