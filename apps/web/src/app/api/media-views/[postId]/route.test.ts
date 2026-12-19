import { afterEach, expect, it, vi } from 'vitest';
import { POST } from './route';

afterEach(() => vi.restoreAllMocks());

it('does not count a post view while Media is hidden', async () => {
  const send = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ views: 33 }));
  const request = new Request('https://example.test/api/media-views/7', {
    method: 'POST',
    headers: { 'X-LBSS-View-Id': crypto.randomUUID(), Cookie: 'unrelated=1', Referer: 'https://example.test/media' },
  });
  const result = await POST(request, { params: Promise.resolve({ postId: '7' }) });
  expect(result.status).toBe(404);
  expect(await result.json()).toEqual({ message: 'Post not found.' });
  expect(result.headers.get('Cache-Control')).toBe('no-store');
  expect(send).not.toHaveBeenCalled();
});
