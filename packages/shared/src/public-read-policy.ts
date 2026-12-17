// The API, server-rendered pages and browser proxy all use these lifetimes.
export const API_REVALIDATE_DEFAULT = 30;
export const API_REVALIDATE_STANDINGS = 60;
export const API_REVALIDATE_SEASONS = 120;
export const API_REVALIDATE_GAMES = 20;

function cached(seconds: number, stale = 0) {
  return {
    revalidate: seconds,
    cacheControl: 'public, max-age=' + seconds + (stale ? ', stale-while-revalidate=' + stale : ''),
  };
}

const fresh = { revalidate: 0, cacheControl: 'no-store' };
const schedule = cached(API_REVALIDATE_GAMES);
const statistics = cached(API_REVALIDATE_STANDINGS, 120);
const directory = cached(API_REVALIDATE_SEASONS, 300);
const logo = cached(86400);
const standard = cached(API_REVALIDATE_DEFAULT, 60);

type Query = { getAll(key: string): string[]; get(key: string): string | null };

/** Only known, read-mostly public GETs may be cached. Never retain one game's data. */
export function publicReadPolicy(pathname: string, query: Query) {
  if (!pathname.startsWith('/api/public/')) return fresh;
  const path = pathname.slice('/api/public/'.length);
  if (query.getAll('status').some(status => ['live', 'suspended', 'warmup'].includes(status))) return fresh;
  if (path === 'games') return query.get('fresh') === '1' ? fresh : schedule;
  if (/^teams\/[1-9]\d*\/logo$/.test(path)) return logo;
  if (path === 'stats/seasons' || /^(seasons|teams)(\/|$)/.test(path)) return directory;
  if (/^(stats|standings|players)(\/|$)/.test(path)) return statistics;
  if (/^(leagues|leaderboards)(\/|$)/.test(path)) return standard;
  // This includes live plays, articles, and playoff series with in-progress scores.
  return fresh;
}
