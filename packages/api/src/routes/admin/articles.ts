import type { FastifyInstance } from 'fastify';
import { and, desc, eq, gt, gte, sql } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import { db } from '../../db/index.js';
import { articles, articleComments, players, siteTraffic } from '../../db/schema/index.js';
import { postFields, positiveId } from '../../lib/media.js';
import { slugify } from '../../utils/slugify.js';

const https = z.string().trim().url().refine(value => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch { return false; }
}, 'Use an HTTPS link.');

const fields = z.object({
  title: z.string().trim().min(1).max(300),
  content: z.string().trim().max(50000).default(''),
  excerpt: z.string().trim().max(500).nullish(),
  mediaUrl: z.string().max(2000).pipe(https).nullish(),
  coverImageUrl: z.string().max(500).pipe(https).nullish(),
  photo: z.string().max(240000).regex(/^\/9j\/[A-Za-z0-9+/]+={0,2}$/)
    .refine(value => Buffer.from(value, 'base64').subarray(-2).toString('hex') === 'ffd9', 'Invalid JPEG.').nullish(),
  isPublished: z.boolean().optional(),
}).strict();

type Id = { Params: { id: string } };
const hasContent = (post: z.infer<typeof fields>) =>
  Boolean(post.content || post.photo || post.mediaUrl || post.coverImageUrl);

export async function adminArticlesRoutes(app: FastifyInstance) {
  app.addHook('preHandler', async (request, reply) => {
    if (request.user?.role !== 'admin') return reply.code(403).send({ message: 'Administrator access required.' });
  });

  app.get('/', async () => db.select({
    ...postFields, isPublished: articles.isPublished,
    pending: sql<number>`(select count(*)::int from ${articleComments}
      where ${articleComments.articleId} = ${articles.id} and not ${articleComments.approved})`,
  }).from(articles).orderBy(desc(articles.updatedAt), desc(articles.id)));

  app.get('/analytics', async () => {
    const today = sql`(now() at time zone 'Europe/Riga')::date`;
    const [traffic, topPlayers, [calendar]] = await Promise.all([
      db.select().from(siteTraffic).where(gte(siteTraffic.day, sql`${today} - 29`)),
      db.select({ firstName: players.firstName, lastName: players.lastName, slug: players.slug,
        views: players.profileViews }).from(players)
        .where(and(eq(players.isActive, true), gt(players.profileViews, 0)))
        .orderBy(desc(players.profileViews), players.id).limit(10),
      db.select({ today: sql<string>`${today}::text`, since: sql<string | null>`min(${siteTraffic.day})::text` }).from(siteTraffic),
    ]);
    return { traffic, topPlayers, ...calendar };
  });

  app.get<Id>('/:id', async (request, reply) => {
    const [article] = await db.select().from(articles).where(eq(articles.id, positiveId(request.params.id)));
    return article ?? reply.code(404).send({ message: 'Post not found.' });
  });

  app.post('/', async (request, reply) => {
    const data = fields.safeParse(request.body);
    if (!data.success) return reply.code(400).send({ message: data.error.issues[0].message });
    if (!hasContent(data.data)) return reply.code(400).send({ message: 'Add text, a photo or a media link.' });
    const base = slugify(data.data.title) || 'post';
    const [article] = await db.insert(articles).values({
      ...data.data, slug: base.slice(0, 285) + '-' + nanoid(8),
      authorId: request.user!.id, publishedAt: data.data.isPublished ? new Date() : null,
    }).returning({ id: articles.id, slug: articles.slug });
    return reply.code(201).send(article);
  });

  app.put<Id>('/:id', async (request, reply) => {
    const data = fields.partial().safeParse(request.body);
    if (!data.success) return reply.code(400).send({ message: data.error.issues[0].message });
    return db.transaction(async tx => {
      const match = eq(articles.id, positiveId(request.params.id));
      const [old] = await tx.select().from(articles).where(match).for('update');
      if (!old) return reply.code(404).send({ message: 'Post not found.' });
      if (!hasContent({ ...old, isPublished: Boolean(old.isPublished), ...data.data })) {
        return reply.code(400).send({ message: 'Add text, a photo or a media link.' });
      }
      // Preserve shared links and the first publication date across edits.
      const [post] = await tx.update(articles).set({
        ...data.data, updatedAt: new Date(),
        publishedAt: old.publishedAt ?? (data.data.isPublished ? new Date() : null),
      }).where(match).returning({ id: articles.id, slug: articles.slug });
      return post;
    });
  });

  app.post<Id>('/:id/publish', async (request, reply) => {
    const [article] = await db.update(articles).set({
      isPublished: true, publishedAt: sql`coalesce(${articles.publishedAt}, now())`, updatedAt: new Date(),
    }).where(eq(articles.id, positiveId(request.params.id))).returning();
    return article ?? reply.code(404).send({ message: 'Post not found.' });
  });

  app.delete<Id>('/:id', async (request, reply) => {
    const [post] = await db.delete(articles).where(eq(articles.id, positiveId(request.params.id)))
      .returning({ id: articles.id });
    return post ?? reply.code(404).send({ message: 'Post not found.' });
  });

  app.get<Id & { Querystring: { page?: string } }>('/:id/comments', async request => {
    const page = Math.min(positiveId(request.query.page ?? ''), 100000);
    return db.select().from(articleComments).where(eq(articleComments.articleId, positiveId(request.params.id)))
      .orderBy(articleComments.approved, desc(articleComments.id)).limit(50).offset(page * 50);
  });

  app.post<Id>('/comments/:id/approve', async (request, reply) => {
    const [comment] = await db.update(articleComments).set({ approved: true })
      .where(eq(articleComments.id, positiveId(request.params.id))).returning({ id: articleComments.id });
    return comment ?? reply.code(404).send({ message: 'Comment not found.' });
  });

  app.delete<Id>('/comments/:id', async (request, reply) => {
    const [comment] = await db.delete(articleComments).where(eq(articleComments.id, positiveId(request.params.id)))
      .returning({ id: articleComments.id });
    return comment ?? reply.code(404).send({ message: 'Comment not found.' });
  });
}
