import { addLineScoreEvent, buildPublicLineScores, formatLineScoreCell } from './linescore-display.js';

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

function cells(scores: readonly number[], innings: number): string[] {
  return Array.from({ length: innings }, (_, i) => formatLineScoreCell(i < scores.length ? scores[i] : null));
}

const bottomOfFourth = buildPublicLineScores({
  awayScoring: [0, 0, 13],
  homeScoring: [],
  bounds: { maxTop: 4, maxBot: 3 },
  gameStatus: 'live',
  isFinalized: false,
  awayRuns: 13,
  homeRuns: 0,
  currentInning: 4,
  currentHalf: 'bot',
});

const homeBottom = cells(bottomOfFourth.homeLineScore, 4);
assert(
  homeBottom[0] === '0' && homeBottom[1] === '0' && homeBottom[2] === '0',
  `completed scoreless home innings must be 0, got ${homeBottom.join(',')}`,
);
assert(homeBottom[3] === '0', `home 4th must be 0 while they are batting, got ${homeBottom[3]}`);
assert(
  cells(bottomOfFourth.awayLineScore, 4).join(',') === '0,0,13,0',
  `away line must keep the completed 0 in the 4th, got ${cells(bottomOfFourth.awayLineScore, 4).join(',')}`,
);

const fromProgressOnly = buildPublicLineScores({
  awayScoring: [0, 0, 13],
  homeScoring: [],
  bounds: { maxTop: 0, maxBot: 0 },
  gameStatus: 'live',
  isFinalized: false,
  awayRuns: 13,
  homeRuns: 0,
  currentInning: 4,
  currentHalf: 'bot',
});
assert(
  cells(fromProgressOnly.homeLineScore, 4).join(',') === '0,0,0,0',
  'home zeros must show even when end-of-half markers are missing',
);
assert(
  cells(fromProgressOnly.awayLineScore, 5).join(',') === '0,0,13,0,',
  'an inning that has not been reached stays blank',
);

const topOfFourth = buildPublicLineScores({
  awayScoring: [0, 0, 13, 0],
  homeScoring: [0, 0, 0, 0],
  bounds: { maxTop: 3, maxBot: 3 },
  gameStatus: 'live',
  isFinalized: false,
  awayRuns: 13,
  homeRuns: 0,
  currentInning: 4,
  currentHalf: 'top',
});
assert(cells(topOfFourth.awayLineScore, 4).join(',') === '0,0,13,0', 'away shows 0 for the half they are batting');
assert(
  cells(topOfFourth.homeLineScore, 4).join(',') === '0,0,0,',
  'home 4th stays blank until that half starts',
);

const finalScorelessEnd = buildPublicLineScores({
  awayScoring: [1],
  homeScoring: [],
  bounds: { maxTop: 9, maxBot: 9 },
  gameStatus: 'final',
  isFinalized: true,
  awayRuns: 1,
  homeRuns: 0,
  currentInning: 9,
  currentHalf: 'bot',
});
assert(finalScorelessEnd.awayLineScore.length === 9, 'a final line keeps innings after the last run');
assert(formatLineScoreCell(finalScorelessEnd.awayLineScore[8]) === '0', 'scoreless 9th top is 0');
assert(formatLineScoreCell(finalScorelessEnd.homeLineScore[8]) === '0', 'scoreless 9th bottom is 0');
assert(formatLineScoreCell(finalScorelessEnd.homeLineScore[0]) === '0', 'scoreless 1st bottom is 0');

const visitorWins = buildPublicLineScores({
  awayScoring: [0, 0, 0, 0, 0, 0, 0, 0, 1],
  homeScoring: [],
  bounds: { maxTop: 9, maxBot: 8 },
  gameStatus: 'final',
  isFinalized: true,
  awayRuns: 1,
  homeRuns: 0,
  currentInning: 9,
  currentHalf: 'top',
});
assert(formatLineScoreCell(visitorWins.homeLineScore[7]) === '0', 'completed home 8th is 0');
assert(formatLineScoreCell(visitorWins.homeLineScore[8]) === 'X', 'home does not bat a 9th they already lost');

const visitorWinsWithoutBotMarker = buildPublicLineScores({
  awayScoring: [1],
  homeScoring: [],
  bounds: { maxTop: 9, maxBot: 9 },
  gameStatus: 'final',
  isFinalized: true,
  awayRuns: 1,
  homeRuns: 0,
  currentInning: 9,
  currentHalf: 'top',
});
assert(formatLineScoreCell(visitorWinsWithoutBotMarker.homeLineScore[7]) === '0', 'home 8th stays 0 when the 9th bottom is skipped');
assert(formatLineScoreCell(visitorWinsWithoutBotMarker.homeLineScore[8]) === 'X', 'equal bounds still become X when the visitors win in the top');
assert(formatLineScoreCell(0) === '0', 'zero runs render as 0');
assert(formatLineScoreCell(null) === '', 'a half not reached renders blank');

const adjusted = { awayLineScore: [2], homeLineScore: [2] };
addLineScoreEvent(adjusted, {
  eventType: 'adjust_score', inning: 2, half: 'bot', runsScored: 0,
  eventDetail: JSON.stringify({ homeDelta: -1, awayDelta: -1 }),
});
const corrected = buildPublicLineScores({
  awayScoring: adjusted.awayLineScore,
  homeScoring: adjusted.homeLineScore,
  bounds: { maxTop: 2, maxBot: 2 },
  gameStatus: 'final', isFinalized: true, awayRuns: 1, homeRuns: 1,
  currentInning: 2, currentHalf: 'bot',
});
assert(!corrected.homeSkippedLast, 'a one-run correction must not mark the bottom as skipped');
assert(formatLineScoreCell(corrected.homeLineScore[1], corrected.homeSkippedLast) === '-1', 'show a home run deduction');
assert(formatLineScoreCell(corrected.awayLineScore[1], false) === '-1', 'show a visitor run deduction');
assert(formatLineScoreCell(visitorWins.homeLineScore[8], visitorWins.homeSkippedLast) === 'X', 'keep the skipped half marker');
