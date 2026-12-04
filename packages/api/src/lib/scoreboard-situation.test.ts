import assert from 'node:assert/strict';
import test from 'node:test';
import { initialGameState } from '@lbss/shared';
import {
  battingAverageFromSeason,
  broadcastMatchup,
  broadcastPlayerName,
  formatBattingAvg,
  liveGameBattingCounts,
  resolveBatterAverage,
  scoreboardSituation,
  teamLabel,
  type ScoreboardEventLite,
} from './scoreboard-situation.js';

test('a team label prefers the short name', () => {
  assert.equal(teamLabel('RIG', 'Rigas Lauvas'), 'RIG');
  assert.equal(teamLabel('  ', 'Liepaja'), 'Liepaja');
  assert.equal(teamLabel(null, null), 'Team');
});

test('the scoreboard reports occupied bases without runner ids', () => {
  const state = initialGameState();
  state.inning = 4;
  state.half = 'bot';
  state.outs = 2;
  state.balls = 3;
  state.strikes = 1;
  state.awayScore = 5;
  state.homeScore = 6;
  state.bases = { first: 12, second: null, third: 40 };

  const board = scoreboardSituation({
    id: 9,
    status: 'live',
    state,
    awayName: 'Rigas Lauvas',
    awayShort: 'RIG',
    homeName: 'Liepaja',
    homeShort: null,
    awayLogoUrl: '/api/public/teams/3/logo?v=2',
    homeLogoUrl: '  ',
    pitcherName: 'Chandler',
    pitchCount: 7,
    batterName: 'Antonacci',
    batterOrder: 1,
    batterAvg: '0.268',
  });

  assert.deepEqual(board, {
    id: 9,
    status: 'live',
    inning: 4,
    half: 'bot',
    outs: 2,
    balls: 3,
    strikes: 1,
    homeScore: 6,
    awayScore: 5,
    bases: { first: true, second: false, third: true },
    awayName: 'Rigas Lauvas',
    homeName: 'Liepaja',
    awayAbbr: 'RIG',
    homeAbbr: 'Liepaja',
    awayLogoUrl: '/api/public/teams/3/logo?v=2',
    homeLogoUrl: null,
    pitcherName: 'Chandler',
    pitchCount: 7,
    batterName: 'Antonacci',
    batterOrder: 1,
    batterAvg: '.268',
  });
});

test('the situation name is the full team name even when a short label exists', () => {
  const board = scoreboardSituation({
    id: 93,
    status: 'live',
    state: initialGameState(),
    awayName: 'Red Bulls U11',
    awayShort: 'RED',
    homeName: 'Platone/BA U11',
    homeShort: 'PLATONE',
  });
  assert.equal(board.awayName, 'Red Bulls U11');
  assert.equal(board.homeName, 'Platone/BA U11');
  assert.equal(board.awayAbbr, 'RED');
  assert.equal(board.homeAbbr, 'PLATONE');
});

test('a scheduled game still builds a scorebug when the secondary lines are missing', () => {
  const board = scoreboardSituation({
    id: 1,
    status: null,
    state: initialGameState(),
    awayName: 'Away Club',
    awayShort: null,
    homeName: null,
    homeShort: null,
  });
  assert.equal(board.status, 'scheduled');
  assert.equal(board.awayName, 'Away Club');
  assert.equal(board.homeName, 'Team');
  assert.equal(board.awayAbbr, 'Away Club');
  assert.equal(board.homeAbbr, 'Team');
  assert.equal(board.awayLogoUrl, null);
  assert.equal(board.pitcherName, null);
  assert.equal(board.pitchCount, null);
  assert.equal(board.batterName, null);
  assert.equal(board.batterAvg, null);
});

