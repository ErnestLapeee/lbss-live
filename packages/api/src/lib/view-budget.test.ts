import test from 'node:test';
import assert from 'node:assert/strict';
import { createViewBudget } from './view-budget.js';

test('views leave database capacity for other work and re-admit requests after release', () => {
  const reserve = createViewBudget(() => 0);
  const releases = Array.from({ length: 8 }, () => reserve());
  assert.ok(releases.every(release => release));
  assert.equal(reserve(), null);
  releases[0]!();
  releases[0]!();
  assert.ok(reserve());
  assert.equal(reserve(), null);
});

test('direct views have a separate source limit and share the refill budget with the proxy', () => {
  let time = 0;
  const reserve = createViewBudget(() => time);
  for (let i = 0; i < 120; i++) {
    const release = reserve('direct');
    assert.ok(release);
    release();
  }
  assert.equal(reserve(), null);
  time = 49;
  assert.equal(reserve('another'), null);
  time = 50;
  assert.equal(reserve('direct'), null);
  assert.ok(reserve('another'));
  assert.equal(reserve(), null);
  time = 100;
  assert.ok(reserve());
  time = 60_000;
  assert.ok(reserve('direct'));
});
