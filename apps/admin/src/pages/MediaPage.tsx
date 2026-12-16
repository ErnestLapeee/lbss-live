import { VISITOR_ANALYTICS } from '@lbss/shared';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiDelete, apiGet, apiPost, apiPut } from '@/lib/api';
import { publicWebOrigin } from '@/lib/obs-overlay';
import { postPhoto } from '@/lib/post-photo';

type Summary = {
  id: number; slug: string; title: string; isPublished: boolean; updatedAt: string;
  views: number; likes: number; comments: number; pending: number;
};
type Draft = {
  id?: number; title: string; excerpt: string | null; content: string; photo: string | null;
  coverImageUrl: string | null; mediaUrl: string | null; isPublished: boolean;
};
type Comment = { id: number; name: string; message: string; approved: boolean; createdAt: string };
const empty: Draft = { title: '', excerpt: '', content: '', photo: null, coverImageUrl: null, mediaUrl: null, isPublished: false };
const base = '/admin/articles';
const blue = 'rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white hover:bg-accent-light disabled:opacity-50';
const white = 'rounded-lg border border-border bg-white px-3 py-2 text-sm font-semibold hover:bg-surface-alt disabled:opacity-50';
const danger = 'rounded-lg border border-red-300/60 bg-white px-3 py-2 text-sm font-semibold text-red-700 hover:bg-red-500/10 disabled:opacity-50';
const field = 'mt-1 block w-full rounded-lg border border-border bg-white p-2.5 font-normal focus:outline-accent';
const dated = (when: string) => new Date(when).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const message = (err: unknown) => err instanceof Error ? err.message : 'Something went wrong. Please try again.';
function confirmDelete(title: string) {
  const name = title.trim() || 'this post';
  return window.confirm(`Delete "${name}"? This permanently removes the post, its photo, likes and comments.`);
}

function Editor({ initial, close }: { initial: Draft; close: (status?: string) => void }) {
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  function change(fields: Partial<Draft>) {
    setDraft(old => ({ ...old, ...fields }));
  }
  async function upload(file: File) {
    setError('');
    setBusy(true);
    try { change({ photo: await postPhoto(file), coverImageUrl: null }); }
    catch (err) { setError(message(err)); }
    finally { setBusy(false); }
  }
  async function save(publish: boolean) {
    const { id, title, content, photo, coverImageUrl, mediaUrl, excerpt } = draft;
    if (!title.trim() || !(content.trim() || photo || coverImageUrl || mediaUrl?.trim())) {
      setError('Add a title and at least one of text, photo or a media link.');
      return;
    }
    if (initial.isPublished && !publish && !window.confirm('Move this post to drafts and hide it from the public website?')) return;
    setBusy(true);
    setError('');
    try {
      const payload = {
        title, content, photo, coverImageUrl, mediaUrl: mediaUrl?.trim() || null,
        excerpt: excerpt?.trim() || null, isPublished: publish,
      };
      if (id) await apiPut(base + '/' + id, payload);
      else await apiPost(base, payload);
      close(publish ? 'Published.' : 'Draft saved.');
    } catch (err) { setError(message(err)); setBusy(false); }
  }
  async function remove() {
    if (!draft.id || !confirmDelete(draft.title)) return;
    setBusy(true);
    setError('');
    try {
      await apiDelete(base + '/' + draft.id);
      close('Post deleted.');
    } catch (err) { setError(message(err)); setBusy(false); }
  }

  return (
    <form className="mx-auto max-w-3xl space-y-5" onSubmit={event => event.preventDefault()}>
      <h1 className="text-2xl font-bold">{draft.id ? 'Edit post' : 'New post'}</h1>
      <fieldset disabled={busy} className="min-w-0 space-y-4 rounded-lg border border-border-light bg-white p-4 sm:p-5 text-sm font-semibold">
        <label className="block">Title
          <input required className={field} maxLength={300} value={draft.title} onChange={e => change({ title: e.target.value })} />
        </label>
        <label className="block">Summary
          <textarea className={field} rows={2} maxLength={500} value={draft.excerpt ?? ''} onChange={e => change({ excerpt: e.target.value })} />
        </label>
        <label className="block">Article
          <textarea className={field} rows={9} maxLength={50000} value={draft.content} onChange={e => change({ content: e.target.value })} />
        </label>
        <div className="border-t border-border-light pt-4">
          <label className="block">Photo
            <input type="file" accept="image/jpeg,image/png,image/webp" className="mt-2 block w-full text-sm font-normal file:mr-3 file:rounded-md file:bg-surface-alt file:px-3 file:py-2 file:font-semibold"
              onChange={e => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void upload(file);
              }} />
          </label>
          {(draft.photo || draft.coverImageUrl) && <div className="mt-4">
            <img className="mb-2 max-h-64 max-w-full rounded-lg" alt="Photo preview" referrerPolicy="no-referrer"
              src={draft.photo ? 'data:image/jpeg;base64,' + draft.photo : draft.coverImageUrl ?? undefined} />
            <button type="button" className="text-red-700" onClick={() => change({ photo: null, coverImageUrl: null })}>Remove photo</button>
          </div>}
        </div>
        <label className="block">Media URL
          <input type="url" maxLength={2000} placeholder="https://" className={field} value={draft.mediaUrl ?? ''}
            onChange={e => change({ mediaUrl: e.target.value })} />
        </label>
        {error && <p role="alert" className="text-red-700">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={blue} onClick={() => save(true)}>{initial.isPublished ? 'Update live post' : 'Publish'}</button>
          <button type="button" className={white} onClick={() => save(false)}>{initial.isPublished ? 'Move to drafts' : 'Save draft'}</button>
          <button type="button" className={white} onClick={() => {
            if (draft === initial || window.confirm('Discard unsaved changes?')) close();
          }}>Cancel</button>
          {draft.id && <button type="button" className={danger + ' sm:ml-auto'} onClick={() => void remove()}>Delete post</button>}
          {busy && <span role="status" className="self-center text-text-faint">Working…</span>}
        </div>
      </fieldset>
    </form>
  );
}

