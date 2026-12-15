import { describe, expect, it, vi } from 'vitest';
import { gunzipSync } from 'node:zlib';
import { NextRequest } from 'next/server';
import { GET } from './route';

function call(path: string[], encoding?: string) {
  const req = new NextRequest(`http://localhost/api/proxy/${path.join('/')}`, {
    headers: encoding ? { 'Accept-Encoding': encoding } : {},
  });
  return GET(req, { params: Promise.resolve({ path }) });
}

describe('API proxy', () => {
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
