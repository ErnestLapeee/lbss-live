import {
  aggregatePitchingStatsByPitcher,
  aggregatePitchingCountSplits,
  buildGameStatRows,
  computePlayerGameBattingLinesFromEvents,
  creditedRbi,
  eraFromEarnedRuns,
  inningsFromOuts,
  outsFromInnings,
  pitchingInnings,
  pitchingRatesFromOuts,
  opponentAverage,
  parseManualStatValue,
  type GameStatEvent,
  type PitchingEventInput,
} from '../index.js';

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

function line(events: PitchingEventInput[], pitcherId: number) {
  return aggregatePitchingStatsByPitcher(events).get(pitcherId);
}

const bases = {
  runnerFirstId: null as number | null,
  runnerSecondId: null as number | null,
  runnerThirdId: null as number | null,
  runnersScored: [] as number[],
};

assert(line([{
  eventNumber: 1,
  eventType: 'passed_ball',
  inning: 1,
  half: 'top',
  pitcherId: 7,
  runsScored: 1,
  outsRecorded: 0,
  ...bases,
  runnerScoredReasons: ['passed_ball'],
  runnersScored: [10],
}], 7)?.earnedRuns === 0, 'a passed ball run is unearned');

assert(line([{
  eventNumber: 1,
  eventType: 'error',
  inning: 1,
  half: 'top',
  pitcherId: 7,
  batterId: 10,
  runsScored: 1,
  outsRecorded: 0,
  errorsOnPlay: 1,
  ...bases,
  runnerScoredReasons: ['on_play'],
  runnersScored: [4],
  runnerFirstId: 10,
}], 7)?.earnedRuns === 0, 'a run on an error is unearned');

assert(line([{
  eventNumber: 1,
  eventType: 'advance_on_error',
  inning: 1,
  half: 'top',
  pitcherId: 7,
  runsScored: 1,
  outsRecorded: 0,
  ...bases,
  runnerScoredReasons: ['on_play'],
  runnersScored: [10],
}], 7)?.earnedRuns === 0, 'advance on error stays unearned when the tag is generic');

assert(line([{
  eventNumber: 1,
  eventType: 'triple',
  inning: 1,
  half: 'top',
  pitcherId: 7,
  batterId: 10,
  runsScored: 0,
  outsRecorded: 0,
  runnersScored: [],
  runnerFirstId: null,
  runnerSecondId: null,
  runnerThirdId: 10,
}, {
  eventNumber: 2,
  eventType: 'wild_pitch',
  inning: 1,
  half: 'top',
  pitcherId: 7,
  runsScored: 1,
  outsRecorded: 0,
  ...bases,
  runnerScoredReasons: ['wild_pitch'],
  runnersScored: [10],
}], 7)?.earnedRuns === 1, 'a wild pitch run by a clean runner is earned');

const inherited = aggregatePitchingStatsByPitcher([
  {
    eventNumber: 1,
    eventType: 'triple',
    inning: 1,
    half: 'top',
    pitcherId: 1,
    batterId: 10,
    runsScored: 0,
    outsRecorded: 0,
    runnersScored: [],
    runnerFirstId: null,
    runnerSecondId: null,
    runnerThirdId: 10,
  },
  {
    eventNumber: 2,
    eventType: 'pitch',
    inning: 1,
    half: 'top',
    pitcherId: 2,
    eventDetail: 'ball',
    runsScored: 0,
    outsRecorded: 0,
    runnersScored: [],
    runnerFirstId: null,
    runnerSecondId: null,
    runnerThirdId: 10,
  },
  {
    eventNumber: 3,
    eventType: 'single',
    inning: 1,
    half: 'top',
    pitcherId: 2,
    batterId: 11,
    runsScored: 1,
    outsRecorded: 0,
    runnerScoredReasons: ['on_play'],
    runnersScored: [10],
    runnerFirstId: 11,
    runnerSecondId: null,
    runnerThirdId: null,
  },
]);
assert(inherited.get(1)?.runsAllowed === 1 && inherited.get(1)?.earnedRuns === 1, 'an inherited run is charged to the pitcher who put the runner on');
assert((inherited.get(2)?.runsAllowed ?? 0) === 0 && (inherited.get(2)?.earnedRuns ?? 0) === 0, 'the reliever is not charged with the inherited run');
assert((inherited.get(2)?.inheritedRunnersScored ?? 0) === 1, 'the reliever is credited with an inherited runner scoring');

