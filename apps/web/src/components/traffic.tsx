'use client';

import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { community, visitEvent } from '@/lib/community';

export function Traffic() {
  const path = usePathname();
  useEffect(() => {
    // Count once per visible navigation. Ignore prefetch, hidden tabs and
    // transient renders. No third-party analytics script or tracking cookie.
    let sent = false;
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      clearTimeout(timer);
      if (sent || document.visibilityState !== 'visible') return;
      timer = setTimeout(() => {
        if (document.visibilityState !== 'visible') return;
        sent = true;
        const event = visitEvent(path, document.referrer, location.origin, Date.now());
        void community(event).catch(() => {});
      }, 300);
    }
    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [path]);
  return null;
}
