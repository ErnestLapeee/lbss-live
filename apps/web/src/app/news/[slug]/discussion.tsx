'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Heart } from 'lucide-react';
import { community } from '@/lib/community';
import { useI18n } from '@/lib/i18n/locale-context';
import type { FullStory } from '../posts';

export function Discussion({ id, likes, comments, discussion }: Pick<FullStory, 'id' | 'likes' | 'comments' | 'discussion'>) {
  const { locale, messages: { news: m } } = useI18n();
  const [total, setTotal] = useState(likes);
  const [liked, setLiked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(false);
  const visitor = useRef('');
  const key = 'lbss:like:' + id;
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) || 'null');
      if (saved?.visitor) {
        visitor.current = saved.visitor;
        setLiked(saved.liked);
      }
    } catch { /* Likes remain available when storage is disabled. */ }
  }, [key]);

  async function toggle() {
    setBusy(true);
    setError(false);
    try {
      visitor.current ||= crypto.randomUUID();
      const state = { visitor: visitor.current, liked: !liked };
      // Keep the same per-post key if a response gets lost and the reader retries.
      try { localStorage.setItem(key, JSON.stringify({ ...state, liked })); } catch {}
      const result = await community<{ likes: number }>({ action: 'like', id, ...state });
      setLiked(state.liked);
      setTotal(result.likes);
      try { localStorage.setItem(key, JSON.stringify(state)); } catch {}
    } catch { setError(true); } finally { setBusy(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    setBusy(true);
    setError(false);
    setPending(false);
    try {
      await community({ action: 'comment', id, name: values.get('name'), message: values.get('message') });
      form.reset();
      setPending(true);
    } catch { setError(true); } finally { setBusy(false); }
  }

  return (
    <section className="mt-8 border-t border-border pt-5">
      <button type="button" disabled={busy} aria-pressed={liked} onClick={toggle}
        className="inline-flex items-center gap-2 rounded-full border border-border bg-white px-4 py-2 text-sm font-semibold hover:border-accent disabled:opacity-60">
        <Heart size={17} className={liked ? 'fill-rose-600 text-rose-600' : ''} aria-hidden />
        {liked ? m.unlike : m.like} · {total}
      </button>
      <h2 className="mt-8 mb-3 text-xl font-bold">{m.comments} ({comments})</h2>
      <form className="space-y-3 rounded-xl border border-border-light bg-white p-5 text-sm" onSubmit={submit}>
        <label className="block font-medium">{m.name}
          <input required name="name" maxLength={48} className="mt-1 block w-full rounded-md border border-border p-2" />
        </label>
        <label className="block font-medium">{m.reply}
          <textarea required name="message" rows={3} maxLength={800} className="mt-1 block w-full rounded-md border border-border p-2" />
        </label>
        <p className="text-xs text-text-muted">{m.notice}</p>
        <button disabled={busy} className="rounded-lg bg-accent px-4 py-2 font-semibold text-white disabled:opacity-60">{m.send}</button>
        {pending && <p role="status" className="text-live">{m.pending}</p>}
      </form>
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{m.failed}</p>}
      {comments > discussion.length && <p className="mt-5 text-xs text-text-muted">{m.latest}</p>}
      {discussion.map(comment => (
        <article key={comment.id} className="border-b border-border-light py-5 break-words">
          <strong>{comment.name}</strong>
          <time className="ml-3 text-xs text-text-faint" dateTime={comment.createdAt}>
            {new Date(comment.createdAt).toLocaleDateString(locale, { dateStyle: 'medium', timeZone: 'Europe/Riga' })}
          </time>
          <p className="mt-2 whitespace-pre-wrap text-sm">{comment.message}</p>
        </article>
      ))}
    </section>
  );
}