const extended = line([
  { eventNumber: 1, eventType: 'strikeout_looking', inning: 1, half: 'top', pitcherId: 1, batterId: 1, runsScored: 0, outsRecorded: 1, runnersScored: [], runnerFirstId: null, runnerSecondId: null, runnerThirdId: null },
  { eventNumber: 2, eventType: 'strikeout_looking', inning: 1, half: 'top', pitcherId: 1, batterId: 2, runsScored: 0, outsRecorded: 1, runnersScored: [], runnerFirstId: null, runnerSecondId: null, runnerThirdId: null },
  { eventNumber: 3, eventType: 'error', inning: 1, half: 'top', pitcherId: 1, batterId: 3, runsScored: 0, outsRecorded: 0, errorsOnPlay: 1, runnersScored: [], runnerFirstId: 3, runnerSecondId: null, runnerThirdId: null },
  { eventNumber: 4, eventType: 'single', inning: 1, half: 'top', pitcherId: 1, batterId: 4, runsScored: 1, outsRecorded: 0, runnerScoredReasons: ['on_play'], runnersScored: [3], runnerFirstId: 4, runnerSecondId: null, runnerThirdId: null },
], 1);
assert(extended?.runsAllowed === 1 && extended?.earnedRuns === 0, 'a run after the reconstructed third out is unearned');

const reachedLater = line([
  { eventNumber: 1, eventType: 'error', inning: 1, half: 'top', pitcherId: 1, batterId: 10, runsScored: 0, outsRecorded: 0, errorsOnPlay: 1, runnersScored: [], runnerFirstId: 10, runnerSecondId: null, runnerThirdId: null },
  { eventNumber: 2, eventType: 'single', inning: 1, half: 'top', pitcherId: 1, batterId: 11, runsScored: 1, outsRecorded: 0, runnerScoredReasons: ['on_play'], runnersScored: [10], runnerFirstId: 11, runnerSecondId: null, runnerThirdId: null },
], 1);
assert(reachedLater?.earnedRuns === 0, 'a runner who reached on error is unearned when they score');

assert(inningsFromOuts(6) === 2, 'six outs are two innings, not 5.0');
assert(outsFromInnings(5) === 15 && outsFromInnings(2) === 6, 'baseball innings convert back to outs');
assert(outsFromInnings(5) !== 6, '5.0 innings are not six outs');
assert(eraFromEarnedRuns(3, 6) === 13.5, 'ERA uses outs, not the printed innings figure');

const ipEvents: GameStatEvent[] = [
  { eventNumber: 1, eventType: 'strikeout_looking', inning: 1, half: 'top', pitcherId: 9, batterId: 1, runsScored: 0, outsRecorded: 1 },
  { eventNumber: 2, eventType: 'strikeout_looking', inning: 1, half: 'top', pitcherId: 9, batterId: 2, runsScored: 0, outsRecorded: 1 },
  { eventNumber: 3, eventType: 'strikeout_looking', inning: 1, half: 'bot', pitcherId: 9, batterId: 3, runsScored: 0, outsRecorded: 1 },
  { eventNumber: 4, eventType: 'ground_out', inning: 2, half: 'top', pitcherId: 9, batterId: 4, runsScored: 0, outsRecorded: 1 },
  { eventNumber: 5, eventType: 'fly_out', inning: 2, half: 'top', pitcherId: 9, batterId: 5, runsScored: 0, outsRecorded: 1 },
  { eventNumber: 6, eventType: 'line_out', inning: 2, half: 'top', pitcherId: 9, batterId: 6, runsScored: 0, outsRecorded: 1 },
];
const ipBuilt = buildGameStatRows({
  events: ipEvents,
  homeTeamId: 1,
  awayTeamId: 2,
  playerTeamMap: new Map([[9, 1]]),
});
assert(pitchingInnings(ipBuilt.pitching.get(9)!) === 2, 'the stat row innings equal outs divided by 3');

