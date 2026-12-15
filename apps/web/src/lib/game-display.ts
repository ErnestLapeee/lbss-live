import { addLineScoreEvent, remapBasesForSubstitutionDetail, type BaseOccupancy } from '@lbss/shared';

type Play = {
  inning: number; half: string; eventType: string; eventDetail: string | null;
  runsScored: number; outsRecorded: number;
  runnerFirstId: number | null; runnerSecondId: number | null; runnerThirdId: number | null;
};

/** Active plays in event-number order, including the initial load before a socket update. */
export function gameDisplay(plays: readonly Play[]) {
  const score = { homeLineScore: [] as number[], awayLineScore: [] as number[] };
  const empty: BaseOccupancy = { first: null, second: null, third: null };
  let bases = empty;
  let outs = 0;
  for (const play of plays) {
    addLineScoreEvent(score, play);
    if (play.eventType === 'substitution') {
      bases = remapBasesForSubstitutionDetail(bases, play.eventDetail);
    } else if (play.eventType !== 'pitch' && play.eventType !== 'adjust_score') {
      outs += play.outsRecorded;
      if (outs >= 3 || play.eventType === 'end_half_inning') {
        outs = 0;
        bases = empty;
      } else {
        bases = { first: play.runnerFirstId, second: play.runnerSecondId, third: play.runnerThirdId };
      }
    }
  }
  return { ...score, bases };
}

/** A player can have several defensive stints but only one batting line per team. */
export function battingRows<T extends { playerId: number | null }>(rows: readonly T[]): T[] {
  const byPlayer = new Map<number, T>();
  for (const row of rows) {
    if (row.playerId != null && !byPlayer.has(row.playerId)) byPlayer.set(row.playerId, row);
  }
  return [...byPlayer.values()];
}

type PitchCounts = { pitchesThrown: number | null; balls: number | null; strikes: number | null };
export function officialPitching<T extends PitchCounts>(
  row: T, live?: { np: number; balls: number; strikes: number },
): T {
  if (!live) return row;
  return {
    ...row,
    pitchesThrown: row.pitchesThrown ?? live.np,
    balls: row.balls ?? live.balls,
    strikes: row.strikes ?? live.strikes,
  };
}
