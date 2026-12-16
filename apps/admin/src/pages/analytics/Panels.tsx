import { useState } from 'react';
import { Link } from 'react-router-dom';
import { publicWebOrigin } from '@/lib/obs-overlay';
import {
  button, countryName, fmt, label, panel, rank, rigaTime, series, shortDate, title,
  type Report, type Row, type Session, type Traffic,
} from './model';

function Ranking({ heading, metric, list }: { heading: string; metric: string; list: Row[] }) {
  const values = rank(list);
  const sum = values.reduce((n, row) => n + row.count, 0);
  return (
    <section className={panel + ' min-w-0'}>
      <div className="mb-4 flex items-baseline justify-between gap-2">
        <h2 className="text-base font-bold">{heading}</h2>
        <span className="text-xs text-text-faint">{metric}</span>
      </div>
      {!values.length && <p className="text-sm text-text-faint">No activity for this selection.</p>}
      <ol className="max-h-80 space-y-3 overflow-y-auto pr-1">
        {values.map(row => (
          <li key={row.path || row.name}>
            <div className="mb-1 flex justify-between gap-2 text-sm">
              {row.path ? <a href={publicWebOrigin() + row.path} target="_blank" rel="noreferrer"
                className="break-words text-accent hover:underline">{row.name} ↗</a> : <span>{row.name}</span>}
              <strong className="shrink-0 tabular-nums">{fmt(row.count)}
                <span className="ml-3 text-xs font-normal text-text-faint">{Math.round(row.count / sum * 100)}%</span>
              </strong>
            </div>
            <div className="h-1 overflow-hidden rounded bg-surface-alt">
              <div className="h-full rounded bg-accent" style={{ width: row.count / values[0].count * 100 + '%' }} />
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function Interests({ report }: { report: Report }) {
  const records = (section: string) => report.topics.filter(r => r.section === section && r.target)
    .map(r => ({ path: r.path, name: label(r), count: r.views }));
  const breakdown = (key: 'section' | 'source', value: keyof Pick<Traffic, 'visits' | 'views'>) =>
    report.traffic.map(r => ({ name: title(r[key]), count: r[value] }));
  const stats = report.topics.filter(r => r.detail && !['schedule', 'standings'].includes(r.detail))
    .map(r => ({ name: title(r.section) + ' · ' + title(r.detail), count: r.opens }));
  const [view, setView] = useState('Players');
  const current: Record<string, Row[]> = {
    Players: records('players'), Games: records('games'), Teams: records('teams'), News: records('news'),
  };
  return <>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-xl font-bold">What visitors opened</h2>
      <Link to="/media" className="text-sm font-semibold text-accent">Post analytics →</Link>
    </div>
    <div className="grid gap-4 md:grid-cols-2">
      <div className="min-w-0 space-y-2">
        <div className="flex flex-wrap gap-1">
          {Object.keys(current).map(name => <button key={name} onClick={() => setView(name)} aria-pressed={view === name}
            className="rounded-lg bg-white px-3 py-2 text-sm font-medium aria-pressed:bg-slate-800 aria-pressed:text-white">{name}</button>)}
        </div>
        <Ranking heading={view} metric="Page views" list={current[view]} />
      </div>
      <Ranking heading="Stats and game tabs" metric="Opens" list={stats} />
      <Ranking heading="Referral sources" metric="Visits" list={breakdown('source', 'visits')} />
      <Ranking heading="Website sections" metric="Page views" list={breakdown('section', 'views')} />
    </div>
    <p className="text-xs leading-relaxed text-text-faint">A page view counts each visible navigation. Opens include the first tab and subsequent tab changes. The eye on player profiles counts at most once per browser and player every 30 minutes.</p>
  </>;
}

export function Trend({ report }: { report: Report }) {
  const { unit, data } = series(report);
  const max = Math.max(1, ...data.map(d => Math.max(d.views, d.visits)));
  return (
    <section className={panel}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-bold">Traffic by {unit}</h2>
        <div className="flex gap-4 text-xs text-text-muted">
          <span><span className="mr-1 inline-block size-2 rounded-sm bg-accent" />Page views</span>
          <span><span className="mr-1 inline-block size-2 rounded-sm bg-teal-600" />Visits</span>
        </div>
      </div>
      <div className="flex h-36 gap-3">
        <div className="flex flex-col justify-between text-right text-xs text-text-faint"><span>{fmt(max)}</span><span>0</span></div>
        <div className="flex flex-1 items-stretch gap-0.5 border-b border-border bg-[linear-gradient(#eee_1px,transparent_1px)] bg-size-[100%_25%] sm:gap-1">
          {data.map(d => (
            <div key={d.period} className="flex flex-1 items-end justify-center hover:bg-sky-50"
              title={d.period + ' · ' + fmt(d.views) + ' views · ' + fmt(d.visits) + ' visits'}>
              {[d.views, d.visits].map((n, i) => <div key={i} className={'w-1/2 max-w-9 rounded-t-sm ' + (i ? 'bg-teal-600' : 'bg-accent')}
                style={{ height: n ? 'max(2px, ' + n / max * 100 + '%)' : 0 }} />)}
            </div>
          ))}
        </div>
      </div>
      <div className="mt-2 ml-6 flex justify-between text-xs text-text-faint">
        <span>{shortDate(report.from)}</span>{report.to !== report.from && <span>{shortDate(report.to)}</span>}
      </div>
      <details className="mt-4 text-sm">
        <summary className="cursor-pointer font-medium text-accent">View figures</summary>
        <div className="max-h-64 overflow-auto">
          <table className="mt-2 w-full text-right tabular-nums">
            <thead><tr><th className="text-left">Period</th><th>Page views</th><th>Visits</th></tr></thead>
            <tbody>{data.map(d => <tr key={d.period} className="border-t border-border-light">
              <td className="py-1 text-left">{d.period}</td><td>{fmt(d.views)}</td><td>{fmt(d.visits)}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

function Visit({ session }: { session: Session }) {
  const first = session.steps[0];
  if (!first) return null;
  const seconds = Math.round((Date.parse(session.ended) - Date.parse(session.started)) / 1000);
  return (
    <details className="border-t border-border-light text-sm">
      <summary className="cursor-pointer py-3 hover:text-accent">
        <strong>{countryName(first.country)}</strong> · {first.source} · {rigaTime(session.started, true)}
        <span className="mt-1 block pl-4 text-xs text-text-muted">
          {first.device} screen · {session.views} page views · {session.actions} actions
          {session.actions > 1 && ' · ' + Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's between first and last action'}
        </span>
      </summary>
      <ol className="mb-4 ml-3 space-y-3 border-l border-sky-200 pl-4">
        {session.steps.map((step, index) => (
          <li key={index} className="relative flex flex-wrap items-baseline gap-2">
            <span className="absolute top-1.5 -left-[21px] size-2.5 rounded-full border-2 border-white bg-accent" />
            <time className="text-xs tabular-nums text-text-faint">{rigaTime(step.at)}</time>
            <span className="rounded bg-surface-alt px-1.5 py-0.5 text-xs">{step.page ? 'Page' : 'Tab'}</span>
            {step.path
              ? <a href={publicWebOrigin() + step.path} target="_blank" rel="noreferrer" className="break-words font-medium text-accent hover:underline">{label(step)} ↗</a>
              : <span>{label(step)}</span>}
            {step.detail && <span className="text-text-muted">· {title(step.detail)}</span>}
          </li>
        ))}
      </ol>
      {session.actions > session.steps.length && <p className="mb-3 text-xs">Showing the first 100 actions.</p>}
    </details>
  );
}

export function Sessions({ report, page, change }: { report: Report; page: number; change: (n: number) => void }) {
  const { sessions, pageSize, sessionCount } = report;
  const pages = Math.ceil(sessionCount / pageSize);
  return (
    <section className={panel}>
      <h2 className="text-lg font-bold">Session paths · {fmt(sessionCount)}</h2>
      <p className="mt-1 mb-4 text-xs leading-relaxed text-text-faint">Only visitors who allow session details appear here. Paths show up to 30 days of activity within your filters. Expand a visit to follow the pages and tabs in order. A session expires after 30 minutes of inactivity.</p>
      {!sessions.length && <p className="py-2 text-sm text-text-muted">No shared sessions for this selection.</p>}
      {sessions.map((session, i) => <Visit key={i + session.started} session={session} />)}
      {(pages > 1 || page > 0) && <div className="flex items-center justify-between gap-2 pt-3">
        <button className={button} disabled={!page} onClick={() => change(page - 1)}>Previous</button>
        <span className="text-xs">{page + 1} / {Math.max(pages, page + 1)}</span>
        <button className={button} disabled={page + 1 >= pages} onClick={() => change(page + 1)}>Next</button>
      </div>}
    </section>
  );
}
