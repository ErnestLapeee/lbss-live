import assert from 'node:assert/strict';
import test from 'node:test';
import { deactivationBlockedMessage, readSeasonMembership } from './team-membership.js';

test('team updates that do not mention a league leave membership alone', () => {
  assert.deepEqual(readSeasonMembership(undefined), { action: 'skip' });
  assert.deepEqual(readSeasonMembership({ name: 'Red Bulls U13' }), { action: 'skip' });
});

test('moving a club into an age group requires the season and the league together', () => {
  assert.equal(readSeasonMembership({ seasonId: 11 }).action, 'error');
  assert.equal(readSeasonMembership({ leagueId: 8 }).action, 'error');
  assert.deepEqual(readSeasonMembership({ seasonId: 11, leagueId: 8 }), {
    action: 'set',
    seasonId: 11,
    leagueId: 8,
  });
  assert.deepEqual(readSeasonMembership({ seasonId: '11', leagueId: null }), {
    action: 'set',
    seasonId: 11,
    leagueId: null,
  });
});

test('a youth club in the wrong age group is told how to move or leave the season', () => {
  const message = deactivationBlockedMessage({
    games: false,
    roster: false,
    leagues: [
      {
        leagueName: 'U11',
        seasonYear: 2026,
        seasonName: 'Bernu Ziemas Beisbola Liga 2026',
        leagueLevel: 'youth',
      },
    ],
  });
  assert.equal(
    message,
    'This club is still in the U11 age group (2026 Bernu Ziemas Beisbola Liga 2026). Open the team and move it to another age group, or remove it from that season. It cannot be deactivated while it belongs to a league.',
  );
  assert.equal(message?.includes('Season setup'), false);
});

test('games block deactivation and still allow an age-group change', () => {
  const message = deactivationBlockedMessage({
    games: true,
    roster: false,
    leagues: [
      {
        leagueName: 'U11',
        seasonYear: 2026,
        seasonName: 'Junioriem',
        leagueLevel: 'youth',
      },
    ],
  });
  assert.match(message ?? '', /scheduled or recorded games/);
  assert.match(message ?? '', /change its age group on the team form/);
  assert.equal(message?.includes('Season setup'), false);
});

test('an adult club is asked to leave the season, without an age-group instruction', () => {
  const message = deactivationBlockedMessage({
    games: false,
    roster: true,
    leagues: [
      {
        leagueName: 'LBL',
        seasonYear: 2026,
        seasonName: 'LBL 2026',
        leagueLevel: 'adult',
      },
    ],
  });
  assert.match(message ?? '', /still has players on a roster/);
  assert.match(message ?? '', /still in the LBL league \(2026 LBL 2026\)/);
  assert.match(message ?? '', /remove it from that season/);
  assert.equal(message?.includes('age group'), false);
});

test('a club with no league, roster, or games can be deactivated', () => {
  assert.equal(deactivationBlockedMessage({ games: false, roster: false, leagues: [] }), null);
});
