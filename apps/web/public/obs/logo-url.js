/**
 * Turn a stored team logo into a URL the public site can paint.
 * Admin uploads are stored as /api/public/teams/:id/logo. That path 404s on the
 * public site; the bytes are served at /api/proxy/public/teams/:id/logo.
 * Absolute API URLs and relative logo paths get the same rewrite. Any other
 * absolute URL (a CDN logo) is returned unchanged so the image can load.
 */
export function resolveTeamLogoUrl(logoUrl) {
  if (logoUrl == null) return logoUrl;
  const value = String(logoUrl).trim();
  if (!value) return null;
  if (value.startsWith('data:')) return value;

  const absolute = /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//');
  if (absolute) {
    let parsed;
    try {
      parsed = new URL(value, 'http://placeholder.invalid');
    } catch {
      return value;
    }
    const match = parsed.pathname.match(/\/api\/(?:proxy\/)?public\/teams\/(\d+)\/logo\/?$/);
    if (!match) return value;
    return `/api/proxy/public/teams/${match[1]}/logo${parsed.search}`;
  }

  const queryAt = value.indexOf('?');
  const path = queryAt === -1 ? value : value.slice(0, queryAt);
  let search = queryAt === -1 ? '' : value.slice(queryAt);
  const hashAt = search.indexOf('#');
  if (hashAt !== -1) search = search.slice(0, hashAt);

  const match = path.match(/^(?:\/)?(?:api\/(?:proxy\/)?public\/teams\/|public\/teams\/|teams\/)(\d+)\/logo\/?$/);
  if (match) return `/api/proxy/public/teams/${match[1]}/logo${search}`;
  if (value.startsWith('/')) return value;
  return `/${value.replace(/^\.\//, '')}`;
}