assert(creditedRbi({ id: 1, eventNumber: 1, eventType: 'passed_ball', half: 'top', batterId: 4, rbi: 1 }) === 0, 'no RBI on a passed ball');
assert(creditedRbi({ id: 2, eventNumber: 2, eventType: 'wild_pitch', half: 'top', batterId: 4, rbi: 1 }) === 0, 'no RBI on a wild pitch');
assert(creditedRbi({ id: 3, eventNumber: 3, eventType: 'dropped_third_strike', half: 'top', batterId: 4, rbi: 1 }) === 0, 'no RBI on a dropped third strike');
assert(creditedRbi({ id: 4, eventNumber: 4, eventType: 'error', half: 'top', batterId: 4, rbi: 1 }) === 0, 'no RBI on an error');
assert(creditedRbi({
  id: 5,
  eventNumber: 5,
  eventType: 'single',
  half: 'top',
  batterId: 4,
  rbi: 2,
  runnerScoredReasons: ['on_play', 'advance_on_error'],
}) === 1, 'only the run that did not score on an error keeps an RBI');

const rbiLines = computePlayerGameBattingLinesFromEvents({
  events: [{ id: 1, eventNumber: 1, eventType: 'wild_pitch', half: 'top', batterId: 4, rbi: 1, runsScored: 1 }],
  homeTeamId: 1,
  awayTeamId: 2,
  playerTeamMap: new Map([[4, 2]]),
});
assert(rbiLines.get(4)?.rbi === 0, 'batting lines drop RBI credited on a wild pitch');

const sample: GameStatEvent[] = [
  { eventNumber: 1, eventType: 'error', inning: 1, half: 'top', pitcherId: 1, batterId: 10, runsScored: 0, outsRecorded: 0, errorsOnPlay: 1, rbi: 0, runnersScored: [], runnerFirstId: 10, runnerSecondId: null, runnerThirdId: null },
  { eventNumber: 2, eventType: 'single', inning: 1, half: 'top', pitcherId: 1, batterId: 11, runsScored: 1, outsRecorded: 0, rbi: 1, runnerScoredReasons: ['on_play'], runnersScored: [10], runnerFirstId: 11, runnerSecondId: null, runnerThirdId: null },
  { eventNumber: 3, eventType: 'adjust_score', inning: 1, half: 'top', runsScored: 0, eventDetail: '{"homeDelta":1,"awayDelta":0}' },
];
const first = buildGameStatRows({
  events: sample,
  homeTeamId: 1,
  awayTeamId: 2,
  playerTeamMap: new Map([[1, 1], [10, 2], [11, 2]]),
  storedScore: { home: 1, away: 1 },
});
const second = buildGameStatRows({
  events: sample,
  homeTeamId: 1,
  awayTeamId: 2,
  playerTeamMap: new Map([[1, 1], [10, 2], [11, 2]]),
  storedScore: { home: 1, away: 1 },
});
assert(first.manualAdjustment && first.scoreMismatch, 'a manual score adjustment is flagged and does not replace the play-log score');
assert(first.playScore.away === 1 && first.playScore.home === 0, 'play-log runs ignore the score adjustment');
assert(JSON.stringify([...first.pitching]) === JSON.stringify([...second.pitching]), 'recomputing the same play log does not change pitching rows');
assert(JSON.stringify([...first.batting]) === JSON.stringify([...second.batting]), 'recomputing the same play log does not change batting rows');
assert(first.pitching.get(1)?.earnedRuns === second.pitching.get(1)?.earnedRuns, 'earned runs stay put on a second recompute');

