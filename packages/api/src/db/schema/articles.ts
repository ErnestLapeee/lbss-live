import {
  pgTable,
  serial,
  primaryKey, date, bigint, uuid, index,
  integer,
  varchar,
  text,
  boolean,
  timestamp,
} from 'drizzle-orm/pg-core';
import { users } from './users.js';

export const articles = pgTable('articles', {
  id: serial('id').primaryKey(),
  title: varchar('title', { length: 300 }).notNull(),
  slug: varchar('slug', { length: 300 }).notNull().unique(),
  content: text('content').notNull(),
  excerpt: text('excerpt'),
  coverImageUrl: varchar('cover_image_url', { length: 500 }),
  photo: text('photo'),
  mediaUrl: varchar('media_url', { length: 2000 }),
  views: bigint('views', { mode: 'number' }).notNull().default(0),
  authorId: integer('author_id').references(() => users.id),
  isPublished: boolean('is_published').default(false),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
});

export const siteTraffic = pgTable('site_traffic', {
  day: date('day').notNull(),
  section: varchar('section', { length: 32 }).notNull(),
  source: varchar('source', { length: 32 }).notNull(),
  views: integer('views').notNull().default(0),
  visits: integer('visits').notNull().default(0),
}, t => [primaryKey({ columns: [t.day, t.section, t.source] })]);

export const articleLikes = pgTable('article_likes', {
  articleId: integer('article_id').notNull().references(() => articles.id, { onDelete: 'cascade' }),
  visitor: uuid('visitor').notNull(),
}, t => [primaryKey({ columns: [t.articleId, t.visitor] })]);

export const articleComments = pgTable('article_comments', {
  id: serial('id').primaryKey(),
  articleId: integer('article_id').notNull().references(() => articles.id, { onDelete: 'cascade' }),
  name: varchar('name', { length: 48 }).notNull(),
  message: varchar('message', { length: 800 }).notNull(),
  approved: boolean('approved').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [index('article_comments_post_idx').on(t.articleId, t.approved, t.id)]);
