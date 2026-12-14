import { opponentAverage } from '@lbss/shared';

export function formatOpponentBattingAvgPitch(row: Record<string, unknown>): string | null {
  const h = Number(row.hitsAllowed ?? row.hits_allowed ?? 0);
  const bf = Number(row.battersFaced ?? row.batters_faced ?? 0);
  const bb = Number(row.walksAllowed ?? row.walks_allowed ?? 0);
  const hb = Number(row.hitBatters ?? row.hit_batters ?? 0);
  return opponentAverage(h, bf, bb, hb);
}
