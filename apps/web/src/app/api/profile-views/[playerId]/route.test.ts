import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

const requestId = '510353cc-ef4c-4253-86bc-c2a65f414182';
function visit(playerId: string, site = 'same-origin', id = requestId) {
  const request = new Request('https://example.test/api/profile-views/10', {
    method: 'POST',
    headers: { 'Sec-Fetch-Site': site, 'X-LBSS-View-Id': id, Cookie: 'unrelated=1' },
  });
  return POST(request, { params: Promise.resolve({ playerId }) });
}

describe('profile view endpoint', () => {
  afterEach(() => vi.restoreAllMocks());
  it('only accepts a valid player and same-origin action', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    expect((await visit('10', 'cross-site')).status).toBe(403);
    expect((await visit('10', 'same-origin', '')).status).toBe(400);
    for (const id of ['0', '1.5', '12/other', '2147483648']) {
      expect((await visit(id)).status).toBe(400);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it('sends only an anonymous, uncached event and returns the total', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ profileViews: 17 }));
    const response = await visit('10');
    expect(await response.json()).toEqual({ profileViews: 17 });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const [url, options] = fetchSpy.mock.calls[0];
    expect(String(url)).toMatch(/\/api\/public\/players\/10\/views$/);
    expect(options).toMatchObject({ method: 'POST', cache: 'no-store', redirect: 'error' });
    const headers = new Headers(options?.headers);
    expect(headers.get('X-LBSS-View-Id')).toBe(requestId);
    expect(headers.has('Cookie')).toBe(false);
  });
});
