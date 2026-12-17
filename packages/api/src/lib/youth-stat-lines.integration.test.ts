import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { eq, inArray } from 'drizzle-orm';
import Fastify from 'fastify';

const testDbUrl = process.env.TEST_DATABASE_URL?.trim();

test('youth stats total each player once across teams without mixing age groups', { skip: !testDbUrl }, async (t) => {
  process.env.DATABASE_URL = testDbUrl!;
  const { db } = await import('../db/index.js');
  const {
    games, leagues, seasons, teams, players, playerSeasons, gameLineups, gameEvents,
    playerGameBatting, playerGamePitching, playerGameFielding,
  } = await import('../db/schema/index.js');
  const { statsRoutes } = await import('../routes/public/stats.js');
  const { playersRoutes } = await import('../routes/public/players.js');
  const { gamesRoutes } = await import('../routes/public/games.js');
  const { adminScoringRoutes } = await import('../routes/admin/scoring.js');
  const app = Fastify();
  await app.register(statsRoutes, { prefix: '/api/public/stats' });
  await app.register(playersRoutes, { prefix: '/api/public/players' });
  await app.register(gamesRoutes, { prefix: '/api/public/games' });
  await app.register(adminScoringRoutes, { prefix: '/api/admin/scoring' });

  const key = randomUUID();
  const [youth, adult] = await db.insert(seasons).values([
    { year: 2090, name: `Youth ${key}`, leagueLevel: 'youth' },
    { year: 2090, name: `Adult ${key}`, leagueLevel: 'adult' },
  ]).returning();
  const [younger, older, adultLeague, coachLeague] = await db.insert(leagues).values([
    { seasonId: youth.id, name: 'U11', slug: `u11-${key}` },
    { seasonId: youth.id, name: 'U13', slug: `u13-${key}` },
    { seasonId: adult.id, name: 'Adult', slug: `adult-${key}` },
    { seasonId: youth.id, name: 'U9', slug: `u9-${key}`, coachPitch: true },
  ]).returning();
  const [teamA, teamB, teamC] = await db.insert(teams).values(
    ['a', 'b', 'c'].map((team) => ({ name: `Team ${team}`, slug: `${team}-${key}` })),
  ).returning();
  // Names are not identities. Two different players can have identical names.
  const [player, namesake, bench] = await db.insert(players).values(
    ['player', 'namesake', 'bench'].map((slug) => ({
      firstName: 'Test', lastName: 'Player', slug: `${slug}-${key}`, bats: 'R', throws: 'R', dateOfBirth: '2079-03-10',
    })),
  ).returning();
  const gameIds: number[] = [];

  t.after(async () => {
    try {
      if (gameIds.length > 0) {
        await db.delete(playerGameBatting).where(inArray(playerGameBatting.gameId, gameIds));
        await db.delete(playerGamePitching).where(inArray(playerGamePitching.gameId, gameIds));
        await db.delete(playerGameFielding).where(inArray(playerGameFielding.gameId, gameIds));
        await db.delete(gameEvents).where(inArray(gameEvents.gameId, gameIds));
        await db.delete(gameLineups).where(inArray(gameLineups.gameId, gameIds));
        await db.delete(games).where(inArray(games.id, gameIds));
      }
      await db.delete(playerSeasons).where(eq(playerSeasons.seasonId, youth.id));
      await db.delete(players).where(inArray(players.id, [player.id, namesake.id, bench.id]));
      await db.delete(teams).where(inArray(teams.id, [teamA.id, teamB.id, teamC.id]));
      await db.delete(leagues).where(inArray(leagues.id, [younger.id, older.id, adultLeague.id, coachLeague.id]));
      await db.delete(seasons).where(inArray(seasons.id, [youth.id, adult.id]));
    } finally {
      await app.close();
      await db.$client.end();
    }
  });

  async function addGame(leagueId: number, teamId: number, finalized = true) {
    const [game] = await db.insert(games).values({
      leagueId, homeTeamId: teamId, awayTeamId: teamId === teamA.id ? teamB.id : teamA.id,
      scheduledAt: new Date(), status: finalized ? 'final' : 'live', isFinalized: finalized,
    }).returning();
    gameIds.push(game.id);
    return { gameId: game.id, teamId, playerId: player.id };
  }

  async function get(path: string) {
    const response = await app.inject(`/api/public/stats/${path}`);
    assert.equal(response.statusCode, 200, response.payload);
    return response.json();
  }

  const first = await addGame(younger.id, teamA.id);
  const otherGroup = await addGame(older.id, teamC.id);
  const live = await addGame(younger.id, teamC.id, false);
  await t.test('the final scorebug uses the official totals even without play records', async () => {
    await db.update(games).set({ awayScore: 4, homeScore: 7 }).where(eq(games.id, first.gameId));
    const board = await app.inject(`/api/public/games/${first.gameId}/situation`);
    assert.equal(board.statusCode, 200, board.payload);
    assert.equal(board.json().status, 'final');
    assert.equal(board.json().awayScore, 4);
    assert.equal(board.json().homeScore, 7);
    assert.equal(board.json().homeName, teamA.name);
    assert.equal(board.json().pitcherName, null);
    assert.equal(board.json().batterName, null);
  });
  await db.insert(playerGameBatting).values([
    { ...first, plateAppearances: 3, atBats: 2, hits: 1, totalBases: 1, walks: 1 },
    { ...first, playerId: namesake.id, plateAppearances: 1, atBats: 1, hits: 1, totalBases: 1 },
    { ...otherGroup, plateAppearances: 5, atBats: 5, hits: 2, totalBases: 2 },
    { ...live, plateAppearances: 5, atBats: 5, hits: 5, totalBases: 5 },
  ]);
  await t.test('public profiles and directory omit dates of birth', async () => {
    const profile = await app.inject(`/api/public/players/${player.slug}`);
    assert.equal(profile.statusCode, 200, profile.payload);
    assert.equal(profile.json().slug, player.slug);
    assert.equal(Object.hasOwn(profile.json(), 'dateOfBirth'), false);
    const combined = await app.inject(`/api/public/players/${player.slug}?include=profile`);
    assert.equal(combined.statusCode, 200);
    const { profile: panels, ...header } = combined.json();
    assert.deepEqual(header, profile.json());
    assert.ok(panels.seasons.some((s: { id: number }) => s.id === youth.id));
    assert.ok(!/dateOfBirth|licensePaid|paymentStatus|youthRules|playoffSettings/.test(combined.payload));
    const directory = await app.inject('/api/public/players?limit=100');
    assert.equal(directory.statusCode, 200, directory.payload);
    assert.ok(directory.json().data.length > 0);
    assert.ok(directory.json().data.every((row: object) => !Object.hasOwn(row, 'dateOfBirth')));
  });
  const youngerQuery = `seasonId=${youth.id}&leagueId=${younger.id}`;
  const before = await get(`batting?${youngerQuery}`);
  assert.equal(before.length, 2);
  assert.equal(before.find((row: { playerId: number }) => row.playerId === player.id).teamId, teamA.id);

  // The next finalized game is for the opposing team, but still the same player.
  const second = await addGame(younger.id, teamB.id);
  await db.insert(playerGameBatting).values({ ...second, plateAppearances: 4, atBats: 4, hits: 3, totalBases: 4 });
  await db.insert(playerGamePitching).values([
    { ...first, inningsPitched: '1.2', earnedRuns: 1, strikeouts: 2 },
    { ...second, inningsPitched: '2.1', earnedRuns: 1, strikeouts: 3 },
  ]);
  await db.insert(playerGameFielding).values([
    { ...first, position: 4, innings: '1.2', putouts: 2 },
    { ...second, position: 4, innings: '2.1', assists: 1, errors: 1 },
    { ...otherGroup, position: 7, innings: '1.0', putouts: 1 },
    { ...live, position: 4, innings: '1.0', putouts: 1 },
  ]);

  const youngerStats = await get(`overview?${youngerQuery}`);
  assert.equal(youngerStats.batting.length, 2);
  const batting = youngerStats.batting.find((row: { playerId: number }) => row.playerId === player.id);
  assert.deepEqual(
    [batting.games, batting.plateAppearances, batting.hits, batting.battingAvg, batting.teamId, batting.multipleTeams],
    [2, 7, 4, '0.667', null, true],
  );
  assert.equal(youngerStats.battingLeaders.hits.players.filter((row: { playerId: number }) => row.playerId === player.id).length, 1);
  assert.equal(youngerStats.battingLeaders.battingAvg.players[0].playerId, player.id);
  assert.equal(youngerStats.battingLeaders.hits.players[0].multipleTeams, true);

  assert.equal(youngerStats.pitching.length, 1);
  const [pitching] = youngerStats.pitching;
  assert.deepEqual([pitching.games, pitching.inningsPitched, pitching.era, pitching.strikeouts], [2, '4.0', '4.50', 5]);
  assert.equal(youngerStats.pitchingLeaders.strikeouts.players.length, 1);
  assert.equal(youngerStats.pitchingLeaders.strikeouts.players[0].value, 5);

  for (const fieldingRows of [
    youngerStats.fielding,
    await get(`fielding-by-position?${youngerQuery}&category=infield`),
    await get(`fielding-by-position?${youngerQuery}&position=4`),
  ]) {
    assert.equal(fieldingRows.length, 1);
    const [fielding] = fieldingRows;
    assert.deepEqual([fielding.games, fielding.innings, fielding.fieldingPct, fielding.multipleTeams], [2, '4.0', '0.750', true]);
  }
  assert.deepEqual(await get(`fielding-by-position?${youngerQuery}&category=outfield`), []);

  const olderStats = await get(`overview?seasonId=${youth.id}&leagueId=${older.id}`);
  assert.equal(olderStats.batting.length, 1);
  assert.deepEqual([olderStats.batting[0].hits, olderStats.batting[0].teamId], [2, teamC.id]);
  assert.deepEqual(olderStats.pitching, []);
  const youthStats = await get(`overview?seasonId=${youth.id}`);
  assert.equal(youthStats.batting.length, 2);
  const seasonBatting = youthStats.batting.find((row: { playerId: number }) => row.playerId === player.id);
  assert.deepEqual([seasonBatting.games, seasonBatting.hits, seasonBatting.battingAvg], [3, 6, '0.545']);
  assert.equal(youthStats.fielding[0].games, 3);

  const adultA = await addGame(adultLeague.id, teamA.id);
  const adultB = await addGame(adultLeague.id, teamB.id);
  await db.insert(playerGameBatting).values([
    { ...adultA, atBats: 1, hits: 1 },
    { ...adultB, atBats: 2, hits: 1 },
  ]);
  const adultBatting = await get(`batting?seasonId=${adult.id}&leagueId=${adultLeague.id}`);
  assert.deepEqual(adultBatting.map((row: { teamId: number }) => row.teamId).sort(), [teamA.id, teamB.id].sort());

  await t.test('profile positions exclude unfinished games and keep youth appearances in their season', async () => {
    const unfinished = await addGame(adultLeague.id, teamB.id, false);
    await db.insert(playerGameFielding).values([
      { ...adultA, position: 5, putouts: 2 },
      { ...unfinished, position: 5, putouts: 6 },
    ]);
    const url = '/api/public/players/' + player.slug;
    const profile = (await app.inject(url + '?include=profile')).json().profile;
    const positions = (await app.inject(url + '/fielding-by-position')).json();
    assert.deepEqual(profile.positions, positions);
    assert.deepEqual(positions.map((row: { position: number; putouts: number; games: number }) =>
      [row.position, row.putouts, row.games]), [[5, 2, 1]]);
    assert.deepEqual((await app.inject(url + '/fielding-by-position?seasonId=' + adult.id)).json(), positions);
    const youthRows = (await app.inject(url + '/fielding-by-position?seasonId=' + youth.id)).json();
    assert.equal(youthRows.reduce((n: number, row: { games: number }) => n + row.games, 0), 3);
  });

  await t.test('coach-pitch events count for batting but not for pitcher matchups or pitching splits', async () => {
    const coachGame = await addGame(coachLeague.id, teamA.id);
    // Historical coach-pitch events may still identify a player as the pitcher.
    const recordedHit = { inning: 1, half: 'top', pitcherId: namesake.id, eventType: 'single' };
    await db.insert(gameEvents).values([
      { ...recordedHit, gameId: coachGame.gameId, eventNumber: 1, batterId: player.id },
      { ...recordedHit, gameId: coachGame.gameId, eventNumber: 2, batterId: bench.id },
      { ...recordedHit, gameId: otherGroup.gameId, eventNumber: 1, batterId: player.id },
      { ...recordedHit, gameId: adultA.gameId, eventNumber: 1, batterId: player.id },
    ]);

    async function profile(slug: string, route: string, seasonId?: number) {
      const query = seasonId === undefined ? '' : `?seasonId=${seasonId}`;
      const response = await app.inject(`/api/public/players/${slug}/${route}${query}`);
      assert.equal(response.statusCode, 200, response.payload);
      return response.json();
    }

    const coachOnly = await profile(bench.slug, 'batting-by-pitcher', youth.id);
    assert.deepEqual(coachOnly.rows, []);
    for (const seasonId of [youth.id, undefined]) {
      const { rows } = await profile(player.slug, 'batting-by-pitcher', seasonId);
      assert.equal(rows.length, 1);
      const [matchup] = rows;
      assert.deepEqual([matchup.pitcherId, matchup.plateAppearances, matchup.hits], [namesake.id, 1, 1]);
    }

    const coachSplits = await profile(bench.slug, 'splits', youth.id);
    assert.equal(coachSplits.batting.vsRhp.plateAppearances, 0);
    assert.equal(coachSplits.battingCounts.counts.find((line: { count: string }) => line.count === '0-0').hits, 1);
    const mixedSplits = await profile(player.slug, 'splits', youth.id);
    assert.equal(mixedSplits.batting.vsRhp.plateAppearances, 1);
    assert.equal(mixedSplits.battingCounts.counts.find((line: { count: string }) => line.count === '0-0').hits, 2);
    const pitcherSplits = await profile(namesake.slug, 'splits', youth.id);
    assert.equal(pitcherSplits.pitching.vsRhb.plateAppearances, 1);
    assert.equal(pitcherSplits.pitchingCounts.counts.find((line: { count: string }) => line.count === '0-0').hits, 1);
  });

  await t.test('dual roster membership is allowed, but a player cannot switch sides within a game', async () => {
    await db.insert(playerSeasons).values([
      { playerId: player.id, teamId: teamA.id, seasonId: youth.id },
      { playerId: player.id, teamId: teamB.id, seasonId: youth.id },
      { playerId: bench.id, teamId: teamA.id, seasonId: youth.id },
      { playerId: namesake.id, teamId: teamB.id, seasonId: youth.id },
    ]);
    const { gameId } = await addGame(younger.id, teamA.id, false);
    await db.update(games).set({ status: 'scheduled' }).where(eq(games.id, gameId));
    const scoring = `/api/admin/scoring/${gameId}`;
    const setLineup = (teamId: number, playerId: number) => app.inject({
      method: 'POST', url: `${scoring}/lineup`,
      payload: { teamId, lineup: [{ playerId, battingOrder: 1, position: 4 }] },
    });
    const setHome = await setLineup(teamA.id, player.id);
    assert.equal(setHome.statusCode, 200, setHome.payload);
    const both = await setLineup(teamB.id, player.id);
    assert.equal(both.statusCode, 400);
    assert.match(both.json().message, /both teams/);
    assert.equal((await setLineup(teamB.id, namesake.id)).statusCode, 200);

    await db.update(games).set({ status: 'live' }).where(eq(games.id, gameId));
    const substitute = async (teamId: number, outPlayerId: number, inPlayerId: number) => app.inject({
      method: 'PUT', url: `${scoring}/substitute`,
      payload: {
        teamId, outPlayerId, inPlayerId, position: 4, inning: 1, half: 'bottom',
        clientOpId: randomUUID(), expectedRevision: (await app.inject(scoring + '/state')).json().game.bookRevision,
      },
    });
    const ownTeam = await substitute(teamA.id, player.id, bench.id);
    assert.equal(ownTeam.statusCode, 200, ownTeam.payload);
    const opposingTeam = await substitute(teamB.id, namesake.id, player.id);
    assert.equal(opposingTeam.statusCode, 400);
    assert.match(opposingTeam.json().message, /other team/);

    const entries = await db.select().from(gameLineups).where(eq(gameLineups.gameId, gameId));
    const active = (teamId: number) => entries.find((row) => row.teamId === teamId && row.isActive)!;
    const crossTeamEdit = await app.inject({
      method: 'PUT', url: `${scoring}/active-lineup`,
      payload: { home: [active(teamA.id)], away: [{ ...active(teamB.id), playerId: player.id }] },
    });
    assert.equal(crossTeamEdit.statusCode, 400);
    assert.match(crossTeamEdit.json().message, /cannot switch teams/);
    assert.equal((await substitute(teamA.id, bench.id, player.id)).statusCode, 200);

    await db.update(games).set({ status: 'suspended' }).where(eq(games.id, gameId));
    const rewrite = await setLineup(teamA.id, bench.id);
    assert.equal(rewrite.statusCode, 400);
    assert.match(rewrite.json().message, /cannot be rewritten/);

    const next = await addGame(younger.id, teamB.id, false);
    await db.update(games).set({ status: 'scheduled' }).where(eq(games.id, next.gameId));
    const differentGame = await app.inject({
      method: 'POST', url: `/api/admin/scoring/${next.gameId}/lineup`,
      payload: { teamId: teamB.id, lineup: [{ playerId: player.id, battingOrder: 1, position: 4 }] },
    });
    assert.equal(differentGame.statusCode, 200, differentGame.payload);
  });
});
