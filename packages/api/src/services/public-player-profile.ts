import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import {
  games, leagues, playerGameBatting, playerGameFielding, playerSeasonBatting, seasons, teams,
} from '../db/schema/index.js';
import { gamesHavePlayoffSeriesId } from '../lib/player-columns.js';
import { seasonLeagueFields, seasonWithPlayoffDefaults } from '../lib/season-playoff-response.js';
import { getSeasonsColumnFlagsCached } from '../lib/seasons-playoff-columns-cache.js';

// Shared by the first render and each standalone panel. The route resolves the active player once.
export async function playerSeasonsForProfile(playerId: number) {
  // IN already ignores duplicates. Keep the union inside the season query
  // instead of transferring IDs to Node and sending them straight back.
  const participation = sql`${seasons.id} IN (
    SELECT season_id FROM player_seasons WHERE player_id = ${playerId}
    UNION ALL
    SELECT season_id FROM player_season_batting WHERE player_id = ${playerId}
    UNION ALL
    SELECT season_id FROM player_season_pitching WHERE player_id = ${playerId}
    UNION ALL
    SELECT season_id FROM player_season_fielding WHERE player_id = ${playerId}
    UNION ALL
    SELECT l.season_id
    FROM player_game_batting pgb
    JOIN games g ON g.id = pgb.game_id
    JOIN leagues l ON l.id = g.league_id
    WHERE pgb.player_id = ${playerId}
    UNION ALL
    SELECT l.season_id
    FROM player_game_pitching pgp
    JOIN games g ON g.id = pgp.game_id
    JOIN leagues l ON l.id = g.league_id
    WHERE pgp.player_id = ${playerId}
    UNION ALL
    SELECT l.season_id
    FROM player_game_fielding pgf
    JOIN games g ON g.id = pgf.game_id
    JOIN leagues l ON l.id = g.league_id
    WHERE pgf.player_id = ${playerId}
    UNION ALL
    SELECT l.season_id
    FROM game_lineups gl
    JOIN games g ON g.id = gl.game_id
    JOIN leagues l ON l.id = g.league_id
    WHERE gl.player_id = ${playerId}
  )`;
  const flags = await getSeasonsColumnFlagsCached();
  const result = await db
    .select({
      id: seasons.id,
      name: seasons.name,
      year: seasons.year,
      isActive: seasons.isActive,
      ...(flags.hasSeasonKindOptionals
        ? { seasonKind: seasons.seasonKind, parentSeasonId: seasons.parentSeasonId }
        : {}),
      ...(flags.hasPlayoffOptionals
        ? {
            hasPlayoffs: seasons.hasPlayoffs,
            regularSeasonGamesPerTeam: seasons.regularSeasonGamesPerTeam,
            playoffSettings: seasons.playoffSettings,
          }
        : {}),
      ...(flags.hasLeagueLevel
        ? { leagueLevel: seasons.leagueLevel, youthRules: seasons.youthRules }
        : {}),
    })
    .from(seasons)
    .where(participation)
    .orderBy(desc(seasons.year), desc(seasons.id));

  return result.map((season) => {
    const row = season as Record<string, unknown>;
    return {
      ...seasonWithPlayoffDefaults(flags.hasPlayoffOptionals, row),
      id: season.id, name: season.name, year: season.year,
      seasonKind: flags.hasSeasonKindOptionals ? String(row.seasonKind ?? 'regular') : 'regular',
      ...seasonLeagueFields(row),
      parentSeasonId: flags.hasSeasonKindOptionals
        ? ((row.parentSeasonId as number | null | undefined) ?? null)
        : null,
    };
  });
}

