import type { FastifyInstance } from 'fastify';
import { and, count, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.js';
import { articles, articleLikes, articleComments, siteTraffic } from '../../db/schema/index.js';
import { postFields, positiveId } from '../../lib/media.js';

const id = z.number().int().positive().max(2147483647);
const event = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('visit'),
    source: z.enum(['Direct / unknown', 'Google', 'Bing', 'Facebook', 'Instagram', 'YouTube',
      'X', 'TikTok', 'LinkedIn', 'WhatsApp', 'Other referral']),
    section: z.enum(['home', 'teams', 'games', 'players', 'news', 'schedule', 'standings', 'junioriem',
      'stats', 'leaderboards', 'seasons', 'about', 'contact', 'other']),
    entry: z.boolean(),
    slug: z.string().regex(/^[A-Za-z0-9_-]{1,300}$/).optional(),
  }).strict(),
  z.object({ action: z.literal('like'), id, visitor: z.string().uuid(), liked: z.boolean() }).strict(),
  z.object({ action: z.literal('comment'), id, name: z.string().trim().min(1).max(48),
    message: z.string().trim().min(1).max(800) }).strict(),
]);

export async function articlesRoutes(app: FastifyInstance) {
  const published = eq(articles.isPublished, true);
  app.get('/', async () => db.select(postFields).from(articles).where(published)
    .orderBy(desc(articles.publishedAt), desc(articles.id)));

  app.get<{ Params: { id: string } }>('/:id/photo', async (request, reply) => {
    const [post] = await db.select({ photo: articles.photo }).from(articles)
      .where(and(published, eq(articles.id, positiveId(request.params.id))));
    if (!post?.photo) return reply.code(404).send({ message: 'Photo not found.' });
    return reply.type('image/jpeg').send(Buffer.from(post.photo, 'base64'));
  });

  app.get<{ Params: { slug: string } }>('/:slug', async (request, reply) => {
    const [post] = await db.select({ ...postFields, content: articles.content }).from(articles)
      .where(and(eq(articles.slug, request.params.slug), published));
    if (!post) return reply.code(404).send({ message: 'Post not found.' });
    const discussion = await db.select({ id: articleComments.id, name: articleComments.name,
      message: articleComments.message, createdAt: articleComments.createdAt }).from(articleComments)
      .where(and(eq(articleComments.articleId, post.id), eq(articleComments.approved, true)))
      .orderBy(desc(articleComments.id)).limit(100);
    return { ...post, discussion };
  });

  // One bounded endpoint for anonymous actions. The website also throttles each
  // client before forwarding, so visitors behind its private IP share this ceiling.
  let minute = 0;
  let counts = { visit: 0, like: 0, comment: 0 };
  app.post('/community', { bodyLimit: 8192 }, async (request, reply) => {
    const parsed = event.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ message: 'Invalid action.' });
    const data = parsed.data;
    const now = Math.floor(Date.now() / 60000);
    if (minute !== now) {
      minute = now;
      counts = { visit: 0, like: 0, comment: 0 };
    }
    const limits = { visit: 3000, like: 300, comment: 30 };
    if (++counts[data.action] > limits[data.action]) return reply.code(429).send({ message: 'Try again later.' });

    if (data.action === 'visit') {
      const { source, section, slug, entry } = data;
      if (slug && section !== 'news') return reply.code(400).send({ message: 'Invalid section.' });
      const recorded = await db.transaction(async tx => {
        if (slug) {
          const [post] = await tx.update(articles).set({ views: sql`${articles.views} + 1` })
            .where(and(published, eq(articles.slug, slug))).returning({ id: articles.id });
          if (!post) return false;
        }
        // Only aggregate counts persist. Avoid keeping any session IDs or raw URLs.
        await tx.insert(siteTraffic).values({
          day: sql`(now() at time zone 'Europe/Riga')::date`, section, source, views: 1, visits: Number(entry),
        }).onConflictDoUpdate({
          target: [siteTraffic.day, siteTraffic.section, siteTraffic.source],
          set: { views: sql`${siteTraffic.views} + 1`, visits: sql`${siteTraffic.visits} + ${Number(entry)}` },
        });
        return true;
      });
      return { recorded };
    }

    const result = await db.transaction(async tx => {
      const [post] = await tx.select({ id: articles.id }).from(articles)
        .where(and(published, eq(articles.id, data.id))).for('update');
      if (!post) return null;
      if (data.action === 'comment') {
        await tx.insert(articleComments).values({ articleId: post.id, name: data.name, message: data.message });
        return { pending: true };
      }
      const match = eq(articleLikes.articleId, post.id);
      if (data.liked) {
        await tx.insert(articleLikes).values({ articleId: post.id, visitor: data.visitor }).onConflictDoNothing();
      } else {
        await tx.delete(articleLikes).where(and(match, eq(articleLikes.visitor, data.visitor)));
      }
      const [total] = await tx.select({ likes: count() }).from(articleLikes).where(match);
      return total;
    });
    return result ?? reply.code(404).send({ message: 'Post not found.' });
  });
}
