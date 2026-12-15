import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { eq, and } from 'drizzle-orm';

const TEST_DB_URL = process.env.TEST_DATABASE_URL?.trim();

if (!TEST_DB_URL) {
  test('scoring lifecycle DB integration tests (skipped without TEST_DATABASE_URL)', { skip: 'Set TEST_DATABASE_URL to run PostgreSQL concurrency and rollback integration tests' }, () => {});
} else {
  // Explicitly route API DB connection to the dedicated test database only.
  process.env.DATABASE_URL = TEST_DB_URL;

  const [
    { db },
    schema,
    { buildApp },
    { finalizeGame },
  ] = await Promise.all([
    import('../db/index.js'),
    import('../db/schema/index.js'),
    import('../app.js'),
    import('../services/finalize-game.js'),
  ]);

  const {
    seasons,
    leagues,
    teams,
    leagueTeams,
    players,
    playerSeasons,
    games,
    gameEvents,
    gameLineups,
    playerGameBatting,
    playerGamePitching,
    playerGameFielding,
    playerSeasonBatting,
    playerSeasonPitching,
    playerSeasonFielding,
    standings,
    sessions,
    users,
  } = schema;

  after(() => db.$client.end());

  async function createFixture() {
    const suffix = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
    const [adminUser] = await db.insert(users).values({
      email: `test-admin-${suffix}@example.com`,
      passwordHash: 'not-used-in-direct-session',
      displayName: 'Test Admin',
      role: 'admin',
    }).returning();

    const [season] = await db.insert(seasons).values({
      year: 2099,
      name: `Test Season ${suffix}`,
      leagueLevel: 'adult',
    }).returning();

    const [league] = await db.insert(leagues).values({
      seasonId: season.id,
      name: `Test League ${suffix}`,
      slug: `test-league-${suffix}`,
    }).returning();

    const [homeTeam] = await db.insert(teams).values({
      name: `Home ${suffix}`,
      shortName: 'HOM',
      slug: `home-${suffix}`,
    }).returning();
    const [awayTeam] = await db.insert(teams).values({
      name: `Away ${suffix}`,
      shortName: 'AWY',
      slug: `away-${suffix}`,
    }).returning();

    await db.insert(leagueTeams).values([
      { leagueId: league.id, teamId: homeTeam.id },
      { leagueId: league.id, teamId: awayTeam.id },
    ]);

    const homePlayers: number[] = [];
    const awayPlayers: number[] = [];
    for (let i = 1; i <= 10; i++) {
      const [hp] = await db.insert(players).values({
        firstName: `Home${i}`,
        lastName: suffix,
        slug: `home-${i}-${suffix}`,
      }).returning();
      homePlayers.push(hp.id);
      const [ap] = await db.insert(players).values({
        firstName: `Away${i}`,
        lastName: suffix,
        slug: `away-${i}-${suffix}`,
      }).returning();
      awayPlayers.push(ap.id);
    }

    await db.insert(playerSeasons).values([
      ...homePlayers.map((playerId, i) => ({ playerId, teamId: homeTeam.id, seasonId: season.id, jerseyNumber: String(i + 1) })),
      ...awayPlayers.map((playerId, i) => ({ playerId, teamId: awayTeam.id, seasonId: season.id, jerseyNumber: String(i + 1) })),
    ]);

    const [game] = await db.insert(games).values({
      leagueId: league.id,
      homeTeamId: homeTeam.id,
      awayTeamId: awayTeam.id,
      scheduledAt: new Date(),
      status: 'scheduled',
    }).returning();

    const sessionId = `test-session-${suffix}`;
    await db.insert(sessions).values({
      id: sessionId,
      userId: adminUser.id,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    const cookie = `session=${sessionId}`;

    return {
      adminUser,
      season,
      league,
      homeTeam,
      awayTeam,
      homePlayers,
      awayPlayers,
      game,
      cookie,
      async cleanup() {
        await db.delete(playerGameFielding).where(eq(playerGameFielding.gameId, game.id));
        await db.delete(playerGamePitching).where(eq(playerGamePitching.gameId, game.id));
        await db.delete(playerGameBatting).where(eq(playerGameBatting.gameId, game.id));
        await db.delete(gameEvents).where(eq(gameEvents.gameId, game.id));
        await db.delete(gameLineups).where(eq(gameLineups.gameId, game.id));
        await db.delete(games).where(eq(games.id, game.id));
        await db.delete(standings).where(eq(standings.leagueId, league.id));
        await db.delete(playerSeasonBatting).where(eq(playerSeasonBatting.seasonId, season.id));
        await db.delete(playerSeasonPitching).where(eq(playerSeasonPitching.seasonId, season.id));
        await db.delete(playerSeasonFielding).where(eq(playerSeasonFielding.seasonId, season.id));
        await db.delete(playerSeasons).where(eq(playerSeasons.seasonId, season.id));
        await db.delete(leagueTeams).where(eq(leagueTeams.leagueId, league.id));
        await db.delete(leagues).where(eq(leagues.id, league.id));
        await db.delete(seasons).where(eq(seasons.id, season.id));
        for (const pid of [...homePlayers, ...awayPlayers]) {
          await db.delete(players).where(eq(players.id, pid));
        }
        await db.delete(teams).where(eq(teams.id, homeTeam.id));
        await db.delete(teams).where(eq(teams.id, awayTeam.id));
        await db.delete(sessions).where(eq(sessions.id, sessionId));
        await db.delete(users).where(eq(users.id, adminUser.id));
      },
    };
  }

  test('serialized concurrent mutations, idempotent retries, status transitions, and atomic finalization rollback', async () => {
    const app = await buildApp();
    const fx = await createFixture();
    try {
      // Cannot start before lineups exist
      const prematureStart = await app.inject({
        method: 'POST',
        url: `/api/admin/scoring/${fx.game.id}/start`,
        headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' },
      });
      assert.equal(prematureStart.statusCode, 400);

      // Cannot bypass lifecycle via generic admin PUT
      const bypassFinal = await app.inject({
        method: 'PUT',
        url: `/api/admin/games/${fx.game.id}`,
        headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' },
        payload: { status: 'final' },
      });
      assert.equal(bypassFinal.statusCode, 409);

      // Submit starting lineups
      for (const [teamId, playerIds] of [
        [fx.homeTeam.id, fx.homePlayers],
        [fx.awayTeam.id, fx.awayPlayers],
      ] as const) {
        const lineupRes = await app.inject({
          method: 'POST',
          url: `/api/admin/scoring/${fx.game.id}/lineup`,
          headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' },
          payload: {
            teamId,
            lineup: playerIds.slice(0, 9).map((playerId, i) => ({ playerId, battingOrder: i + 1, position: i + 1 })),
          },
        });
        assert.equal(lineupRes.statusCode, 200, lineupRes.payload);
      }

      // Start -> pause -> resume transitions
      const startRes = await app.inject({
        method: 'POST',
        url: `/api/admin/scoring/${fx.game.id}/start`,
        headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' },
        payload: { umpire: 'Test umpire', officialScorer: 'Test scorer' },
      });
      assert.equal(startRes.statusCode, 200);

      const pauseRes = await app.inject({
        method: 'POST',
        url: `/api/admin/scoring/${fx.game.id}/pause`,
        headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' },
      });
      assert.equal(pauseRes.statusCode, 200);

      const resumeRes = await app.inject({
        method: 'POST',
        url: `/api/admin/scoring/${fx.game.id}/resume`,
        headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' },
      });
      assert.equal(resumeRes.statusCode, 200);

      // Concurrent duplicate event retries with same clientOpId produce exactly one event
      const opId = `op-dup-${Date.now()}`;
      const [evA, evB] = await Promise.all([
        app.inject({
          method: 'POST',
          url: `/api/admin/scoring/${fx.game.id}/event`,
          headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' },
          payload: {
            clientOpId: opId,
            inning: 1,
            half: 'top',
            batterId: fx.awayPlayers[0],
            pitcherId: fx.homePlayers[0],
            eventType: 'single',
            runnerFirstId: fx.awayPlayers[0],
          },
        }),
        app.inject({
          method: 'POST',
          url: `/api/admin/scoring/${fx.game.id}/event`,
          headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' },
          payload: {
            clientOpId: opId,
            inning: 1,
            half: 'top',
            batterId: fx.awayPlayers[0],
            pitcherId: fx.homePlayers[0],
            eventType: 'single',
            runnerFirstId: fx.awayPlayers[0],
          },
        }),
      ]);
      assert.equal(evA.statusCode, 200);
      assert.equal(evB.statusCode, 200);
      const eventsAfterDup = await db.select().from(gameEvents).where(eq(gameEvents.gameId, fx.game.id));
      assert.equal(eventsAfterDup.length, 1);

      // Concurrent distinct appends serialize cleanly without duplicate event_number errors
      const [p1, p2] = await Promise.all([
        app.inject({
          method: 'POST',
          url: `/api/admin/scoring/${fx.game.id}/event`,
          headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' },
          payload: {
            clientOpId: `op-p1-${Date.now()}`,
            inning: 1,
            half: 'top',
            batterId: fx.awayPlayers[1],
            pitcherId: fx.homePlayers[0],
            eventType: 'pitch',
            eventDetail: 'ball',
          },
        }),
        app.inject({
          method: 'POST',
          url: `/api/admin/scoring/${fx.game.id}/event`,
          headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' },
          payload: {
            clientOpId: `op-p2-${Date.now()}`,
            inning: 1,
            half: 'top',
            batterId: fx.awayPlayers[1],
            pitcherId: fx.homePlayers[0],
            eventType: 'pitch',
            eventDetail: 'called_strike',
          },
        }),
      ]);
      assert.equal(p1.statusCode, 200);
      assert.equal(p2.statusCode, 200);

      // Concurrent undo with same targetEventNumber only undoes once
      const [u1, u2] = await Promise.all([
        app.inject({
          method: 'POST',
          url: `/api/admin/scoring/${fx.game.id}/undo`,
          headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' },
          payload: { clientOpId: `op-undo-1-${Date.now()}`, targetEventNumber: 3 },
        }),
        app.inject({
          method: 'POST',
          url: `/api/admin/scoring/${fx.game.id}/undo`,
          headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' },
          payload: { clientOpId: `op-undo-2-${Date.now()}`, targetEventNumber: 3 },
        }),
      ]);
      assert.equal(u1.statusCode, 200);
      assert.equal(u2.statusCode, 200);
      const activeAfterUndo = await db.select().from(gameEvents).where(and(eq(gameEvents.gameId, fx.game.id), eq(gameEvents.isDeleted, false)));
      assert.equal(activeAfterUndo.length, 2);

      // Concurrent redo with same clientOpId only redoes once
      const redoOpId = `op-redo-${Date.now()}`;
      const [r1, r2] = await Promise.all([
        app.inject({
          method: 'POST',
          url: `/api/admin/scoring/${fx.game.id}/redo`,
          headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' },
          payload: { clientOpId: redoOpId, targetEventNumber: 3 },
        }),
        app.inject({
          method: 'POST',
          url: `/api/admin/scoring/${fx.game.id}/redo`,
          headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' },
          payload: { clientOpId: redoOpId, targetEventNumber: 3 },
        }),
      ]);
      assert.equal(r1.statusCode, 200);
      assert.equal(r2.statusCode, 200);
      const activeAfterRedo = await db.select().from(gameEvents).where(and(eq(gameEvents.gameId, fx.game.id), eq(gameEvents.isDeleted, false)));
      assert.equal(activeAfterRedo.length, 3);

      // Failure injected during finalization rolls back ALL derived rows, season stats, standings, and game status
      await assert.rejects(
        () => finalizeGame(fx.game.id, fx.adminUser.id, {
          beforeCommitHook: async () => {
            throw new Error('INJECTED_FINALIZE_FAILURE');
          },
        }),
        /INJECTED_FINALIZE_FAILURE/,
      );

      const [gameAfterFail] = await db.select().from(games).where(eq(games.id, fx.game.id)).limit(1);
      assert.equal(gameAfterFail?.isFinalized, false);
      assert.equal(gameAfterFail?.status, 'live');
      const gameBattingAfterFail = await db.select().from(playerGameBatting).where(eq(playerGameBatting.gameId, fx.game.id));
      const seasonBattingAfterFail = await db.select().from(playerSeasonBatting).where(eq(playerSeasonBatting.seasonId, fx.season.id));
      const standingsAfterFail = await db.select().from(standings).where(eq(standings.leagueId, fx.league.id));
      assert.equal(gameBattingAfterFail.length, 0);
      assert.equal(seasonBattingAfterFail.length, 0);
      assert.equal(standingsAfterFail.length, 0);

      // Normal finalization commits cleanly and blocks second finalize
      const finRes = await app.inject({
        method: 'POST',
        url: `/api/admin/scoring/${fx.game.id}/finalize`,
        headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' },
      });
      assert.equal(finRes.statusCode, 200);

      const finAgain = await app.inject({
        method: 'POST',
        url: `/api/admin/scoring/${fx.game.id}/finalize`,
        headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' },
      });
      assert.equal(finAgain.statusCode, 409);

      const saved = await app.inject({
        method: 'PUT',
        url: `/api/admin/scoring/${fx.game.id}/event/${eventsAfterDup[0].id}`,
        headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' },
        payload: { eventType: 'double', runnerFirstId: null, runnerSecondId: fx.awayPlayers[0] },
      });
      assert.equal(saved.statusCode, 200, saved.body);
      const [corrected] = await db.select().from(playerGameBatting).where(and(
        eq(playerGameBatting.gameId, fx.game.id), eq(playerGameBatting.playerId, fx.awayPlayers[0]),
      ));
      assert.equal(corrected.singles, 0);
      assert.equal(corrected.doubles, 1);

      const statsUrl = `/api/admin/games/${fx.game.id}/stats`;
      const headers = { cookie: fx.cookie, 'x-lbss-csrf': '1' };
      const readStats = async () => (await app.inject({ method: 'GET', url: statsUrl, headers })).json();
      const manual = async (kind: string, playerId: number, patch: Record<string, unknown>) => {
        const original = (await readStats())[kind]?.find((r: { playerId: number }) => r.playerId === playerId) ?? {};
        return app.inject({ method: 'PUT', url: statsUrl + '/' + kind + '/' + playerId, headers, payload: { original, patch } });
      };
      const blind = await app.inject({ method: 'PUT', url: statsUrl + '/batting/' + corrected.playerId, headers, payload: { rbi: 5 } });
      assert.equal(blind.statusCode, 428);
      for (const value of ['', -1, 1.5, 'not a number', false]) {
        const invalid = await manual('batting', fx.awayPlayers[0], { doubles: 2, runs: value });
        assert.equal(invalid.statusCode, 400, invalid.body);
      }
      assert.equal((await manual('unknown', fx.awayPlayers[0], { errors: 1 })).statusCode, 400);
      assert.equal((await manual('batting', fx.homePlayers[9], { doubles: 3 })).statusCode, 404);
      assert.equal((await manual('pitching', fx.homePlayers[0], { inningsPitched: '4.3' })).statusCode, 400);
      assert.equal((await manual('pitching', fx.homePlayers[0], { inningsPitched: '1000.0' })).statusCode, 400);
      const pitcherLine = await manual('pitching', fx.homePlayers[0], { inningsPitched: '4.2', decision: null });
      assert.equal(pitcherLine.statusCode, 200, pitcherLine.body);
      assert.equal(pitcherLine.json().row.inningsPitched, '4.2');
      assert.equal(pitcherLine.json().row.decision, null);
      const batch = (lines: unknown[]) => app.inject({
        method: 'PUT', url: `/api/admin/games/${fx.game.id}/stats`,
        headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' }, payload: { lines },
      });
      const first = { kind: 'batting', playerId: corrected.playerId, original: corrected, patch: { rbi: 5 } };
      const pitcher = pitcherLine.json().row;
      const invalid = await batch([first, {
        kind: 'pitching', playerId: pitcher.playerId, original: pitcher, patch: { runsAllowed: 0, earnedRuns: 1 },
      }]);
      assert.equal(invalid.statusCode, 400, invalid.body);
      const stale = await batch([{ ...first, original: { ...corrected, doubles: 7 } }]);
      assert.equal(stale.statusCode, 409, stale.body);
      const [unchanged] = await db.select().from(playerGameBatting).where(eq(playerGameBatting.id, corrected.id));
      assert.equal(unchanged.doubles, 1);
      assert.equal(unchanged.rbi, corrected.rbi);
      const editedLine = await manual('batting', fx.awayPlayers[0], { rbi: '2' });
      assert.equal(editedLine.statusCode, 200, editedLine.body);
      assert.equal(editedLine.json().row.rbi, 2);
      assert.equal(editedLine.json().row.doubles, 1);
      const [seasonLine] = await db.select().from(playerSeasonBatting).where(and(
        eq(playerSeasonBatting.seasonId, fx.season.id), eq(playerSeasonBatting.playerId, fx.awayPlayers[0]),
      ));
      assert.equal(seasonLine.rbi, 2);
      const [eventAfterManual] = await db.select().from(gameEvents).where(eq(gameEvents.id, eventsAfterDup[0].id));
      assert.equal(eventAfterManual.rbi, eventsAfterDup[0].rbi);
      const history = (await readStats()).history;
      assert.equal(history.length, 2, 'invalid batches and stale changes leave no history');
      assert.equal(history[0].editorId, fx.adminUser.id);
      assert.equal(history[0].changes[0].before, corrected.rbi);
      assert.equal(history[0].changes[0].after, 2);
      const correct = () => app.inject({
        method: 'PUT', url: `/api/admin/scoring/${fx.game.id}/event/${eventsAfterDup[0].id}`,
        headers, payload: { eventType: 'single', runnerFirstId: fx.awayPlayers[0], runnerSecondId: null },
      });
      const blocked = await correct();
      assert.equal(blocked.statusCode, 409, blocked.body);
      const [stillDouble] = await db.select().from(gameEvents).where(eq(gameEvents.id, eventsAfterDup[0].id));
      assert.equal(stillDouble.eventType, 'double');
      const release = (revision: number) => app.inject({ method: 'POST', url: statsUrl + '/release', headers, payload: { revision } });
      assert.equal((await release(history[1].id)).statusCode, 409);
      await db.update(users).set({ role: 'statistician' }).where(eq(users.id, fx.adminUser.id));
      assert.equal((await release(history[0].id)).statusCode, 403);
      await db.update(users).set({ role: 'admin' }).where(eq(users.id, fx.adminUser.id));
      assert.equal((await release(history[0].id)).statusCode, 200);
      const changed = await correct();
      assert.equal(changed.statusCode, 200, changed.body);
      assert.equal((await readStats()).history[0].releasedBy, fx.adminUser.id);
    } finally {
      try {
        await fx.cleanup();
      } finally {
        await app.close();
      }
    }
  });

  test('historical corrections preserve unchanged fields and reject broken downstream plays', async () => {
    const app = await buildApp();
    const fx = await createFixture();
    try {
      const [first, second, third, fourth] = await db.insert(gameEvents).values([
        {
          gameId: fx.game.id, eventNumber: 1, inning: 1, half: 'top', eventType: 'single',
          batterId: fx.awayPlayers[0], runnerFirstId: fx.awayPlayers[0],
        },
        {
          gameId: fx.game.id, eventNumber: 2, inning: 1, half: 'top', eventType: 'stolen_base',
          batterId: fx.awayPlayers[0], runnerSecondId: fx.awayPlayers[0],
        },
        {
          gameId: fx.game.id, eventNumber: 3, inning: 1, half: 'top', eventType: 'end_half_inning',
          outsRecorded: 3,
        },
        {
          // A legacy score with no attribution should not block unrelated corrections.
          gameId: fx.game.id, eventNumber: 4, inning: 1, half: 'bot', eventType: 'triple',
          batterId: fx.homePlayers[0], runnerThirdId: fx.homePlayers[0], runsScored: 1,
        },
      ]).returning();
      const base = `/api/admin/scoring/${fx.game.id}`;
      const headers = { cookie: fx.cookie, 'x-lbss-csrf': '1' };

      const context = await app.inject({ method: 'GET', url: `${base}/state-at/2`, headers });
      assert.equal(context.statusCode, 200);
      assert.equal(context.json().before.bases.first, fx.awayPlayers[0]);
      assert.equal(context.json().state.bases.second, fx.awayPlayers[0]);

      const edit = (id: number, payload: Record<string, unknown>) => app.inject({
        method: 'PUT', url: `${base}/event/${id}`, headers, payload,
      });
      const remove = (id: number) => app.inject({ method: 'DELETE', url: `${base}/event/${id}`, headers });
      const brokenEdit = await edit(first.id, { runnerFirstId: null });
      assert.equal(brokenEdit.statusCode, 409, brokenEdit.body);
      assert.match(brokenEdit.json().message, /Play #2.*runner/i);
      const brokenRemove = await remove(first.id);
      assert.equal(brokenRemove.statusCode, 409, brokenRemove.body);
      assert.match(brokenRemove.json().message, /Play #2/);
      const missingHalf = await remove(third.id);
      assert.equal(missingHalf.statusCode, 409, missingHalf.body);
      assert.match(missingHalf.json().message, /Play #4/);
      const [persisted] = await db.select().from(gameEvents).where(eq(gameEvents.id, first.id));
      assert.equal(persisted.isDeleted, false);
      assert.equal(persisted.runnerFirstId, fx.awayPlayers[0]);

      const ok = await edit(first.id, { eventDetail: 'Corrected description' });
      assert.equal(ok.statusCode, 200, ok.body);
      const historical = await edit(fourth.id, { eventDetail: 'Recorded run' });
      assert.equal(historical.statusCode, 200, historical.body);
      const [corrected] = await db.select().from(gameEvents).where(eq(gameEvents.id, fourth.id));
      assert.equal(corrected.runsScored, 1);
      assert.deepEqual(corrected.runnersScored, []);
      assert.equal(corrected.eventDetail, 'Recorded run');

      const attributed = await edit(fourth.id, {
        eventType: 'home_run', runnerThirdId: null, rbi: 1,
        runnersScored: [fx.homePlayers[0]], runnerScoredReasons: ['on_play'],
      });
      assert.equal(attributed.statusCode, 200, attributed.body);
      assert.equal(attributed.json().state.homeScore, 1);
      const [credited] = await db.select().from(gameEvents).where(eq(gameEvents.id, fourth.id));
      assert.deepEqual(credited.runnersScored, [fx.homePlayers[0]]);
      assert.equal(credited.runnerThirdId, null);

      const removed = await remove(fourth.id);
      assert.equal(removed.statusCode, 200, removed.body);
      assert.equal(removed.json().state.homeScore, 0);
      assert.equal((await remove(fourth.id)).statusCode, 200);
      assert.equal((await remove(second.id)).statusCode, 200);
    } finally {
      try { await fx.cleanup(); }
      finally { await app.close(); }
    }
  });

  test('an earlier correction cannot silently reassign a caught stealing', async () => {
    const app = await buildApp();
    const fx = await createFixture();
    try {
      const [reach] = await db.insert(gameEvents).values([
        {
          gameId: fx.game.id, eventNumber: 1, inning: 1, half: 'top', eventType: 'single',
          batterId: fx.awayPlayers[0], runnerFirstId: fx.awayPlayers[0],
        },
        {
          gameId: fx.game.id, eventNumber: 2, inning: 1, half: 'top', eventType: 'caught_stealing',
          batterId: fx.awayPlayers[1], outsRecorded: 1,
        },
      ]).returning();
      const url = `/api/admin/scoring/${fx.game.id}/event/${reach.id}`;
      const headers = { cookie: fx.cookie, 'x-lbss-csrf': '1' };

      const reassigned = await app.inject({
        method: 'PUT', url, headers,
        payload: { batterId: fx.awayPlayers[1], runnerFirstId: fx.awayPlayers[1] },
      });
      assert.equal(reassigned.statusCode, 409, reassigned.body);
      assert.match(reassigned.json().message, /Play #2.*runner credited/i);
      const removed = await app.inject({ method: 'DELETE', url, headers });
      assert.equal(removed.statusCode, 409, removed.body);
      assert.match(removed.json().message, /Play #2.*runner credited/i);
      const saved = await app.inject({ method: 'PUT', url, headers, payload: { eventDetail: 'Hit single' } });
      assert.equal(saved.statusCode, 200, saved.body);
      const [persisted] = await db.select().from(gameEvents).where(eq(gameEvents.id, reach.id));
      assert.equal(persisted.runnerFirstId, fx.awayPlayers[0]);
      assert.equal(persisted.isDeleted, false);
    } finally {
      try { await fx.cleanup(); }
      finally { await app.close(); }
    }
  });

  test('two games finishing together preserve both games, standings and season lines', async () => {
    const fx = await createFixture();
    const app = await buildApp();
    const home = fx.homePlayers[0], away = fx.awayPlayers[0];
    let secondId: number | undefined;
    try {
      const live = { status: 'live', homeScore: 0, awayScore: 1 };
      await db.update(games).set(live).where(eq(games.id, fx.game.id));
      const [second] = await db.insert(games).values({
        leagueId: fx.league.id, homeTeamId: fx.homeTeam.id, awayTeamId: fx.awayTeam.id,
        scheduledAt: new Date(), ...live,
      }).returning();
      secondId = second.id;
      for (const gameId of [fx.game.id, second.id]) {
        await db.insert(gameLineups).values([
          { gameId, teamId: fx.homeTeam.id, playerId: home, battingOrder: 1, position: 1 },
          { gameId, teamId: fx.awayTeam.id, playerId: away, battingOrder: 1, position: 1 },
        ]);
        await db.insert(gameEvents).values([
          { gameId, eventNumber: 1, inning: 1, half: 'top', eventType: 'home_run', pitcherId: home,
            batterId: away, runsScored: 1, runnersScored: [away], rbi: 1 },
          { gameId, eventNumber: 2, inning: 1, half: 'bot', eventType: 'ground_out', pitcherId: away,
            batterId: home, outsRecorded: 1, putoutFielderIds: [away] },
        ]);
      }
      const results = await Promise.allSettled([fx.game.id, second.id].map(id => finalizeGame(id, fx.adminUser.id)));
      for (const result of results) if (result.status === 'rejected') throw result.reason;
      const [b] = await db.select().from(playerSeasonBatting).where(and(
        eq(playerSeasonBatting.seasonId, fx.season.id), eq(playerSeasonBatting.playerId, away)));
      const [p] = await db.select().from(playerSeasonPitching).where(and(
        eq(playerSeasonPitching.seasonId, fx.season.id), eq(playerSeasonPitching.playerId, home)));
      const [f] = await db.select().from(playerSeasonFielding).where(and(
        eq(playerSeasonFielding.seasonId, fx.season.id), eq(playerSeasonFielding.playerId, away)));
      const [s] = await db.select().from(standings).where(and(
        eq(standings.leagueId, fx.league.id), eq(standings.teamId, fx.awayTeam.id)));
      assert.equal(b.homeRuns, 2);
      assert.equal(p.homeRunsAllowed, 2);
      assert.equal(f.putouts, 2);
      assert.equal(s.wins, 2);

      const stats = (path: string) => app.inject({ method: 'GET', url: '/api/public/stats/' + path });
      for (const query of ['seasonId=all', `seasonId=${fx.season.id}`, `leagueId=${fx.league.id}`]) {
        const response = await stats('overview?' + query);
        assert.equal(response.statusCode, 200, response.payload);
        const bundle = response.json();
        assert.equal(bundle.batting.find((row: { playerId: number }) => row.playerId === away).homeRuns, 2);
        for (const [section, key] of Object.entries({
          batting: 'batting', pitching: 'pitching', fielding: 'fielding',
          leaders: 'battingLeaders', 'pitching-leaders': 'pitchingLeaders',
        })) {
          const direct = await stats(section + '?' + query);
          assert.equal(direct.statusCode, 200, direct.payload);
          assert.deepEqual(bundle[key], direct.json());
        }
      }
      for (const invalid of ['seasonId=2z', 'seasonId=0', 'seasonId=2147483648', 'seasonId=2&seasonId=3',
        'leagueId=-2', 'leagueId=1.5', 'leagueId=1&leagueId=2', 'includePlayoffs=1&includePlayoffs=0']) {
        const response = await stats('overview?' + invalid);
        assert.equal(response.statusCode, 400, invalid);
        assert.equal(response.headers['cache-control'], 'no-store');
      }

      const updateLeague = (payload: Record<string, unknown>) => app.inject({
        method: 'PUT', url: `/api/admin/leagues/${fx.league.id}`,
        headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' }, payload,
      });
      assert.equal((await updateLeague({ seasonId: fx.season.id + 1 })).statusCode, 409);
      assert.equal((await updateLeague({ coachPitch: 'true' })).statusCode, 400);
      const changed = await updateLeague({ coachPitch: true });
      assert.equal(changed.statusCode, 200, changed.body);
      assert.equal((await db.select().from(playerSeasonPitching).where(eq(playerSeasonPitching.seasonId, fx.season.id))).length, 0);
      assert.equal((await db.select().from(playerGamePitching).where(eq(playerGamePitching.gameId, second.id))).length, 0);
    } finally {
      try {
        if (secondId != null) {
          for (const table of [playerGameFielding, playerGamePitching, playerGameBatting, gameEvents, gameLineups]) {
            await db.delete(table).where(eq(table.gameId, secondId));
          }
          await db.delete(games).where(eq(games.id, secondId));
        }
        await fx.cleanup();
      } finally { await app.close(); }
    }
  });

  test('inactive profiles also hide individual player stat pages', async () => {
    const fx = await createFixture();
    const app = await buildApp();
    try {
      const [hidden] = await db.update(players).set({ isActive: false })
        .where(eq(players.id, fx.awayPlayers[0])).returning();
      for (const suffix of ['', '/pitching-stats', '/fielding-stats', '/fielding-by-position',
        '/game-log', '/splits', '/spray-chart']) {
        const response = await app.inject(`/api/public/players/${hidden.slug}${suffix}`);
        assert.equal(response.statusCode, 404, suffix);
        assert.equal(response.json().message, 'Player not found');
      }
    } finally {
      try { await fx.cleanup(); } finally { await app.close(); }
    }
  });

  // This exercises actual replacement. Only the ephemeral PostgreSQL service in
  // GitHub Actions may run it. A developer-set TEST_DATABASE_URL is insufficient.
  test('full restore rolls back on insert failure and preserves protections and retry keys on success', {
    skip: process.env.GITHUB_ACTIONS !== 'true'
      || TEST_DB_URL !== 'postgres://postgres:postgres@127.0.0.1:5432/lbss_test',
  }, async () => {
    const fx = await createFixture();
    const app = await buildApp();
    const headers = { cookie: fx.cookie, 'x-lbss-csrf': '1' };
    const download = () => app.inject({ method: 'GET', url: '/api/admin/backup/export', headers });
    const restore = (backup: object) => app.inject({
      method: 'POST', url: '/api/admin/backup/import', headers,
      payload: { confirm: 'LBSS_REPLACE_ALL_DATA', backup },
    });
    try {
      const ready = await app.inject('/api/ready');
      assert.equal(ready.statusCode, 200);
      assert.equal(ready.headers['cache-control'], 'no-store');
      await db.insert(schema.scoringClientOps).values({ gameId: fx.game.id, clientOpId: 'test-retry-id' });
      const [edit] = await db.insert(schema.gameStatEdits).values({
        gameId: fx.game.id, editorId: fx.adminUser.id,
        changes: [{ kind: 'batting', playerId: fx.awayPlayers[0], teamId: fx.awayTeam.id, field: 'rbi', before: 0, after: 1 }],
      }).returning();
      const backup = (await download()).json();
      assert.equal(backup.version, 4);
      assert.equal(backup.data.users.length, 1, 'restore test requires an isolated database');
      const incomplete = structuredClone(backup);
      delete incomplete.data.gameStatEdits;
      assert.equal((await restore(incomplete)).statusCode, 400);
      const invalid = structuredClone(backup);
      invalid.data.gameStatEdits[0].changes = [];
      assert.equal((await restore(invalid)).statusCode, 400);

      // A duplicate primary key fails after TRUNCATE. Data and sessions must roll back together.
      const duplicate = structuredClone(backup);
      duplicate.data.games.push(duplicate.data.games[0]);
      assert.equal((await restore(duplicate)).statusCode, 500);
      assert.equal((await download()).statusCode, 200);
      assert.equal((await db.select().from(games).where(eq(games.id, fx.game.id))).length, 1);

      await db.delete(schema.gameStatEdits).where(eq(schema.gameStatEdits.id, edit.id));
      await db.delete(schema.scoringClientOps).where(eq(schema.scoringClientOps.gameId, fx.game.id));
      const result = await restore(backup);
      assert.equal(result.statusCode, 200, result.payload);
      assert.equal((await download()).statusCode, 401);
      const [restored] = await db.select().from(schema.gameStatEdits).where(eq(schema.gameStatEdits.id, edit.id));
      assert.deepEqual(restored.changes, edit.changes);
      assert.equal(restored.releasedAt, null);
      const [op] = await db.select().from(schema.scoringClientOps).where(eq(schema.scoringClientOps.gameId, fx.game.id));
      assert.equal(op.clientOpId, 'test-retry-id');
      const [admin] = await db.select().from(users).where(eq(users.id, fx.adminUser.id));
      assert.equal(admin.passwordHash, fx.adminUser.passwordHash);
    } finally {
      try { await fx.cleanup(); } finally { await app.close(); }
    }
  });

  test('backup export is admin-only and incomplete restores preserve the game', async () => {
    const fx = await createFixture();
    const app = await buildApp();
    const headers = { cookie: fx.cookie, 'x-lbss-csrf': '1' };
    const download = () => app.inject({ method: 'GET', url: '/api/admin/backup/export', headers });
    try {
      const result = await download();
      assert.equal(result.statusCode, 200);
      assert.equal(result.headers['cache-control'], 'private, no-store');
      const backup = result.json();
      assert.ok(backup.data.users.length > 0);
      assert.ok(backup.data.users.every((u: object) => !Object.hasOwn(u, 'passwordHash')));
      assert.ok(Array.isArray(backup.data.statRecomputeAudits));
      assert.ok(Array.isArray(backup.data.statRecomputeBackups));
      delete backup.data.playerSeasonBatting;
      const incomplete = await app.inject({
        method: 'POST', url: '/api/admin/backup/import', headers,
        payload: { confirm: 'LBSS_REPLACE_ALL_DATA', backup },
      });
      assert.equal(incomplete.statusCode, 400);
      assert.equal((await db.select({ id: games.id }).from(games).where(eq(games.id, fx.game.id))).length, 1);
      for (const role of ['league_official', 'statistician'] as const) {
        await db.update(users).set({ role }).where(eq(users.id, fx.adminUser.id));
        assert.equal((await download()).statusCode, 403);
        const denied = await app.inject({ method: 'POST', url: '/api/admin/backup/import', headers, payload: {} });
        assert.equal(denied.statusCode, 403);
      }
    } finally {
      try { await fx.cleanup(); } finally { await app.close(); }
    }
  });

  test('role changes revoke sessions atomically and protect the final active administrator', async () => {
    const app = await buildApp();
    const fx = await createFixture();
    const second = await createFixture();
    const headers = { cookie: fx.cookie, 'x-lbss-csrf': '1' };
    const who = (cookie: string) => app.inject({ method: 'GET', url: '/api/admin/auth/me', headers: { cookie } });
    try {
      const me = await who(fx.cookie);
      assert.equal(me.statusCode, 200);
      assert.equal(me.headers['cache-control'], 'private, no-store');
      assert.equal('passwordHash' in me.json(), false);
      const duplicate = await app.inject({ method: 'PUT', url: '/api/admin/users/' + second.adminUser.id,
        headers, payload: { email: fx.adminUser.email.toUpperCase() } });
      assert.equal(duplicate.statusCode, 409);
      const roles = await Promise.all([fx, second].map(item => app.inject({
        method: 'PUT', url: '/api/admin/users/' + item.adminUser.id, headers: { ...headers, cookie: item.cookie },
        payload: { role: 'league_official' },
      })));
      assert.deepEqual(roles.map(r => r.statusCode).sort(), [200, 409]);
      const demoted = roles[0].statusCode === 200 ? fx : second;
      assert.equal((await who(demoted.cookie)).statusCode, 401);
      const [session] = await db.select().from(sessions).where(eq(sessions.userId, demoted.adminUser.id));
      assert.equal(session, undefined);
      const other = demoted === fx ? second : fx;
      await db.update(sessions).set({ expiresAt: new Date(0) }).where(eq(sessions.userId, other.adminUser.id));
      assert.equal((await who(other.cookie)).statusCode, 401);
    } finally {
      try { await fx.cleanup(); await second.cleanup(); } finally { await app.close(); }
    }
  });

  test('retired season preview and apply are unavailable even to administrators', async () => {
    const app = await buildApp();
    const fx = await createFixture();
    try {
      for (const dryRun of [true, false]) {
        const response = await app.inject({
          method: 'POST', url: '/api/admin/stats/recompute',
          headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' },
          payload: { seasonId: fx.season.id, dryRun },
        });
        assert.equal(response.statusCode, 404, response.body);
      }
      const audits = await db.select().from(schema.statRecomputeAudits)
        .where(eq(schema.statRecomputeAudits.userId, fx.adminUser.id));
      assert.equal(audits.length, 0);
      const backups = await db.select().from(schema.statRecomputeBackups)
        .where(eq(schema.statRecomputeBackups.createdBy, fx.adminUser.id));
      assert.equal(backups.length, 0);
    } finally {
      try { await fx.cleanup(); } finally { await app.close(); }
    }
  });
}
