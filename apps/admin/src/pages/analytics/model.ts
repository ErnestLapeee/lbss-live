export type Totals = { visits: number; views: number };
export type Country = Totals & { country: string };
export type Traffic = Totals & { day: string; source: string; section: string };
type Target = { section: string; target: number; name: string | null; path: string | null; detail: string };
export type Topic = Target & { opens: number; views: number };
export type Step = Target & { at: string; country: string; device: string; source: string; page: boolean };
export type Session = { started: string; ended: string; views: number; actions: number; steps: Step[] };
export type Report = {
  today: string; since: string | null; from: string; to: string;
  countries: Country[]; traffic: Traffic[]; topics: Topic[];
  topPlayers: { firstName: string; lastName: string; slug: string; views: number }[];
  sessions: Session[]; sessionCount: number; pageSize: number;
};

export const panel = 'rounded-xl border border-border-light bg-white p-4 sm:p-5';
export const button = 'rounded-lg border border-border px-3 py-2 text-sm font-medium hover:border-accent disabled:opacity-40';
export const fmt = (n: number) => n.toLocaleString('en-GB');
const regions = new Intl.DisplayNames('en', { type: 'region' });
export function countryName(code: string) {
  return code === 'ZZ' ? 'Unknown' : code ? regions.of(code) ?? code : 'All countries';
}
export const shortDate = (day: string) => new Date(day).toLocaleDateString('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
});
export const rigaTime = (at: string, full = false) => new Date(at).toLocaleString('en-GB', {
  timeZone: 'Europe/Riga', hour: '2-digit', minute: '2-digit', second: '2-digit',
  ...(full ? { month: 'short', day: 'numeric' } : {}),
});
const titles: Record<string, string> = {
  news: 'Media', junioriem: 'Youth', home: 'Homepage', gamelog: 'Game log', spraychart: 'Spray chart',
  plays: 'Play by play', boxscore: 'Box score', 'hit-locations': 'Hit locations',
  'batting-contact': 'Batting · contact', 'pitching-contact': 'Pitching · contact',
  infield: 'Fielding · infield', outfield: 'Fielding · outfield', legend: 'Stat definitions',
};
export const title = (s: string) => titles[s] ?? s.charAt(0).toUpperCase() + s.slice(1);
export const label = (item: Target) => item.name || title(item.section) + (item.target ? ' #' + item.target : '');
export const totals = (rows: Totals[]) => rows.reduce((a, r) =>
  ({ visits: a.visits + r.visits, views: a.views + r.views }), { visits: 0, views: 0 });

export function series({ from, to, traffic }: Report) {
  const start = Date.parse(from);
  const end = Date.parse(to);
  const days = Math.round((end - start) / 86400000) + 1;
  const unit = days > 1096 ? 'year' : days > 62 ? 'month' : 'day';
  const key = (s: string) => s.slice(0, unit === 'year' ? 4 : unit === 'month' ? 7 : 10);
  const buckets = new Map<string, Totals>();
  for (let t = start; t <= end; t += 86400000) {
    buckets.set(key(new Date(t).toISOString()), { visits: 0, views: 0 });
  }
  for (const row of traffic) {
    const b = buckets.get(key(row.day));
    if (b) { b.views += row.views; b.visits += row.visits; }
  }
  return { unit, data: [...buckets.entries()].map(([period, values]) => ({ period, ...values })) };
}

export type Row = { name: string; path?: string | null; count: number };
export function rank(items: Row[]) {
  const combined = new Map<string, Row>();
  for (const item of items) {
    if (!item.count) continue;
    const key = item.path || item.name;
    const existing = combined.get(key);
    if (existing) existing.count += item.count;
    else combined.set(key, { ...item });
  }
  return [...combined.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}
