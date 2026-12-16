import assert from 'node:assert/strict';
import test from 'node:test';
import { scorerMayAccess } from './statistician-guards.js';

test('a scorer can change games and the live book', () => {
  assert.equal(scorerMayAccess('/api/admin/games'), true);
  assert.equal(scorerMayAccess('/api/admin/games/4'), true);
  assert.equal(scorerMayAccess('/api/admin/scoring/4/events'), true);
});

test('a scorer cannot reach backup by hiding it in the games path', () => {
  assert.equal(scorerMayAccess('/api/admin/backup/import'), false);
  assert.equal(scorerMayAccess('/api/admin/games/../backup/import'), false);
  assert.equal(scorerMayAccess('/api/admin/users'), false);
});
