import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { NextRequest, NextResponse } from 'next/server';

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';
const gzipAsync = promisify(gzip);

function proxyPathKey(path: string[]): string {
  return path.join('/');
}

/** Live/scoring paths must never be cached; stats and standings can be. */
function upstreamFetchOptions(path: string[], searchParams: URLSearchParams): RequestInit {
  const p = proxyPathKey(path);

  if (searchParams.get('status') === 'live') {
    return { cache: 'no-store' };
  }
  if (p.startsWith('public/games/')) {
    return { cache: 'no-store' };
  }
  if (p.startsWith('public/stats/') || p.startsWith('public/standings')) {
    return { next: { revalidate: 60 } };
  }
  if (p.startsWith('public/seasons') || p.startsWith('public/teams') || p.startsWith('public/articles')) {
    return { next: { revalidate: 120 } };
  }
  if (p === 'public/games') {
    return { next: { revalidate: 20 } };
  }
  if (p.startsWith('public/players')) {
    return { next: { revalidate: 60 } };
  }
  return { cache: 'no-store' };
}

function responseCacheControl(path: string[], searchParams: URLSearchParams): string {
  const p = proxyPathKey(path);
  if (searchParams.get('status') === 'live') return 'no-store';
  if (p.startsWith('public/games/')) {
    return 'no-store';
  }
  if (p.startsWith('public/stats/') || p.startsWith('public/standings')) {
    return 'public, max-age=60, stale-while-revalidate=120';
  }
  if (p.startsWith('public/seasons') || p.startsWith('public/teams') || p.startsWith('public/articles')) {
    return 'public, max-age=120, stale-while-revalidate=300';
  }
  if (p === 'public/games') {
    return 'public, max-age=20, stale-while-revalidate=60';
  }
  if (p.startsWith('public/players')) {
    return 'public, max-age=60, stale-while-revalidate=120';
  }
  return 'no-store';
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  // Only the public API may be reached; dot segments would let new URL() resolve into /api/admin.
  if (path[0] !== 'public' || path.some((s) => s === '.' || s === '..' || /[/\\]/.test(s))) {
    return NextResponse.json({ message: 'Not found' }, { status: 404 });
  }
  const limits: RequestInit = { redirect: 'error', signal: AbortSignal.timeout(15_000) };
  const apiPath = `/api/${path.map(encodeURIComponent).join('/')}`;
  const url = new URL(apiPath, API_BASE);

  request.nextUrl.searchParams.forEach((value, key) => {
    url.searchParams.set(key, value);
  });

  if (/^public\/teams\/\d+\/logo$/.test(proxyPathKey(path))) {
    try {
      const res = await fetch(url.toString(), { ...limits, cache: 'no-store' });
      const buf = await res.arrayBuffer();
      return new NextResponse(buf, {
        status: res.status,
        headers: {
          'Content-Type': res.headers.get('content-type') || 'application/octet-stream',
          'Cache-Control': res.ok ? 'public, max-age=86400' : 'no-store',
          'X-Robots-Tag': 'noindex, nofollow',
        },
      });
    } catch {
      return NextResponse.json({ message: 'API unreachable' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
    }
  }

  try {
    const res = await fetch(url.toString(), {
      headers: { 'Content-Type': 'application/json' },
      ...limits,
      ...upstreamFetchOptions(path, url.searchParams),
    });
    const text = await res.text();
    if (!text) {
      return NextResponse.json({ message: 'Empty response from upstream API' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
    }
    try {
      JSON.parse(text);
    } catch {
      return NextResponse.json({ message: 'Invalid JSON from upstream API' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': res.ok ? responseCacheControl(path, url.searchParams) : 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      Vary: 'Accept-Encoding',
    };
    // Skip tiny responses (including OBS snapshots) and compress larger payloads off the event loop.
    const encodings = request.headers.get('accept-encoding')?.split(',') ?? [];
    const acceptsGzip = encodings.some((entry) => {
      const [name, ...parameters] = entry.toLowerCase().split(';').map((part) => part.trim());
      const quality = parameters.find((part) => part.startsWith('q='))?.slice(2);
      return name === 'gzip' && (quality == null || Number(quality) > 0);
    });
    if (acceptsGzip && Buffer.byteLength(text) >= 2048) {
      headers['Content-Encoding'] = 'gzip';
      return new NextResponse(new Uint8Array(await gzipAsync(text)), { status: res.status, headers });
    }
    return new NextResponse(text, { status: res.status, headers });
  } catch {
    return NextResponse.json({ message: 'API unreachable' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
