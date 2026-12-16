import { cache } from 'react';
import { apiFetch } from '@/lib/api';

export type Story = {
  id: number; slug: string; title: string; excerpt: string | null;
  coverImageUrl: string | null; hasPhoto: boolean; mediaUrl: string | null;
  publishedAt: string; updatedAt: string;
  likes: number; views: number; comments: number;
};

export type FullStory = Story & {
  content: string;
  discussion: { id: number; name: string; message: string; createdAt: string }[];
};

export function httpsLink(value?: string | null) {
  try {
    const url = new URL(value ?? '');
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch {}
  return null;
}

export function cover(post: Story) {
  if (!post.hasPhoto) return httpsLink(post.coverImageUrl);
  const api = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';
  return api + '/api/public/articles/' + post.id + '/photo?v=' + encodeURIComponent(post.updatedAt);
}

export const story = cache(async (slug: string) => {
  if (!/^[a-zA-Z0-9_-]{1,300}$/.test(slug)) return null;
  try {
    return await apiFetch<FullStory>('/api/public/articles/' + slug, { noCache: true });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('API error: 404')) return null;
    throw error;
  }
});
