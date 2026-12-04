import {
  LOCAL_DEV_WEB_ORIGIN,
  PRODUCTION_PUBLIC_WEB_ORIGIN,
  preferredConfiguredOrigin,
  selectPublicWebOrigin,
} from '../../resolve-public-web-origin.mjs';

export { LOCAL_DEV_WEB_ORIGIN, PRODUCTION_PUBLIC_WEB_ORIGIN };

declare global {
  interface Window {
    /** Set by apps/admin/start.mjs from WEB_URL or VITE_WEB_URL. Empty when unset or loopback. */
    __LBSS_WEB_URL__?: string;
  }

  interface ImportMeta {
    readonly env?: {
      readonly VITE_WEB_URL?: string;
    };
  }
}

function viteWebUrl(): string {
  try {
    return import.meta.env?.VITE_WEB_URL ?? '';
  } catch {
    return '';
  }
}

/** WEB_URL / VITE_WEB_URL as seen by this page. A public value wins over a loopback one. */
function readConfiguredRaw(): string {
  const injected = typeof window !== 'undefined' ? window.__LBSS_WEB_URL__ : undefined;
  return preferredConfiguredOrigin([injected, viteWebUrl()]);
}

function readPageHostname(): string {
  if (typeof window === 'undefined') return '';
  return window.location?.hostname ?? '';
}

/**
 * Origin of the public website, without a trailing slash.
 *
 * 1. Use WEB_URL or VITE_WEB_URL when it is an http(s) origin whose host is not loopback.
 * 2. Otherwise use http://localhost:3000 when this admin page was opened on a loopback host.
 * 3. Otherwise use https://lbssweb-production.up.railway.app.
 */
export function publicWebOrigin(input?: {
  configured?: string | null;
  pageHostname?: string | null;
}): string {
  const configured = input && 'configured' in input ? input.configured : readConfiguredRaw();
  const pageHostname = input && 'pageHostname' in input ? input.pageHostname : readPageHostname();
  return selectPublicWebOrigin(configured, pageHostname);
}

/** OBS browser-source URL for one game. The same string is shown and copied. */
export function obsOverlayUrl(gameId: number | string, origin = publicWebOrigin()): string {
  const base = origin.replace(/\/$/, '');
  return `${base}/obs/scoreboard.html?game=${encodeURIComponent(String(gameId))}`;
}
