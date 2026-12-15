import assert from 'node:assert/strict';
import test from 'node:test';
import { createLoginLimiter } from './login-rate-limit.js';

test('reserve before verification, release successes, expire failures and bound memory', () => {
  const reserve = createLoginLimiter(4, 2);
  const a = reserve('A', 'one', 0), b = reserve('a', 'one', 0);
  assert.ok(a.ok && b.ok);
  assert.equal(reserve('b', 'one', 0).ok, false);
  a.finish(false);
  a.finish(false);
  b.finish(true);
  for (let i = 0; i < 7; i++) {
    const attempt = reserve('a', 'one', 0);
    assert.ok(attempt.ok);
    attempt.finish(true);
  }
  assert.equal(reserve(' A ', 'one', 0).ok, false);
  const other = reserve('b', 'two', 0);
  assert.ok(other.ok);
  other.finish(true);
  assert.equal(reserve('c', 'three', 0).ok, false);
  assert.equal(reserve('a', 'one', 900_000).ok, true);
});

test('different emails share an address budget', () => {
  const reserve = createLoginLimiter();
  for (let i = 0; i < 80; i++) {
    const attempt = reserve(String(i), 'shared');
    assert.ok(attempt.ok);
    attempt.finish(true);
  }
  assert.equal(reserve('someone', 'shared').ok, false);
  assert.equal(reserve('someone', 'other').ok, true);
});
