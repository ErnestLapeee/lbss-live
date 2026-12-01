'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { seasonOptionLabel } from '@/lib/season-label';
import { useI18n } from '@/lib/i18n/locale-context';

interface SeasonSelectProps {
  seasons: { id: number; name?: string; year?: number; seasonKind?: string; leagueLevel?: string }[];
  currentSeasonId: number | null;
}

export function SeasonSelect({ seasons, currentSeasonId }: SeasonSelectProps) {
  const { messages: m } = useI18n();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const handleChange = (value: string) => {
    const params = new URLSearchParams(searchParams?.toString());
    if (value === 'all') {
      params.delete('season');
    } else {
      params.set('season', value);
    }
    const qs = params.toString();
    router.push(qs ? `${pathname}?${qs}` : pathname);
  };

  const value = currentSeasonId != null ? String(currentSeasonId) : 'all';

  return (
    <div className="flex items-center gap-2">
      <label className="text-xs font-medium text-text-muted">{m.common.season}</label>
      <select
        value={value}
        onChange={(e) => handleChange(e.target.value)}
        className="rounded-md border border-border bg-surface px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-accent/50"
      >
        <option value="all">{m.common.latestActive}</option>
        {seasons.map((s) => (
          <option key={s.id} value={s.id}>
            {seasonOptionLabel(s, m.seasonTags)}
          </option>
        ))}
      </select>
    </div>
  );
}

