import { publicReadPolicy } from '@lbss/shared';
export {
  API_REVALIDATE_DEFAULT, API_REVALIDATE_STANDINGS, API_REVALIDATE_SEASONS, API_REVALIDATE_GAMES,
} from '@lbss/shared';

/** Server components prefer INTERNAL_API_URL (e.g. Docker/Railway private URL); browser uses NEXT_PUBLIC. */
const API_BASE =
  typeof window === 'undefined'
    ? (process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002')
    : (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002');

export class ApiError extends Error {
  constructor(readonly status: number, statusText: string) {
    super(`API error: ${status} ${statusText}`);
  }
}

export type ApiFetchOptions = RequestInit & {
  /** Bypass Next.js fetch cache entirely (live scores, admin). */
  noCache?: boolean;
  /** ISR revalidate seconds; ignored when noCache is true. */
  revalidate?: number;
};

export async function apiResponse(path: string, options?: ApiFetchOptions): Promise<Response> {
  const { noCache, revalidate, ...fetchOptions } = options ?? {};
  const url = new URL(API_BASE + path);
  const policy = publicReadPolicy(url.pathname, url.searchParams);
  const fresh = noCache || options?.cache === 'no-store' || policy.revalidate === 0 ||
    (fetchOptions.method ?? 'GET').toUpperCase() !== 'GET';
  const res = await fetch(url.toString(), {
    ...fetchOptions,
    signal: fetchOptions.signal ?? AbortSignal.timeout(15_000),
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      ...fetchOptions?.headers,
    },
    ...(fresh
      ? { cache: 'no-store' as const }
      : { next: { revalidate: revalidate ?? policy.revalidate } }),
  });
  if (!res.ok) {
    throw new ApiError(res.status, res.statusText);
  }
  return res;
}

export async function apiFetch<T>(path: string, options?: ApiFetchOptions): Promise<T> {
  const response = await apiResponse(path, options);
  return response.json();
}