test('batting average drops the leading zero and stays blank when unknown', () => {
  assert.equal(formatBattingAvg('0.268'), '.268');
  assert.equal(formatBattingAvg(1), '1.000');
  assert.equal(formatBattingAvg(null), null);
  assert.equal(formatBattingAvg(''), null);
  assert.equal(broadcastPlayerName('Bubba', 'Chandler'), 'Chandler');
  assert.equal(broadcastPlayerName('Prince', '  '), 'Prince');
  assert.equal(broadcastPlayerName('b', 'b'), 'b b');
  assert.equal(broadcastPlayerName(null, 'b'), 'b');
  assert.equal(broadcastPlayerName('Anna', 'Li'), 'Li');
  assert.equal(battingAverageFromSeason([
    { teamId: 2, hits: 20, atBats: 80, battingAvg: '0.250' },
  ], 2), '.250');
  assert.equal(battingAverageFromSeason([
    { teamId: 2, hits: 1, atBats: 4, battingAvg: null },
    { teamId: 8, hits: 2, atBats: 4, battingAvg: null },
  ], 8), '.500');
  assert.equal(battingAverageFromSeason([], 2), null);
  assert.equal(battingAverageFromSeason([
    { teamId: 2, hits: null, atBats: null, battingAvg: null },
  ], 2), null);
  assert.equal(battingAverageFromSeason([
    { teamId: 2, hits: 0, atBats: 0, battingAvg: null },
  ], 2), '.000');
  assert.equal(formatBattingAvg(0), '.000');
});

test('hits and at-bats become a .xxx average on the situation, and missing counts do not', () => {
  const state = initialGameState();
  state.half = 'bot';
  const fromGames = resolveBatterAverage(
    [],
    [{ teamId: 8, hits: 67, atBats: 250, battingAvg: null }],
    8,
  );
  const withHits = scoreboardSituation({
    id: 93,
    status: 'live',
    state,
    awayName: 'Red Bulls U11',
    awayShort: null,
    homeName: 'Platone/BA U11',
    homeShort: null,
    batterName: 'b b',
    batterOrder: 1,
    batterAvg: fromGames,
  });
  assert.equal(fromGames, '.268');
  assert.equal(withHits.batterAvg, '.268');
  assert.equal(withHits.batterName, 'b b');
  assert.equal(withHits.batterOrder, 1);

  const stored = resolveBatterAverage(
    [{ teamId: 8, hits: 1, atBats: 4, battingAvg: '0.268' }],
    [{ teamId: 8, hits: 9, atBats: 10, battingAvg: null }],
    8,
  );
  assert.equal(stored, '.268');

  const zeroAtBats = resolveBatterAverage(
    [{ teamId: 8, hits: 0, atBats: 0, battingAvg: null }],
    [],
    8,
  );
  assert.equal(zeroAtBats, '.000');

  const none = resolveBatterAverage([], [], 8);
  const blank = scoreboardSituation({
    id: 93,
    status: 'live',
    state,
    awayName: 'Red Bulls U11',
    awayShort: null,
    homeName: 'Platone/BA U11',
    homeShort: null,
    batterName: 'b b',
    batterOrder: 1,
    batterAvg: none,
  });
  assert.equal(none, null);
  assert.equal(blank.batterAvg, null);
});

test('live at-bats fill the average when the season and game rows are empty', () => {
  const events = [
    { id: 1, eventNumber: 1, eventType: 'pitch', half: 'top', batterId: 180 },
    { id: 2, eventNumber: 2, eventType: 'strikeout_looking', half: 'top', batterId: 180 },
    { id: 3, eventNumber: 3, eventType: 'single', half: 'top', batterId: 180 },
    { id: 4, eventNumber: 4, eventType: 'walk', half: 'top', batterId: 181 },
  ];
  const lineup = [
    { teamId: 15, playerId: 180, isActive: true },
    { teamId: 15, playerId: 181, isActive: true },
  ];
  const live = liveGameBattingCounts(events, lineup, 16, 15, 180);
  assert.deepEqual(live, { hits: 1, atBats: 2 });
  assert.equal(resolveBatterAverage([], [], 15, live), '.500');

  const walksOnly = liveGameBattingCounts(events, lineup, 16, 15, 181);
  assert.equal(walksOnly, null);
  assert.equal(resolveBatterAverage([], [], 15, walksOnly), null);
  assert.equal(resolveBatterAverage([], [], 15, { hits: 0, atBats: 0 }), null);
  assert.equal(resolveBatterAverage([], [], 15, null), null);

  assert.equal(resolveBatterAverage(
    [{ teamId: 15, hits: 20, atBats: 80, battingAvg: '0.250' }],
    [{ teamId: 15, hits: 9, atBats: 10, battingAvg: null }],
    15,
    { hits: 1, atBats: 2 },
  ), '.256');
});