const half = { ...bases, inning: 1, half: 'top', pitcherId: 7, runsScored: 0, outsRecorded: 0 };
const score = { ...half, eventNumber: 2, eventType: 'single', batterId: 11,
  runnerFirstId: 11, runsScored: 1, runnersScored: [10], runnerScoredReasons: ['on_play'] };
for (const [type, er] of [['dropped_third_strike', 0], ['wild_pitch_third_strike', 1]] as const) {
  const reach = { ...half, eventNumber: 1, eventType: type, batterId: 10, runnerFirstId: 10 };
  const later = line([reach, score], 7);
  assert(later?.runsAllowed === 1 && later.earnedRuns === er, type + ' carries the correct status when the batter scores later');
  const cutoff = line([
    { ...half, eventNumber: 0, eventType: 'double_play', outsRecorded: 2 },
    reach,
    { ...score, eventType: 'home_run', runnerFirstId: null, runsScored: 2, runnersScored: [10, 11] },
  ], 7);
  assert(cutoff?.earnedRuns === er * 2, type + ' determines whether the following batter can still score an earned run');
}

const mixed = { ...half, eventNumber: 1, eventType: 'error', outsRecorded: 1,
  errorsOnPlay: 1, batterId: 10, runnerFirstId: 10 };
const nextHomer = { ...score, eventType: 'home_run', runnerFirstId: null, runsScored: 2, runnersScored: [10, 11] };
assert(line([mixed, nextHomer], 7)?.earnedRuns === 1, 'one out plus a missed out is two outs, not three');
for (const eventType of ['error', 'fielders_choice']) {
  const afterMixed = line([
    { ...half, eventNumber: 0, eventType: 'ground_out', outsRecorded: 1 },
    { ...mixed, eventType },
    nextHomer,
  ], 7);
  assert(afterMixed?.runsAllowed === 2 && afterMixed.earnedRuns === 0, 'an out plus an error ends the reconstructed inning on ' + eventType);
}
for (const named of [true, false]) {
  const twoOuts = [
    { ...half, eventNumber: 1, eventType: 'double_play', outsRecorded: 2 },
    { ...half, eventNumber: 2, eventType: 'triple', batterId: 10, runnerThirdId: 10 },
  ];
  const scoringPlay = { ...score, eventNumber: 3, runnersScored: named ? [10] : [] };
  for (const eventType of ['sacrifice_fly', 'ground_out', 'single']) {
    const third = { ...scoringPlay, eventType, outsRecorded: 1, runnerFirstId: eventType === 'single' ? 11 : null };
    const totals = line([...twoOuts, third, { ...score, eventNumber: 4, batterId: 12, runnersScored: [11] }], 7);
    assert(totals?.earnedRuns === 1 && totals.runsAllowed === 2, eventType + ' scores before the out only, named=' + named);
    assert(line([...twoOuts, { ...third, runnerScoredReasons: ['passed_ball'] }], 7)?.earnedRuns === 0,
      'a scoring reason can still make a run unearned');
  }
  for (const eventType of ['error', 'sac_bunt_error', 'dropped_third_strike', 'fielders_choice']) {
    const third = { ...scoringPlay, eventType, runnerScoredReasons: ['wild_pitch'],
      outsRecorded: eventType === 'fielders_choice' ? 1 : 0, errorsOnPlay: eventType === 'fielders_choice' ? 1 : 0 };
    assert(line([...twoOuts, third], 7)?.earnedRuns === 0, eventType + ' misses the third out, named=' + named);
  }
  const onThirdOut = line([
    { ...half, eventNumber: 1, eventType: 'triple', batterId: 10, runnerThirdId: 10 },
    { ...half, eventNumber: 2, eventType: 'error', batterId: 12, runnerFirstId: 12, runnerThirdId: 10 },
    { ...half, eventNumber: 3, eventType: 'strikeout_looking', outsRecorded: 1, runnerFirstId: 12, runnerThirdId: 10 },
    { ...score, eventNumber: 4, eventType: 'sacrifice_fly', outsRecorded: 1, runnerFirstId: 12,
      runnersScored: named ? [10] : [] },
  ], 7);
  assert(onThirdOut?.runsAllowed === 1 && onThirdOut.earnedRuns === 1, 'an earlier missed out does not disqualify a clean scoring play, named=' + named);
}
assert(line([
  { ...half, eventNumber: 0, eventType: 'ground_out', outsRecorded: 1 },
  { ...half, eventNumber: 1, eventType: 'dropped_third_strike', outsRecorded: 1, batterId: 10 },
  { ...nextHomer, runsScored: 1, runnersScored: [11] },
], 7)?.earnedRuns === 1, 'a dropped strike thrown out at first counts as one actual out');