export async function playerBatting(playerId: number, seasonIdNum: number | null) {
  const baseSelect = db
    .select({
      id: playerSeasonBatting.id,
      playerId: playerSeasonBatting.playerId,
      teamId: playerSeasonBatting.teamId,
      seasonId: playerSeasonBatting.seasonId,
      seasonLabel: sql<string | null>`NULL`.as('season_label'),
      games: playerSeasonBatting.games,
      plateAppearances: playerSeasonBatting.plateAppearances,
      atBats: playerSeasonBatting.atBats,
      hits: playerSeasonBatting.hits,
      singles: playerSeasonBatting.singles,
      doubles: playerSeasonBatting.doubles,
      triples: playerSeasonBatting.triples,
      homeRuns: playerSeasonBatting.homeRuns,
      rbi: playerSeasonBatting.rbi,
      runs: playerSeasonBatting.runs,
      walks: playerSeasonBatting.walks,
      strikeouts: playerSeasonBatting.strikeouts,
      hitByPitch: playerSeasonBatting.hitByPitch,
      stolenBases: playerSeasonBatting.stolenBases,
      caughtStealing: playerSeasonBatting.caughtStealing,
      sacrificeFlies: playerSeasonBatting.sacrificeFlies,
      sacrificeBunts: playerSeasonBatting.sacrificeBunts,
      groundOuts: playerSeasonBatting.groundOuts,
      flyOuts: playerSeasonBatting.flyOuts,
      groundedIntoDoublePlays: playerSeasonBatting.groundedIntoDoublePlays,
      intentionalWalks: playerSeasonBatting.intentionalWalks,
      reachedOnError: playerSeasonBatting.reachedOnError,
      totalBases: playerSeasonBatting.totalBases,
      buntSingles: playerSeasonBatting.buntSingles,
      strikeoutsLooking: playerSeasonBatting.strikeoutsLooking,
      strikeoutsSwinging: playerSeasonBatting.strikeoutsSwinging,
      pickedOff: playerSeasonBatting.pickedOff,
      fieldersChoice: playerSeasonBatting.fieldersChoice,
      catcherInterference: playerSeasonBatting.catcherInterference,
      groundedIntoTriplePlay: playerSeasonBatting.groundedIntoTriplePlay,
      battingAvg: playerSeasonBatting.battingAvg,
      onBasePct: playerSeasonBatting.onBasePct,
      sluggingPct: playerSeasonBatting.sluggingPct,
      ops: playerSeasonBatting.ops,
      babip: playerSeasonBatting.babip,
      lastComputedAt: playerSeasonBatting.lastComputedAt,
      teamName: teams.name,
      teamLogoUrl: teams.logoUrl,
      seasonYear: seasons.year,
      leagueLevel: seasons.leagueLevel,
    })
    .from(playerSeasonBatting)
    .innerJoin(teams, eq(playerSeasonBatting.teamId, teams.id))
    .innerJoin(seasons, eq(playerSeasonBatting.seasonId, seasons.id));

  const stats = await (seasonIdNum === null
    ? baseSelect
        .where(eq(playerSeasonBatting.playerId, playerId))
        .orderBy(desc(seasons.year))
    : baseSelect
        .where(and(eq(playerSeasonBatting.playerId, playerId), eq(playerSeasonBatting.seasonId, seasonIdNum)))
        .orderBy(desc(seasons.year)));

  let playoffRows: any[] = [];
  if (await gamesHavePlayoffSeriesId()) {
    // Playoffs rows (computed from per-game stats linked to playoff series)
    playoffRows = await db.select({
      id: sql<number>`-(${seasons.id} * 1000 + ${playerGameBatting.teamId})`.as('id'),
      playerId: playerGameBatting.playerId,
      teamId: playerGameBatting.teamId,
      seasonId: seasons.id,
      seasonLabel: sql<string>`'Playoffs'`.as('season_label'),
      games: sql<number>`COUNT(DISTINCT ${playerGameBatting.gameId})`.as('games'),
      plateAppearances: sql<number>`SUM(${playerGameBatting.plateAppearances})`.as('plate_appearances'),
      atBats: sql<number>`SUM(${playerGameBatting.atBats})`.as('at_bats'),
      hits: sql<number>`SUM(${playerGameBatting.hits})`.as('hits'),
      singles: sql<number>`SUM(${playerGameBatting.singles})`.as('singles'),
      doubles: sql<number>`SUM(${playerGameBatting.doubles})`.as('doubles'),
      triples: sql<number>`SUM(${playerGameBatting.triples})`.as('triples'),
      homeRuns: sql<number>`SUM(${playerGameBatting.homeRuns})`.as('home_runs'),
      rbi: sql<number>`SUM(${playerGameBatting.rbi})`.as('rbi'),
      runs: sql<number>`SUM(${playerGameBatting.runs})`.as('runs'),
      walks: sql<number>`SUM(${playerGameBatting.walks})`.as('walks'),
      strikeouts: sql<number>`SUM(${playerGameBatting.strikeouts})`.as('strikeouts'),
      hitByPitch: sql<number>`SUM(${playerGameBatting.hitByPitch})`.as('hit_by_pitch'),
      stolenBases: sql<number>`SUM(${playerGameBatting.stolenBases})`.as('stolen_bases'),
      caughtStealing: sql<number>`SUM(${playerGameBatting.caughtStealing})`.as('caught_stealing'),
      sacrificeFlies: sql<number>`SUM(${playerGameBatting.sacrificeFlies})`.as('sacrifice_flies'),
      sacrificeBunts: sql<number>`SUM(${playerGameBatting.sacrificeBunts})`.as('sacrifice_bunts'),
      groundOuts: sql<number>`COALESCE(SUM(${playerGameBatting.groundOuts}),0)`.as('ground_outs'),
      flyOuts: sql<number>`COALESCE(SUM(${playerGameBatting.flyOuts}),0)`.as('fly_outs'),
      groundedIntoDoublePlays: sql<number>`COALESCE(SUM(${playerGameBatting.groundedIntoDoublePlays}),0)`.as('grounded_into_double_plays'),
      intentionalWalks: sql<number>`COALESCE(SUM(${playerGameBatting.intentionalWalks}),0)`.as('intentional_walks'),
      reachedOnError: sql<number>`COALESCE(SUM(${playerGameBatting.reachedOnError}),0)`.as('reached_on_error'),
      totalBases: sql<number>`COALESCE(SUM(${playerGameBatting.totalBases}),0)`.as('total_bases'),
      buntSingles: sql<number>`COALESCE(SUM(${playerGameBatting.buntSingles}),0)`.as('bunt_singles'),
      strikeoutsLooking: sql<number>`COALESCE(SUM(${playerGameBatting.strikeoutsLooking}),0)`.as('strikeouts_looking'),
      strikeoutsSwinging: sql<number>`COALESCE(SUM(${playerGameBatting.strikeoutsSwinging}),0)`.as('strikeouts_swinging'),
      pickedOff: sql<number>`COALESCE(SUM(${playerGameBatting.pickedOff}),0)`.as('picked_off'),
      fieldersChoice: sql<number>`COALESCE(SUM(${playerGameBatting.fieldersChoice}),0)`.as('fielders_choice'),
      catcherInterference: sql<number>`COALESCE(SUM(${playerGameBatting.catcherInterference}),0)`.as('catcher_interference'),
      groundedIntoTriplePlay: sql<number>`COALESCE(SUM(${playerGameBatting.groundedIntoTriplePlay}),0)`.as('grounded_into_triple_play'),
      battingAvg: sql<string | null>`CASE WHEN SUM(${playerGameBatting.atBats}) > 0 THEN ROUND(SUM(${playerGameBatting.hits})::numeric / SUM(${playerGameBatting.atBats}), 3)::text ELSE NULL END`.as('batting_avg'),
      onBasePct: sql<string | null>`CASE WHEN (SUM(${playerGameBatting.atBats}) + SUM(${playerGameBatting.walks}) + SUM(${playerGameBatting.hitByPitch}) + SUM(${playerGameBatting.sacrificeFlies})) > 0 THEN ROUND((SUM(${playerGameBatting.hits}) + SUM(${playerGameBatting.walks}) + SUM(${playerGameBatting.hitByPitch}))::numeric / (SUM(${playerGameBatting.atBats}) + SUM(${playerGameBatting.walks}) + SUM(${playerGameBatting.hitByPitch}) + SUM(${playerGameBatting.sacrificeFlies})), 3)::text ELSE NULL END`.as('on_base_pct'),
      sluggingPct: sql<string | null>`CASE WHEN SUM(${playerGameBatting.atBats}) > 0 THEN ROUND(COALESCE(SUM(${playerGameBatting.totalBases}),0)::numeric / SUM(${playerGameBatting.atBats}), 3)::text ELSE NULL END`.as('slugging_pct'),
      ops: sql<string | null>`CASE WHEN SUM(${playerGameBatting.atBats}) > 0 THEN ROUND( COALESCE((SUM(${playerGameBatting.hits}) + SUM(${playerGameBatting.walks}) + SUM(${playerGameBatting.hitByPitch}))::numeric / NULLIF(SUM(${playerGameBatting.atBats}) + SUM(${playerGameBatting.walks}) + SUM(${playerGameBatting.hitByPitch}) + SUM(${playerGameBatting.sacrificeFlies}), 0), 0) + COALESCE(SUM(${playerGameBatting.totalBases}),0)::numeric / SUM(${playerGameBatting.atBats}), 3)::text ELSE NULL END`.as('ops'),
      babip: sql<string | null>`CASE WHEN (SUM(${playerGameBatting.atBats}) - SUM(${playerGameBatting.strikeouts}) - SUM(${playerGameBatting.homeRuns}) + SUM(${playerGameBatting.sacrificeFlies})) > 0 THEN ROUND((SUM(${playerGameBatting.hits}) - SUM(${playerGameBatting.homeRuns}))::numeric / (SUM(${playerGameBatting.atBats}) - SUM(${playerGameBatting.strikeouts}) - SUM(${playerGameBatting.homeRuns}) + SUM(${playerGameBatting.sacrificeFlies})), 3)::text ELSE NULL END`.as('babip'),
      lastComputedAt: sql<null>`NULL`.as('last_computed_at'),
      teamName: teams.name,
      teamLogoUrl: teams.logoUrl,
      seasonYear: seasons.year,
      leagueLevel: seasons.leagueLevel,
    })
      .from(playerGameBatting)
      .innerJoin(games, eq(playerGameBatting.gameId, games.id))
      .innerJoin(leagues, eq(games.leagueId, leagues.id))
      .innerJoin(seasons, eq(leagues.seasonId, seasons.id))
      .innerJoin(teams, eq(playerGameBatting.teamId, teams.id))
      .where(and(
        eq(playerGameBatting.playerId, playerId),
        eq(games.isFinalized, true),
        sql`${games.playoffSeriesId} IS NOT NULL`,
        sql`COALESCE(${seasons.seasonKind}, 'regular') <> 'playoff'`,
        ...(seasonIdNum ? [eq(seasons.id, seasonIdNum)] : []),
      ))
      .groupBy(seasons.id, seasons.year, teams.id, teams.name, teams.logoUrl, playerGameBatting.playerId, playerGameBatting.teamId);
  }

  const merged = [...stats, ...playoffRows].sort((a: any, b: any) => {
    const ay = Number(a.seasonYear ?? 0);
    const by = Number(b.seasonYear ?? 0);
    if (by !== ay) return by - ay;
    const aPo = a.seasonLabel ? 1 : 0;
    const bPo = b.seasonLabel ? 1 : 0;
    return aPo - bPo; // regular first, then playoffs
  });
  return merged;
}