function Moderation({ post, refresh }: { post: Summary; refresh: () => void }) {
  const [rows, setRows] = useState<Comment[]>();
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setRows(undefined);
    setError('');
    apiGet<Comment[]>(base + '/' + post.id + '/comments?page=' + page).then(data => {
      if (active) setRows(data);
    }).catch(err => { if (active) setError(message(err)); });
    return () => { active = false; };
  }, [page, post]);
  async function moderate(id: number, approve: boolean) {
    if (!approve && !window.confirm('Permanently remove this comment?')) return;
    const url = base + '/comments/' + id;
    setBusy(true);
    try {
      if (approve) await apiPost(url + '/approve', {});
      else await apiDelete(url);
      setPage(0);
      refresh();
    } catch (err) { setError(message(err)); }
    finally { setBusy(false); }
  }
  return (
    <div className="divide-y divide-border-light border-t border-border-light bg-surface-alt px-4 py-2 text-sm">
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {!rows && !error && <p>Loading comments…</p>}
      {!rows?.length && rows && <p>No comments.</p>}
      {rows?.map(row => <div key={row.id} className="py-3 break-words">
        <p><strong>{row.name}</strong> · {dated(row.createdAt)} · {row.approved ? 'Approved' : 'Awaiting review'}</p>
        <p className="my-3 whitespace-pre-wrap">{row.message}</p>
        {!row.approved && <button className={blue} disabled={busy} onClick={() => moderate(row.id, true)}>Approve</button>}
        <button className="px-3 py-2 font-semibold text-red-700" disabled={busy} onClick={() => moderate(row.id, false)}>Remove</button>
      </div>)}
      {page > 0 && <button className={white} disabled={busy} onClick={() => setPage(page - 1)}>Previous</button>}
      {post.comments + post.pending > (page + 1) * 50 && <button className={white} disabled={busy} onClick={() => setPage(page + 1)}>Next</button>}
    </div>
  );
}

