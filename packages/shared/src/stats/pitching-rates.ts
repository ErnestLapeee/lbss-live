/** Walks allowed already include intentional walks. Sacrifices aren't on pitching lines. */
export function opponentAverage(hits: number, faced: number, walks: number, hitBatters: number) {
  const approxAtBats = faced - walks - hitBatters;
  return approxAtBats > 0 ? (hits / approxAtBats).toFixed(3).replace(/^0/, '') : null;
}

export function gamePitchingRatesFromOuts(outs: number, earnedRuns: number, hits: number, walks: number) {
  return {
    era: outs > 0 ? (earnedRuns * 27 / outs).toFixed(2) : null,
    whip: outs > 0 ? ((hits + walks) * 3 / outs).toFixed(2) : null,
  };
}

/** Mirror the stored season formulas in finalize-game. Pass outs, never decimal IP. */
export function pitchingRatesFromOuts(t: {
  outs: number; earnedRuns: number; hitsAllowed: number; walksAllowed: number;
  strikeouts: number; battersFaced: number; homeRunsAllowed: number; hitBatters: number;
}) {
  const { outs, earnedRuns, hitsAllowed: h, walksAllowed: bb, strikeouts: k,
    battersFaced: bf, homeRunsAllowed: hr, hitBatters: hb } = t;
  const inPlay = bf - k - hr - bb - hb;
  const perNine = (n: number) => outs > 0 ? (n * 27 / outs).toFixed(1) : null;
  const k9 = perNine(k);
  const bb9 = perNine(bb);
  return {
    ...gamePitchingRatesFromOuts(outs, earnedRuns, h, bb),
    strikeoutRate: k9,
    walkRate: bb9,
    k9, bb9, h9: perNine(h),
    fip: outs > 0 ? (3.1 + (13 * hr + 3 * (bb + hb) - 2 * k) * 3 / outs).toFixed(2) : null,
    babip: inPlay > 0 ? ((h - hr) / inPlay).toFixed(3) : null,
  };
}
