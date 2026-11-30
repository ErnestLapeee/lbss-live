import assert from 'node:assert/strict';
import test from 'node:test';
import { initialGameState } from '@lbss/shared';
import { scoreboardSituation, teamLabel } from './scoreboard-situation.js';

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
    awayName: 'RIG',
    homeName: 'Liepaja',
  });
});
