'use client';

import { useState } from 'react';
import { fill, halfFull, plural } from '@/lib/i18n/format';
import { useI18n } from '@/lib/i18n/locale-context';
import { resolveTeamLogoUrl } from '@/lib/team-logo';
import type { ReplaySituation } from './game-replay';

export type ReplayTeam = { name: string; shortName?: string | null; logoUrl?: string | null };

function TeamRow({ team, runs, batting }: { team: ReplayTeam; runs: number; batting: boolean }) {
  const logo = resolveTeamLogoUrl(team.logoUrl);
  const [failedLogo, setFailedLogo] = useState<string | null>(null);
  const initials = team.name.trim().split(/[\s/]+/).slice(0, 3).map((part) => part[0] ?? '').join('');
  return (
    <div className={`scorebug__row${batting ? ' is-batting' : ''}`}>
      <div className="scorebug__logo" aria-hidden="true">
        {logo && failedLogo !== logo ? <img src={logo} alt="" onError={() => setFailedLogo(logo)} /> :
          <span className="scorebug__mono">{initials}</span>}
      </div>
      <div className="scorebug__name" title={team.name}>{team.shortName?.trim() || team.name}</div>
      <div className="scorebug__score">{runs}</div>
    </div>
  );
}

export function ReplayScorebug({ away, home, state }: { away: ReplayTeam; home: ReplayTeam; state: ReplaySituation }) {
  const { locale, messages: m } = useI18n();
  const bases = [
    { key: 'first', points: '76,26 92,42 76,58 60,42', label: m.replay.firstBase },
    { key: 'second', points: '50,4 66,20 50,36 34,20', label: m.replay.secondBase },
    { key: 'third', points: '24,26 40,42 24,58 8,42', label: m.replay.thirdBase },
  ] as const;
  const occupied = bases.filter(({ key }) => state.bases[key] != null).map(({ label }) => label);
  return (
    <>
      <link rel="stylesheet" href="/obs/scorebug.css" precedence="scorebug" />
      <div className="scorebug scorebug--compact pointer-events-auto" role="group" aria-label={m.replay.score}
        data-replay-scorebug="">
        <div className="scorebug__teams">
          <TeamRow team={away} runs={state.awayScore} batting={state.half === 'top'} />
          <TeamRow team={home} runs={state.homeScore} batting={state.half === 'bot'} />
        </div>
        <div className="scorebug__situation">
          <div className="scorebug__inning" role="img" aria-label={halfFull(locale, state.half, state.inning)}>
            <span className={`scorebug__arrow${state.half === 'bot' ? ' down' : ''}`} aria-hidden="true" />
            <span>{state.inning}</span>
          </div>
          <svg className="scorebug__diamond" viewBox="0 0 100 62" role="img"
            aria-label={occupied.length ? fill(m.replay.occupiedBases, { bases: occupied.join(', ') }) : m.replay.emptyBases}>
            {bases.map(({ key, points }) => <polygon key={key} className={`scorebug__base${state.bases[key] != null ? ' on' : ''}`} points={points} />)}
          </svg>
          <div className="scorebug__metrics">
            <div className="scorebug__metric">
              <span className="scorebug__label">{m.replay.count}</span>
              <span className="scorebug__count">{state.balls}–{state.strikes}</span>
            </div>
            <div className="scorebug__metric">
              <span className="scorebug__label">{m.replay.outs}</span>
              <span className="scorebug__outs" role="img" aria-label={plural(locale, state.outs, m.game.outOne, m.game.outMany)}>
                {[0, 1, 2].map((index) => <i key={index} className={index < state.outs ? 'on' : undefined} />)}
              </span>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
