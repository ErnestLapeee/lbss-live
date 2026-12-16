import { lazy, Suspense, useEffect, useState } from 'react';
import { Globe2, RefreshCw, X } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { publicWebOrigin } from '@/lib/obs-overlay';
import { button, countryName, fmt, panel, shortDate, totals, type Report } from './analytics/model';
import { Interests, Sessions, Trend } from './analytics/Panels';

const WorldMap = lazy(() => import('./analytics/WorldMap'));
const ranges = [
  ['today', 'Today'], ['7', '7 days'], ['30', '30 days'], ['month', 'Month'],
  ['year', 'Year'], ['dates', 'Custom dates'], ['all', 'All time'],
];
type Range = { period: string; from?: string; to?: string };
const input = 'rounded-lg border border-border bg-white px-2 py-2 text-sm';

function Filters({ today, since, value, apply }: {
  today: string; since: string | null; value: Range; apply: (range: Range) => void;
}) {
  const [selected, setSelected] = useState(value.period);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [year, setYear] = useState(today.slice(0, 4));
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const years = Number(today.slice(0, 4)) - Number((since || today).slice(0, 4)) + 1;
  const needsDate = ['month', 'year', 'dates'].includes(selected);
  return (
    <form className="space-y-3" onSubmit={event => {
      event.preventDefault();
      if (selected === 'month') {
        const [y, m] = month.split('-').map(Number);
        const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
        apply({ period: selected, from: month + '-01', to: end > today ? today : end });
      } else if (selected === 'year') {
        apply({ period: selected, from: year + '-01-01', to: year === today.slice(0, 4) ? today : year + '-12-31' });
      } else if (selected === 'dates') apply({ period: selected, from, to });
    }}>
      <div className="flex flex-wrap gap-1">
        {ranges.map(([key, name]) => <button key={key} type="button" aria-pressed={selected === key}
          onClick={() => { setSelected(key); if (!['month', 'year', 'dates'].includes(key)) apply({ period: key }); }}
          className="rounded-lg border border-border-light bg-white px-3 py-2 text-sm font-medium hover:border-accent aria-pressed:border-slate-800 aria-pressed:bg-slate-800 aria-pressed:text-white">
          {name}
        </button>)}
      </div>
      {needsDate && <div className="flex flex-wrap items-end gap-3 text-sm">
        {selected === 'month' && <label>Month <input className={input} type="month" required min="2000-01"
          max={today.slice(0, 7)} pattern="20[0-9]{2}-(0[1-9]|1[0-2])" value={month} onChange={e => setMonth(e.target.value)} /></label>}
        {selected === 'year' && <label>Year <select className={input} value={year} onChange={e => setYear(e.target.value)}>
          {Array.from({ length: Math.max(1, years) }, (_, n) => Number(today.slice(0, 4)) - n)
            .map(y => <option key={y}>{y}</option>)}
        </select></label>}
        {selected === 'dates' && <>
          <label>From <input className={input} type="date" required min="2000-01-01" max={today} value={from} onChange={e => setFrom(e.target.value)} /></label>
          <label>Through <input className={input} type="date" required min={from} max={today} value={to} onChange={e => setTo(e.target.value)} /></label>
        </>}
        <button className="rounded-lg bg-accent px-4 py-2 font-semibold text-white">Apply</button>
      </div>}
    </form>
  );
}

