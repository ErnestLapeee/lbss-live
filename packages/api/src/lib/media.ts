import { sql } from 'drizzle-orm';
import { articleComments, articleLikes, articles } from '../db/schema/index.js';

// Project just the metadata when listing posts, never photos or visitor IDs.
export const postFields = {
  id: articles.id, title: articles.title, slug: articles.slug, excerpt: articles.excerpt,
  publishedAt: articles.publishedAt, updatedAt: articles.updatedAt, views: articles.views,
  mediaUrl: articles.mediaUrl, coverImageUrl: articles.coverImageUrl,
  hasPhoto: sql<boolean>`${articles.photo} is not null`,
  likes: sql<number>`(select count(*)::int from ${articleLikes} where ${articleLikes.articleId} = ${articles.id})`,
  comments: sql<number>`(select count(*)::int from ${articleComments}
    where ${articleComments.articleId} = ${articles.id} and ${articleComments.approved})`,
};

export function positiveId(value: string) {
  return /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2147483647 ? Number(value) : 0;
}
