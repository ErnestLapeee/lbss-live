import { publicReadPolicy } from '@lbss/shared';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { NextRequest, NextResponse } from 'next/server';

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';
const gzipAsync = promisify(gzip);

export async function GET(request: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  // Only the public API may be reached; dot segments would let new URL() resolve into /api/admin.
  if (path[0] !== 'public' || path.some((s) => s === '.' || s === '..' || /[/\\]/.test(s))) {
    return NextResponse.json({ message: 'Not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  const eventLog = /^public\/games\/[1-9]\d*\/events$/.test(path.join('/'));
  const validator = eventLog ? request.headers.get('if-none-match') : null;
  const tag = validator && /^W\/"plays-[A-Za-z0-9_-]{43}"$/.test(validator) ? validator : null;
  const limits: RequestInit = { redirect: 'error', signal: AbortSignal.timeout(15_000) };
  const apiPath = `/api/${path.map(encodeURIComponent).join('/')}`;
  const url = new URL(apiPath, API_BASE);

  request.nextUrl.searchParams.forEach((value, key) => {
    url.searchParams.append(key, value);
  });

  const policy = publicReadPolicy(url.pathname, url.searchParams);
  if (/^\/api\/public\/teams\/[1-9]\d*\/logo$/.test(url.pathname)) {
    try {
      const res = await fetch(url.toString(), { ...limits, cache: 'no-store' });
      const buf = await res.arrayBuffer();
      return new NextResponse(buf, {
        status: res.status,
        headers: {
          'Content-Type': res.headers.get('content-type') || 'application/octet-stream',
          'Cache-Control': res.ok ? policy.cacheControl : 'no-store',
          'X-Robots-Tag': 'noindex, nofollow',
        },
      });
    } catch {
      return NextResponse.json({ message: 'API unreachable' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
    }
  }

  try {
    const res = await fetch(url.toString(), {
      headers: { 'Content-Type': 'application/json', ...(tag ? { 'If-None-Match': tag } : {}) },
      ...limits,
      ...(policy.revalidate ? { next: { revalidate: policy.revalidate } } : { cache: 'no-store' as const }),
    });
    const etag = eventLog ? res.headers.get('etag') : null;
    if (res.status === 304 && tag && tag === etag) {
      return new NextResponse(null, { status: 304, headers: {
        ETag: tag, 'Cache-Control': 'no-store', Vary: 'Accept-Encoding',
      } });
    }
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
      'Cache-Control': res.ok ? policy.cacheControl : 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      Vary: 'Accept-Encoding',
    };
    if (res.ok && etag) headers.ETag = etag;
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
