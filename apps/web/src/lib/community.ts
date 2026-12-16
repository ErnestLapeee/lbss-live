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

let previous = 0;
let source = direct;
const key = 'lbss:traffic';
export function visitEvent(path: string, referrer: string, origin: string, now: number) {
  const firstInDocument = !previous;
  if (!previous) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
      if (saved && Number.isFinite(saved.time) && [direct, 'Other referral', ...Object.values(channels)].includes(saved.source)) {
        previous = saved.time;
        source = saved.source;
      }
    } catch { /* Use tab memory when storage is disabled. */ }
  }
  const entry = !previous || now < previous || now - previous >= 30 * 60000;
  if (entry) source = firstInDocument ? sourceFor(referrer, origin) : direct;
  previous = now;
  try { sessionStorage.setItem(key, JSON.stringify({ time: now, source })); } catch {}
  const first = path.split('/')[1];
  const section = !first ? 'home' : sections.includes(first) ? first : 'other';
  const slug = path.match(/^\/news\/([a-zA-Z0-9_-]{1,300})\/?$/)?.[1];
  return { action: 'visit', source, section, entry, ...(slug ? { slug } : {}) };
}
