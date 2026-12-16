import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.js';

const date = z.string().regex(/^20\d\d-\d\d-\d\d$/).refine(day => {
  const ms = Date.parse(day);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day;
});
export const reportQuery = z.object({
  from: date.optional(), to: date.optional(),
  period: z.enum(['today', '7', '30', 'all', 'dates']).default('30'),
  country: z.string().regex(/^[A-Z]{2}$/).optional(),
  page: z.coerce.number().int().min(0).max(100000).default(0),
}).strict().refine(q => q.period === 'dates'
  ? Boolean(q.from && q.to && q.from <= q.to)
  : !q.from && !q.to);

const pageSize = 10;
const day = sql`(now() at time zone 'Europe/Riga')::date`;

// Both queries work with numeric IDs only. Look up names at read time, so
// corrections appear everywhere and a hidden profile no longer has a public link.
const labels = sql`
  left join players p on item.section = 'players' and item.target = p.id and p.is_active
  left join teams t on item.section = 'teams' and item.target = t.id and t.is_active
  left join articles n on item.section = 'news' and item.target = n.id and n.is_published
  left join games g on item.section = 'games' and item.target = g.id
  left join teams h on g.home_team_id = h.id
  left join teams a on g.away_team_id = a.id`;
const identity = sql`
  item.section, item.target, item.detail,
  coalesce(p.first_name || ' ' || p.last_name, t.name, n.title,
    a.short_name || ' at ' || h.short_name || ' · ' ||
    to_char(g.scheduled_at at time zone 'Europe/Riga', 'DD Mon YYYY') || ' · #' || g.id) as name,
  coalesce('/players/' || p.slug, '/teams/' || t.slug, '/media/' || n.slug,
    '/games/' || g.id || '/live') as path`;

export async function audienceReport(q: z.infer<typeof reportQuery>) {
  const [calendar] = await db.execute<{ today: string; since: string | null }>(sql`
    select ${day}::text as today, least((select min(day) from site_traffic),
      (select min(day) from audience_daily))::text as since`);
  const { today, since } = calendar;
  const length = q.period === 'today' ? 1 : q.period === '7' ? 7 : 30;
  const to = q.to ?? today;
  const from = q.from ?? (q.period === 'all' ? since ?? today :
    new Date(Date.parse(to) - (length - 1) * 86400000).toISOString().slice(0, 10));
  const country = q.country ? sql`and country = ${q.country}` : sql``;
  const dates = sql`day between ${from}::date and ${to}::date`;
  // Legacy totals have no country, content ID or session. Preserve their
  // original date, source and section and keep them out of specific countries.
  const totals = sql`
    select day, country, source, section, views, visits from audience_daily where ${dates}
    union all
    select day, 'ZZ', source, section, views, visits from site_traffic where ${dates}`;
  const times = sql`at_time >= greatest(now() - interval '30 days',
      (${from}::date::timestamp at time zone 'Europe/Riga'))
    and at_time < ((${to}::date + 1)::timestamp at time zone 'Europe/Riga') ${country}`;

  const [traffic, countries, topics, sessions, topPlayers] = await Promise.all([
    db.execute(sql`
      select day::text, source, section, sum(views)::int as views, sum(visits)::int as visits
      from (${totals}) traffic where true ${country}
      group by day, source, section having sum(views) + sum(visits) > 0 order by day`),
    db.execute(sql`
      select country, sum(views)::int as views, sum(visits)::int as visits
      from (${totals}) traffic group by country order by visits desc, views desc, country`),
    db.execute(sql`
      select ${identity}, item.views, item.opens from (
        select section, target, detail, sum(views)::int as views, sum(opens)::int as opens
        from audience_daily where ${dates} ${country} and (target > 0 or detail <> '')
        group by section, target, detail
      ) item ${labels} order by item.views desc, item.opens desc, item.target`),
    db.execute(sql`
      with recent as (
        select visit, min(at_time) as started, max(at_time) as ended,
          count(*) filter (where is_page)::int as views, count(*)::int as actions,
          (count(*) over())::int as total
        from audience_events where ${times}
        group by visit order by max(at_time) desc, visit
        limit ${pageSize} offset ${q.page * pageSize}
      )
      select started, ended, views, actions, total,
        (select json_agg(row_to_json(step) order by step.at) from (
          select ${identity}, item.at_time as at, item.country, item.source, item.device, item.is_page as page
          from (select * from audience_events where visit = recent.visit and ${times}
            order by at_time, event limit 100) item ${labels}
        ) step) as steps
      from recent order by ended desc, visit`),
    db.execute(sql`
      select first_name as "firstName", last_name as "lastName", slug, profile_views::int as views
      from players where is_active and profile_views > 0 order by profile_views desc, id limit 10`),
  ]);

  // Never send the visit UUID or event UUID to the panel.
  return { today, since, from, to, traffic, countries, topics, topPlayers, sessions,
    sessionCount: sessions[0]?.total ?? 0, pageSize };
}