function pitch(n: number, batterId: number, pitcherId: number | null, half = 'top'): ScoreboardEventLite {
  return { eventNumber: n, inning: 1, half, batterId, pitcherId, eventType: 'pitch', eventDetail: 'ball' };
}

test('P: counts pitches thrown in the game, and the open batter ignores runner events', () => {
  const events: ScoreboardEventLite[] = [
    pitch(1, 10, 20),
    pitch(2, 10, 20),
    { eventNumber: 3, inning: 1, half: 'top', batterId: 10, pitcherId: 20, eventType: 'single' },
    { eventNumber: 4, inning: 1, half: 'top', batterId: 10, pitcherId: 20, eventType: 'stolen_base' },
    pitch(5, 11, 20),
  ];
  const matchup = broadcastMatchup({
    state: { inning: 1, half: 'top' },
    homeTeamId: 1,
    awayTeamId: 2,
    events,
    lineup: [
      { teamId: 1, playerId: 20, battingOrder: 9, position: 1, isStarter: true, isActive: true },
      { teamId: 2, playerId: 11, battingOrder: 2, position: 8, isStarter: true, isActive: true },
    ],
  });
  assert.deepEqual(matchup, {
    pitcherId: 20,
    pitchCount: 4,
    batterId: 11,
    batterOrder: 2,
  });
});

test('a finished plate appearance clears the batter until the next pitch', () => {
  const matchup = broadcastMatchup({
    state: { inning: 1, half: 'top' },
    homeTeamId: 1,
    awayTeamId: 2,
    events: [
      pitch(1, 10, 20),
      { eventNumber: 2, inning: 1, half: 'top', batterId: 10, pitcherId: 20, eventType: 'ground_out' },
    ],
  });
  assert.equal(matchup.batterId, null);
  assert.equal(matchup.pitchCount, 2);
});

test('the bottom half shows the away pitcher and only their pitches after a change', () => {
  const matchup = broadcastMatchup({
    state: { inning: 1, half: 'bot' },
    homeTeamId: 1,
    awayTeamId: 2,
    events: [
      pitch(1, 10, 20, 'top'),
      pitch(2, 10, 20, 'top'),
      {
        eventNumber: 3,
        inning: 1,
        half: 'bot',
        batterId: null,
        pitcherId: null,
        eventType: 'substitution',
        eventDetail: JSON.stringify({ kind: 'player_change', position: 1, teamId: 2, inPlayerId: 21 }),
      },
      pitch(4, 30, 21, 'bot'),
    ],
    lineup: [
      { teamId: 1, playerId: 20, battingOrder: 9, position: 1, isStarter: true, isActive: true },
      { teamId: 2, playerId: 21, battingOrder: 8, position: 1, isStarter: true, isActive: true },
      { teamId: 1, playerId: 30, battingOrder: 1, position: 6, isStarter: true, isActive: true },
    ],
  });
  assert.equal(matchup.pitcherId, 21);
  assert.equal(matchup.pitchCount, 1);
  assert.equal(matchup.batterId, 30);
  assert.equal(matchup.batterOrder, 1);
});

test('no events and no lineup leaves the pitcher and batter empty', () => {
  const matchup = broadcastMatchup({
    state: { inning: 1, half: 'top' },
    homeTeamId: 1,
    awayTeamId: 2,
    events: [],
  });
  assert.deepEqual(matchup, {
    pitcherId: null,
    pitchCount: null,
    batterId: null,
    batterOrder: null,
  });
});

