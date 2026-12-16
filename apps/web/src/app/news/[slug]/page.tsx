import type { Metadata } from 'next';
import { cover, httpsLink, story } from '../posts';
import { Discussion } from './discussion';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { getI18n } from '@/lib/i18n/server';

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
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
  const { locale, messages: m } = await getI18n();
  const article = await story((await params).slug);
  if (!article) notFound();
  const image = cover(article);
  const media = httpsLink(article.mediaUrl);

  return (
    <div>
      <div className="bg-primary">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8 py-8">
          <Link href="/news" className="text-xs text-white/75 hover:text-white transition-colors mb-4 inline-block">
            &larr; {m.news.back}
          </Link>
          <div className="flex items-center gap-2 mb-3">
            <span className="inline-flex px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-accent/20 text-accent-bright">
              {m.news.badge}
            </span>
            <span className="text-xs text-white/75">
              {article.publishedAt
                ? new Date(article.publishedAt).toLocaleDateString(locale === 'lv' ? 'lv-LV' : 'en-US', { dateStyle: 'long', timeZone: 'Europe/Riga' })
                : ''}
            </span>
          </div>
          <h1 className="font-heading text-2xl sm:text-3xl font-bold text-white tracking-tight leading-snug break-words">
            {article.title}
          </h1>
        </div>
      </div>

      <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8 py-8">
        {image && <img src={image} alt={article.excerpt || article.title} referrerPolicy="no-referrer"
          className="mb-6 max-h-[80vh] w-full rounded-lg bg-surface-alt object-contain" />}
        {article.excerpt && <p className="mb-5 text-lg font-medium break-words text-text-muted">{article.excerpt}</p>}
        <article className="whitespace-pre-wrap break-words text-lg leading-relaxed">{article.content}</article>
        {media && <a className="mt-5 inline-block break-all font-semibold text-accent underline" href={media}
          target="_blank" rel="noopener noreferrer">{m.news.open} · {new URL(media).hostname} ↗</a>}
        <Discussion key={article.id} id={article.id} likes={article.likes} comments={article.comments}
          discussion={article.discussion} />
      </div>
    </div>
  );
}