export function MediaPage() {
  const [posts, setPosts] = useState<Summary[]>();
  const [editing, setEditing] = useState<Draft>();
  const [open, setOpen] = useState<number>();
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [deleting, setDeleting] = useState<number>();
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision(n => n + 1);
  useEffect(() => {
    let active = true;
    setError('');
    apiGet<Summary[]>(base).then(data => {
      if (active) setPosts(data);
    }).catch(err => { if (active) setError(message(err)); });
    return () => { active = false; };
  }, [revision]);
  async function edit(id: number) {
    setLoading(true);
    setStatus('');
    setError('');
    try { setEditing(await apiGet<Draft>(base + '/' + id)); }
    catch (err) { setError(message(err)); }
    finally { setLoading(false); }
  }
  async function remove(post: Summary) {
    if (!confirmDelete(post.title)) return;
    setDeleting(post.id);
    setError('');
    setStatus('');
    try {
      await apiDelete(base + '/' + post.id);
      setPosts(rows => rows?.filter(row => row.id !== post.id));
      if (open === post.id) setOpen(undefined);
      setStatus('Post deleted.');
      refresh();
    } catch (err) { setError(message(err)); }
    finally { setDeleting(undefined); }
  }
  if (editing) return <Editor initial={editing} close={notice => {
    setEditing(undefined);
    setStatus(notice ?? '');
    if (notice) refresh();
  }} />;

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">Media</h1>
        <div className="flex gap-2">
          <button className={white} onClick={refresh}>Refresh</button>
          <button className={blue} disabled={loading} onClick={() => setEditing(empty)}>+ New post</button>
        </div>
      </div>
      {status && <p role="status" className="text-sm font-semibold text-live">{status}</p>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {!posts && !error && <p>Loading posts…</p>}
      {posts?.length === 0 && <p className="text-sm text-text-muted">No posts yet.</p>}
      {posts && posts.length > 0 && <div className="divide-y divide-border-light rounded-lg border border-border bg-white">
        {posts.map(post => <section key={post.id}>
          <div className="flex flex-wrap items-center justify-between gap-4 p-4">
            <div className="min-w-0 flex-1 basis-60">
              <p className="text-xs text-text-faint">
                <strong className={post.isPublished ? 'text-live' : 'text-text-muted'}>{post.isPublished ? 'Published' : 'Draft'}</strong>
                {' · Edited ' + dated(post.updatedAt)}
              </p>
              <h2 className="mt-1 break-words text-lg font-bold">{post.title}</h2>
              {post.isPublished && <a className="text-sm font-medium text-accent" target="_blank" rel="noreferrer"
                href={publicWebOrigin() + '/media/' + post.slug}>View on site ↗</a>}
            </div>
            <dl className="flex gap-5">
              {[['Views', post.views], ['Likes', post.likes], ['Comments', post.comments]].map(([label, count]) =>
                <div key={label}><dt className="text-xs text-text-faint">{label}</dt><dd className="text-lg font-bold tabular-nums">{count}</dd></div>)}
            </dl>
            <div className="flex flex-wrap gap-2">
              <button className={white} disabled={loading || deleting === post.id} onClick={() => edit(post.id)}>Edit</button>
              <button className={danger} disabled={loading || deleting != null} onClick={() => void remove(post)}>
                {deleting === post.id ? 'Deleting…' : 'Delete'}
              </button>
              <button aria-expanded={open === post.id} className={post.pending ? blue : white}
                onClick={() => setOpen(open === post.id ? undefined : post.id)}>
                {open === post.id ? 'Close' : post.pending ? 'Review (' + post.pending + ')' : 'Comments'}
              </button>
            </div>
          </div>
          {open === post.id && <Moderation post={post} refresh={refresh} />}
        </section>)}
      </div>}
      <div className="flex flex-wrap justify-between gap-3 text-sm font-semibold text-accent">
        <a href={publicWebOrigin() + '/media'} target="_blank" rel="noreferrer">Open Media ↗</a>
        {VISITOR_ANALYTICS && <Link to="/analytics">Website analytics →</Link>}
      </div>
    </div>
  );
}
