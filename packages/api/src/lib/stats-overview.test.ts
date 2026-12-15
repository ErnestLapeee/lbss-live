import test from 'node:test';
import assert from 'node:assert/strict';
import { inFlightReads } from './in-flight.js';

test('overlapping reads share work, keep seasons separate and never cache completed totals', async () => {
  const read = inFlightReads<number>(2);
  let count = 0;
  const task = async () => ++count;
  const first = read('a', task);
  const second = read('b', task);
  assert.equal(read('c', task), null);
  assert.equal(read('a', task), first);
  assert.deepEqual(await Promise.all([first, second]), [1, 2]);
  assert.equal(await read('a', task), 3);
});

test('failed reads release capacity and all waiters see the same error', async () => {
  const read = inFlightReads<number>(1);
  const first = read('a', () => { throw new Error('unavailable'); });
  const second = read('a', async () => 1);
  assert.ok(first && second);
  await Promise.all([first, second].map(p => assert.rejects(p, /unavailable/)));
  assert.equal(await read('a', async () => 2), 2);
});
