import assert from 'node:assert/strict';
import test from 'node:test';
import { compareDirectoryPlayers, paymentFromRosters, type DirectoryPlayerRow } from './src/lib/player-directory.ts';

const row = (id: number, partial: Partial<DirectoryPlayerRow> = {}): DirectoryPlayerRow & { id: number } => ({
  id,
  firstName: 'A',
  lastName: 'A',
  nationality: null,
  bats: null,
  throws: null,
  dateOfBirth: null,
  ...partial,
});

test('roster payment is the same paid or unpaid flag as the team page', () => {
  const payment = paymentFromRosters([
    { players: [{ playerId: 1, licensePaid: 'paid' }, { playerId: 2, licensePaid: null }] },
    { players: [{ playerId: 1, licensePaid: 'unpaid' }, { playerId: 3, licensePaid: 'unpaid' }] },
  ]);
  assert.equal(payment.get(1), 'paid');
  assert.equal(payment.get(2), 'unpaid');
  assert.equal(payment.get(3), 'unpaid');
  assert.equal(payment.has(4), false);
});

test('the directory sorts by last name and keeps players without a date at the end', () => {
  const players = [
    row(1, { firstName: 'Krišjānis', lastName: 'Lapiņš', dateOfBirth: '2014-05-02' }),
    row(2, { firstName: 'Anna', lastName: 'Ābele', dateOfBirth: null }),
    row(3, { firstName: 'Jānis', lastName: 'Bērziņš', dateOfBirth: '2013-01-01' }),
  ];
  const byName = [...players].sort((a, b) => compareDirectoryPlayers(a, b, 'name', 'asc', new Map()));
  assert.deepEqual(byName.map((player) => player.id), [2, 3, 1]);

  const byDobDesc = [...players].sort((a, b) => compareDirectoryPlayers(a, b, 'dob', 'desc', new Map()));
  assert.deepEqual(byDobDesc.map((player) => player.id), [1, 3, 2]);
});
