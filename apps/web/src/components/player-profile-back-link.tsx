'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { returnLabelForPath, sanitizeReturnPath } from '@/lib/player-profile-nav';
import { useI18n } from '@/lib/i18n/locale-context';

const DEFAULT_HREF = '/stats';

export function PlayerProfileBackLink() {
  const { messages: m } = useI18n();
  const searchParams = useSearchParams();
  const from = sanitizeReturnPath(searchParams.get('from'));
  const href = from ?? DEFAULT_HREF;
  const labels = {
    stats: m.players.backStats,
    junioriem: m.players.backJunioriem,
    teams: m.players.backTeams,
    schedule: m.players.backSchedule,
    standings: m.players.backStandings,
    team: m.players.backTeam,
    player: m.players.backPlayer,
    game: m.players.backGame,
    back: m.players.back,
  };
  const label = from ? returnLabelForPath(from, labels) : m.players.backStats;

  return (
    <Link
      href={href}
      className="text-xs text-text-muted hover:text-text transition-colors mb-5 inline-block"
    >
      &larr; {label}
    </Link>
  );
}
