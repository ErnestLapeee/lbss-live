'use client';

import { Eye } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useI18n } from '@/lib/i18n/locale-context';
import { recordProfileView } from '@/lib/profile-views';

export function ProfileViews({ playerId, initialCount }: { playerId: number; initialCount: number }) {
  const { locale, messages } = useI18n();
  const [count, setCount] = useState(initialCount);
  useEffect(() => {
    let active = true;
    function onVisible() {
      if (document.visibilityState !== 'visible') return;
      document.removeEventListener('visibilitychange', onVisible);
      void recordProfileView(playerId).then(total => {
        if (active && total != null) setCount(total);
      }).catch(() => { /* Keep the server-rendered total when offline. */ });
    }
    document.addEventListener('visibilitychange', onVisible);
    onVisible();
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [playerId]);

  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-sm text-text-muted">
      <Eye aria-hidden="true" size={16} className="text-accent" />
      <span className="sr-only">{messages.players.profileViews}</span>
      <strong className="font-semibold tabular-nums text-text">
        {Math.max(initialCount, count).toLocaleString(locale)}
      </strong>
    </span>
  );
}
