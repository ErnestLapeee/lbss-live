import { afterEach, describe, expect, it, vi } from 'vitest';
import { forwardView } from './forward-view';
import { allowAction } from './action-rate-limit';

const id = 'a4e37b63-329f-4398-8fee-bb36abfcddeb';
function request(address: string, operation = id, site = 'same-origin') {
  return new Request('https://web.test/api/profile-views/7', {
    method: 'POST', headers: {
      'X-Real-IP': address, 'Sec-Fetch-Site': site, 'X-LBSS-View-Id': operation,
      Cookie: 'private=never-forward', Authorization: 'private',
    },
  });
}

describe('anonymous view proxy', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('checks origin, ID and UUID before contacting the upstream', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({}));
    expect((await forwardView(request('192.0.2.1', id, 'cross-site'), 'players', '7')).status).toBe(403);
    expect((await forwardView(request('192.0.2.1', 'a'.repeat(36)), 'players', '7')).status).toBe(400);
    expect((await forwardView(request('192.0.2.1'), 'players', '2147483648')).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('isolates addresses and actions, resets the minute window, and forwards only the operation ID', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-01T10:00:00Z'));
    const req = request('192.0.2.8');
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ profileViews: 19 }));
    for (let i = 0; i < 120; i++) expect(allowAction(req, 'players')).toBe(true);
    const limited = await forwardView(req, 'players', '7');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBe('60');
    expect(fetcher).not.toHaveBeenCalled();
    expect(allowAction(request('192.0.2.9'), 'players')).toBe(true);
    expect(allowAction(req, 'articles')).toBe(true);
    expect(allowAction(req, 'comment')).toBe(true);
    vi.advanceTimersByTime(60_000);
    const ok = await forwardView(req, 'players', '7');
    expect(await ok.json()).toEqual({ profileViews: 19 });
    expect(fetcher.mock.calls[0][1]?.headers).toEqual({ 'Content-Type': 'application/json', 'X-LBSS-View-Id': id });
    expect(fetcher.mock.calls[0][1]?.body).toBe('{}');
  });

  it('preserves rate limits and hidden posts without exposing upstream details', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch');
    for (const [status, code] of [[429, 429], [404, 404], [500, 503]]) {
      fetcher.mockResolvedValueOnce(new Response('internal', { status }));
      const response = await forwardView(request('192.0.2.3'), 'articles', '7');
      expect(response.status).toBe(code);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.text()).toBe('');
    }
  });
});