{
  const totals = { outs: outsFromInnings(4.2), earnedRuns: 2, hitsAllowed: 4, walksAllowed: 1,
    strikeouts: 5, battersFaced: 20, homeRunsAllowed: 1, hitBatters: 1 };
  const rates = pitchingRatesFromOuts(totals);
  assert(totals.outs === 14 && rates.era === '3.86' && rates.whip === '1.07', '4.2 IP means fourteen outs');
  assert(rates.fip === '5.03', 'FIP includes hit batters');
  assert(rates.strikeoutRate === '9.6' && rates.walkRate === '1.9', 'rate aliases match per-nine season data');
  assert(opponentAverage(4, 20, 1, 1) === '.222', 'all walks are already in BB');
  const empty = pitchingRatesFromOuts({ ...totals, outs: 0, battersFaced: 0 });
  assert(empty.era === null && empty.whip === null && empty.babip === null, 'no non-finite rates');
  for (const field of ['innings', 'inningsPitched']) {
    assert(parseManualStatValue(field, '999.2').ok && !parseManualStatValue(field, '1000').ok, 'game IP fits numeric(4,1)');
  }
}

{
  const empty = { eventType: 'strikeout', eventDetail: 'automatic_out_empty_slot', eventNumber: 1,
    inning: 1, half: 'top', outsRecorded: 1, pitcherId: 7, batterId: null, balls: 0, strikes: 0 };
  const pitcher = line([empty], 7)!;
  assert(pitcher.outsRecorded === 1 && pitcher.battersFaced === 0, 'a vacancy still counts as an out');
  assert(pitcher.pitchesThrown === 0 && pitcher.strikes === 0 && pitcher.firstPitchTotal === 0, 'no invented pitch');
  assert(pitcher.strikeouts === 0 && pitcher.strikeoutsSwinging === 0, 'a vacancy is not a pitcher strikeout');
  const splits = aggregatePitchingCountSplits([empty]);
  assert(splits.firstPitch.total === 0 && [...splits.counts, ...splits.reachedCounts].every(r => r.plateAppearances === 0),
    'vacant slots cannot inflate pitch or count splits');
  const real = line([{ ...empty, eventDetail: null, batterId: 8 }], 7)!;
  assert(real.strikeouts === 1 && real.battersFaced === 1, 'keep actual legacy strikeouts');
  const after = line([
    { ...empty, eventType: 'pitch', eventDetail: 'ball', outsRecorded: 0, batterId: 8 },
    { ...empty, eventNumber: 2, eventType: 'caught_stealing', eventDetail: null, batterId: 8 },
    { ...empty, eventNumber: 3, inning: 2, eventType: 'single', eventDetail: null, batterId: 9, outsRecorded: 0 },
  ], 7)!;
  assert(after.firstPitchStrikes === 1, 'an unfinished count cannot carry into the next half inning');
}