test('a 0-0 count still names the batter due from the lineup, and the pitcher count stays', () => {
  const events: ScoreboardEventLite[] = [
    pitch(1, 10, 20),
    { eventNumber: 2, inning: 1, half: 'top', batterId: 10, pitcherId: 20, eventType: 'ground_out' },
    pitch(3, 11, 20),
    { eventNumber: 4, inning: 1, half: 'top', batterId: 11, pitcherId: 20, eventType: 'fly_out' },
  ];
  const matchup = broadcastMatchup({
    state: { inning: 3, half: 'top' },
    homeTeamId: 1,
    awayTeamId: 2,
    events,
    lineup: [
      { teamId: 1, playerId: 20, battingOrder: 9, position: 1, isStarter: true, isActive: true },
      { teamId: 2, playerId: 10, battingOrder: 1, position: 8, isStarter: true, isActive: true },
      { teamId: 2, playerId: 11, battingOrder: 2, position: 7, isStarter: true, isActive: true },
      { teamId: 2, playerId: 12, battingOrder: 3, position: 6, isStarter: true, isActive: true },
    ],
  });
  assert.equal(matchup.pitcherId, 20);
  assert.equal(matchup.pitchCount, 4);
  assert.equal(matchup.batterId, 12);
  assert.equal(matchup.batterOrder, 3);

  const state = initialGameState();
  state.inning = 3;
  state.half = 'top';
  state.outs = 2;
  const board = scoreboardSituation({
    id: 3,
    status: 'live',
    state,
    awayName: 'Platone/BA-1 U11',
    awayShort: 'PLATONE',
    homeName: 'Sigulda U11',
    homeShort: 'SIGULDA',
    pitcherName: 'Baumanis',
    pitchCount: matchup.pitchCount,
    batterName: 'Antonacci',
    batterOrder: matchup.batterOrder,
    batterAvg: null,
  });
  assert.equal(board.half, 'top');
  assert.equal(board.pitcherName, 'Baumanis');
  assert.equal(board.pitchCount, 4);
  assert.equal(board.batterName, 'Antonacci');
  assert.equal(board.batterOrder, 3);
  assert.equal(board.batterAvg, null);
});

test('the bottom half names the home batter due and keeps the away pitcher', () => {
  const matchup = broadcastMatchup({
    state: { inning: 1, half: 'bot' },
    homeTeamId: 1,
    awayTeamId: 2,
    events: [
      { eventNumber: 1, inning: 1, half: 'top', batterId: 10, pitcherId: 20, eventType: 'ground_out' },
      { eventNumber: 2, inning: 1, half: 'bot', batterId: 30, pitcherId: 21, eventType: 'single' },
    ],
    lineup: [
      { teamId: 1, playerId: 20, battingOrder: 9, position: 1, isStarter: true, isActive: true },
      { teamId: 2, playerId: 21, battingOrder: 8, position: 1, isStarter: true, isActive: true },
      { teamId: 1, playerId: 30, battingOrder: 1, position: 6, isStarter: true, isActive: true },
      { teamId: 1, playerId: 31, battingOrder: 2, position: 4, isStarter: true, isActive: true },
    ],
  });
  assert.equal(matchup.pitcherId, 21);
  assert.equal(matchup.pitchCount, 1);
  assert.equal(matchup.batterId, 31);
  assert.equal(matchup.batterOrder, 2);
});

test('a youth lineup keeps the tenth batter due after nine plate appearances', () => {
  const lineup = [
    { teamId: 1, playerId: 20, battingOrder: 1, position: 1, isStarter: true, isActive: true },
  ];
  const events: ScoreboardEventLite[] = [];
  for (let order = 1; order <= 11; order += 1) {
    lineup.push({
      teamId: 2,
      playerId: 100 + order,
      battingOrder: order,
      position: 8,
      isStarter: true,
      isActive: true,
    });
    if (order <= 9) {
      events.push({
        eventNumber: order,
        inning: 1,
        half: 'top',
        batterId: 100 + order,
        pitcherId: 20,
        eventType: 'ground_out',
      });
    }
  }
  const matchup = broadcastMatchup({
    state: { inning: 1, half: 'top' },
    homeTeamId: 1,
    awayTeamId: 2,
    events,
    lineup,
    youth: true,
  });
  assert.equal(matchup.pitcherId, 20);
  assert.equal(matchup.pitchCount, 9);
  assert.equal(matchup.batterId, 110);
  assert.equal(matchup.batterOrder, 10);
});

