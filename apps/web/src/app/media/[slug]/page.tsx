import type { Metadata } from 'next';
import { SHOW_MEDIA } from '@lbss/shared';
import { cover, httpsLink, story } from '../posts';
import { ViewCount } from '@/components/view-count';
import { Discussion } from './discussion';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { getI18n } from '@/lib/i18n/server';

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  if (!SHOW_MEDIA) notFound();
  const { slug } = await params;
  const article = await story(slug);
  if (!article) return {};
  const image = cover(article);
  return {
    title: article.title,
    description: article.excerpt ?? undefined,
    openGraph: { type: 'article', title: article.title, description: article.excerpt ?? undefined,
      images: image ? [image] : [], publishedTime: article.publishedAt },
  };
}

export default async function ArticlePage({ params }: Props) {
  if (!SHOW_MEDIA) notFound();
  const { locale, messages: m } = await getI18n();
  const article = await story((await params).slug);
  if (!article) notFound();
  const image = cover(article);
  const media = httpsLink(article.mediaUrl);

  return (
    <div>
      <div className="mx-auto max-w-3xl px-4 py-6 sm:px-6">
        <div className="mb-4 flex items-center justify-between gap-3 border-b border-border-light pb-3 text-sm">
          <Link href="/media" className="font-semibold text-accent hover:underline">&larr; {m.media.title}</Link>
          <time className="ml-auto text-right text-text-muted" dateTime={article.publishedAt}>
            {new Date(article.publishedAt).toLocaleDateString(locale, { dateStyle: 'long', timeZone: 'Europe/Riga' })}
          </time>
          <ViewCount kind="media" key={article.id} id={article.id} initialCount={article.views} />
        </div>
        <h1 className="mb-4 break-words text-2xl font-bold leading-snug tracking-tight sm:text-3xl">{article.title}</h1>
        {image && <img src={image} alt={article.excerpt || article.title} referrerPolicy="no-referrer"
          className="mb-6 max-h-[80vh] w-full rounded bg-surface-alt object-contain" />}
        {article.excerpt && <p className="mb-4 font-medium break-words text-text-muted">{article.excerpt}</p>}
        <article className="whitespace-pre-wrap break-words leading-relaxed">{article.content}</article>
        {media && <a className="mt-5 inline-block break-all font-semibold text-accent underline" href={media}
          target="_blank" rel="noopener noreferrer">{m.media.open} · {new URL(media).hostname} ↗</a>}
        <Discussion key={article.id} id={article.id} likes={article.likes} comments={article.comments}
          discussion={article.discussion} />
      </div>
    </div>
  );
}
