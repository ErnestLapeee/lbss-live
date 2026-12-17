import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchPlayerProfile } from './player-profile';

const player = { firstName: 'Test', lastName: 'Batter', id: 8, profileViews: 23 };
const profile = { seasons: [{ id: 7 }], batting: [{ hits: 9 }], positions: [{ position: 5, games: 4 }] };

describe('server-rendered player profiles', () => {
  afterEach(() => vi.restoreAllMocks());

  it('loads all initial sections in a single request and keeps unavailable panels distinct from empty ones', async () => {
    const data = { ...player, profile: { ...profile, positions: null } };
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(data));
    expect(await fetchPlayerProfile('one name')).toEqual(data);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0][0])).toMatch(/\/players\/one%20name\?include=profile$/);
  });

  it('supports an older API during a rolling release', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(player))
      .mockResolvedValueOnce(Response.json(profile.seasons))
      .mockResolvedValueOnce(Response.json(profile.batting))
      .mockResolvedValueOnce(Response.json(profile.positions));
    expect(await fetchPlayerProfile('old')).toEqual({ ...player, profile });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('does not request additional data for an inactive player', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(fetchPlayerProfile('hidden')).rejects.toMatchObject({ status: 404 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