test('an adult lineup wraps to the leadoff hitter after nine plate appearances', () => {
  const lineup = [
    { teamId: 1, playerId: 20, battingOrder: 1, position: 1, isStarter: true, isActive: true },
    { teamId: 2, playerId: 199, battingOrder: 10, position: 1, isStarter: true, isActive: true },
  ];
  const events: ScoreboardEventLite[] = [];
  for (let order = 1; order <= 9; order += 1) {
    lineup.push({
      teamId: 2,
      playerId: 100 + order,
      battingOrder: order,
      position: 8,
      isStarter: true,
      isActive: true,
    });
    events.push({
      eventNumber: order,
      inning: 1,
      half: 'top',
      batterId: 100 + order,
      pitcherId: 20,
      eventType: 'single',
    });
  }
  const matchup = broadcastMatchup({
    state: { inning: 1, half: 'top' },
    homeTeamId: 1,
    awayTeamId: 2,
    events,
    lineup,
    youth: false,
  });
  assert.equal(matchup.batterId, 101);
  assert.equal(matchup.batterOrder, 1);
  assert.equal(matchup.pitcherId, 20);
});

test('the leadoff batter is named before the first pitch', () => {
  const matchup = broadcastMatchup({
    state: { inning: 1, half: 'top' },
    homeTeamId: 1,
    awayTeamId: 2,
    events: [],
    lineup: [
      { teamId: 1, playerId: 20, battingOrder: 9, position: 1, isStarter: true, isActive: true },
      { teamId: 2, playerId: 10, battingOrder: 1, position: 8, isStarter: true, isActive: false },
      { teamId: 2, playerId: 15, battingOrder: 1, position: 8, isStarter: false, isActive: true },
    ],
  });
  assert.equal(matchup.pitcherId, 20);
  assert.equal(matchup.pitchCount, 0);
  assert.equal(matchup.batterId, 15);
  assert.equal(matchup.batterOrder, 1);
});

test('a youth lineup with no pitcher is coach pitch and stays off the overlay', () => {
  const matchup = broadcastMatchup({
    state: { inning: 1, half: 'top' },
    homeTeamId: 1,
    awayTeamId: 2,
    events: [
      { eventNumber: 1, inning: 1, half: 'top', batterId: 10, pitcherId: null, eventType: 'pitch', eventDetail: 'strike' },
    ],
    youth: true,
    lineup: [
      { teamId: 2, playerId: 10, battingOrder: 1, position: 8, isStarter: true, isActive: true },
      { teamId: 1, playerId: 30, battingOrder: 1, position: 2, isStarter: true, isActive: true },
    ],
  });
  assert.equal(matchup.pitcherId, null);
  assert.equal(matchup.pitchCount, null);
  const board = scoreboardSituation({
    id: 1,
    status: 'live',
    state: initialGameState(),
    awayName: 'Away',
    awayShort: null,
    homeName: 'Home',
    homeShort: null,
    awayLogoUrl: null,
    homeLogoUrl: null,
    pitcherName: null,
    pitchCount: matchup.pitchCount,
    batterName: 'Lee',
    batterOrder: 1,
    batterAvg: '.250',
  });
  assert.equal(board.pitcherName, null);
});

test('a lineup pitcher is shown with a zero count before the first pitch', () => {
  const matchup = broadcastMatchup({
    state: { inning: 1, half: 'top' },
    homeTeamId: 1,
    awayTeamId: 2,
    events: [],
    lineup: [
      { teamId: 1, playerId: 20, battingOrder: 9, position: 1, isStarter: true, isActive: true },
    ],
  });
  assert.equal(matchup.pitcherId, 20);
  assert.equal(matchup.pitchCount, 0);
  assert.equal(matchup.batterId, null);
});
