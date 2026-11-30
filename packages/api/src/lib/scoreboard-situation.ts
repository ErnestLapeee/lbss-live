import type { GameState } from '@lbss/shared';

export interface ScoreboardSituation {
  id: number;
  status: string;
  inning: number;
  half: 'top' | 'bot';
  outs: number;
  balls: number;
  strikes: number;
  homeScore: number;
  awayScore: number;
  bases: { first: boolean; second: boolean; third: boolean };
  awayName: string;
  homeName: string;
}

/** Short name when the team has one, otherwise the full name. */
export function teamLabel(shortName: string | null | undefined, name: string | null | undefined): string {
  const short = (shortName ?? '').trim();
  if (short) return short;
  const full = (name ?? '').trim();
  return full || 'Team';
}

export function scoreboardSituation(input: {
  id: number;
  status: string | null | undefined;
  state: GameState;
  awayName: string | null | undefined;
  awayShort: string | null | undefined;
  homeName: string | null | undefined;
  homeShort: string | null | undefined;
}): ScoreboardSituation {
  const outs = Math.max(0, Math.min(3, input.state.outs));
  return {
    id: input.id,
    status: (input.status ?? 'scheduled').trim() || 'scheduled',
    inning: Math.max(1, input.state.inning),
    half: input.state.half === 'bot' ? 'bot' : 'top',
    outs,
    balls: Math.max(0, Math.min(3, input.state.balls)),
    strikes: Math.max(0, Math.min(2, input.state.strikes)),
    homeScore: input.state.homeScore,
    awayScore: input.state.awayScore,
    bases: {
      first: input.state.bases.first != null,
      second: input.state.bases.second != null,
      third: input.state.bases.third != null,
    },
    awayName: teamLabel(input.awayShort, input.awayName),
    homeName: teamLabel(input.homeShort, input.homeName),
  };
}
