import { isViewId } from '@lbss/shared';
import { ApiError, apiFetch } from '@/lib/api';
import { allowAction } from './action-rate-limit';

// Only forward an anonymous operation ID to a fixed public counter endpoint.
export async function forwardView(request: Request, kind: 'players' | 'articles', id: string) {
  const visit = request.headers.get('x-lbss-view-id');
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') return new Response(null, { status: 403 });
  if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647 ||
      !isViewId(visit)) {
    return new Response(null, { status: 400 });
  }
  const limited = () => new Response(null, {
    status: 429, headers: { 'Retry-After': '60', 'Cache-Control': 'no-store' },
  });
  if (!allowAction(request, kind)) return limited();
  try {
    const result = await apiFetch<{ profileViews?: number; views?: number }>(`/api/public/${kind}/${id}/views`, {
      method: 'POST',
      headers: { 'X-LBSS-View-Id': visit },
      noCache: true,
      signal: AbortSignal.timeout(4_000),
      body: '{}',
    });
    const count = kind === 'players' ? { profileViews: result.profileViews } : { views: result.views };
    return Response.json(count, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof ApiError && error.status === 429) return limited();
    const status = error instanceof ApiError && [400, 404].includes(error.status) ? error.status : 503;
    return new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });
  }
}
