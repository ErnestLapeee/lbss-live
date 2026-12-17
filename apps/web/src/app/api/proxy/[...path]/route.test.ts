import { describe, expect, it, vi } from 'vitest';
import { gunzipSync } from 'node:zlib';
import { NextRequest } from 'next/server';
import { GET } from './route';
import { ApiError, apiFetch } from '@/lib/api';

function call(path: string[], encoding?: string) {
  const req = new NextRequest(`http://localhost/api/proxy/${path.join('/')}`, {
    headers: encoding ? { 'Accept-Encoding': encoding } : {},
  });
  return GET(req, { params: Promise.resolve({ path }) });
}

describe('API proxy', () => {
  it('keeps schedule transitions and private reads fresh across the proxy and server renderer', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([]));
    try {
      for (const [path, ttl] of [
        ['games?seasonId=3', 20], ['games?seasonId=3&fresh=1', 0],
        ['games?status=live', 0], ['games?status=warmup', 0], ['games?status=suspended', 0],
        ['games?status=final&status=live', 0], ['games/7/events', 0],
        ['stats/seasons', 120], ['players/abc', 60], ['teams', 120],
        ['standings/by-season/1', 60], ['articles/story', 0], ['unknown', 0],
      ] as const) {
        const req = new NextRequest('http://localhost/api/proxy/public/' + path);
        const parts = ['public', ...path.split('?')[0].split('/')];
        const res = await GET(req, { params: Promise.resolve({ path: parts }) });
        expect(res.headers.get('Cache-Control'), path).toContain(ttl ? 'max-age=' + ttl : 'no-store');
        await apiFetch('/api/public/' + path);
        for (const [, init] of fetchSpy.mock.calls.slice(-2)) {
          expect(init, path).toMatchObject(ttl ? { next: { revalidate: ttl } } : { cache: 'no-store' });
        }
      }
      await apiFetch('/api/admin/auth/me', { revalidate: 60 });
      expect(fetchSpy.mock.calls.at(-1)?.[1]).toMatchObject({ cache: 'no-store' });
    } finally { fetchSpy.mockRestore(); }
  });

  it('preserves numeric status for not-found pages even without a reason phrase', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 404 }));
    try {
      const error = await apiFetch('/api/public/games/17').catch(e => e);
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ status: 404 });
    } finally { fetchSpy.mockRestore(); }
  });

  it('passes play-log validators only for game events and handles an unchanged log without a body', async () => {
    const tag = 'W/"plays-' + 'A'.repeat(43) + '"';
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json([{ id: 1 }], { headers: { ETag: tag } }))
      .mockResolvedValueOnce(new Response(null, { status: 304, headers: { ETag: tag } }))
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json([]));
    const refresh = (path: string[], value: string) => GET(new NextRequest('http://localhost/api/proxy/' + path.join('/'), {
      headers: { 'If-None-Match': value, Cookie: 'private=never-forward', Authorization: 'private' },
    }), { params: Promise.resolve({ path }) });
    try {
      const events = ['public', 'games', '1', 'events'];
      const first = await call(events);
      expect(first.headers.get('etag')).toBe(tag);
      expect(await first.json()).toEqual([{ id: 1 }]);
      const same = await refresh(events, tag);
      expect(same.status).toBe(304);
      expect(same.headers.get('cache-control')).toBe('no-store');
      expect(same.headers.get('etag')).toBe(tag);
      expect(await same.text()).toBe('');
      expect(fetchSpy.mock.calls[1][1]?.headers).toEqual({ 'Content-Type': 'application/json', 'If-None-Match': tag });
      await refresh(['public', 'games', '1', 'lineups'], tag);
      await refresh(events, 'unrecognized');
      for (const [, init] of fetchSpy.mock.calls.slice(-2)) {
        expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
      }
    } finally { fetchSpy.mockRestore(); }
  });

  it('refuses anything outside /api/public without contacting the API', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    for (const path of [
      ['admin', 'users'],
      ['public', '..', 'admin', 'users'],
      ['..', 'admin'],
      ['public', 'a/b'],
    ]) {
      const res = await call(path);
      expect(res.status, path.join('/')).toBe(404);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('bounds response time, refuses redirects and never caches failed or invalid reads', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(new Response('<html>maintenance</html>'));
    try {
      for (const path of [['public', 'teams', '1', 'logo'], ['public', 'stats', 'overview']]) {
        const res = await call(path);
        expect(res.status).toBe(502);
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        const options = fetchSpy.mock.calls.at(-1)?.[1];
        expect(options?.redirect).toBe('error');
        expect(options?.signal).toBeInstanceOf(AbortSignal);
      }
    } finally { fetchSpy.mockRestore(); }
  });

  it('keeps individual game responses fresh and skips compression for small scorebug reads', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ status: 'live' }));
    try {
      const res = await call(['public', 'games', '1', 'situation'], 'gzip');
      expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({ cache: 'no-store' });
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      expect(res.headers.has('Content-Encoding')).toBe(false);
      expect(await res.json()).toEqual({ status: 'live' });
    } finally { fetchSpy.mockRestore(); }
  });

  it('compresses large bodies only when gzip is accepted and does not cache upstream errors', async () => {
    const payload = { data: 'a'.repeat(3000) };
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(payload))
      .mockResolvedValueOnce(Response.json(payload))
      .mockResolvedValueOnce(Response.json({ message: 'unavailable' }, { status: 503 }));
    try {
      const path = ['public', 'stats', 'overview'];
      const compressed = await call(path, 'br, gzip;q=1');
      expect(compressed.headers.get('Content-Encoding')).toBe('gzip');
      expect(JSON.parse(gunzipSync(Buffer.from(await compressed.arrayBuffer())).toString())).toEqual(payload);
      const refused = await call(path, 'gzip;q=0');
      expect(refused.headers.has('Content-Encoding')).toBe(false);
      expect(await refused.json()).toEqual(payload);
      const failed = await call(path);
      expect(failed.status).toBe(503);
      expect(failed.headers.get('Cache-Control')).toBe('no-store');
    } finally { fetchSpy.mockRestore(); }
  });
});
