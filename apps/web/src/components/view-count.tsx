'use client';

import { Eye } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useI18n } from '@/lib/i18n/locale-context';
import { recordMediaView, recordProfileView } from '@/lib/view-counts';

export function ViewCount({ kind, id, initialCount }: { kind: 'profile' | 'media'; id: number; initialCount: number }) {
  const { locale, messages } = useI18n();
  const [count, setCount] = useState(initialCount);
  useEffect(() => {
    let active = true;
    function onVisible() {
      if (document.visibilityState !== 'visible') return;
      document.removeEventListener('visibilitychange', onVisible);
      const record = kind === 'profile' ? recordProfileView : recordMediaView;
      void record(id).then(total => {
        if (active && total != null) setCount(total);
      }).catch(() => { /* Keep the server-rendered total when offline. */ });
    }
    document.addEventListener('visibilitychange', onVisible);
    onVisible();
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [id, kind]);

  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-sm text-text-muted">
      <Eye aria-hidden="true" size={16} className="text-accent" />
      <span className="sr-only">{kind === 'profile' ? messages.players.profileViews : messages.media.views}</span>
      <strong className="font-semibold tabular-nums text-text">
        {Math.max(initialCount, count).toLocaleString(locale)}
      </strong>
    </span>
  );
}
