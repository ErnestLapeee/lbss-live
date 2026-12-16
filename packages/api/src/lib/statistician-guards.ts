import type { FastifyRequest } from 'fastify';

export function isStatistician(request: FastifyRequest): boolean {
  return request.user?.role === 'statistician';
}

/** Check the registered Fastify route, never a request-supplied path or query. */
export function scorerMayAccess(rawUrl: string): boolean {
  let path = rawUrl.split('?')[0] ?? '';
  try {
    path = decodeURIComponent(path);
  } catch {
    return false;
  }
  if (path.includes('..') || path.includes('\\') || path.includes('\0')) return false;
  return path === '/api/admin/games' || path.startsWith('/api/admin/games/') || path.startsWith('/api/admin/scoring/');
}
