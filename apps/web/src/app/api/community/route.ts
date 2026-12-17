import { VISITOR_ANALYTICS } from '@lbss/shared';
import { allowAction } from '@/lib/action-rate-limit';
import { countryCode } from '@/lib/country';

const base = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';
export async function POST(request: Request) {
  const site = request.headers.get('sec-fetch-site');
  if ((site && site !== 'same-origin') || request.headers.get('x-lbss-community') !== '1') {
    return new Response(null, { status: 403 });
  }
  const reader = request.body?.getReader();
  if (!reader) return new Response(null, { status: 400 });
  const bytes = new Uint8Array(8192);
  let length = 0;
  let body: unknown;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.length > bytes.length) {
        await reader.cancel();
        return new Response(null, { status: 413 });
      }
      bytes.set(value, length);
      length += value.length;
    }
    body = JSON.parse(new TextDecoder().decode(bytes.subarray(0, length)));
  } catch { return new Response(null, { status: 400 }); }
  const action = (body as { action?: string } | null)?.action;
  if (action !== 'visit' && action !== 'like' && action !== 'comment') return new Response(null, { status: 400 });
  // Ignore older open tabs before IP lookup or forwarding.
  if (action === 'visit' && !VISITOR_ANALYTICS) return Response.json({ recorded: false });
  if (!allowAction(request, action)) return new Response(null, { status: 429 });
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (action === 'visit') headers['X-LBSS-Country'] = await countryCode(request.headers.get('x-real-ip'));
    const response = await fetch(base + '/api/public/articles/community', {
      method: 'POST', headers,
      cache: 'no-store', body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) return new Response(null, { status: response.status });
    return Response.json(await response.json(), { headers: { 'Cache-Control': 'no-store' } });
  } catch { return new Response(null, { status: 503 }); }
}
