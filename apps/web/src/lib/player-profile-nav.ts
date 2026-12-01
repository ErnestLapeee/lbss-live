/** Safe internal return paths for player profile back links (?from=). */

export type ReturnLabels = {
  stats: string;
  junioriem: string;
  teams: string;
  schedule: string;
  standings: string;
  team: string;
  player: string;
  game: string;
  back: string;
};

const DEFAULT_RETURN_LABELS: ReturnLabels = {
  stats: 'Statistics',
  junioriem: 'Statistika Junioriem',
  teams: 'Teams',
  schedule: 'Schedule',
  standings: 'Standings',
  team: 'Team',
  player: 'Player',
  game: 'Game',
  back: 'Back',
};

export function sanitizeReturnPath(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null;
  if (trimmed.includes('://') || trimmed.includes('\\')) return null;

  try {
    const url = new URL(trimmed, 'http://local');
    if (url.pathname.includes('..')) return null;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

export function playerProfilePath(slug: string, returnTo?: string | null): string {
  const base = `/players/${encodeURIComponent(slug)}`;
  const safe = sanitizeReturnPath(returnTo);
  if (!safe) return base;
  return `${base}?from=${encodeURIComponent(safe)}`;
}

export function returnLabelForPath(path: string, labels: ReturnLabels = DEFAULT_RETURN_LABELS): string {
  const safe = sanitizeReturnPath(path);
  if (!safe) return labels.back;

  const pathname = safe.split('?')[0]?.split('#')[0] ?? safe;
  if (pathname === '/stats') return labels.stats;
  if (pathname === '/stats/juniori' || pathname === '/junioriem' || pathname.startsWith('/junioriem/')) return labels.junioriem;
  if (pathname === '/teams') return labels.teams;
  if (pathname === '/schedule') return labels.schedule;
  if (pathname === '/standings') return labels.standings;

  const teamMatch = pathname.match(/^\/teams\/([^/]+)$/);
  if (teamMatch) return labels.team;

  const playerMatch = pathname.match(/^\/players\/([^/]+)$/);
  if (playerMatch) return labels.player;

  const gameMatch = pathname.match(/^\/games\/(\d+)/);
  if (gameMatch) return labels.game;

  return labels.back;
}
