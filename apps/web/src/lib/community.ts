export async function community<T>(body: object): Promise<T> {
  const res = await fetch('/api/community', {
    method: 'POST', keepalive: true, credentials: 'omit',
    headers: { 'Content-Type': 'application/json', 'X-LBSS-Community': '1' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error('Unable to record action.');
  return res.json();
}

const channels: Record<string, string> = {
  'google.com': 'Google', 'google.lv': 'Google', 'google.co.uk': 'Google',
  'bing.com': 'Bing', 'facebook.com': 'Facebook', 'fb.com': 'Facebook', 'instagram.com': 'Instagram',
  'youtube.com': 'YouTube', 'youtu.be': 'YouTube', 'twitter.com': 'X', 'x.com': 'X', 't.co': 'X',
  'tiktok.com': 'TikTok', 'linkedin.com': 'LinkedIn', 'whatsapp.com': 'WhatsApp',
};
const direct = 'Direct / unknown';
const sections = ['games', 'teams', 'players', 'news', 'schedule', 'standings', 'junioriem',
  'stats', 'leaderboards', 'seasons', 'about', 'contact'];

export function sourceFor(referrer: string, origin: string) {
  if (!referrer) return direct;
  try {
    const url = new URL(referrer);
    if (url.origin === origin) return direct;
    for (const [host, source] of Object.entries(channels)) {
      if (url.hostname === host || url.hostname.endsWith('.' + host)) return source;
    }
    return 'Other referral';
  } catch { return direct; }
}

type Session = { time: number; source: string; visit?: string; start?: number };
let last: Session | null = null;
const key = 'lbss:traffic';
export const consentKey = 'lbss:share-sessions';

export function forgetSession() {
  if (last) last = { time: last.time, source: last.source };
  try { sessionStorage.removeItem(key); } catch {}
}

export function visitEvent(path: string, referrer: string, origin: string, now: number,
  share = false, tab?: string, attach = false) {
  const firstInDocument = !last;
  if (!last) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
      if (saved && Number.isFinite(saved.time) && [direct, 'Other referral', ...Object.values(channels)].includes(saved.source)) {
        last = saved;
      }
    } catch { /* Tab memory only when browser storage is disabled. */ }
  }
  const entry = !last || now < last.time || now - last.time >= 30 * 60000;
  const source = entry || !last ? (firstInDocument ? sourceFor(referrer, origin) : direct) : last.source;
  const session: Session = { time: now, source };
  let context = {};
  if (share && typeof globalThis.crypto?.randomUUID === 'function') {
    const resume = !entry && last?.visit && last.start && now - last.start < 86400000;
    session.visit = resume ? last?.visit : crypto.randomUUID();
    session.start = resume ? last?.start : now;
    const width = typeof window === 'undefined' ? 1000 : window.innerWidth;
    context = { visit: session.visit, event: crypto.randomUUID(),
      device: width < 640 ? 'Small' : width < 1024 ? 'Medium' : 'Large', ...(attach ? { attach: true } : {}) };
  }
  last = session;
  try { sessionStorage.setItem(key, JSON.stringify(session)); } catch {}
  // Keep the historical analytics key so links before and after the rename share totals.
  const segment = path.split('/')[1];
  const first = segment === 'media' ? 'news' : segment;
  const section = !first ? 'home' : sections.includes(first) ? first : 'other';
  const slug = path.match(/^\/(?:media|news|players|teams)\/([a-zA-Z0-9_-]{1,300})\/?$/)?.[1];
  const game = path.match(/^\/games\/([1-9]\d{0,8})\/live\/?$/)?.[1];
  let detail = '';
  if (slug && section === 'players') detail = 'batting';
  if (game) detail = 'plays';
  if (path === '/stats' || path.endsWith('/statistika')) detail = 'batting';
  if (path === '/stats/hit-locations') detail = 'hit-locations';
  if (path === '/stats/legend') detail = 'legend';
  if (section === 'junioriem' && /\/(standings|schedule)$/.test(path)) detail = path.split('/').at(-1)!;
  return { action: 'visit', source, section, entry, ...context, ...(slug ? { slug } : {}),
    ...(game ? { game: Number(game) } : {}), ...(tab ? { detail: tab, tab: true } : detail ? { detail } : {}) };
}
