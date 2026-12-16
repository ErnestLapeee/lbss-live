import { and, eq, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.js';
import { articles, audienceDaily, audienceEvents, games, players, teams } from '../db/schema/index.js';

const stats = ['batting', 'pitching', 'fielding', 'batting-contact', 'pitching-contact', 'infield', 'outfield'];
const screens: Record<string, string[]> = {
  stats: [...stats, 'legend', 'hit-locations'],
  junioriem: [...stats, 'standings', 'schedule'],
  games: ['plays', 'boxscore', 'pitching'],
  players: ['batting', 'pitching', 'fielding', 'gamelog', 'spraychart', 'honors'],
};

export const visitSchema = z.object({
  action: z.literal('visit'),
  source: z.enum(['Direct / unknown', 'Google', 'Bing', 'Facebook', 'Instagram', 'YouTube',
    'X', 'TikTok', 'LinkedIn', 'WhatsApp', 'Other referral']),
  section: z.enum(['home', 'teams', 'games', 'players', 'news', 'schedule', 'standings', 'junioriem',
    'stats', 'leaderboards', 'seasons', 'about', 'contact', 'other']),
  entry: z.boolean(),
  slug: z.string().regex(/^[A-Za-z0-9_-]{1,300}$/).optional(),
  game: z.number().int().positive().max(2147483647).optional(),
  detail: z.string().min(1).max(32).optional(),
  tab: z.literal(true).optional(),
  visit: z.string().uuid().optional(),
  event: z.string().uuid().optional(),
  device: z.enum(['Small', 'Medium', 'Large']).optional(),
  attach: z.literal(true).optional(),
}).strict();

type Visit = z.infer<typeof visitSchema>;

export function validVisit(v: Visit) {
  if (v.slug && !['teams', 'players', 'news'].includes(v.section)) return false;
  if (v.game && v.section !== 'games') return false;
  if (v.detail && !screens[v.section]?.includes(v.detail)) return false;
  if (v.tab && (!v.detail || v.attach)) return false;
  if (Boolean(v.visit) !== Boolean(v.event) || Boolean(v.visit) !== Boolean(v.device)) return false;
  return !v.attach || Boolean(v.visit);
}

// Active sessions can only be read for the most recent 30 days. Run cleanup
// independently of traffic, including after downtime, without exporting paths.
export async function expirePaths() {
  await db.delete(audienceEvents).where(lt(audienceEvents.at, sql`now() - interval '30 days'`));
}

export async function recordVisit(v: Visit, region: unknown) {
  const country = typeof region === 'string' && /^[A-Z]{2}$/.test(region) ? region : 'ZZ';
  const { source, section, slug, detail = '' } = v;
  return db.transaction(async tx => {
    let target = 0;
    if (slug || v.game) {
      // Only a known public entity ID survives. Never save arbitrary paths,
      // names, query strings, user agents or network addresses.
      const [row] = section === 'players'
        ? await tx.select({ id: players.id }).from(players).where(and(eq(players.slug, slug!), eq(players.isActive, true)))
        : section === 'teams'
          ? await tx.select({ id: teams.id }).from(teams).where(and(eq(teams.slug, slug!), eq(teams.isActive, true)))
          : section === 'games'
            ? await tx.select({ id: games.id }).from(games).where(eq(games.id, v.game!))
            : await tx.select({ id: articles.id }).from(articles)
              .where(and(eq(articles.slug, slug!), eq(articles.isPublished, true))).for('update');
      if (!row) return false;
      target = row.id;
    }

    const metrics = { country, source, section, target, detail };
    if (v.visit && v.event && v.device) {
      const [saved] = await tx.insert(audienceEvents).values({
        ...metrics, event: v.event, visit: v.visit, device: v.device, isPage: !v.tab,
      }).onConflictDoNothing().returning({ event: audienceEvents.event });
      if (!saved || v.attach) return true;
    }
    if (section === 'news' && target) {
      await tx.update(articles).set({ views: sql`${articles.views} + 1` }).where(eq(articles.id, target));
    }
    const a = audienceDaily;
    const views = v.tab ? 0 : 1;
    const visits = Number(v.entry);
    await tx.insert(a).values({
      ...metrics, day: sql`(now() at time zone 'Europe/Riga')::date`, views, visits, opens: 1,
    }).onConflictDoUpdate({
      target: [a.day, a.country, a.source, a.section, a.target, a.detail],
      set: { views: sql`${a.views} + ${views}`, visits: sql`${a.visits} + ${visits}`, opens: sql`${a.opens} + 1` },
    });
    return true;
  });
}
