import { afterEach, expect, it, vi } from 'vitest';
import { POST } from './route';

afterEach(() => vi.restoreAllMocks());

it('forwards only a post view and returns its total without visitor data', async () => {
  const send = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ views: 33 }));
  const request = new Request('https://example.test/api/media-views/7', {
    method: 'POST',
    headers: { 'X-LBSS-View-Id': crypto.randomUUID(), Cookie: 'unrelated=1', Referer: 'https://example.test/media' },
  });
  const result = await POST(request, { params: Promise.resolve({ postId: '7' }) });
  expect(await result.json()).toEqual({ views: 33 });
  expect(result.headers.get('Cache-Control')).toBe('no-store');
  const [url, options] = send.mock.calls[0];
  expect(String(url)).toMatch(/\/api\/public\/articles\/7\/views$/);
  const headers = new Headers(options?.headers);
  expect(headers.has('Cookie')).toBe(false);
  expect(headers.has('Referer')).toBe(false);
  expect(headers.has('X-LBSS-Country')).toBe(false);
});
