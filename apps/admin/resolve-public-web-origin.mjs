/**
 * Origin of the public site that serves /obs/scoreboard.html.
 *
 * Rule:
 * 1. If WEB_URL or VITE_WEB_URL is an http(s) origin whose host is not loopback, use it.
 * 2. Otherwise, if the admin page itself was opened on a loopback host, use http://localhost:3000.
 * 3. Otherwise use https://lbssweb-production.up.railway.app.
 *
 * A localhost WEB_URL (the local CORS default) must not be copied onto the deployed admin.
 */

export const PRODUCTION_PUBLIC_WEB_ORIGIN = 'https://lbssweb-production.up.railway.app';
export const LOCAL_DEV_WEB_ORIGIN = 'http://localhost:3000';

export function isLoopbackHost(hostname) {
  const host = String(hostname ?? '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost');
}

/** Absolute http(s) origin, or null when the value is empty or not a URL. */
export function parseHttpOrigin(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Value the admin server publishes as window.__LBSS_WEB_URL__.
 * The first non-loopback WEB_URL or VITE_WEB_URL wins. Loopback and missing values
 * publish nothing so the browser can apply the page-host rule.
 */
export function injectedPublicWebOrigin(env = {}) {
  const candidates = [env.WEB_URL, env.VITE_WEB_URL];
  for (const candidate of candidates) {
    const origin = parseHttpOrigin(candidate);
    if (origin && !isLoopbackHost(new URL(origin).hostname)) return origin;
  }
  return '';
}

/** First configured origin, preferring a public one over a loopback one. */
export function preferredConfiguredOrigin(values) {
  let loopback = '';
  for (const value of values) {
    const origin = parseHttpOrigin(value);
    if (!origin) continue;
    if (!isLoopbackHost(new URL(origin).hostname)) return origin;
    if (!loopback) loopback = origin;
  }
  return loopback;
}

export function selectPublicWebOrigin(configuredRaw, pageHostname) {
  const configured = parseHttpOrigin(configuredRaw);
  if (configured && !isLoopbackHost(new URL(configured).hostname)) return configured;
  if (pageHostname && isLoopbackHost(pageHostname)) return LOCAL_DEV_WEB_ORIGIN;
  return PRODUCTION_PUBLIC_WEB_ORIGIN;
}
