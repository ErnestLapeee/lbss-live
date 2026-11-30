/**
 * Public site that serves /obs/scoreboard.html.
 * Confirmed live at this origin; the admin server can override it with WEB_URL.
 */
export const PRODUCTION_PUBLIC_WEB_ORIGIN = 'https://lbssweb-production.up.railway.app';

declare global {
  interface Window {
    __LBSS_WEB_URL__?: string;
  }
}

function configuredPublicOrigin(): string | null {
  if (typeof window === 'undefined') return null;
  const raw = (window.__LBSS_WEB_URL__ ?? '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** Origin of the public website, without a trailing slash. */
export function publicWebOrigin(): string {
  return configuredPublicOrigin() ?? PRODUCTION_PUBLIC_WEB_ORIGIN;
}

/** OBS browser-source URL for one game. Works for every game id. */
export function obsOverlayUrl(gameId: number | string, origin = publicWebOrigin()): string {
  const base = origin.replace(/\/$/, '');
  return `${base}/obs/scoreboard.html?game=${encodeURIComponent(String(gameId))}`;
}
