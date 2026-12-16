import { apiFetch } from '@/lib/api';

// Only forward an anonymous operation ID to a fixed public counter endpoint.
export async function forwardView(request: Request, kind: 'players' | 'articles', id: string) {
  const visit = request.headers.get('x-lbss-view-id');
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') return new Response(null, { status: 403 });
  if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647 ||
      !visit || !/^[a-f0-9-]{36}$/i.test(visit)) {
    return new Response(null, { status: 400 });
  }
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
  } catch {
    return new Response(null, { status: 503 });
  }
}
