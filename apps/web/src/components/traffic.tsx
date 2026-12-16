'use client';

import { VISITOR_ANALYTICS } from '@lbss/shared';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { community, consentKey, forgetSession, visitEvent } from '@/lib/community';
import { useI18n } from '@/lib/i18n/locale-context';

const change = 'lbss:report-tab';

// Report changes within a screen separately from the initial navigation.
export function useTrafficTab(tab: string) {
  const path = usePathname();
  const previous = useRef({ path, tab });
  useEffect(() => {
    if (!VISITOR_ANALYTICS) return;
    const before = previous.current;
    previous.current = { path, tab };
    if (before.path === path && before.tab !== tab) {
      window.dispatchEvent(new CustomEvent(change, { detail: { path, tab } }));
    }
  }, [path, tab]);
}

type Choice = 'yes' | 'no' | 'ask';
function choice(): Choice {
  try {
    const value = localStorage.getItem(consentKey);
    return value === 'yes' || value === 'no' ? value : 'ask';
  } catch { return 'ask'; }
}

export function Traffic() {
  const path = usePathname();
  const { locale } = useI18n();
  const lv = locale === 'lv';
  const [open, setOpen] = useState(false);
  const [preference, setPreference] = useState<Choice>();
  const opted = useRef(false);
  const sent = useRef(false);
  useEffect(() => {
    const current = choice();
    opted.current = current === 'yes';
    setPreference(current);
    function sync(e: StorageEvent) {
      if (e.key !== consentKey && e.key !== null) return;
      const next = choice();
      opted.current = next === 'yes';
      if (!opted.current) forgetSession();
      setPreference(next);
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  function share(allow: boolean) {
    if (allow && !opted.current && sent.current) {
      // Attach the page where the reader opted in without recounting its view.
      void community(visitEvent(path, document.referrer, location.origin, Date.now(), true, undefined, true)).catch(() => {});
    }
    if (!allow) forgetSession();
    opted.current = allow;
    const next = allow ? 'yes' : 'no';
    try { localStorage.setItem(consentKey, next); } catch {}
    setPreference(next);
    setOpen(false);
  }

  useEffect(() => {
    sent.current = false;
    let timer: ReturnType<typeof setTimeout>;
    let tabTimer: ReturnType<typeof setTimeout>;
    function record(tab?: string) {
      if (document.visibilityState !== 'visible') return;
      if (!tab && sent.current) return;
      if (!tab) sent.current = true;
      void community(visitEvent(path, document.referrer, location.origin, Date.now(), opted.current, tab)).catch(() => {});
    }
    function schedule() {
      clearTimeout(timer);
      if (!sent.current && document.visibilityState === 'visible') timer = setTimeout(() => record(), 300);
    }
    function onTab(event: Event) {
      const item = (event as CustomEvent<{ path: string; tab: string }>).detail;
      if (item?.path !== path) return;
      clearTimeout(tabTimer);
      tabTimer = setTimeout(() => record(item.tab), 350);
    }
    schedule();
    document.addEventListener('visibilitychange', schedule);
    window.addEventListener(change, onTab);
    return () => {
      clearTimeout(timer);
      clearTimeout(tabTimer);
      document.removeEventListener('visibilitychange', schedule);
      window.removeEventListener(change, onTab);
    };
  }, [path]);

  if (!preference) return null;
  return (
    <aside className="px-4 py-3 text-center text-xs text-text-muted">
      <button type="button" className="underline" aria-expanded={open} onClick={() => setOpen(!open)}>
        {lv ? 'Apmeklējumu statistikas iestatījumi' : 'Visitor analytics settings'}
      </button>
      {open && <div className="mx-auto mt-3 max-w-lg space-y-3">
        <p className="leading-relaxed">
          {lv ? 'Skaitām skatījumus pēc valsts, statistikā nesaglabājot IP adreses. Ja atļauj, administratori 30 dienas redzēs arī šī apmeklējuma lapu un cilņu secību, laiku, ekrāna izmēra grupu un avotu.'
            : 'We count views by country without storing IP addresses in analytics. If you allow session details, admins can see your page and tab history, times, screen size category and referral source for 30 days.'}
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          {[false, true].map(allow => <button key={String(allow)} type="button" className="rounded-lg border border-border px-3 py-2 text-sm font-medium hover:border-accent"
            aria-pressed={allow ? preference === 'yes' : preference !== 'yes'} onClick={() => share(allow)}>
            {allow ? (lv ? 'Atļaut' : 'Allow session details') : (lv ? 'Tikai kopsavilkums' : 'Totals only')}
          </button>)}
        </div>
      </div>}
    </aside>
  );
}