export function AnalyticsPage() {
  const [report, setReport] = useState<Report>();
  const [range, setRange] = useState<Range>({ period: '7' });
  const [country, setCountry] = useState('');
  const [page, setPage] = useState(0);
  const [revision, refresh] = useState(0);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ period: range.from ? 'dates' : range.period, page: String(page) });
    if (range.from && range.to) {
      params.set('from', range.from);
      params.set('to', range.to);
    }
    if (country) params.set('country', country);
    setBusy(true);
    setFailed(false);
    apiFetch<Report>('/admin/articles/analytics?' + params, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setReport(data);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [range, country, page, revision]);

  function select(code: string) {
    setCountry(previous => code === previous ? '' : code);
    setPage(0);
  }

  const { visits, views } = totals(report?.traffic ?? []);
  const known = report?.countries.filter(row => row.country !== 'ZZ').length ?? 0;
  const summary = [
    ['Visits', fmt(visits)], ['Page views', fmt(views)], ['Views per visit', visits ? (views / visits).toFixed(1) : '—'],
    ['Shared sessions', fmt(report?.sessionCount ?? 0)],
  ];
  return (
    <div className="mx-auto max-w-6xl space-y-4 pb-8" aria-busy={busy}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Visitor analytics</h1>
          <p className="mt-1 text-sm text-text-faint">Public website · Riga time{report?.since && ' · Counts since ' + shortDate(report.since)}</p>
        </div>
        <button onClick={() => refresh(n => n + 1)} disabled={busy} className={button + ' inline-flex items-center gap-2 bg-white'}>
          <RefreshCw size={14} className={busy ? 'animate-spin' : ''} />Refresh
        </button>
      </div>
      {report && <Filters today={report.today} since={report.since} value={range} apply={next => {
        setRange(next); setPage(0);
      }} />}
      {failed && <p role="alert" className="rounded-lg bg-white p-4 text-red-700">Could not load analytics. Check the date range or refresh to try again.</p>}
      {!report && busy && <p role="status">Loading visitor analytics…</p>}
      {report && !failed && <div className={'space-y-5 ' + (busy ? 'opacity-50' : '')}>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="font-semibold">{shortDate(report.from)}{report.to !== report.from && ' – ' + shortDate(report.to)}</span>
          {country ? <button className="inline-flex items-center gap-2 rounded-full bg-teal-700 px-3 py-1 text-sm font-medium text-white"
            aria-label={'Clear filter for ' + countryName(country)} onClick={() => select('')}>{countryName(country)} <X size={14} /></button>
            : <span className="inline-flex items-center gap-1 text-text-faint"><Globe2 size={15} />All countries</span>}
        </div>
        <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {summary.map(([label, value]) => <div key={label} className={panel}>
            <p className="text-xs font-medium text-text-muted sm:text-sm">{label}</p>
            <p className="mt-1 text-2xl font-bold tabular-nums sm:text-3xl">{value}</p>
          </div>)}
        </section>

        <section className={panel}>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold">Where visitors connect</h2>
            <span className="text-xs text-text-faint">{known} {known === 1 ? 'country' : 'countries'} identified in this period</span>
          </div>
          <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.9fr)_minmax(240px,1fr)]">
            <Suspense fallback={<div className="aspect-[1.54] rounded-xl bg-sky-50 p-4 text-sm">Loading map…</div>}>
              <WorldMap data={report.countries} selected={country} select={select} />
            </Suspense>
            <div className="min-w-0">
              <div className="mb-1 grid grid-cols-[1fr_54px_60px] px-2 text-xs font-medium text-text-faint">
                <span>Country</span><span className="text-right">Visits</span><span className="text-right">Views</span>
              </div>
              <div className="max-h-80 space-y-1 overflow-y-auto">
                {[{ country: '', ...totals(report.countries) }, ...report.countries].map(row =>
                  <button key={row.country} onClick={() => select(row.country)} aria-pressed={row.country === country}
                    className="grid w-full grid-cols-[1fr_54px_60px] rounded-lg px-2 py-2.5 text-left text-sm hover:bg-slate-100 aria-pressed:bg-teal-50 aria-pressed:font-semibold aria-pressed:text-teal-900">
                    <span>{countryName(row.country)}</span>
                    <span className="text-right tabular-nums">{fmt(row.visits)}</span>
                    <span className="text-right tabular-nums">{fmt(row.views)}</span>
                  </button>)}
              </div>
              <p className="mt-4 text-xs leading-relaxed text-text-faint">Select a country to filter visits, interests and sessions. Country is estimated from the network and may reflect a VPN. Earlier and unmapped views appear under Unknown.</p>
              <p className="mt-2 text-[11px] text-text-faint">Country data from <a className="underline" href="https://github.com/sapics/ip-location-db" target="_blank" rel="noreferrer">IP Location DB</a> and <a className="underline" href="https://www.nro.net/" target="_blank" rel="noreferrer">NRO</a>.</p>
            </div>
          </div>
        </section>
        {!views && !visits && <p role="status" className={panel + ' text-sm'}>No page views for this selection. Try another date range or clear the country filter.</p>}
        <Trend report={report} />
        <Interests report={report} />
        <Sessions key={country + report.from + report.to + page} report={report} page={page} change={setPage} />
        <details className={panel + ' text-sm'}>
          <summary className="cursor-pointer font-semibold">Lifetime player profile counters · all countries</summary>
          <p className="my-3 text-xs text-text-faint">These are the public eye counters. They include views from before country reporting and are independent of the report filters.</p>
          {!report.topPlayers.length && <p>No player profile views yet.</p>}
          {report.topPlayers.map(p => <a key={p.slug} href={publicWebOrigin() + '/players/' + p.slug} target="_blank" rel="noreferrer"
            className="flex justify-between border-t border-border-light py-2 hover:text-accent">
            <span>{p.firstName} {p.lastName}</span><strong>{fmt(p.views)}</strong>
          </a>)}
        </details>
        <p className="text-xs leading-relaxed text-text-faint">Visits are estimates based on browser tabs and 30 minutes of inactivity. Views require a visible page with JavaScript. Some apps hide the referring site and appear under Direct / unknown.</p>
      </div>}
    </div>
  );
}
