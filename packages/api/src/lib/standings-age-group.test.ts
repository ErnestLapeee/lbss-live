import assert from 'node:assert/strict';
import test from 'node:test';
import { omitIdleYouthRowsFromOtherGroups, type AgeGroupLeague } from './standings-age-group.js';

const leagues: AgeGroupLeague[] = [
  { id: 9, seasonId: 11, leagueLevel: 'youth' },
  { id: 8, seasonId: 11, leagueLevel: 'youth' },
  { id: 3, seasonId: 8, leagueLevel: 'adult' },
];

test('a youth club with results in another age group is left out of an empty table', () => {
  const rows = omitIdleYouthRowsFromOtherGroups(
    [
      { leagueId: 9, teamId: 19, gamesPlayed: 0, teamName: 'Red Bulls U13' },
      { leagueId: 9, teamId: 17, gamesPlayed: 3, teamName: 'Red Bulls U11' },
      { leagueId: 8, teamId: 19, gamesPlayed: 2, teamName: 'Red Bulls U13' },
    ],
    leagues,
  );
  assert.deepEqual(rows.map((row) => [row.leagueId, row.teamId]), [
    [9, 17],
    [8, 19],
  ]);
});

test('a youth club that has not played anywhere stays in its age group', () => {
  const rows = omitIdleYouthRowsFromOtherGroups(
    [{ leagueId: 9, teamId: 30, gamesPlayed: 0, teamName: 'New Club U11' }],
    leagues,
  );
  assert.equal(rows.length, 1);
});

test('adult standings keep a winless club even when it has games in another league', () => {
  const rows = omitIdleYouthRowsFromOtherGroups(
    [
      { leagueId: 3, teamId: 4, gamesPlayed: 0 },
      { leagueId: 4, teamId: 4, gamesPlayed: 5 },
    ],
    [
      { id: 3, seasonId: 8, leagueLevel: 'adult' },
      { id: 4, seasonId: 8, leagueLevel: 'adult' },
    ],
  );
  assert.equal(rows.length, 2);
});
