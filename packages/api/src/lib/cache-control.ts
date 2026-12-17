import { publicReadPolicy } from '@lbss/shared';

export function cacheControlForPublicPath(url: string): string {
  const { pathname, searchParams } = new URL(url, 'http://localhost');
  return publicReadPolicy(pathname, searchParams).cacheControl;
}
