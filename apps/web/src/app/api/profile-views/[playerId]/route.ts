import { apiFetch } from '@/lib/api';

// Keep the general-purpose API proxy read-only. This route can send only
// one anonymous visit to a player ID, without forwarding cookies or a body.
export async function POST(request: Request, { params }: { params: Promise<{ playerId: string }> }) {
  const { playerId } = await params;
  const visit = request.headers.get('x-lbss-view-id');
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') return new Response(null, { status: 403 });
  if (!/^[1-9]\d{0,9}$/.test(playerId) || Number(playerId) > 2147483647 ||
      !visit || !/^[a-f0-9-]{36}$/i.test(visit)) {
    return new Response(null, { status: 400 });
  }
  try {
    const result = await apiFetch<{ profileViews: number }>(`/api/public/players/${playerId}/views`, {
      method: 'POST',
      headers: { 'X-LBSS-View-Id': visit },
      noCache: true,
      signal: AbortSignal.timeout(4_000),
      body: '{}',
    });
    return Response.json({ profileViews: result.profileViews }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return new Response(null, { status: 503 });
  }
}
