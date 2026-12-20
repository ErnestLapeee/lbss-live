import test, { after } from 'node:test';
import { nanoid } from 'nanoid';
import { randomUUID } from 'node:crypto';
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

    const sessionId = nanoid(40);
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
        await db.delete(sessions).where(eq(sessions.userId, adminUser.id));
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
      const revision = async () => {
        const response = await app.inject({
          method: 'GET', url: `/api/admin/scoring/${fx.game.id}/state`, headers: { cookie: fx.cookie },
        });
        assert.equal(response.statusCode, 200);
        return response.json().game.bookRevision as string;
      };
      const beforePitch = await revision();
      const opId = `op-dup-${Date.now()}`;
      const [evA, evB] = await Promise.all([
        app.inject({
          method: 'POST',
          url: `/api/admin/scoring/${fx.game.id}/event`,
          headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' },
          payload: {
            clientOpId: opId, expectedRevision: beforePitch,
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
            clientOpId: opId, expectedRevision: beforePitch,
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

      // Only one of two different actions based on the same book may commit.
      // Retry the loser after reviewing the new state. The failed claim rolled back.
      const scoring = `/api/admin/scoring/${fx.game.id}`;
      const send = (path: string, payload: object) => app.inject({
        method: 'POST', url: scoring + '/' + path,
        headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' }, payload,
      });
      const pitch = (detail: string, expectedRevision: string) => send('event', {
        clientOpId: 'pitch-' + detail, expectedRevision,
        inning: 1, half: 'top', batterId: fx.awayPlayers[1], pitcherId: fx.homePlayers[0],
        eventType: 'pitch', eventDetail: detail,
      });
      const afterSingle = await revision();
      assert.equal(afterSingle, 'op:' + opId);
      const pitches = await Promise.all(['ball', 'called_strike'].map(detail => pitch(detail, afterSingle)));
      assert.deepEqual(pitches.map(p => p.statusCode).sort(), [200, 409]);
      const retry = pitches[0].statusCode === 409 ? 'ball' : 'called_strike';
      assert.equal((await pitch(retry, await revision())).statusCode, 200);

      const beforeUndo = await revision();
      const undos = await Promise.all(['undo-one', 'undo-two'].map(clientOpId =>
        send('undo', { clientOpId, targetEventNumber: 3, expectedRevision: beforeUndo })));
      assert.deepEqual(undos.map(r => r.statusCode).sort(), [200, 409]);
      const activeAfterUndo = await db.select().from(gameEvents).where(and(eq(gameEvents.gameId, fx.game.id), eq(gameEvents.isDeleted, false)));
      assert.equal(activeAfterUndo.length, 2);

      // Concurrent redo with same clientOpId only redoes once
      const beforeRedo = await revision();
      const redoOpId = `op-redo-${Date.now()}`;
      const [r1, r2] = await Promise.all([
        app.inject({
          method: 'POST',
          url: `/api/admin/scoring/${fx.game.id}/redo`,
          headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' },
          payload: { clientOpId: redoOpId, targetEventNumber: 3, expectedRevision: beforeRedo },
        }),
        app.inject({
          method: 'POST',
          url: `/api/admin/scoring/${fx.game.id}/redo`,
          headers: { cookie: fx.cookie, 'x-lbss-csrf': '1' },
          payload: { clientOpId: redoOpId, targetEventNumber: 3, expectedRevision: beforeRedo },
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
      const toggle = await app.inject({
        method: 'PUT', url: '/api/admin/leagues/' + fx.league.id, headers, payload: { coachPitch: true },
      });
      assert.equal(toggle.statusCode, 409);
      assert.equal((await readStats()).pitching.find((r: any) => r.playerId === fx.homePlayers[0]).inningsPitched, '4.2');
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

  test('delayed uploads cannot replace a different play, jump redo order or remove newer runs', async () => {
    const app = await buildApp();
    const fx = await createFixture();
    const id = fx.game.id;
    const url = '/api/admin/scoring/' + id;
    const headers = { cookie: fx.cookie, 'x-lbss-csrf': '1' };
    const state = async () => (await app.inject({ method: 'GET', url: url + '/state', headers })).json();
    const send = async (action: string, key: string, prior: string, body: object, code = 200) => {
      const result = await app.inject({
        method: action === 'adjust-score' ? 'PUT' : 'POST',
        url: url + '/' + action, headers,
        payload: { clientOpId: key, expectedRevision: prior, ...body },
      });
      assert.equal(result.statusCode, code, result.body);
      return result.json();
    };
    try {
      await db.update(games).set({ status: 'live' }).where(eq(games.id, id));
      const firstRevision = (await state()).game.bookRevision;
      const atBat = { inning: 1, half: 'top', batterId: fx.awayPlayers[0], pitcherId: fx.homePlayers[0] };
      const pitch = { ...atBat, eventType: 'pitch', eventDetail: 'ball' };
      const legacy = await app.inject({
        method: 'POST', url: url + '/event', headers, payload: { ...pitch, clientOpId: 'original-1' },
      });
      assert.equal(legacy.statusCode, 409);
      assert.equal((await state()).events.length, 0);
      await send('event', 'original-1', firstRevision, pitch);
      await send('undo', 'undo-first', 'op:original-1', { targetEventNumber: 1 });
      await send('event', 'replaced-1', 'op:undo-first', { ...pitch, eventDetail: 'called_strike' });
      await send('undo', 'stale-undo', 'op:original-1', { targetEventNumber: 1 }, 409);
      assert.equal((await state()).state.strikes, 1);
      const single = { ...atBat, eventType: 'single', runnerFirstId: atBat.batterId };
      await send('event', 'single-02', 'op:replaced-1', single);
      await send('undo', 'undo-two', 'op:single-02', { targetEventNumber: 2 });
      await send('undo', 'undo-one', 'op:undo-two', { targetEventNumber: 1 });
      await send('redo', 'redo-two', 'op:undo-one', { targetEventNumber: 2 }, 409);
      assert.equal((await state()).events.length, 0);
      await send('redo', 'redo-one', 'op:undo-one', { targetEventNumber: 1 });
      await send('redo', 'redo-two', 'op:redo-one', { targetEventNumber: 2 });

      const score = { homeScore: 0, awayScore: 2 };
      await send('adjust-score', 'score-02', 'op:redo-two', score);
      await send('adjust-score', 'stale-change', 'op:redo-two', { homeScore: 1, awayScore: 0 }, 409);
      assert.equal((await send('event', 'single-02', 'op:replaced-1', single)).duplicate, true);
      const book = await state();
      assert.equal(book.game.bookRevision, 'op:score-02');
      assert.equal(book.state.awayScore, 2);
      assert.equal(book.state.bases.first, atBat.batterId);
      const list = (await app.inject('/api/public/games?leagueId=' + fx.league.id)).json();
      assert.equal(list[0].homeTeamName, fx.homeTeam.name);
      assert.equal(list[0].awayTeamShort, fx.awayTeam.shortName);
      assert.equal(list[0].leagueName, fx.league.name);
      assert.equal(list[0].seasonId, fx.season.id);
      for (const suffix of ['/17abc', '/2147483648/events', '?seasonId=invalid', '?leagueId=77oops']) {
        assert.equal((await app.inject('/api/public/games' + suffix)).statusCode, 400);
      }
      const urlEvents = '/api/public/games/' + id + '/events';
      const original = await app.inject(urlEvents);
      const etag = String(original.headers.etag);
      assert.match(etag, /^W\/"plays-[A-Za-z0-9_-]{43}"$/);
      assert.ok(Array.isArray(original.json()));
      assert.ok(original.json().length > 0);
      assert.equal('createdBy' in original.json()[0], false);
      const duplicateFilter = await app.inject('/api/public/games?status=final&status=live');
      assert.equal(duplicateFilter.statusCode, 400);
      assert.equal(duplicateFilter.headers['cache-control'], 'no-store');
      const conditional = () => app.inject({ url: urlEvents, headers: { 'if-none-match': etag } });
      const unchanged = await conditional();
      assert.equal(unchanged.statusCode, 304);
      assert.equal(unchanged.payload, '');
      assert.equal(unchanged.headers.etag, etag);
      assert.equal(unchanged.headers['cache-control'], 'no-store');
      // Player edits change the response without appending a play.
      await db.update(players).set({ lastName: 'Renamed' }).where(eq(players.id, atBat.batterId));
      const renamed = await conditional();
      assert.equal(renamed.statusCode, 200);
      assert.notEqual(renamed.headers.etag, etag);
      assert.equal(renamed.json().length, original.json().length);
      assert.ok(renamed.payload.includes('Renamed'));
      const gamesUrl = '/api/public/games?leagueId=' + fx.league.id;
      for (const query of ['&status=live', '&status=%6cive', '&status=warmup', '&fresh=1']) {
        assert.equal((await app.inject(gamesUrl + query)).headers['cache-control'], 'no-store');
      }
      assert.equal((await app.inject(gamesUrl)).headers['cache-control'], 'public, max-age=20');
      assert.equal(list[0].bases.first, true);
      assert.deepEqual(list[0].awayLineScore, [2]);
      const lines = (await app.inject('/api/public/games/' + id + '/linescore')).json();
      assert.deepEqual(lines.awayLineScore, [2]);
      const pause = await app.inject({ method: 'POST', url: url + '/pause', headers });
      assert.equal(pause.statusCode, 200, pause.body);
      await send('undo', 'paused-undo', 'op:score-02', { targetEventNumber: 3 }, 409);
      const paused = (await app.inject('/api/public/games?leagueId=' + fx.league.id)).json()[0];
      assert.deepEqual(paused.awayLineScore, [2]);
      assert.equal(paused.bases.first, true);
    } finally {
      try { await fx.cleanup(); } finally { await app.close(); }
    }
  });

  test('reclassifying final games refreshes standings and preserves official rows', async () => {
    const app = await buildApp();
    const fx = await createFixture();
    const id = fx.game.id;
    const headers = { cookie: fx.cookie, 'x-lbss-csrf': '1' };
    const check = async (expected: number) => {
      const rows = await db.select().from(standings).where(eq(standings.leagueId, fx.league.id));
      assert.equal(rows.length, 2);
      assert.ok(rows.every(row => row.gamesPlayed === expected));
      const batting = await db.select().from(playerSeasonBatting).where(eq(playerSeasonBatting.seasonId, fx.season.id));
      assert.equal(batting.length, expected);
      if (expected) assert.equal(batting[0].homeRuns, 1);
      const pitching = await db.select().from(playerSeasonPitching).where(eq(playerSeasonPitching.seasonId, fx.season.id));
      assert.equal(pitching.length, expected);
      if (expected) assert.equal(pitching[0].wildPitches, 1);
      const fielding = await db.select().from(playerSeasonFielding).where(eq(playerSeasonFielding.seasonId, fx.season.id));
      assert.equal(fielding.reduce((sum, line) => sum + (line.errors ?? 0), 0), 2 * expected);
      const lines = await db.select().from(playerGameBatting).where(eq(playerGameBatting.gameId, id));
      assert.equal(lines[0].homeRuns, 1);

      // Compare regular and playoff results as the game moves between them.
      const [batter] = await db.select({ slug: players.slug }).from(players).where(eq(players.id, lines[0].playerId));
      const path = '/api/public/players/' + batter.slug;
      const read = async (suffix: string) => {
        const response = await app.inject(path + suffix);
        assert.equal(response.statusCode, 200, response.payload);
        return response.json();
      };
      const { profile, ...header } = await read('?include=profile');
      assert.deepEqual(header, await read(''));
      assert.equal(header.profileViews, 0);
      assert.deepEqual(profile.batting, await read('/stats'));
      assert.equal(Number(profile.batting[0].homeRuns), 1);
      assert.deepEqual(profile.positions, await read('/fielding-by-position'));
      assert.deepEqual(profile.seasons, (await read('/seasons')).map((r: Record<string, unknown>) => ({
        id: r.id, name: r.name, year: r.year, seasonKind: r.seasonKind, leagueLevel: r.leagueLevel,
      })));
    };
    try {
      await db.update(games).set({ status: 'live', awayScore: 1 }).where(eq(games.id, id));
      await db.insert(gameLineups).values([
        { gameId: id, playerId: fx.homePlayers[0], teamId: fx.homeTeam.id, battingOrder: 1, position: 1 },
        { gameId: id, playerId: fx.awayPlayers[0], teamId: fx.awayTeam.id, battingOrder: 1, position: 1 },
      ]);
      await db.insert(gameEvents).values({
        gameId: id, eventType: 'home_run', inning: 1, half: 'top', eventNumber: 1,
        batterId: fx.awayPlayers[0], pitcherId: fx.homePlayers[0], runsScored: 1, runnersScored: [fx.awayPlayers[0]],
      });
      await finalizeGame(id, fx.adminUser.id);
      const statsUrl = '/api/admin/games/' + id + '/stats';
      const stats = (await app.inject({ method: 'GET', url: statsUrl, headers })).json();
      const playerId = fx.homePlayers[0];
      const corrections = await app.inject({
        method: 'PUT', url: statsUrl, headers, payload: { lines: [
          { kind: 'pitching', playerId, original: stats.pitching.find((r: { playerId: number }) => r.playerId === playerId), patch: { pitchesThrown: 12, wildPitches: 1 } },
          { kind: 'fielding', playerId, original: stats.fielding.find((r: { playerId: number }) => r.playerId === playerId), patch: { errors: 2 } },
        ] },
      });
      assert.equal(corrections.statusCode, 200, corrections.body);
      const publicGame = '/api/public/games/' + id;
      const checkPublic = async () => {
        const list = (await app.inject('/api/public/games?leagueId=' + fx.league.id)).json();
        assert.equal(list[0].homeTeamErrors, 2);
        const details = (await app.inject(publicGame)).json();
        assert.equal(details.homeTeamErrors, 2);
        assert.equal(details.homeTeamSlug, fx.homeTeam.slug);
        assert.equal(details.awayTeamName, fx.awayTeam.name);
        assert.equal(details.coachPitch, false);
        assert.equal(Object.hasOwn(details, 'finalizedBy'), false);
        assert.equal((await app.inject(publicGame + '/pitching-boxscore')).json()[0].pitchesThrown, 12);
      };
      await checkPublic();
      await check(1);
      const [bracket] = await db.insert(schema.playoffs).values({ seasonId: fx.season.id, name: 'Finals' }).returning();
      const [series] = await db.insert(schema.playoffSeries).values({ playoffsId: bracket.id, roundNumber: 1, seriesIndex: 1 }).returning();
      const link = () => app.inject({ method: 'PUT', url: '/api/admin/games/' + id, headers, payload: { playoffSeriesId: series.id } });
      assert.equal((await link()).statusCode, 200);
      await check(0);
      for (const seasonKind of ['playoff', 'regular']) {
        const changed = await app.inject({
          method: 'PUT', url: '/api/admin/seasons/' + fx.season.id, headers, payload: { seasonKind },
        });
        assert.equal(changed.statusCode, 200, changed.body);
        await check(seasonKind === 'playoff' ? 1 : 0);
      }
      const incomplete = await app.inject({
        method: 'POST', url: '/api/admin/games/bulk/playoff-series', headers,
        payload: { gameIds: [id, 2147483647], playoffSeriesId: null },
      });
      assert.equal(incomplete.statusCode, 404);
      await check(0);
      const unlinked = await app.inject({
        method: 'POST', url: '/api/admin/games/bulk/playoff-series', headers,
        payload: { gameIds: [id], playoffSeriesId: null },
      });
      assert.equal(unlinked.statusCode, 200, unlinked.body);
      await check(1);
      assert.equal((await link()).statusCode, 200);
      await check(0);
      const removed = await app.inject({ method: 'DELETE', url: '/api/admin/playoffs/series/' + series.id, headers });
      assert.equal(removed.statusCode, 200, removed.body);
      await check(1);
      await checkPublic();
    } finally {
      try { await fx.cleanup(); } finally { await app.close(); }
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
      const gameLines = () => db.select().from(playerGamePitching).where(eq(playerGamePitching.gameId, second.id));
      const seasonLines = () => db.select().from(playerSeasonPitching).where(eq(playerSeasonPitching.seasonId, fx.season.id));
      const before = [await gameLines(), await seasonLines()];
      assert.ok(before.every(rows => rows.length > 0));
      const changed = await updateLeague({ coachPitch: true });
      assert.equal(changed.statusCode, 409, changed.body);
      assert.deepEqual([await gameLines(), await seasonLines()], before);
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

  test('profile reads are free and concurrent visits count once per profile and operation', async () => {
    const fx = await createFixture();
    const app = await buildApp();
    const [id, other] = fx.awayPlayers;
    const post = (playerId: number, visit = randomUUID()) => app.inject({
      method: 'POST', url: '/api/public/players/' + playerId + '/views',
      headers: { 'x-lbss-view-id': visit }, payload: {},
    });
    try {
      const [player] = await db.select().from(players).where(eq(players.id, id));
      const read = async () => (await app.inject('/api/public/players/' + player.slug)).json();
      assert.equal((await read()).profileViews, 0);
      const path = '/api/public/players/' + player.slug;
      for (const query of ['abc', '1oops', '1&seasonId=2', '0', '-1', '2147483648', '']) {
        for (const panel of ['stats', 'fielding-by-position', 'game-log', 'pitching-stats', 'splits', 'spray-chart']) {
          const invalid = await app.inject(path + '/' + panel + '?seasonId=' + query);
          assert.equal(invalid.statusCode, 400, panel + '/' + query);
          assert.equal(invalid.headers['cache-control'], 'no-store');
        }
      }
      assert.equal((await app.inject(path + '/game-log?seasonId=all')).statusCode, 200);
      assert.equal((await read()).profileViews, 0);
      assert.equal((await app.inject({ method: 'POST', url: '/api/public/players/' + id + '/views' })).statusCode, 400);
      assert.equal((await post(0)).statusCode, 400);
      const key = randomUUID();
      const repeats = await Promise.all([post(id, key), post(id, key), post(id, key)]);
      for (const result of repeats) {
        assert.equal(result.statusCode, 200, result.payload);
        assert.equal(result.headers['cache-control'], 'no-store');
        assert.deepEqual(result.json(), { profileViews: 1 });
      }
      const visits = await Promise.all(Array.from({ length: 8 }, () => post(id)));
      assert.deepEqual(visits.map(v => v.json().profileViews).sort((a, b) => a - b), [2, 3, 4, 5, 6, 7, 8, 9]);
      assert.equal((await post(id, key)).json().profileViews, 9);
      assert.equal((await post(other, key)).json().profileViews, 1);
      // A retry after another view sees the latest total without counting again.
      const current = await Promise.all([post(id, key), post(id, key)]);
      assert.deepEqual(current.map(r => r.json().profileViews), [9, 9]);
      assert.equal((await read()).profileViews, 9);
      await db.update(players).set({ isActive: false }).where(eq(players.id, id));
      assert.equal((await post(id, key)).statusCode, 404);
      assert.equal((await post(id)).statusCode, 404);
      const [hidden] = await db.select().from(players).where(eq(players.id, id));
      assert.equal(hidden.profileViews, 9);
    } finally {
      try { await fx.cleanup(); } finally { await app.close(); }
    }
  });

  test('standings and profile honors agree across unfinished games, cancellations and playoff rosters', async () => {
    const { leagueTablesComplete } = await import('./season-honors.js');
    const fx = await createFixture();
    const app = await buildApp();
    const { league, homeTeam, awayTeam, season, game } = fx;
    const playerId = fx.homePlayers[0];
    const [player] = await db.select().from(players).where(eq(players.id, playerId));
    const path = '/api/public/players/' + player.slug;
    const honors = async () => {
      const response = await app.inject(path);
      assert.equal(response.statusCode, 200);
      return response.json().accolades.map((row: { honor: string }) => row.honor);
    };
    const complete = async () => (await leagueTablesComplete([league.id])).get(league.id);
    let extra: number | undefined;
    let playoffId: number | undefined;
    try {
      await db.insert(standings).values([
        { leagueId: league.id, teamId: homeTeam.id, gamesPlayed: 1, wins: 1, winPct: '1' },
        { leagueId: league.id, teamId: awayTeam.id, gamesPlayed: 1, losses: 1, winPct: '0' },
      ]);
      await db.insert(gameLineups).values({
        gameId: game.id, teamId: homeTeam.id, playerId, battingOrder: 1, position: 2,
      });
      const seasonIds = async () => (await app.inject(path + '/seasons')).json()
        .map((row: { id: number }) => row.id);
      assert.deepEqual(await seasonIds(), [season.id]);
      assert.equal((await leagueTablesComplete([-1])).get(-1), false);
      assert.equal(await complete(), false);
      await db.update(games).set({ status: 'cancelled' }).where(eq(games.id, game.id));
      assert.equal(await complete(), false);
      await db.update(games).set({ status: 'final', isFinalized: true }).where(eq(games.id, game.id));
      const [fixture] = await db.insert(games).values({
        leagueId: league.id, homeTeamId: homeTeam.id, awayTeamId: awayTeam.id,
        scheduledAt: new Date(), status: null, isFinalized: null,
      }).returning();
      extra = fixture.id;
      assert.equal(await complete(), false);
      assert.deepEqual(await honors(), []);
      await db.update(games).set({ status: 'cancelled' }).where(eq(games.id, fixture.id));
      assert.equal(await complete(), true);
      assert.deepEqual(await honors(), ['champion']);

      // Even an undecided bracket supersedes the standings. Only players on the
      // club's playoff roster should get its eventual finish.
      const [child] = await db.insert(seasons).values({
        year: season.year, name: 'Finals', seasonKind: 'playoff', parentSeasonId: season.id,
      }).returning();
      playoffId = child.id;
      const [bracket] = await db.insert(schema.playoffs).values({ seasonId: child.id, name: 'Cup' }).returning();
      const [series] = await db.insert(schema.playoffSeries).values({
        playoffsId: bracket.id, roundNumber: 1, seriesIndex: 1,
        higherTeamId: homeTeam.id, lowerTeamId: awayTeam.id,
      }).returning();
      assert.deepEqual(await honors(), []);
      await db.update(schema.playoffSeries).set({ winnerTeamId: awayTeam.id })
        .where(eq(schema.playoffSeries.id, series.id));
      assert.deepEqual(await honors(), ['runner_up']);
      await db.insert(playerSeasons).values({ playerId: fx.homePlayers[1], teamId: homeTeam.id, seasonId: child.id });
      assert.deepEqual(await honors(), []);
      await db.insert(playerSeasons).values({ playerId, teamId: homeTeam.id, seasonId: child.id });
      assert.deepEqual(await honors(), ['runner_up']);
      await db.delete(playerSeasons).where(and(eq(playerSeasons.playerId, playerId), eq(playerSeasons.seasonId, season.id)));
      assert.deepEqual(await honors(), ['runner_up']);
      assert.deepEqual(await seasonIds(), [child.id, season.id]); // Regular season via lineup alone.
    } finally {
      try {
        if (extra) await db.delete(games).where(eq(games.id, extra));
        if (playoffId) {
          await db.delete(playerSeasons).where(eq(playerSeasons.seasonId, playoffId));
          await db.delete(seasons).where(eq(seasons.id, playoffId));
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
      for (const suffix of ['', '?include=profile', '/seasons', '/stats', '/pitching-stats', '/fielding-stats', '/fielding-by-position',
        '/game-log', '/splits', '/batting-by-pitcher', '/spray-chart']) {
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
      await db.update(games).set({ bookRevision: 'op:test-retry-id' }).where(eq(games.id, fx.game.id));
      await db.update(players).set({ profileViews: 1942 }).where(eq(players.id, fx.awayPlayers[0]));
      const [edit] = await db.insert(schema.gameStatEdits).values({
        gameId: fx.game.id, editorId: fx.adminUser.id,
        changes: [{ kind: 'batting', playerId: fx.awayPlayers[0], teamId: fx.awayTeam.id, field: 'rbi', before: 0, after: 1 }],
      }).returning();
      const [story] = await db.insert(schema.articles).values({ title: 'News', content: 'LBSS', slug: randomUUID() }).returning();
      const visitor = randomUUID();
      await db.insert(schema.articleComments).values({ id: 8, articleId: story.id, name: 'Joe', message: 'Hi!' });
      await db.insert(schema.articleLikes).values({ articleId: story.id, visitor });
      await db.insert(schema.audienceDaily).values({ day: '2021-08-15', country: 'LV', section: 'news',
        target: story.id, detail: '', source: 'Google', views: 3, visits: 2, opens: 3 });
      await db.insert(schema.siteTraffic).values({ day: '2021-08-15', section: 'news', source: 'Bing', views: 7, visits: 4 });
      const backup = (await download()).json();
      assert.equal(backup.version, 6);
      assert.equal(backup.data.audienceEvents, undefined);
      const missingDaily = structuredClone(backup);
      delete missingDaily.data.audienceDaily;
      assert.equal((await restore(missingDaily)).statusCode, 400);
      const missingMedia = structuredClone(backup);
      delete missingMedia.data.articleLikes;
      assert.equal((await restore(missingMedia)).statusCode, 400);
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
      const [restoredGame] = await db.select().from(games).where(eq(games.id, fx.game.id));
      assert.equal(restoredGame.bookRevision, 'op:test-retry-id');
      const [restoredPlayer] = await db.select().from(players).where(eq(players.id, fx.awayPlayers[0]));
      assert.equal(restoredPlayer.profileViews, 1942);
      const [restoredLike] = await db.select().from(schema.articleLikes).where(eq(schema.articleLikes.articleId, story.id));
      assert.equal(restoredLike.visitor, visitor);
      const [restoredComment] = await db.select().from(schema.articleComments).where(eq(schema.articleComments.id, 8));
      assert.equal(restoredComment.approved, false);
      const [restoredDay] = await db.select().from(schema.siteTraffic).where(eq(schema.siteTraffic.day, '2021-08-15'));
      assert.equal(restoredDay.views, 7);
      const [daily] = await db.select().from(schema.audienceDaily).where(eq(schema.audienceDaily.day, '2021-08-15'));
      assert.equal(daily.views, 3);
      await db.delete(schema.articles).where(eq(schema.articles.id, story.id));
      const [admin] = await db.select().from(users).where(eq(users.id, fx.adminUser.id));
      assert.equal(admin.passwordHash, fx.adminUser.passwordHash);
    } finally {
      try { await fx.cleanup(); } finally { await app.close(); }
    }
  });

  test('media stays private until publication, records aggregate visits and gates discussion', async () => {
    const fx = await createFixture();
    const app = await buildApp({ visitorAnalytics: true, showMedia: true });
    const headers = { cookie: fx.cookie, 'x-lbss-csrf': '1' };
    const admin = '/api/admin/articles';
    const feed = '/api/public/articles';
    const send = (payload: object) => app.inject({ method: 'POST', url: feed + '/community', payload });
    const create = (payload: object) => app.inject({ method: 'POST', url: admin, headers, payload });
    const stats = () => app.inject({ method: 'GET', url: admin + '/analytics', headers });
    try {
      assert.equal((await app.inject(admin + '/analytics')).statusCode, 401);
      assert.equal((await create({ title: 'No content' })).statusCode, 400);
      assert.equal((await create({ title: 'Link', mediaUrl: 'http://example.org' })).statusCode, 400);
      const photo = Buffer.from([255, 216, 255, 224, 255, 217]);
      const draft = await create({ title: 'Ziņas', photo: photo.toString('base64') });
      assert.equal(draft.statusCode, 201, draft.payload);
      const { id, slug } = draft.json();
      const like = { action: 'like', id, visitor: randomUUID(), liked: true };
      const comment = { action: 'comment', id, name: 'Jo', message: 'Great game!' };
      const visit = { action: 'visit', source: 'Instagram', section: 'news', entry: true, slug };
      const view = () => app.inject(feed + '/' + slug);
      const key = randomUUID();
      const countView = (op: string = key) => app.inject({ method: 'POST', url: feed + '/' + id + '/views',
        headers: { 'x-lbss-view-id': op } });
      assert.equal((await countView()).statusCode, 404);
      const image = () => app.inject(feed + '/' + id + '/photo');
      const edit = (payload: object) => app.inject({ method: 'PUT', url: admin + '/' + id, headers, payload });
      assert.equal((await view()).statusCode, 404);
      assert.equal((await image()).statusCode, 404);
      assert.equal((await send(like)).statusCode, 404);
      assert.equal((await send(comment)).statusCode, 404);
      assert.equal((await send(visit)).json().recorded, false);
      assert.equal((await edit({ title: 'Updated', isPublished: true })).json().slug, slug);
      assert.deepEqual((await image()).rawPayload, photo);
      const totals = async () => {
        const res = await stats();
        assert.equal(res.statusCode, 200, res.payload);
        return res.json().traffic.filter((r: typeof visit) => r.source === visit.source && r.section === visit.section)
          .reduce((n: number[], r: { views: number; visits: number }) => [n[0] + r.views, n[1] + r.visits], [0, 0]);
      };
      const before = await totals();
      assert.equal((await view()).json().views, 0);
      assert.equal((await countView('invalid')).statusCode, 400);
      const retries = await Promise.all([countView(), countView(), countView()]);
      for (const result of retries) assert.deepEqual(result.json(), { views: 1 });
      assert.deepEqual((await countView(randomUUID())).json(), { views: 2 });
      assert.deepEqual(await totals(), before);
      assert.equal((await send({ ...visit, source: 'https://example.com' })).statusCode, 400);
      await Promise.all([send(visit), send({ ...visit, entry: false }), send(like), send(like)]);
      assert.deepEqual(await totals(), [before[0] + 2, before[1] + 1]);
      assert.equal((await send({ ...comment, message: ' ' })).statusCode, 400);
      assert.equal((await send(comment)).json().pending, true);
      const res = await view();
      const post = res.json();
      assert.equal(post.views, 2);
      assert.equal(post.likes, 1);
      assert.equal(post.comments, 0);
      assert.equal(post.hasPhoto, true);
      assert.equal(post.photo, undefined);
      assert.ok(!res.payload.includes(like.visitor) && !res.payload.includes(comment.message));
      assert.equal((await send({ ...like, liked: false })).json().likes, 0);
      const [pending] = (await app.inject({ method: 'GET', url: admin + '/' + id + '/comments', headers })).json();
      const mod = admin + '/comments/' + pending.id;
      assert.equal((await app.inject({ method: 'POST', url: mod + '/approve', headers })).statusCode, 200);
      assert.equal((await view()).json().discussion[0].message, comment.message);
      await app.inject({ method: 'DELETE', url: mod, headers });
      assert.equal((await view()).json().comments, 0);
      await edit({ isPublished: false });
      assert.equal((await countView()).statusCode, 404);
      assert.equal((await image()).statusCode, 404);
      assert.equal((await view()).statusCode, 404);
      const visitor = randomUUID();
      await db.insert(schema.articleLikes).values({ articleId: id, visitor });
      await db.insert(schema.articleComments).values({ articleId: id, name: 'A', message: 'Bye' });
      const removed = await app.inject({ method: 'DELETE', url: admin + '/' + id, headers });
      assert.equal(removed.statusCode, 200, removed.payload);
      assert.equal((await view()).statusCode, 404);
      assert.equal((await image()).statusCode, 404);
      assert.equal((await app.inject({ method: 'GET', url: admin + '/' + id, headers })).statusCode, 404);
      assert.equal((await db.select().from(schema.articles).where(eq(schema.articles.id, id))).length, 0);
      assert.equal((await db.select().from(schema.articleLikes).where(eq(schema.articleLikes.articleId, id))).length, 0);
      assert.equal((await db.select().from(schema.articleComments).where(eq(schema.articleComments.articleId, id))).length, 0);
      await db.update(users).set({ role: 'statistician' }).where(eq(users.id, fx.adminUser.id));
      assert.equal((await stats()).statusCode, 403);
      assert.equal((await app.inject({ method: 'DELETE', url: admin + '/' + id, headers })).statusCode, 403);
    } finally {
      await db.delete(schema.articles).where(eq(schema.articles.authorId, fx.adminUser.id));
      try { await fx.cleanup(); } finally { await app.close(); }
    }
  });

  test('paused analytics refuses visits from older clients and hides reports', async () => {
    const fx = await createFixture();
    const app = await buildApp({ visitorAnalytics: false, showMedia: true });
    try {
      const visit = randomUUID();
      const response = await app.inject({ method: 'POST', url: '/api/public/articles/community',
        payload: { action: 'visit', source: 'Google', section: 'home', entry: true, visit, event: randomUUID(), device: 'Small' } });
      assert.deepEqual(response.json(), { recorded: false });
      const [post] = await db.insert(schema.articles).values({
        title: 'Media', slug: randomUUID(), content: 'Test', isPublished: true, views: 15,
      }).returning();
      try {
        const res = await app.inject({ method: 'POST', url: '/api/public/articles/' + post.id + '/views',
          headers: { 'x-lbss-view-id': visit } });
        assert.deepEqual(res.json(), { views: 16 });
        const hidden = await buildApp({ visitorAnalytics: false, showMedia: false });
        try {
          assert.equal((await hidden.inject('/api/public/articles')).statusCode, 404);
          assert.equal((await hidden.inject('/api/public/articles/' + post.slug)).statusCode, 404);
          assert.equal((await hidden.inject({ method: 'POST', url: '/api/public/articles/' + post.id + '/views',
            headers: { 'x-lbss-view-id': randomUUID() } })).statusCode, 404);
          assert.equal((await hidden.inject({ method: 'POST', url: '/api/public/articles/community',
            payload: { action: 'like', id: post.id, visitor: randomUUID(), liked: true } })).statusCode, 404);
          const stillVisits = await hidden.inject({ method: 'POST', url: '/api/public/articles/community',
            payload: { action: 'visit', source: 'Google', section: 'home', entry: true, visit: randomUUID(), event: randomUUID(), device: 'Small' } });
          assert.equal(stillVisits.statusCode, 200);
        } finally {
          await hidden.close();
        }
      } finally {
        await db.delete(schema.articles).where(eq(schema.articles.id, post.id));
      }
      assert.equal((await db.select().from(schema.audienceEvents).where(eq(schema.audienceEvents.visit, visit))).length, 0);
      const report = await app.inject({ method: 'GET', url: '/api/admin/articles/analytics', headers: { cookie: fx.cookie } });
      assert.equal(report.statusCode, 404);
    } finally {
      try { await fx.cleanup(); } finally { await app.close(); }
    }
  });

  test('analytics filters by country and Riga dates, resolves records and keeps session paths private', async () => {
    const fx = await createFixture();
    const app = await buildApp({ visitorAnalytics: true });
    const base = '/api/admin/articles/analytics';
    const headers = { cookie: fx.cookie };
    const get = (query: string) => app.inject({ method: 'GET', url: base + '?' + query, headers });
    const visit = randomUUID();
    const playerId = fx.homePlayers[0];
    const [player] = await db.select().from(players).where(eq(players.id, playerId));
    const action = { action: 'visit', source: 'Google', section: 'players', detail: 'batting', entry: true,
      slug: player.slug, visit, event: randomUUID(), device: 'Small' };
    const write = (payload: object, country = 'LV') => app.inject({ method: 'POST',
      url: '/api/public/articles/community', headers: { 'x-lbss-country': country }, payload });
    try {
      assert.equal((await get('period=dates&from=2026-02-29&to=2026-03-01')).statusCode, 400);
      assert.equal((await get('period=dates&from=2026-05-01&to=2026-04-01')).statusCode, 400);
      assert.equal((await get('country=Latvia')).statusCode, 400);
      assert.equal((await write({ ...action, detail: 'plays' })).statusCode, 400);
      assert.equal((await write({ ...action, country: 'XX' })).statusCode, 400);
      assert.equal((await write({ ...action, slug: 'no-such-player' })).json().recorded, false);
      const old = (await get('country=LV&period=today')).json();
      for (const result of await Promise.all([write(action), write(action)])) {
        assert.equal(result.statusCode, 200, result.payload);
      }
      await write({ ...action, detail: 'spraychart', tab: true, entry: false, event: randomUUID() });
      await write({ ...action, slug: undefined, section: 'games', game: fx.game.id, detail: 'plays',
        entry: false, event: randomUUID() });
      await write({ action: 'visit', source: 'Bing', section: 'stats', detail: 'pitching', entry: true }, 'EE');
      const report = await get('country=LV&period=today');
      assert.equal(report.statusCode, 200, report.payload);
      assert.equal(report.headers['cache-control'], 'private, no-store');
      assert.ok(!report.payload.includes(visit) && !report.payload.includes(action.event));
      const data = report.json();
      const sum = (r: typeof data, metric: string) =>
        r.traffic.reduce((n: number, row: Record<string, number>) => n + row[metric], 0);
      assert.equal(sum(data, 'views') - sum(old, 'views'), 2);
      assert.equal(sum(data, 'visits') - sum(old, 'visits'), 1);
      const session = data.sessions[0];
      assert.equal(session.views, 2);
      assert.equal(session.actions, 3);
      assert.equal(session.steps[0].name, player.firstName + ' ' + player.lastName);
      assert.equal(session.steps[1].detail, 'spraychart');
      assert.equal(session.steps[2].path, '/games/' + fx.game.id + '/live');
      assert.equal(data.topics.find((r: { detail: string }) => r.detail === 'spraychart').views, 0);
      const other = (await get('country=EE&period=all')).json();
      assert.equal(other.sessions.length, 0);
      assert.ok(other.topics.some((r: { detail: string }) => r.detail === 'pitching'));
      const exact = (await get('country=LV&period=dates&from=' + data.today + '&to=' + data.today)).json();
      assert.equal(sum(exact, 'views'), sum(data, 'views'));
      const historic = (await get('period=dates&from=2001-01-01&to=2001-01-01')).json();
      assert.equal(historic.sessions.length, 0);
      assert.equal(historic.traffic.length, 0);
      await db.update(schema.audienceEvents).set({ at: new Date('2001-01-01T12:00Z') })
        .where(eq(schema.audienceEvents.visit, visit));
      assert.equal((await get('period=all&country=LV')).json().sessions.length, 0);
      await (await import('../services/audience.js')).expirePaths();
      assert.equal((await db.select().from(schema.audienceEvents).where(eq(schema.audienceEvents.visit, visit))).length, 0);
    } finally {
      await db.delete(schema.audienceEvents).where(eq(schema.audienceEvents.visit, visit));
      try { await fx.cleanup(); } finally { await app.close(); }
    }
  });

  test('season team lists agree, public rosters omit private fields, payment data stays with officials', async () => {
    const fx = await createFixture();
    const app = await buildApp();
    const seasonId = fx.season.id;
    const playerId = fx.homePlayers[0];
    const headers = { cookie: fx.cookie, 'x-lbss-csrf': '1' };
    const get = (path: string) => app.inject({ method: 'GET', url: '/api/admin/' + path, headers });
    const pub = (path: string) => app.inject({ method: 'GET', url: '/api/public/teams' + path });
    const scoring = 'scoring/' + fx.game.id + '/roster';
    const rosters = 'teams/rosters?seasonId=' + seasonId;
    try {
      await db.insert(schema.licenses).values({ playerId, seasonId, paymentStatus: 'paid' });
      await db.update(players).set({ isActive: false }).where(eq(players.id, fx.homePlayers[1]));
      const route = '/' + fx.homeTeam.slug + '/roster?seasonId=' + seasonId;
      const response = await pub(route);
      assert.equal(response.statusCode, 200);
      const roster = response.json();
      assert.equal(roster.length, fx.homePlayers.length - 1);
      const player = roster.find((p: { playerId: number }) => p.playerId === playerId);
      assert.deepEqual(Object.keys(player).sort(),
        ['bats', 'firstName', 'jerseyNumber', 'lastName', 'playerId', 'position', 'slug', 'throws']);
      for (const role of ['admin', 'league_official', 'statistician'] as const) {
        await db.update(users).set({ role }).where(eq(users.id, fx.adminUser.id));
        const gameRoster = await get(scoring);
        assert.equal(gameRoster.statusCode, 200);
        const home = gameRoster.json().home;
        const entry = home.find((p: { playerId: number }) => p.playerId === playerId);
        const staffRoster = await get(rosters);
        if (role === 'statistician') {
          assert.equal(staffRoster.statusCode, 403);
          assert.equal(Object.hasOwn(entry, 'licensePaid'), false);
          const created = await app.inject({ method: 'POST', url: '/api/admin/' + scoring + '/player',
            headers, payload: { teamId: fx.homeTeam.id, firstName: 'New', lastName: 'Player' } });
          assert.equal(created.statusCode, 201, created.body);
          fx.homePlayers.push(created.json().playerId);
          assert.equal(Object.hasOwn(created.json(), 'licensePaid'), false);
          continue;
        }
        assert.equal(entry.licensePaid, 'paid');
        assert.equal(staffRoster.statusCode, 200);
        assert.equal(staffRoster.headers['cache-control'], 'private, no-store');
        const club = staffRoster.json().find((team: { id: number }) => team.id === fx.homeTeam.id);
        assert.equal(club.players.find((p: { playerId: number }) => p.playerId === playerId).licensePaid, 'paid');
      }
      await db.update(users).set({ role: 'league_official' }).where(eq(users.id, fx.adminUser.id));
      for (const path of ['backup/import', 'stats/recompute', 'articles', 'users']) {
        const denied = await app.inject({ method: 'POST', url: '/api/admin/' + path,
          headers: { ...headers, 'content-type': 'application/json' }, payload: '{' });
        assert.equal(denied.statusCode, 403, path + ' denied before JSON parsing');
      }
      for (const value of ['0', '100abc', '2147483648', '3&seasonId=4']) {
        const query = '?seasonId=' + value;
        assert.equal((await pub(query)).statusCode, 400);
        assert.equal((await get('teams' + query)).statusCode, 400);
        assert.equal((await get('teams/rosters' + query)).statusCode, 400);
      }
      // A roster-only club and a league-only club must each appear exactly once.
      await db.delete(leagueTeams).where(eq(leagueTeams.teamId, fx.homeTeam.id));
      await db.delete(playerSeasons).where(eq(playerSeasons.teamId, fx.awayTeam.id));
      const query = '?seasonId=' + seasonId;
      for (const list of [await pub(query), await get('teams' + query), await get(rosters)]) {
        assert.equal(list.statusCode, 200);
        assert.deepEqual(list.json().map((t: { id: number }) => t.id).sort(), [fx.homeTeam.id, fx.awayTeam.id].sort());
      }
      assert.equal((await get('seasons/' + seasonId + '/summary')).json().teams, 2);
      await db.update(teams).set({ isActive: false }).where(eq(teams.id, fx.homeTeam.id));
      assert.equal((await pub(query)).json().length, 1);
      assert.equal((await pub(route)).statusCode, 404);
      assert.equal((await get(rosters)).json().length, 2);
    } finally {
      await db.delete(schema.licenses).where(eq(schema.licenses.seasonId, seasonId));
      try { await fx.cleanup(); } finally { await app.close(); }
    }
  });

  test('scorers can load games, editor options and scoring but no other admin sections', async () => {
    const fx = await createFixture();
    const app = await buildApp();
    const headers = { cookie: fx.cookie, 'x-lbss-csrf': '1' };
    const get = (path: string) => app.inject({ method: 'GET', url: '/api/admin/' + path, headers });
    try {
      assert.equal((await get('players')).statusCode, 200);
      await db.update(users).set({ role: 'statistician' }).where(eq(users.id, fx.adminUser.id));
      for (const path of ['players', 'seasons', 'leagues', 'teams', 'playoffs', 'users',
        'articles', 'articles/analytics', 'backup/export', 'players?next=/api/admin/games']) {
        assert.equal((await get(path)).statusCode, 403, path);
      }
      for (const method of ['HEAD', 'POST'] as const) {
        const denied = await app.inject({ method, url: '/api/admin/players', headers });
        assert.equal(denied.statusCode, 403, method);
      }
      for (const path of ['auth/me', 'games/seasons', 'games?seasonId=' + fx.season.id,
        'scoring/' + fx.game.id + '/state', 'scoring/' + fx.game.id + '/roster']) {
        assert.equal((await get(path)).statusCode, 200, path);
      }
      assert.equal((await get('games/options')).statusCode, 400);
      const options = await get('games/options?seasonId=' + fx.season.id);
      assert.equal(options.statusCode, 200);
      assert.deepEqual(options.json().leagues, [{ id: fx.league.id, name: fx.league.name, seasonId: fx.season.id }]);
      assert.deepEqual(options.json().teams.map((t: { id: number }) => t.id).sort(), [fx.homeTeam.id, fx.awayTeam.id].sort());
      assert.deepEqual(Object.keys(options.json().teams[0]).sort(), ['id', 'leagueId', 'name', 'shortName']);
      await db.delete(leagueTeams).where(eq(leagueTeams.teamId, fx.homeTeam.id));
      const changed = await get('games/options?seasonId=' + fx.season.id);
      const oldClub = changed.json().teams.find((t: { id: number }) => t.id === fx.homeTeam.id);
      assert.equal(oldClub.name, fx.homeTeam.name);
      assert.equal(oldClub.leagueId, null);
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

  test('staff sign-in stores a digest, rotates legacy sessions and revokes the browser token at logout', async () => {
    const app = await buildApp();
    const fx = await createFixture();
    const { hash } = await import('argon2');
    const { sessionKey } = await import('./session-token.js');
    const password = randomUUID();
    const who = (cookie: string) => app.inject({ method: 'GET', url: '/api/admin/auth/me', headers: { cookie } });
    const signIn = (cookie: string) => app.inject({
      method: 'POST', url: '/api/admin/auth/login', headers: { cookie, 'x-lbss-csrf': '1' },
      payload: { email: fx.adminUser.email, password },
    });
    try {
      await db.update(users).set({ passwordHash: await hash(password) }).where(eq(users.id, fx.adminUser.id));
      assert.equal((await who(fx.cookie)).statusCode, 200);
      let prior = fx.cookie;
      for (let n = 0; n < 2; n++) {
        const res = await signIn(prior);
        assert.equal(res.statusCode, 200);
        const cookie = res.cookies.find(c => c.name === 'session')!;
        assert.ok(cookie.httpOnly && cookie.secure && cookie.sameSite === 'Lax');
        const rows = await db.select().from(sessions).where(eq(sessions.userId, fx.adminUser.id));
        assert.equal(rows.length, 1);
        assert.equal(rows[0].id, sessionKey(cookie.value));
        assert.notEqual(rows[0].id, cookie.value);
        assert.equal(sessionKey(rows[0].id), undefined);
        assert.equal((await who(prior)).statusCode, 401);
        assert.equal((await who('session=' + rows[0].id)).statusCode, 401);
        prior = 'session=' + cookie.value;
        assert.equal((await who(prior)).statusCode, 200);
      }
      const result = await app.inject({ method: 'POST', url: '/api/admin/auth/logout',
        headers: { cookie: prior, 'x-lbss-csrf': '1' } });
      assert.equal(result.statusCode, 200);
      assert.equal((await who(prior)).statusCode, 401);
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

  test('season rebuild previews full totals, preserves official edits and scores, and backs up only selected stats', async () => {
    const app = await buildApp();
    const fx = await createFixture();
    const other = await createFixture();
    const headers = { cookie: fx.cookie, 'x-lbss-csrf': '1' };
    const post = (payload: object) => app.inject({ method: 'POST', url: '/api/admin/stats/recompute', headers, payload });
    const season = fx.season.id;
    const id = fx.game.id;
    const pitcher = fx.homePlayers[0];
    const gameRow = async () => (await db.select().from(games).where(eq(games.id, id)))[0];
    const readPitcher = async () => (await db.select().from(playerGamePitching)
      .where(and(eq(playerGamePitching.gameId, id), eq(playerGamePitching.playerId, pitcher))))[0];
    const audits = () => db.select().from(schema.statRecomputeAudits)
      .where(eq(schema.statRecomputeAudits.userId, fx.adminUser.id));
    const backups = () => db.select().from(schema.statRecomputeBackups)
      .where(eq(schema.statRecomputeBackups.createdBy, fx.adminUser.id));
    try {
      for (const role of ['league_official', 'statistician'] as const) {
        await db.update(users).set({ role }).where(eq(users.id, fx.adminUser.id));
        for (const dryRun of [true, false]) assert.equal((await post({ season, dryRun })).statusCode, 403);
        const summary = await app.inject({ method: 'GET', url: '/api/admin/seasons/' + season + '/summary', headers });
        if (role === 'statistician') {
          assert.equal(summary.statusCode, 403);
        } else {
          assert.equal(summary.statusCode, 200, summary.body);
          assert.equal(summary.json().teams, 2);
          assert.equal(summary.json().players, fx.homePlayers.length + fx.awayPlayers.length);
          assert.deepEqual(summary.json().games.map((g: { id: number }) => g.id), [id]);
          assert.equal(summary.json().games[0].homeName, fx.homeTeam.name);
        }
      }
      await db.update(users).set({ role: 'admin' }).where(eq(users.id, fx.adminUser.id));
      for (const payload of [{}, { seasonId: season }, { season: 0 }, { season, dryRun: 'false' }]) {
        assert.equal((await post(payload)).statusCode, 400);
      }
      assert.equal((await post({ season: 2099 })).statusCode, 409, 'ambiguous year');
      assert.equal((await post({ season })).statusCode, 409, 'no finalized games');
      await db.update(games).set({ status: 'live', homeScore: 11, awayScore: 10 }).where(eq(games.id, id));
      await db.insert(gameLineups).values([
        { gameId: id, playerId: pitcher, teamId: fx.homeTeam.id, position: 1, battingOrder: 1 },
        ...fx.awayPlayers.slice(0, 3).map((playerId, i) => ({
          gameId: id, teamId: fx.awayTeam.id, playerId, position: i + 1, battingOrder: i + 1,
        })),
      ]);
      const common = { gameId: id, inning: 3, half: 'top', pitcherId: pitcher };
      await db.insert(gameEvents).values([
        { ...common, eventNumber: 134, eventType: 'double_play', outsRecorded: 2, batterId: fx.awayPlayers[0] },
        { ...common, eventNumber: 135, eventType: 'triple', batterId: fx.awayPlayers[1], runnerThirdId: fx.awayPlayers[1] },
        { ...common, eventNumber: 136, eventType: 'single', batterId: fx.awayPlayers[2], outsRecorded: 1,
          runsScored: 1, runnersScored: [fx.awayPlayers[1]], runnerScoredReasons: ['on_play'] },
      ]);
      await finalizeGame(id, fx.adminUser.id);
      const game = await gameRow();
      const original = await readPitcher();
      assert.equal(original.earnedRuns, 1);
      const manual = await app.inject({ method: 'PUT', url: '/api/admin/games/' + id + '/stats/pitching/' + pitcher,
        headers, payload: { original, patch: { pitchesThrown: 44 } } });
      assert.equal(manual.statusCode, 200, manual.body);
      await db.update(playerGamePitching).set({ earnedRuns: 0 }).where(eq(playerGamePitching.gameId, id));
      await db.update(playerSeasonPitching).set({ earnedRuns: 0, era: '0' }).where(eq(playerSeasonPitching.seasonId, season));
      await db.insert(playerSeasonBatting).values({ seasonId: other.season.id, playerId: other.homePlayers[0],
        teamId: other.homeTeam.id, hits: 321 });
      const stored = await readPitcher();
      const preview = await post({ season });
      assert.equal(preview.statusCode, 200, preview.body.slice(0, 400));
      const planned = preview.json();
      assert.equal(planned.dryRun, true);
      assert.equal(planned.hasChanges, true);
      assert.deepEqual(planned.changedGameIds, [id]);
      assert.equal(planned.protectedFields.length, 1);
      assert.equal(planned.protectedFields[0].field, 'pitchesThrown');
      assert.equal(planned.protectedFields[0].before, 44);
      assert.equal(planned.changes.length, 1);
      for (const group of ['teams', 'players']) {
        assert.equal(planned.before[group].pitching[0].stats.earnedRuns, 0);
        const stats = planned.after[group].pitching[0].stats;
        assert.equal(stats.earnedRuns, 1);
        assert.equal(stats.era, 9);
        assert.equal(stats.inningsPitched, 1);
        assert.equal(planned.after[group].batting[0].stats.games, 1);
        assert.ok(planned.after[group].fielding.length);
      }
      assert.deepEqual(await readPitcher(), stored);
      assert.equal((await post({ season, dryRun: false, previewHash: '0'.repeat(64) })).statusCode, 409);
      assert.deepEqual(await backups(), []);
      assert.deepEqual(await audits(), []);
      const { rebuildSeasonInTransaction } = await import('../services/season-rebuild.js');
      await assert.rejects(db.transaction(async tx => {
        const result = await rebuildSeasonInTransaction(tx, { season, dryRun: false, previewHash: planned.previewHash }, fx.adminUser.id);
        assert.ok('auditId' in result && result.auditId && result.backupId);
        throw new Error('injected failure after audit');
      }), /injected failure after audit/);
      assert.deepEqual(await readPitcher(), stored);
      assert.deepEqual(await backups(), []);
      assert.deepEqual(await audits(), []);
      assert.equal((await post({ season })).json().previewHash, planned.previewHash);
      const applied = await post({ season, dryRun: false, previewHash: planned.previewHash });
      assert.equal(applied.statusCode, 200, applied.body.slice(0, 400));
      assert.deepEqual(applied.json().after, planned.after);
      const [audit] = await audits();
      const [backup] = await backups();
      assert.equal(audit.backupId, backup.id);
      assert.deepEqual(audit.totalsBefore, planned.before);
      assert.deepEqual(audit.totalsAfter, planned.after);
      const data = backup.payload as Record<string, Array<{ earnedRuns: number; seasonId: number }>>;
      assert.deepEqual(Object.keys(data).sort(), ['playerGameBatting', 'playerGameFielding', 'playerGamePitching',
        'playerSeasonBatting', 'playerSeasonFielding', 'playerSeasonPitching']);
      assert.equal(data.playerGamePitching[0].earnedRuns, 0);
      assert.ok(data.playerSeasonBatting.every(row => row.seasonId === season));
      assert.equal((await db.select().from(playerSeasonBatting)
        .where(eq(playerSeasonBatting.seasonId, other.season.id)))[0].hits, 321);
      assert.equal((await readPitcher()).earnedRuns, 1);
      assert.equal((await readPitcher()).pitchesThrown, 44);
      assert.deepEqual(await gameRow(), game);
      const again = (await post({ season })).json();
      assert.deepEqual(again.before, planned.after);
      assert.equal(again.hasChanges, false);
    } finally {
      await db.delete(schema.statRecomputeAudits).where(eq(schema.statRecomputeAudits.userId, fx.adminUser.id));
      await db.delete(schema.statRecomputeBackups).where(eq(schema.statRecomputeBackups.createdBy, fx.adminUser.id));
      try { await fx.cleanup(); await other.cleanup(); } finally { await app.close(); }
    }
  });
}
