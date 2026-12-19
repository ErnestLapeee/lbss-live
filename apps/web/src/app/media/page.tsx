import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { SHOW_MEDIA } from '@lbss/shared';
import Link from 'next/link';
import { Eye, Heart, MessageCircle } from 'lucide-react';
import { cover, type Story } from './posts';
import { apiFetch } from '@/lib/api';
import { PageHeader } from '@/components/ui/page-header';
import { getI18n } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  if (!SHOW_MEDIA) notFound();
  const { messages } = await getI18n();
  return { title: messages.media.title, description: messages.media.description };
}

export default async function MediaPage() {
  if (!SHOW_MEDIA) notFound();
  const { locale, messages: m } = await getI18n();
  const articles = await apiFetch<Story[]>('/api/public/articles', { noCache: true }).catch(() => null);

  return (
    <div>
      <PageHeader title={m.media.title} />
      <div className="mx-auto max-w-5xl px-4 py-4 sm:px-6 lg:px-10">
        {!articles ? <p role="alert">{m.media.unavailable}</p> : articles.length === 0 ? (
          <p className="py-6 text-center text-sm text-text-muted">{m.media.empty}</p>
        ) : (
          <ul className="divide-y divide-border-light">
            {articles.map(post => {
              const image = cover(post);
              return (
                <li key={post.id}>
                  <Link href={'/media/' + post.slug} prefetch={false}
                    className="group flex items-center gap-3 py-4 sm:gap-5">
                    {image && <img src={image} alt="" loading="lazy" referrerPolicy="no-referrer"
                      className="h-16 w-20 shrink-0 rounded object-cover sm:h-24 sm:w-36" />}
                    <div className="min-w-0 flex-1">
                      <time className="text-xs text-text-muted" dateTime={post.publishedAt}>
                        {new Date(post.publishedAt).toLocaleDateString(locale, { dateStyle: 'medium', timeZone: 'Europe/Riga' })}
                      </time>
                      <h2 className="mt-1 break-words font-bold leading-snug group-hover:text-accent sm:text-lg">{post.title}</h2>
                      {post.excerpt && <p className="mt-1 line-clamp-2 break-words text-sm text-text-muted">{post.excerpt}</p>}
                      <div className="mt-2 flex items-center gap-1 text-xs tabular-nums text-text-muted">
                        <Eye size={14} aria-hidden /><span className="sr-only">{m.media.views}</span>{post.views}
                        <Heart size={13} className="ml-3" aria-hidden /><span className="sr-only">{m.media.like}</span>{post.likes}
                        <MessageCircle size={13} className="ml-3" aria-hidden /><span className="sr-only">{m.media.comments}</span>{post.comments}
                      </div>
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
