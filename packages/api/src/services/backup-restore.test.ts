import assert from 'node:assert/strict';
import test from 'node:test';
import { seasons } from '../db/schema/seasons.js';
import { orderSeasonRows, reviveBackupRow, restoredAccounts, validateBackupTables, InvalidBackup, type BackupPayload } from './backup-restore.js';

test('exported timestamps become dates drizzle can write back', () => {
  const scheduledAt = '2026-08-02T12:30:00.000Z';
  assert.throws(() => seasons.createdAt.mapToDriverValue(scheduledAt as never));

  const row = reviveBackupRow({
    createdAt: scheduledAt,
    startDate: '2026-05-17T00:00:00.000Z',
    dateOfBirth: '1990-01-02',
    runnersScored: [4, 9],
    lastComputedAt: null,
  });

  assert.ok(row.createdAt instanceof Date);
  assert.equal(seasons.createdAt.mapToDriverValue(row.createdAt as Date), scheduledAt);
  assert.equal(row.startDate, '2026-05-17');
  assert.equal(row.dateOfBirth, '1990-01-02');
  assert.deepEqual(row.runnersScored, [4, 9]);
  assert.equal(row.lastComputedAt, null);
});

test('a playoff season is inserted after the regular season it belongs to', () => {
  const ordered = orderSeasonRows([
    { id: 9, name: 'Playoffs', parentSeasonId: 3 },
    { id: 3, name: 'Regular', parentSeasonId: null },
  ]);
  assert.deepEqual(ordered.map((row) => row.id), [3, 9]);
});

test('backup credentials cannot replace current passwords, elevate staff or reactivate users', () => {
  const local = [
    { id: 1, email: 'admin@example.test', role: 'admin', isActive: true, passwordHash: 'local' },
    { id: 2, email: 'scorer@example.test', role: 'statistician', isActive: true, passwordHash: 'local2' },
    { id: 3, email: 'past@example.test', role: 'admin', isActive: false, passwordHash: 'local3' },
  ];
  const rows = restoredAccounts([
    { ...local[0], passwordHash: 'ignored' },
    { ...local[1], role: 'admin' },
    { ...local[2], isActive: true },
    { ...local[0], id: 4, email: 'unknown@example.test' },
  ], local, 1, 'disabled');
  assert.equal(rows[0].passwordHash, 'local');
  assert.equal(rows[0].isActive, true);
  for (const row of rows.slice(1)) {
    assert.equal(row.isActive, false);
    assert.equal(row.passwordHash, 'disabled');
  }
  assert.throws(() => restoredAccounts([], local, 1, 'disabled'), InvalidBackup);
  assert.throws(() => restoredAccounts([{ ...local[0], email: 'wrong@example.test' }], local, 1, 'disabled'), InvalidBackup);
});

test('missing backup tables are rejected before replacement', () => {
  assert.throws(() => validateBackupTables({ version: 3, data: {} } as BackupPayload), InvalidBackup);
});

test('invalid season graphs cannot silently drop a season or recurse indefinitely', () => {
  for (const rows of [
    [{ id: 1 }, { id: 1 }],
    [{ id: 1, parentSeasonId: 2 }],
    [{ id: 1, parentSeasonId: 2 }, { id: 2, parentSeasonId: 1 }],
  ]) assert.throws(() => orderSeasonRows(rows), InvalidBackup);
});
