import assert from 'node:assert/strict';
import test from 'node:test';
import { lineScoreHitsErrors } from './src/lib/line-score-totals.ts';

test('hits belong to the batting team and errors to the fielding team', () => {
  const totals = lineScoreHitsErrors([
    { eventType: 'single', half: 'top', errorsOnPlay: 1 },
    { eventType: 'error', half: 'bot', errorsOnPlay: 0 },
    { eventType: 'home_run', half: 'bot' },
    { eventType: 'single', half: 'top', isDeleted: true },
  ]);
  assert.deepEqual(totals, { awayHits: 1, homeHits: 1, awayErrors: 1, homeErrors: 1 });
});
