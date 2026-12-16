import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiGet } from '@/lib/api';
import { publicWebOrigin } from '@/lib/obs-overlay';

type Traffic = { day: string; source: string; section: string; views: number; visits: number };
type Report = {
  today: string;
  since: string | null;
  traffic: Traffic[];
  topPlayers: { firstName: string; lastName: string; slug: string; views: number }[];
};
const panel = 'rounded-xl border border-border-light bg-white p-5';
const fmt = (n: number) => n.toLocaleString('en-GB');
const date = (day: string) => new Date(day).toLocaleDateString('en-GB', {
  day: 'numeric', month: 'short', timeZone: 'UTC',
});

function Breakdown({ title, rows, group }: { title: string; rows: Traffic[]; group: 'source' | 'section' }) {
  const values = new Map<string, number>();
  for (const row of rows) {
    const n = group === 'source' ? row.visits : row.views;
    if (n) values.set(row[group], (values.get(row[group]) ?? 0) + n);
  }
  const total = [...values.values()].reduce((a, b) => a + b, 0);
  return (
    <section className={panel}>
      <h2 className="mb-4 text-lg font-bold">{title}</h2>
      {!total && <p className="text-sm text-text-faint">No activity in this period.</p>}
      <ol className="space-y-3">
        {[...values].sort((a, b) => b[1] - a[1]).map(([label, count]) => (
          <li key={label}>
            <div className="mb-1 flex justify-between text-sm">
              <span className="first-letter:uppercase">{label}</span>
              <span className="tabular-nums"><strong>{fmt(count)}</strong>
                <span className="ml-3 text-xs text-text-faint">{Math.round(count / total * 100)}%</span>
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded bg-surface-alt">
              <div className="h-full rounded bg-accent" style={{ width: count / total * 100 + '%' }} />
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function AnalyticsPage() {
  const [report, setReport] = useState<Report>();
  const [days, setDays] = useState(7);
  const [refresh, setRefresh] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setFailed(false);
    apiGet<Report>('/admin/articles/analytics').then(data => {
      if (active) setReport(data);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [refresh]);
  if (failed) return <p role="alert">Could not load analytics. <button className="text-accent" onClick={() => setRefresh(n => n + 1)}>Retry</button></p>;
  if (!report) return <p>Loading analytics…</p>;

  const daily = Array.from({ length: days }, (_, i) => ({
    day: new Date(Date.parse(report.today) - (days - i - 1) * 86400000).toISOString().slice(0, 10),
    visits: 0, views: 0,
  }));
  const calendar = new Map(daily.map(day => [day.day, day]));
  const rows = report.traffic.filter(row => calendar.has(row.day));
  let visits = 0, views = 0;
  for (const row of rows) {
    const day = calendar.get(row.day)!;
    day.visits += row.visits;
    day.views += row.views;
    visits += row.visits;
    views += row.views;
  }
  const max = Math.max(1, ...daily.map(day => day.views));
  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Analytics</h1>
          <p className="text-sm text-text-faint">Public website · Riga time{report.since && ' · First view ' + report.since}</p>
        </div>
        <div className="flex items-center gap-1 text-sm">
          {[7, 30].map(n => <button key={n} aria-pressed={days === n} onClick={() => setDays(n)}
            className={'rounded-lg px-3 py-2 font-semibold ' + (days === n ? 'bg-primary text-white' : 'bg-white')}>{n} days</button>)}
          <button onClick={() => setRefresh(n => n + 1)} className="px-3 py-2 font-semibold text-accent">Refresh</button>
        </div>
      </div>
      <section className={panel}>
        <div className="grid grid-cols-3 gap-3 border-b border-border-light pb-5">
          {[['Visits', fmt(visits)], ['Page views', fmt(views)], ['Views per visit', visits ? (views / visits).toFixed(1) : '—']].map(([label, value]) => (
            <div key={label}><div className="text-xs font-medium text-text-muted sm:text-sm">{label}</div>
              <div className="mt-1 text-xl font-bold tabular-nums sm:text-3xl">{value}</div></div>
          ))}
        </div>
        <div className="my-4 flex gap-4 text-xs text-text-muted">
          <span><span className="mr-1 inline-block size-2 rounded-sm bg-accent" />Page views</span>
          <span><span className="mr-1 inline-block size-2 rounded-sm bg-teal-600" />Visits</span>
        </div>
        {views ? <>
          <div className="flex h-40 items-stretch gap-1 border-b border-border bg-[linear-gradient(#eee_1px,transparent_1px)] bg-size-[100%_25%] sm:gap-2">
            {daily.map(d => (
              <div key={d.day} className="flex min-w-0 flex-1 items-end justify-center gap-px"
                title={date(d.day) + ' · ' + fmt(d.views) + ' views · ' + fmt(d.visits) + ' visits'}>
                {[d.views, d.visits].map((n, i) => <div key={i} className={'w-1/2 max-w-9 rounded-t-sm ' + (i ? 'bg-teal-600' : 'bg-accent')}
                  style={{ height: n / max * 100 + '%' }} />)}
              </div>
            ))}
          </div>
          <div className="mt-2 flex justify-between text-xs text-text-faint"><span>{date(daily[0].day)}</span><span>Today · {date(report.today)}</span></div>
          <details className="mt-3 text-sm">
            <summary className="cursor-pointer font-medium text-accent">Daily figures</summary>
            <table className="mt-2 w-full text-right tabular-nums"><thead><tr><th className="text-left">Date</th><th>Page views</th><th>Visits</th></tr></thead>
              <tbody>{daily.map(d => <tr key={d.day} className="border-t border-border-light"><td className="py-1 text-left">{date(d.day)}</td><td>{fmt(d.views)}</td><td>{fmt(d.visits)}</td></tr>)}</tbody>
            </table>
          </details>
        </> : <p className="py-7 text-center text-sm text-text-muted">No views recorded in this period. Counts start with the first visible website visit.</p>}
        <p className="mt-4 text-xs leading-relaxed text-text-faint">A visit starts in a browser tab or after 30 minutes of inactivity. Counts are estimates. Views require a visible page with JavaScript. Some apps hide the referring site and appear under Direct / unknown.</p>
      </section>
      <div className="grid gap-5 md:grid-cols-2">
        <Breakdown title="Visits by source" rows={rows} group="source" />
        <Breakdown title="Page views by section" rows={rows} group="section" />
      </div>
      <section className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold">Most viewed players</h2>
          <Link to="/media" className="text-sm font-semibold text-accent">See post analytics →</Link>
        </div>
        <p className="mb-3 text-xs text-text-faint">All time · One view per browser and player every 30 minutes</p>
        {!report.topPlayers.length && <p className="text-sm text-text-muted">No player profile views yet.</p>}
        {report.topPlayers.map(p => <a key={p.slug} href={publicWebOrigin() + '/players/' + p.slug} target="_blank" rel="noreferrer"
          className="flex justify-between border-t border-border-light py-2 text-sm hover:text-accent">
          <span>{p.firstName} {p.lastName}</span><strong className="tabular-nums">{fmt(p.views)}</strong>
        </a>)}
      </section>
    </div>
  );
}
