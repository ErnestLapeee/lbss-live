import type { FastifyInstance } from 'fastify';
import { db } from '../../db/index.js';
import {
  playerSeasonBatting,
  playerGameFielding,
  players,
  teams,
  seasons,
  gameEvents,
  games,
  leagues,
  gameLineups,
} from '../../db/schema/index.js';
import { eq, desc, and, sql, ne } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { seasonLeagueFields, seasonWithPlayoffDefaults } from '../../lib/season-playoff-response.js';
import { getSeasonsColumnFlagsCached } from '../../lib/seasons-playoff-columns-cache.js';
import { parseIncludePlayoffsAllTime } from '../../lib/all-time-stats.js';
import {
  fieldingLinesForScope,
  requestedLeagueId,
  resolveGameStatsScope,
} from '../../lib/league-stat-lines.js';
import { readStats, sections } from '../../lib/stats-overview.js';
import { inFlightReads } from '../../lib/in-flight.js';

const ALL_TIME = 'all';
type StatsQuery = { seasonId?: string; includePlayoffs?: string; leagueId?: string };

export async function statsRoutes(app: FastifyInstance) {
  // Leave pool capacity for scoring even during bursts of public overview requests.
  const shareOverview = inFlightReads<unknown>(6);
  for (const section of sections) {
    app.get<{ Querystring: StatsQuery }>(`/${section}`, async (request, reply) => {
      const { seasonId, includePlayoffs: playoffParam } = request.query;
      const isAllTime = seasonId == null || seasonId === ALL_TIME;
      if (!isAllTime && (typeof seasonId !== 'string' || !/^[1-9]\d{0,9}$/.test(seasonId) || Number(seasonId) > 2147483647)) {
        return reply.status(400).send({ message: 'Invalid seasonId' });
      }
      const leagueId = requestedLeagueId(request.query);
      if (Number.isNaN(leagueId)) return reply.status(400).send({ message: 'Invalid leagueId' });
      if (Array.isArray(playoffParam)) return reply.status(400).send({ message: 'Invalid includePlayoffs' });
      const filter = {
        seasonIdNum: isAllTime ? null : Number(seasonId), isAllTime, leagueId,
        includePlayoffs: parseIncludePlayoffsAllTime(request.query, isAllTime),
      };
      try {
        const job = section === 'overview'
          ? shareOverview(JSON.stringify(filter), () => readStats(section, filter))
          : readStats(section, filter);
        if (!job) return reply.header('Retry-After', '2').status(503).send({ message: 'Stats busy' });
        return reply.send(await job);
      } catch (err) {
        request.log.error(err);
        return reply.status(503).send({ message: 'Stats temporarily unavailable' });
      }
    });
  }

  const INFER_HIT_TYPE_SQL = sql`COALESCE(${gameEvents.hitType}, CASE
    WHEN ${gameEvents.eventType} IN ('ground_out','fielders_choice','bunt_out','bunt_single','sacrifice_bunt','sac_bunt_error') THEN 'grounder'
    WHEN ${gameEvents.eventType} IN ('fly_out','sacrifice_fly','sac_fly_error') THEN 'fly_ball'
    WHEN ${gameEvents.eventType} IN ('line_out') THEN 'line_drive'
    WHEN ${gameEvents.eventType} IN ('pop_out','infield_fly') THEN 'pop_up'
    WHEN ${gameEvents.eventType} IN ('single','error') THEN 'grounder'
    WHEN ${gameEvents.eventType} IN ('double','triple','ground_rule_double') THEN 'line_drive'
    WHEN ${gameEvents.eventType} IN ('home_run','inside_park_hr') THEN 'fly_ball'
    ELSE NULL END)`;
  const INFER_HARDNESS_SQL = sql`COALESCE(${gameEvents.hitHardness}, 'medium')`;

  // GET /batting-contact?seasonId=X or omit for all-time — hit type × hardness from game_events
  app.get<{ Querystring: { seasonId?: string; includePlayoffs?: string; leagueId?: string } }>('/batting-contact', async (request, reply) => {
    try {
      const seasonId = request.query.seasonId;
      const isAllTime = !seasonId || seasonId === ALL_TIME;
      const includePlayoffs = parseIncludePlayoffsAllTime(request.query as Record<string, string | string[] | undefined>, isAllTime);
      const seasonIdNum = seasonId && seasonId !== ALL_TIME ? parseInt(seasonId, 10) : null;
      if (seasonId && seasonId !== ALL_TIME && (isNaN(seasonIdNum!) || seasonIdNum! <= 0)) {
        return reply.status(400).send({ message: 'Invalid seasonId' });
      }
      const leagueId = requestedLeagueId(request.query);
      if (Number.isNaN(leagueId)) return reply.status(400).send({ message: 'Invalid leagueId' });
      const typeKey = (ht: string | null) => (ht && { grounder: 'gb', line_drive: 'ld', pop_up: 'pu', fly_ball: 'fb' }[ht]) || null;
      const hardKey = (hh: string | null) => (hh && ['soft', 'medium', 'hard'].includes(hh) ? hh : null);

      const battedBallFilter = sql`${gameEvents.eventType} IN (${sql.join(BATTED_BALL_TYPES.map(t => sql`${t}`), sql`, `)})`;

      const rows = await db
        .select({
          batterId: gameEvents.batterId,
          teamId: sql<number>`MIN(${gameLineups.teamId})`.as('teamId'),
          hitType: sql<string>`${INFER_HIT_TYPE_SQL}`.as('inferred_hit_type'),
          hitHardness: sql<string>`${INFER_HARDNESS_SQL}`.as('inferred_hardness'),
          cnt: sql<number>`count(DISTINCT ${gameEvents.id})::int`.as('cnt'),
        })
        .from(gameEvents)
        .innerJoin(games, eq(gameEvents.gameId, games.id))
        .innerJoin(leagues, eq(games.leagueId, leagues.id))
        .innerJoin(seasons, eq(leagues.seasonId, seasons.id))
        .innerJoin(gameLineups, and(eq(gameLineups.gameId, gameEvents.gameId), eq(gameLineups.playerId, gameEvents.batterId)))
        .where(
          and(
            sql`${gameEvents.batterId} IS NOT NULL`,
            sql`${INFER_HIT_TYPE_SQL} IS NOT NULL`,
            eq(gameEvents.isDeleted, false),
            battedBallFilter,
            ...(isAllTime
              ? [includePlayoffs ? sql`true` : ne(seasons.seasonKind, 'playoff'), sql`COALESCE(${seasons.leagueLevel}, 'adult') <> 'youth'`]
              : [eq(leagues.seasonId, seasonIdNum!)]),
            ...(leagueId != null ? [eq(games.leagueId, leagueId)] : []),
          ),
        )
        .groupBy(gameEvents.batterId, sql`${INFER_HIT_TYPE_SQL}`, sql`${INFER_HARDNESS_SQL}`);

      const byPlayer = new Map<number, { teamId: number; gbSoft: number; gbMedium: number; gbHard: number; ldSoft: number; ldMedium: number; ldHard: number; puSoft: number; puMedium: number; puHard: number; fbSoft: number; fbMedium: number; fbHard: number }>();
      for (const r of rows) {
        const pid = r.batterId!;
        const tk = typeKey(r.hitType);
        const hk = hardKey(r.hitHardness);
        if (!tk || !hk) continue;
        const key = `${tk}_${hk}`;
        const camel = (key.replace(/_([a-z])/g, (_, c) => c.toUpperCase()) as string).replace('Gb', 'gb').replace('Ld', 'ld').replace('Pu', 'pu').replace('Fb', 'fb');
        let entry = byPlayer.get(pid);
        if (!entry) {
          entry = { teamId: r.teamId, gbSoft: 0, gbMedium: 0, gbHard: 0, ldSoft: 0, ldMedium: 0, ldHard: 0, puSoft: 0, puMedium: 0, puHard: 0, fbSoft: 0, fbMedium: 0, fbHard: 0 };
          byPlayer.set(pid, entry);
        }
        (entry as Record<string, number>)[camel] = ((entry as Record<string, number>)[camel] || 0) + Number(r.cnt);
      }

      if (byPlayer.size === 0) return reply.send([]);

      const playerIds = [...byPlayer.keys()];
      let teamForPlayer = new Map<number, number>();
      if (isAllTime) {
        const latest = await db.execute(sql`
          SELECT DISTINCT ON (player_id) player_id, team_id
          FROM game_lineups gl
          INNER JOIN games g ON g.id = gl.game_id
          ORDER BY player_id, g.id DESC
        `);
        const rows = (latest as { rows?: { player_id: number; team_id: number }[] }).rows ?? (Array.isArray(latest) ? latest : []);
        teamForPlayer = new Map((rows as { player_id: number; team_id: number }[]).map(r => [r.player_id, r.team_id]));
      } else {
        for (const [pid, entry] of byPlayer) teamForPlayer.set(pid, entry.teamId);
      }

      const playerList = await db.select({
        id: players.id,
        slug: players.slug,
        firstName: players.firstName,
        lastName: players.lastName,
      }).from(players).where(sql`${players.id} IN (${sql.join(playerIds.map(id => sql`${id}`), sql`, `)})`);
      const teamIds = [...new Set(teamForPlayer.values())];
      const teamList = teamIds.length ? await db.select({ id: teams.id, name: teams.name, shortName: teams.shortName, logoUrl: teams.logoUrl }).from(teams).where(sql`${teams.id} IN (${sql.join(teamIds.map(id => sql`${id}`), sql`, `)})`) : [];
      const teamMap = new Map(teamList.map(t => [t.id, t]));

      const result = playerList.map(p => {
        const contact = byPlayer.get(p.id)!;
        const teamId = teamForPlayer.get(p.id) ?? contact.teamId;
        const team = teamMap.get(teamId);
        const bip = contact.gbSoft + contact.gbMedium + contact.gbHard + contact.ldSoft + contact.ldMedium + contact.ldHard + contact.puSoft + contact.puMedium + contact.puHard + contact.fbSoft + contact.fbMedium + contact.fbHard;
        return {
          playerId: p.id,
          playerSlug: p.slug,
          firstName: p.firstName,
          lastName: p.lastName,
          teamName: team?.name ?? '',
          teamShortName: team?.shortName ?? null,
          teamLogoUrl: team?.logoUrl ?? null,
          ...contact,
          bip,
        };
      });
      return reply.send(result);
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch batting contact' });
    }
  });

  // GET /pitching-contact?seasonId=X or omit for all-time — hit type × hardness allowed (from game_events)
  app.get<{ Querystring: { seasonId?: string; includePlayoffs?: string; leagueId?: string } }>('/pitching-contact', async (request, reply) => {
    try {
      const seasonId = request.query.seasonId;
      const isAllTime = !seasonId || seasonId === ALL_TIME;
      const includePlayoffs = parseIncludePlayoffsAllTime(request.query as Record<string, string | string[] | undefined>, isAllTime);
      const seasonIdNum = seasonId && seasonId !== ALL_TIME ? parseInt(seasonId, 10) : null;
      if (seasonId && seasonId !== ALL_TIME && (isNaN(seasonIdNum!) || seasonIdNum! <= 0)) {
        return reply.status(400).send({ message: 'Invalid seasonId' });
      }
      const leagueId = requestedLeagueId(request.query);
      if (Number.isNaN(leagueId)) return reply.status(400).send({ message: 'Invalid leagueId' });
      const typeKey = (ht: string | null) => (ht && { grounder: 'gb', line_drive: 'ld', pop_up: 'pu', fly_ball: 'fb' }[ht]) || null;
      const hardKey = (hh: string | null) => (hh && ['soft', 'medium', 'hard'].includes(hh) ? hh : null);

      const battedBallFilter = sql`${gameEvents.eventType} IN (${sql.join(BATTED_BALL_TYPES.map(t => sql`${t}`), sql`, `)})`;

      const rows = await db
        .select({
          pitcherId: gameEvents.pitcherId,
          teamId: sql<number>`MIN(${gameLineups.teamId})`.as('teamId'),
          hitType: sql<string>`${INFER_HIT_TYPE_SQL}`.as('inferred_hit_type'),
          hitHardness: sql<string>`${INFER_HARDNESS_SQL}`.as('inferred_hardness'),
          cnt: sql<number>`count(DISTINCT ${gameEvents.id})::int`.as('cnt'),
        })
        .from(gameEvents)
        .innerJoin(games, eq(gameEvents.gameId, games.id))
        .innerJoin(leagues, eq(games.leagueId, leagues.id))
        .innerJoin(seasons, eq(leagues.seasonId, seasons.id))
        .innerJoin(gameLineups, and(eq(gameLineups.gameId, gameEvents.gameId), eq(gameLineups.playerId, gameEvents.pitcherId)))
        .where(
          and(
            sql`${gameEvents.pitcherId} IS NOT NULL`,
            sql`${INFER_HIT_TYPE_SQL} IS NOT NULL`,
            eq(gameEvents.isDeleted, false),
            battedBallFilter,
            ...(isAllTime
              ? [includePlayoffs ? sql`true` : ne(seasons.seasonKind, 'playoff'), sql`COALESCE(${seasons.leagueLevel}, 'adult') <> 'youth'`]
              : [eq(leagues.seasonId, seasonIdNum!)]),
            ...(leagueId != null ? [eq(games.leagueId, leagueId)] : []),
          ),
        )
        .groupBy(gameEvents.pitcherId, sql`${INFER_HIT_TYPE_SQL}`, sql`${INFER_HARDNESS_SQL}`);

      const byPlayer = new Map<number, { teamId: number; gbSoft: number; gbMedium: number; gbHard: number; ldSoft: number; ldMedium: number; ldHard: number; puSoft: number; puMedium: number; puHard: number; fbSoft: number; fbMedium: number; fbHard: number }>();
      for (const r of rows) {
        const pid = r.pitcherId!;
        const tk = typeKey(r.hitType);
        const hk = hardKey(r.hitHardness);
        if (!tk || !hk) continue;
        const key = `${tk}_${hk}`;
        const camel = (key.replace(/_([a-z])/g, (_, c) => c.toUpperCase()) as string).replace('Gb', 'gb').replace('Ld', 'ld').replace('Pu', 'pu').replace('Fb', 'fb');
        let entry = byPlayer.get(pid);
        if (!entry) {
          entry = { teamId: r.teamId, gbSoft: 0, gbMedium: 0, gbHard: 0, ldSoft: 0, ldMedium: 0, ldHard: 0, puSoft: 0, puMedium: 0, puHard: 0, fbSoft: 0, fbMedium: 0, fbHard: 0 };
          byPlayer.set(pid, entry);
        }
        (entry as Record<string, number>)[camel] = ((entry as Record<string, number>)[camel] || 0) + Number(r.cnt);
      }

      if (byPlayer.size === 0) return reply.send([]);

      const playerIds = [...byPlayer.keys()];
      let teamForPlayer = new Map<number, number>();
      if (isAllTime) {
        const latest = await db.execute(sql`
          SELECT DISTINCT ON (player_id) player_id, team_id
          FROM game_lineups gl
          INNER JOIN games g ON g.id = gl.game_id
          ORDER BY player_id, g.id DESC
        `);
        const rowsLatest = (latest as { rows?: { player_id: number; team_id: number }[] }).rows ?? (Array.isArray(latest) ? latest : []);
        teamForPlayer = new Map((rowsLatest as { player_id: number; team_id: number }[]).map(r => [r.player_id, r.team_id]));
      } else {
        for (const [pid, entry] of byPlayer) teamForPlayer.set(pid, entry.teamId);
      }

      const playerList = await db.select({
        id: players.id,
        slug: players.slug,
        firstName: players.firstName,
        lastName: players.lastName,
      }).from(players).where(sql`${players.id} IN (${sql.join(playerIds.map(id => sql`${id}`), sql`, `)})`);
      const teamIds = [...new Set(teamForPlayer.values())];
      const teamList = teamIds.length ? await db.select({ id: teams.id, name: teams.name, shortName: teams.shortName, logoUrl: teams.logoUrl }).from(teams).where(sql`${teams.id} IN (${sql.join(teamIds.map(id => sql`${id}`), sql`, `)})`) : [];
      const teamMap = new Map(teamList.map(t => [t.id, t]));

      const result = playerList.map(p => {
        const contact = byPlayer.get(p.id)!;
        const teamId = teamForPlayer.get(p.id) ?? contact.teamId;
        const team = teamMap.get(teamId);
        const bip = contact.gbSoft + contact.gbMedium + contact.gbHard + contact.ldSoft + contact.ldMedium + contact.ldHard + contact.puSoft + contact.puMedium + contact.puHard + contact.fbSoft + contact.fbMedium + contact.fbHard;
        return {
          playerId: p.id,
          playerSlug: p.slug,
          firstName: p.firstName,
          lastName: p.lastName,
          teamName: team?.name ?? '',
          teamShortName: team?.shortName ?? null,
          teamLogoUrl: team?.logoUrl ?? null,
          ...contact,
          bip,
        };
      });
      return reply.send(result);
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch pitching contact' });
    }
  });

  // GET /fielding-by-position?seasonId=X&position=N&category=infield|outfield - seasonId optional for all-time
  app.get<{
    Querystring: { seasonId?: string; position?: string; category?: string; includePlayoffs?: string; leagueId?: string };
  }>('/fielding-by-position', async (request, reply) => {
    try {
      const seasonId = request.query.seasonId;
      const positionStr = request.query.position;
      const category = request.query.category;
      const isAllTime = !seasonId || seasonId === ALL_TIME;
      const includePlayoffs = parseIncludePlayoffsAllTime(request.query as Record<string, string | string[] | undefined>, isAllTime);
      const seasonIdNum = seasonId && seasonId !== ALL_TIME ? parseInt(seasonId, 10) : null;
      if (seasonId && seasonId !== ALL_TIME && (isNaN(seasonIdNum!) || seasonIdNum! <= 0)) {
        return reply.status(400).send({ message: 'Invalid seasonId' });
      }
      const leagueId = requestedLeagueId(request.query);
      if (Number.isNaN(leagueId)) return reply.status(400).send({ message: 'Invalid leagueId' });

      const scope = await resolveGameStatsScope(leagueId, seasonIdNum);
      if (scope?.combineTeams) {
        const position = positionStr ? parseInt(positionStr, 10) : NaN;
        const filter = category === 'infield' || category === 'outfield'
          ? category
          : Number.isNaN(position) ? null : position;
        return reply.send(await fieldingLinesForScope(scope, filter));
      }

      const conditions: ReturnType<typeof sql>[] = [];
      if (leagueId != null) {
        conditions.push(sql`${playerGameFielding.gameId} IN (SELECT id FROM games WHERE league_id = ${leagueId})`);
      }
      if (!isAllTime && seasonIdNum) {
        conditions.push(sql`${playerGameFielding.gameId} IN (
          SELECT g.id FROM games g
          INNER JOIN leagues l ON g.league_id = l.id
          WHERE l.season_id = ${seasonIdNum}
        )`);
      } else if (isAllTime) {
        conditions.push(sql`${playerGameFielding.gameId} IN (
          SELECT g.id FROM games g
          INNER JOIN leagues l ON g.league_id = l.id
          INNER JOIN seasons s_fld ON s_fld.id = l.season_id
          WHERE COALESCE(s_fld.league_level, 'adult') <> 'youth'
          ${includePlayoffs ? sql`` : sql`AND COALESCE(s_fld.season_kind, 'regular') <> 'playoff'`}
        )`);
      }
      if (category === 'infield') {
        conditions.push(sql`${playerGameFielding.position} IN (1, 2, 3, 4, 5, 6)`);
      } else if (category === 'outfield') {
        conditions.push(sql`${playerGameFielding.position} IN (7, 8, 9)`);
      } else if (positionStr) {
        const posNum = parseInt(positionStr, 10);
        if (!isNaN(posNum)) {
          conditions.push(eq(playerGameFielding.position, posNum));
        }
      }
      const whereClause = conditions.length > 0 ? and(...conditions) : sql`1=1`;

      const isCategoryView = category === 'infield' || category === 'outfield';
      const rows = isCategoryView
        ? await db
            .select({
              playerId: players.id,
              playerSlug: players.slug,
              firstName: players.firstName,
              lastName: players.lastName,
              teamName: teams.name,
              teamShortName: teams.shortName,
              teamLogoUrl: teams.logoUrl,
              games: sql<number>`count(*)`.as('games'),
              innings: sql<string>`sum(${playerGameFielding.innings}::numeric)`.as('innings'),
              putouts: sql<number>`sum(${playerGameFielding.putouts})`.as('putouts'),
              assists: sql<number>`sum(${playerGameFielding.assists})`.as('assists'),
              errors: sql<number>`sum(${playerGameFielding.errors})`.as('errors'),
              doublePlays: sql<number>`sum(${playerGameFielding.doublePlays})`.as('double_plays'),
              triplePlays: sql<number>`sum(${playerGameFielding.triplePlays})`.as('triple_plays'),
              passedBalls: sql<number>`sum(${playerGameFielding.passedBalls})`.as('passed_balls'),
              catcherStolenBases: sql<number>`sum(${playerGameFielding.catcherStolenBases})`.as('catcher_sb'),
              catcherCaughtStealing: sql<number>`sum(${playerGameFielding.catcherCaughtStealing})`.as('catcher_cs'),
              pickoffs: sql<number>`sum(${playerGameFielding.pickoffs})`.as('pickoffs'),
            })
            .from(playerGameFielding)
            .innerJoin(players, eq(playerGameFielding.playerId, players.id))
            .innerJoin(teams, eq(playerGameFielding.teamId, teams.id))
            .where(whereClause)
            .groupBy(
              players.id,
              players.slug,
              players.firstName,
              players.lastName,
              teams.name,
              teams.shortName,
              teams.logoUrl,
            )
            .orderBy(sql`count(*) desc`)
        : await db
            .select({
              playerId: players.id,
              playerSlug: players.slug,
              firstName: players.firstName,
              lastName: players.lastName,
              teamName: teams.name,
              teamShortName: teams.shortName,
              teamLogoUrl: teams.logoUrl,
              position: playerGameFielding.position,
              games: sql<number>`count(*)`.as('games'),
              innings: sql<string>`sum(${playerGameFielding.innings}::numeric)`.as('innings'),
              putouts: sql<number>`sum(${playerGameFielding.putouts})`.as('putouts'),
              assists: sql<number>`sum(${playerGameFielding.assists})`.as('assists'),
              errors: sql<number>`sum(${playerGameFielding.errors})`.as('errors'),
              doublePlays: sql<number>`sum(${playerGameFielding.doublePlays})`.as('double_plays'),
              triplePlays: sql<number>`sum(${playerGameFielding.triplePlays})`.as('triple_plays'),
              passedBalls: sql<number>`sum(${playerGameFielding.passedBalls})`.as('passed_balls'),
              catcherStolenBases: sql<number>`sum(${playerGameFielding.catcherStolenBases})`.as('catcher_sb'),
              catcherCaughtStealing: sql<number>`sum(${playerGameFielding.catcherCaughtStealing})`.as('catcher_cs'),
              pickoffs: sql<number>`sum(${playerGameFielding.pickoffs})`.as('pickoffs'),
            })
            .from(playerGameFielding)
            .innerJoin(players, eq(playerGameFielding.playerId, players.id))
            .innerJoin(teams, eq(playerGameFielding.teamId, teams.id))
            .where(whereClause)
            .groupBy(
              players.id,
              players.slug,
              players.firstName,
              players.lastName,
              teams.name,
              teams.shortName,
              teams.logoUrl,
              playerGameFielding.position,
            )
            .orderBy(sql`count(*) desc`);

      const result = rows.map((r: Record<string, unknown>) => {
        const po = Number(r.putouts) || 0;
        const a = Number(r.assists) || 0;
        const e = Number(r.errors) || 0;
        const tc = po + a + e;
        return {
          ...r,
          games: Number(r.games),
          putouts: po,
          assists: a,
          errors: e,
          doublePlays: Number(r.doublePlays) || 0,
          triplePlays: Number(r.triplePlays) || 0,
          passedBalls: Number(r.passedBalls) || 0,
          catcherStolenBases: Number(r.catcherStolenBases) || 0,
          catcherCaughtStealing: Number(r.catcherCaughtStealing) || 0,
          pickoffs: Number(r.pickoffs) || 0,
          innings: r.innings ?? '0',
          fieldingPct: tc > 0 ? ((po + a) / tc).toFixed(3) : null,
        };
      });

      return reply.send(result);
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch fielding by position' });
    }
  });

  // GET /seasons - all seasons for the season selector
  app.get('/seasons', async (_request, reply) => {
    try {
      const flags = await getSeasonsColumnFlagsCached();
      const hasPoCols = flags.hasPlayoffOptionals;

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
        .orderBy(desc(seasons.year));

      return reply.send(
        result.map((s) => {
          const row = s as Record<string, unknown>;
          return {
            ...seasonWithPlayoffDefaults(hasPoCols, row),
            seasonKind: flags.hasSeasonKindOptionals ? String(row.seasonKind ?? 'regular') : 'regular',
            ...seasonLeagueFields(row),
            parentSeasonId: flags.hasSeasonKindOptionals
              ? ((row.parentSeasonId as number | null | undefined) ?? null)
              : null,
          };
        }),
      );
    } catch (err) {
      app.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch seasons' });
    }
  });

  const sprayHomeTeams = alias(teams, 'spray_home_team');
  const sprayAwayTeams = alias(teams, 'spray_away_team');
  const sprayPitchers = alias(players, 'spray_pitcher');

  function sprayContext(row: {
    gameId: number;
    playedOn: Date | string | null;
    inning: number;
    half: string;
    balls: number | null;
    strikes: number | null;
    awayTeam: string | null;
    homeTeam: string | null;
    pitcherFirst: string | null;
    pitcherLast: string | null;
  }) {
    const pitcherName = [row.pitcherFirst, row.pitcherLast].filter(Boolean).join(' ') || null;
    const played = row.playedOn instanceof Date ? row.playedOn.toISOString() : row.playedOn;
    return {
      gameId: row.gameId,
      awayTeam: row.awayTeam,
      homeTeam: row.homeTeam,
      playedOn: played,
      inning: row.inning,
      half: row.half,
      balls: row.balls,
      strikes: row.strikes,
      pitcherName,
    };
  }

  const BATTED_BALL_TYPES = [
    'single', 'double', 'triple', 'home_run', 'inside_park_hr', 'ground_rule_double',
    'ground_out', 'fly_out', 'line_out', 'pop_out', 'bunt_out', 'bunt_single',
    'sacrifice_fly', 'sacrifice_bunt', 'infield_fly', 'fielders_choice',
    'error', 'sac_bunt_error', 'sac_fly_error',
  ];

  // GET /team-hit-locations?seasonId=X&teamId=Y - hit locations for a team in a season (for team spray chart)
  app.get<{ Querystring: { seasonId?: string; teamId?: string } }>('/team-hit-locations', async (request, reply) => {
    try {
      const seasonId = request.query.seasonId;
      const teamId = request.query.teamId;
      const seasonIdNum = seasonId ? parseInt(seasonId, 10) : null;
      const teamIdNum = teamId ? parseInt(teamId, 10) : null;
      if (!seasonIdNum || !teamIdNum) {
        return reply.send([]);
      }
      const rows = await db
        .selectDistinctOn([gameEvents.id], {
          eventId: gameEvents.id,
          hitLocationX: gameEvents.hitLocationX,
          hitLocationY: gameEvents.hitLocationY,
          hitType: gameEvents.hitType,
          hitHardness: gameEvents.hitHardness,
          eventType: gameEvents.eventType,
          outsRecorded: gameEvents.outsRecorded,
          gameId: gameEvents.gameId,
          playedOn: games.scheduledAt,
          inning: gameEvents.inning,
          half: gameEvents.half,
          balls: gameEvents.balls,
          strikes: gameEvents.strikes,
          awayTeam: sprayAwayTeams.name,
          homeTeam: sprayHomeTeams.name,
          pitcherFirst: sprayPitchers.firstName,
          pitcherLast: sprayPitchers.lastName,
        })
        .from(gameEvents)
        .innerJoin(games, eq(gameEvents.gameId, games.id))
        .innerJoin(leagues, eq(games.leagueId, leagues.id))
        .innerJoin(gameLineups, and(eq(gameLineups.gameId, gameEvents.gameId), eq(gameLineups.playerId, gameEvents.batterId)))
        .leftJoin(sprayAwayTeams, eq(games.awayTeamId, sprayAwayTeams.id))
        .leftJoin(sprayHomeTeams, eq(games.homeTeamId, sprayHomeTeams.id))
        .leftJoin(sprayPitchers, eq(gameEvents.pitcherId, sprayPitchers.id))
        .where(
          and(
            eq(leagues.seasonId, seasonIdNum),
            eq(gameLineups.teamId, teamIdNum),
            sql`${gameEvents.hitLocationX} IS NOT NULL`,
            sql`${gameEvents.hitLocationY} IS NOT NULL`,
            eq(gameEvents.isDeleted, false),
            sql`${gameEvents.eventType} IN (${sql.join(BATTED_BALL_TYPES.map(t => sql`${t}`), sql`, `)})`,
          ),
        );
      const result = rows.map(r => ({
        hitLocationX: Number(r.hitLocationX ?? 0),
        hitLocationY: Number(r.hitLocationY ?? 0),
        hitType: r.hitType,
        hitHardness: r.hitHardness,
        eventType: r.eventType ?? '',
        isOut: (r.outsRecorded ?? 0) > 0,
        ...sprayContext(r),
      }));
      return reply.send(result);
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch team hit locations' });
    }
  });

  // GET /team-hit-locations-by-player?seasonId=X&teamId=Y
  app.get<{ Querystring: { seasonId?: string; teamId?: string } }>('/team-hit-locations-by-player', async (request, reply) => {
    try {
      const seasonIdNum = request.query.seasonId ? parseInt(request.query.seasonId, 10) : null;
      const teamIdNum = request.query.teamId ? parseInt(request.query.teamId, 10) : null;
      if (!seasonIdNum || !teamIdNum) return reply.send([]);

      const rows = await db
        .selectDistinctOn([gameEvents.id], {
          eventId: gameEvents.id,
          playerId: gameEvents.batterId,
          firstName: players.firstName,
          lastName: players.lastName,
          hitLocationX: gameEvents.hitLocationX,
          hitLocationY: gameEvents.hitLocationY,
          hitType: gameEvents.hitType,
          hitHardness: gameEvents.hitHardness,
          eventType: gameEvents.eventType,
          outsRecorded: gameEvents.outsRecorded,
          gameId: gameEvents.gameId,
          playedOn: games.scheduledAt,
          inning: gameEvents.inning,
          half: gameEvents.half,
          balls: gameEvents.balls,
          strikes: gameEvents.strikes,
          awayTeam: sprayAwayTeams.name,
          homeTeam: sprayHomeTeams.name,
          pitcherFirst: sprayPitchers.firstName,
          pitcherLast: sprayPitchers.lastName,
        })
        .from(gameEvents)
        .innerJoin(games, eq(gameEvents.gameId, games.id))
        .innerJoin(leagues, eq(games.leagueId, leagues.id))
        .innerJoin(gameLineups, and(eq(gameLineups.gameId, gameEvents.gameId), eq(gameLineups.playerId, gameEvents.batterId)))
        .innerJoin(players, eq(players.id, gameEvents.batterId))
        .leftJoin(sprayAwayTeams, eq(games.awayTeamId, sprayAwayTeams.id))
        .leftJoin(sprayHomeTeams, eq(games.homeTeamId, sprayHomeTeams.id))
        .leftJoin(sprayPitchers, eq(gameEvents.pitcherId, sprayPitchers.id))
        .where(
          and(
            eq(leagues.seasonId, seasonIdNum),
            eq(gameLineups.teamId, teamIdNum),
            sql`${gameEvents.hitLocationX} IS NOT NULL`,
            sql`${gameEvents.hitLocationY} IS NOT NULL`,
            eq(gameEvents.isDeleted, false),
            sql`${gameEvents.eventType} IN (${sql.join(BATTED_BALL_TYPES.map(t => sql`${t}`), sql`, `)})`,
          ),
        );

      // Also get AB counts per player for sorting
      const abRows = await db
        .select({
          playerId: playerSeasonBatting.playerId,
          atBats: playerSeasonBatting.atBats,
          hits: playerSeasonBatting.hits,
          rbi: playerSeasonBatting.rbi,
        })
        .from(playerSeasonBatting)
        .where(eq(playerSeasonBatting.seasonId, seasonIdNum));

      const abMap = new Map<number, { atBats: number; hits: number; rbi: number }>();
      for (const r of abRows) {
        abMap.set(r.playerId, { atBats: r.atBats ?? 0, hits: r.hits ?? 0, rbi: r.rbi ?? 0 });
      }

      // Group hits by player
      const playerMap = new Map<number, { playerId: number; name: string; atBats: number; hits: SprayHit[] }>();
      type SprayHit = {
        hitLocationX: number;
        hitLocationY: number;
        hitType: string | null;
        hitHardness: string | null;
        eventType: string;
        isOut: boolean;
        gameId: number;
        awayTeam: string | null;
        homeTeam: string | null;
        playedOn: string | null;
        inning: number;
        half: string;
        balls: number | null;
        strikes: number | null;
        pitcherName: string | null;
      };
      for (const r of rows) {
        const pid = r.playerId!;
        if (!playerMap.has(pid)) {
          const stats = abMap.get(pid);
          playerMap.set(pid, {
            playerId: pid,
            name: `${r.firstName} ${r.lastName}`,
            atBats: stats?.atBats ?? 0,
            hits: [],
          });
        }
        playerMap.get(pid)!.hits.push({
          hitLocationX: Number(r.hitLocationX ?? 0),
          hitLocationY: Number(r.hitLocationY ?? 0),
          hitType: r.hitType,
          hitHardness: r.hitHardness,
          eventType: r.eventType ?? '',
          isOut: (r.outsRecorded ?? 0) > 0,
          ...sprayContext(r),
        });
      }

      const result = Array.from(playerMap.values()).sort((a, b) => b.atBats - a.atBats);
      return reply.send(result);
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed' });
    }
  });
}