export async function playerPositions(playerId: number, seasonIdNum: number | null) {
  const posSelect = {
    position: playerGameFielding.position,
    games: sql<number>`count(*)`.as('games'),
    putouts: sql<number>`sum(${playerGameFielding.putouts})`.as('putouts'),
    assists: sql<number>`sum(${playerGameFielding.assists})`.as('assists'),
    errors: sql<number>`sum(${playerGameFielding.errors})`.as('errors'),
    doublePlays: sql<number>`sum(${playerGameFielding.doublePlays})`.as('double_plays'),
    innings: sql<string>`sum(${playerGameFielding.innings}::numeric)`.as('innings'),
  };

  // Both the primary position and the season panel count only official games.
  // An explicit season also allows youth games for that season.
  const rows = await db.select(posSelect)
    .from(playerGameFielding)
    .innerJoin(games, eq(playerGameFielding.gameId, games.id))
    .innerJoin(leagues, eq(games.leagueId, leagues.id))
    .innerJoin(seasons, eq(leagues.seasonId, seasons.id))
    .where(and(
      eq(playerGameFielding.playerId, playerId),
      eq(games.isFinalized, true),
      isNotNull(playerGameFielding.position),
      seasonIdNum === null
        ? sql`COALESCE(${seasons.leagueLevel}, 'adult') <> 'youth'`
        : eq(leagues.seasonId, seasonIdNum),
    ))
    .groupBy(playerGameFielding.position)
    .orderBy(sql`count(*) desc`, playerGameFielding.position);

  return rows.map(r => {
    const po = Number(r.putouts) || 0;
    const a = Number(r.assists) || 0;
    const e = Number(r.errors) || 0;
    const tc = po + a + e;
    return {
      position: r.position,
      games: Number(r.games),
      putouts: po,
      assists: a,
      errors: e,
      doublePlays: Number(r.doublePlays) || 0,
      innings: r.innings ?? '0',
      fieldingPct: tc > 0 ? ((po + a) / tc).toFixed(3) : null,
    };
  });
}
