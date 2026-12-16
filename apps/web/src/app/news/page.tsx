import type { Metadata } from 'next';
import Link from 'next/link';
import { Eye, Heart, MessageCircle } from 'lucide-react';
import { cover, type Story } from './posts';
import { apiFetch } from '@/lib/api';
import { PageHeader } from '@/components/ui/page-header';
import { getI18n } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const { messages } = await getI18n();
  return { title: messages.news.title, description: messages.news.description };
}

export default async function NewsPage() {
  const { locale, messages: m } = await getI18n();
  const articles = await apiFetch<Story[]>('/api/public/articles', { noCache: true }).catch(() => null);

  return (
    <div>
      <PageHeader title={m.news.title} />
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
        {!articles ? <p role="alert">{m.news.unavailable}</p> : articles.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border bg-surface-alt p-12 text-center">
            <p className="text-text-muted text-lg font-medium">{m.news.empty}</p>
            <p className="text-text-faint text-sm mt-2">{m.news.emptyHint}</p>
          </div>
        ) : (
          <div className="grid items-stretch gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {articles.map((post) => {
              const image = cover(post);
              return (
                <Link key={post.id} href={'/news/' + post.slug} prefetch={false}
                  className="group flex min-w-0 flex-col overflow-hidden rounded-xl border border-border-light bg-white transition hover:border-accent hover:shadow-md">
                  {image && <img src={image} alt="" loading="lazy" referrerPolicy="no-referrer"
                    className="aspect-video w-full object-cover" />}
                  <div className="flex flex-1 flex-col p-5">
                    <time className="text-xs font-semibold text-accent" dateTime={post.publishedAt}>
                      {new Date(post.publishedAt).toLocaleDateString(locale, { dateStyle: 'long', timeZone: 'Europe/Riga' })}
                    </time>
                    <h2 className="my-2 text-xl font-bold leading-snug break-words group-hover:text-accent">{post.title}</h2>
                    {post.excerpt && <p className="mb-3 line-clamp-3 text-sm text-text-muted break-words">{post.excerpt}</p>}
                    <div className="mt-auto flex items-center gap-1.5 pt-4 text-xs tabular-nums text-text-faint">
                      <Eye size={15} aria-hidden /><span className="sr-only">{m.news.views}</span>{post.views}
                      <Heart size={14} className="ml-3" aria-hidden /><span className="sr-only">{m.news.like}</span>{post.likes}
                      <MessageCircle size={14} className="ml-3" aria-hidden /><span className="sr-only">{m.news.comments}</span>{post.comments}
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
