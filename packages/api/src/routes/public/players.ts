import type { FastifyInstance } from 'fastify';
import {
  aggregateBattingPlatoon,
  aggregateBattingCountSplits,
  aggregatePitchingCountSplits,
  aggregatePitchingPlatoon,
  computeBattingStatsFromEvents,
  computeDerivedBattingStats,
  type CountSplitEventRow,
  type GameEvent,
  type PlatoonBattingEventRow,
  type PlatoonPitchingEventRow,
} from '@lbss/shared';
import { db } from '../../db/index.js';
import {
  players, playerSeasonPitching, playerSeasonFielding,
  playerGamePitching, playerGameFielding, gameEvents,
  teams, seasons, games, leagues,
} from '../../db/schema/index.js';
import { eq, and, desc, sql, isNotNull } from 'drizzle-orm';
import { rowsFromExecute } from '../../lib/pg-result.js';
import { gamesHavePlayoffSeriesId, gameEventsHasBatterSideColumn } from '../../lib/player-columns.js';
import { positiveId } from '../../lib/positive-id.js';
import { playerBatting, playerPositions, playerSeasonsForProfile } from '../../services/public-player-profile.js';
import { formatOpponentBattingAvgPitch } from '../../lib/opponent-batting-avg.js';
import { registerViewCounter } from '../../lib/view-counts.js';
import { accoladesForPlayer } from '../../lib/season-honors.js';

/** A chosen season includes children's games. All-time leaves them out. */
function adultUnlessSeason(seasonFilter: number | null) {
  return seasonFilter != null
    ? sql`AND l.season_id = ${seasonFilter}`
    : sql`AND EXISTS (SELECT 1 FROM seasons s WHERE s.id = l.season_id AND COALESCE(s.league_level, 'adult') <> 'youth')`;
}

// Birth dates are collected for league administration, not public profiles.
const publicPlayerFields = {
  id: players.id,
  firstName: players.firstName,
  lastName: players.lastName,
  slug: players.slug,
  nationality: players.nationality,
  throws: players.throws,
  bats: players.bats,
  heightCm: players.heightCm,
  weightKg: players.weightKg,
  photoUrl: players.photoUrl,
  bio: players.bio,
  isActive: players.isActive,
  createdAt: players.createdAt,
};

// All public stat panels require an active player and only need the ID.
async function activePlayer(slug: string) {
  const [player] = await db.select({ id: players.id }).from(players)
    .where(and(eq(players.slug, slug), eq(players.isActive, true))).limit(1);
  return player;
}

/** Same abbreviations as team roster / modal (1–10). */
const FIELDING_POS_LABELS: Record<number, string> = {
  1: 'P', 2: 'C', 3: '1B', 4: '2B', 5: '3B', 6: 'SS', 7: 'LF', 8: 'CF', 9: 'RF', 10: 'DH',
};

/** Primary / secondary position from games played; **UTL** when usage is spread across 3+ roles. */
function fieldingPositionLabel(
  entries: { position: number; games: number }[],
): string | null {
  const valid = entries.filter((e) => e.games > 0);
  if (valid.length === 0) return null;
  const sorted = [...valid].sort((a, b) => b.games - a.games);
  const total = sorted.reduce((s, e) => s + e.games, 0);
  if (total <= 0) return null;
  const topShare = sorted[0]!.games / total;
  const qualCount = sorted.filter((e) => e.games / total >= 0.12).length;
  if (topShare <= 0.65 && qualCount >= 3) return 'UTL';
  const top = sorted[0]!;
  const second = sorted[1];
  const topLabel = FIELDING_POS_LABELS[top.position] || String(top.position);
  if (second && second.games >= top.games * 0.6) {
    const secLabel = FIELDING_POS_LABELS[second.position] || String(second.position);
    return `${topLabel}/${secLabel}`;
  }
  return topLabel;
}

type PosCountRow = { seasonId: number; teamId: number; position: number | null; games: number };

function fieldingPosMap(rows: PosCountRow[]): Map<string, { position: number; games: number }[]> {
  const m = new Map<string, { position: number; games: number }[]>();
  for (const row of rows) {
    if (row.position == null) continue;
    const key = `${row.seasonId}:${row.teamId}`;
    if (!m.has(key)) m.set(key, []);
    m.get(key)!.push({ position: row.position, games: Number(row.games) });
  }
  return m;
}

function gameEventRowFromDb(r: Record<string, unknown>, batterId: number): GameEvent {
  const halfRaw = String(r.half ?? 'top').toLowerCase();
  const half: 'top' | 'bot' = halfRaw.startsWith('b') ? 'bot' : 'top';
  return {
    id: Number(r.id),
    gameId: Number(r.game_id),
    eventNumber: Number(r.event_number),
    inning: Number(r.inning),
    half,
    batterId,
    pitcherId: r.pitcher_id != null ? Number(r.pitcher_id) : null,
    eventType: String(r.event_type) as GameEvent['eventType'],
    eventDetail: r.event_detail != null ? String(r.event_detail) : null,
    rbi: Number(r.rbi ?? 0),
    runsScored: Number(r.runs_scored ?? 0),
    outsRecorded: Number(r.outs_recorded ?? 0),
    errorsOnPlay: Number(r.errors_on_play ?? 0),
    balls: Number(r.balls ?? 0),
    strikes: Number(r.strikes ?? 0),
    runnerFirstId: null,
    runnerSecondId: null,
    runnerThirdId: null,
    runnersScored: [],
    isDeleted: Boolean(r.is_deleted),
    createdAt: '',
    createdBy: null,
  };
}

function boundedQueryInt(raw: string | undefined, fallback: number, max: number): number {
  const n = Number.parseInt(raw ?? '', 10);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(max, n);
}

// Validate once before the DB lookup. Both omitted and explicit "all" request the default scope.
function requestedSeason(value: unknown): number | null {
  return value == null || value === 'all' ? null : positiveId(value);
}

export async function playersRoutes(app: FastifyInstance) {
  app.addHook('onRequest', async (request, reply) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return;
    if (requestedSeason((request.query as { seasonId?: string }).seasonId) === 0) {
      return reply.status(400).send({ message: 'Invalid seasonId' });
    }
  });

  // GET / - list all active players (with pagination: page, limit)
  app.get<{
    Querystring: { page?: string; limit?: string };
  }>('/', async (request, reply) => {
    try {
      const page = boundedQueryInt(request.query.page, 1, 10_000);
      const limit = boundedQueryInt(request.query.limit, 20, 100);
      const offset = (page - 1) * limit;

      const result = await db
        .select(publicPlayerFields)
        .from(players)
        .where(eq(players.isActive, true))
        .orderBy(players.lastName, players.firstName)
        .limit(limit)
        .offset(offset);

      const [{ count }] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(players)
        .where(eq(players.isActive, true));

      return reply.send({
        data: result,
        pagination: { page, limit, total: count },
      });
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch players' });
    }
  });

  // Keep reads side-effect free. Metadata, link prefetches and statistics
  // requests all share the public profile GET.
  registerViewCounter(app, 'player');

  // GET /:slug - get player by slug
  app.get<{ Params: { slug: string }; Querystring: { include?: string } }>('/:slug', async (request, reply) => {
    try {
      const [player] = await db
        .select({ ...publicPlayerFields, profileViews: players.profileViews })
        .from(players)
        .where(eq(players.slug, request.params.slug))
        .limit(1);

      if (!player || !player.isActive) {
        return reply.status(404).send({ message: 'Player not found' });
      }

      // Resolve identity before starting the reads. Keep failures isolated to
      // the affected section and distinguish a failed read from an empty list.
      const optional = async <T>(read: Promise<T>) => {
        try { return await read; } catch (err) {
          request.log.error(err);
          reply.header('Cache-Control', 'no-store');
          return null;
        }
      };
      const awards = optional(accoladesForPlayer(player.id));
      if (request.query.include !== 'profile') {
        return reply.send({ ...player, accolades: await awards ?? [] });
      }
      const [accolades, seasonRows, batting, positions] = await Promise.all([
        awards, optional(playerSeasonsForProfile(player.id)),
        optional(playerBatting(player.id, null)), optional(playerPositions(player.id, null)),
      ]);
      // A profile's season selector needs labels, never league configuration.
      const choices = seasonRows?.map(({ id, name, year, seasonKind, leagueLevel }) =>
        ({ id, name, year, seasonKind, leagueLevel })) ?? null;
      return reply.send({
        ...player, accolades: accolades ?? [],
        profile: { seasons: choices, batting, positions },
      });
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch player' });
    }
  });

  // GET /:slug/seasons - seasons this player was rostered for or appeared in
  app.get<{ Params: { slug: string } }>('/:slug/seasons', async (request, reply) => {
    try {
      const player = await activePlayer(request.params.slug);
      if (!player) return reply.status(404).send({ message: 'Player not found' });

      return reply.send(await playerSeasonsForProfile(player.id));
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch player seasons' });
    }
  });

  // GET /:slug/stats - batting stats; ?seasonId=X for one season, omit for all seasons (per-season rows)
  app.get<{ Params: { slug: string }; Querystring: { seasonId?: string } }>('/:slug/stats', async (request, reply) => {
    try {
      const player = await activePlayer(request.params.slug);
      if (!player) return reply.status(404).send({ message: 'Player not found' });

      return reply.send(await playerBatting(player.id, requestedSeason(request.query.seasonId)));
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch player stats' });
    }
  });

  // GET /:slug/pitching-stats - ?seasonId=X for one season, omit for all seasons
  app.get<{ Params: { slug: string }; Querystring: { seasonId?: string } }>('/:slug/pitching-stats', async (request, reply) => {
    try {
      const player = await activePlayer(request.params.slug);
      if (!player) return reply.status(404).send({ message: 'Player not found' });

      const seasonIdNum = requestedSeason(request.query.seasonId);

      const baseSelect = db
        .select({
          id: playerSeasonPitching.id,
          seasonId: playerSeasonPitching.seasonId,
          seasonLabel: sql<string | null>`NULL`.as('season_label'),
          games: playerSeasonPitching.games,
          gamesStarted: playerSeasonPitching.gamesStarted,
          wins: playerSeasonPitching.wins,
          losses: playerSeasonPitching.losses,
          saves: playerSeasonPitching.saves,
          inningsPitched: playerSeasonPitching.inningsPitched,
          hitsAllowed: playerSeasonPitching.hitsAllowed,
          runsAllowed: playerSeasonPitching.runsAllowed,
          earnedRuns: playerSeasonPitching.earnedRuns,
          walksAllowed: playerSeasonPitching.walksAllowed,
          strikeouts: playerSeasonPitching.strikeouts,
          homeRunsAllowed: playerSeasonPitching.homeRunsAllowed,
          hitBatters: playerSeasonPitching.hitBatters,
          wildPitches: playerSeasonPitching.wildPitches,
          battersFaced: playerSeasonPitching.battersFaced,
          balks: playerSeasonPitching.balks,
          intentionalWalks: playerSeasonPitching.intentionalWalks,
          groundOuts: playerSeasonPitching.groundOuts,
          flyOuts: playerSeasonPitching.flyOuts,
          era: playerSeasonPitching.era,
          whip: playerSeasonPitching.whip,
          fip: playerSeasonPitching.fip,
          k9: playerSeasonPitching.k9,
          bb9: playerSeasonPitching.bb9,
          h9: playerSeasonPitching.h9,
          babip: playerSeasonPitching.babip,
          holds: playerSeasonPitching.holds,
          saveOpportunities: playerSeasonPitching.saveOpportunities,
          blownSaves: playerSeasonPitching.blownSaves,
          inheritedRunners: playerSeasonPitching.inheritedRunners,
          inheritedRunnersScored: playerSeasonPitching.inheritedRunnersScored,
          strikeoutsLooking: playerSeasonPitching.strikeoutsLooking,
          strikeoutsSwinging: playerSeasonPitching.strikeoutsSwinging,
          balls: playerSeasonPitching.balls,
          strikes: playerSeasonPitching.strikes,
          firstPitchStrikes: playerSeasonPitching.firstPitchStrikes,
          firstPitchTotal: playerSeasonPitching.firstPitchTotal,
          teamName: teams.name,
          teamLogoUrl: teams.logoUrl,
          seasonYear: seasons.year,
          leagueLevel: seasons.leagueLevel,
        })
        .from(playerSeasonPitching)
        .innerJoin(teams, eq(playerSeasonPitching.teamId, teams.id))
        .innerJoin(seasons, eq(playerSeasonPitching.seasonId, seasons.id));

      const stats = await (seasonIdNum === null
        ? baseSelect
            .where(eq(playerSeasonPitching.playerId, player.id))
            .orderBy(desc(seasons.year))
        : baseSelect
            .where(and(eq(playerSeasonPitching.playerId, player.id), eq(playerSeasonPitching.seasonId, seasonIdNum)))
            .orderBy(desc(seasons.year)));

      // IP is baseball notation (6.2 = 6⅔), so aggregate via outs.
      const ipCol = playerGamePitching.inningsPitched;
      const playoffOuts = sql`COALESCE(SUM(TRUNC(COALESCE(${ipCol}, 0)::numeric) * 3 + ROUND((COALESCE(${ipCol}, 0)::numeric - TRUNC(COALESCE(${ipCol}, 0)::numeric)) * 10)), 0)`;
      let playoffRows: any[] = [];
      if (await gamesHavePlayoffSeriesId()) playoffRows = await db.select({
        id: sql<number>`-(${seasons.id} * 1000 + ${playerGamePitching.teamId})`.as('id'),
        seasonId: seasons.id,
        seasonLabel: sql<string>`'Playoffs'`.as('season_label'),
        games: sql<number>`COUNT(DISTINCT ${playerGamePitching.gameId})`.as('games'),
        gamesStarted: sql<number>`COALESCE(SUM(${playerGamePitching.isStarter}::int), 0)`.as('games_started'),
        wins: sql<number>`COALESCE(SUM(CASE WHEN ${playerGamePitching.decision} = 'W' THEN 1 ELSE 0 END), 0)`.as('wins'),
        losses: sql<number>`COALESCE(SUM(CASE WHEN ${playerGamePitching.decision} = 'L' THEN 1 ELSE 0 END), 0)`.as('losses'),
        saves: sql<number>`COALESCE(SUM(CASE WHEN ${playerGamePitching.decision} = 'S' THEN 1 ELSE 0 END), 0)`.as('saves'),
        inningsPitched: sql<string>`(FLOOR(${playoffOuts} / 3)::int::text || '.' || MOD(${playoffOuts}, 3)::int::text)`.as('innings_pitched'),
        hitsAllowed: sql<number>`COALESCE(SUM(${playerGamePitching.hitsAllowed}), 0)`.as('hits_allowed'),
        runsAllowed: sql<number>`COALESCE(SUM(${playerGamePitching.runsAllowed}), 0)`.as('runs_allowed'),
        earnedRuns: sql<number>`COALESCE(SUM(${playerGamePitching.earnedRuns}), 0)`.as('earned_runs'),
        walksAllowed: sql<number>`COALESCE(SUM(${playerGamePitching.walksAllowed}), 0)`.as('walks_allowed'),
        strikeouts: sql<number>`COALESCE(SUM(${playerGamePitching.strikeouts}), 0)`.as('strikeouts'),
        homeRunsAllowed: sql<number>`COALESCE(SUM(${playerGamePitching.homeRunsAllowed}), 0)`.as('home_runs_allowed'),
        hitBatters: sql<number>`COALESCE(SUM(${playerGamePitching.hitBatters}), 0)`.as('hit_batters'),
        wildPitches: sql<number>`COALESCE(SUM(${playerGamePitching.wildPitches}), 0)`.as('wild_pitches'),
        battersFaced: sql<number>`COALESCE(SUM(${playerGamePitching.battersFaced}), 0)`.as('batters_faced'),
        balks: sql<number>`COALESCE(SUM(${playerGamePitching.balks}), 0)`.as('balks'),
        intentionalWalks: sql<number>`COALESCE(SUM(${playerGamePitching.intentionalWalks}), 0)`.as('intentional_walks'),
        groundOuts: sql<number>`COALESCE(SUM(${playerGamePitching.groundOuts}), 0)`.as('ground_outs'),
        flyOuts: sql<number>`COALESCE(SUM(${playerGamePitching.flyOuts}), 0)`.as('fly_outs'),
        era: sql<string | null>`CASE WHEN ${playoffOuts} > 0 THEN ROUND(COALESCE(SUM(${playerGamePitching.earnedRuns}),0)::numeric * 27 / ${playoffOuts}, 2)::text ELSE NULL END`.as('era'),
        whip: sql<string | null>`CASE WHEN ${playoffOuts} > 0 THEN ROUND((COALESCE(SUM(${playerGamePitching.walksAllowed}),0) + COALESCE(SUM(${playerGamePitching.hitsAllowed}),0))::numeric * 3 / ${playoffOuts}, 2)::text ELSE NULL END`.as('whip'),
        fip: sql<null>`NULL`.as('fip'),
        k9: sql<null>`NULL`.as('k9'),
        bb9: sql<null>`NULL`.as('bb9'),
        h9: sql<null>`NULL`.as('h9'),
        babip: sql<null>`NULL`.as('babip'),
        holds: sql<number>`COALESCE(SUM(${playerGamePitching.holds}), 0)`.as('holds'),
        saveOpportunities: sql<number>`COALESCE(SUM(${playerGamePitching.saveOpportunities}), 0)`.as('save_opportunities'),
        blownSaves: sql<number>`COALESCE(SUM(${playerGamePitching.blownSaves}), 0)`.as('blown_saves'),
        inheritedRunners: sql<number>`COALESCE(SUM(${playerGamePitching.inheritedRunners}), 0)`.as('inherited_runners'),
        inheritedRunnersScored: sql<number>`COALESCE(SUM(${playerGamePitching.inheritedRunnersScored}), 0)`.as('inherited_runners_scored'),
        strikeoutsLooking: sql<number>`COALESCE(SUM(${playerGamePitching.strikeoutsLooking}), 0)`.as('strikeouts_looking'),
        strikeoutsSwinging: sql<number>`COALESCE(SUM(${playerGamePitching.strikeoutsSwinging}), 0)`.as('strikeouts_swinging'),
        balls: sql<number>`COALESCE(SUM(${playerGamePitching.balls}), 0)`.as('balls'),
        strikes: sql<number>`COALESCE(SUM(${playerGamePitching.strikes}), 0)`.as('strikes'),
        firstPitchStrikes: sql<number>`COALESCE(SUM(${playerGamePitching.firstPitchStrikes}), 0)`.as('first_pitch_strikes'),
        firstPitchTotal: sql<number>`COALESCE(SUM(${playerGamePitching.firstPitchTotal}), 0)`.as('first_pitch_total'),
        teamName: teams.name,
        seasonYear: seasons.year,
          leagueLevel: seasons.leagueLevel,
      })
        .from(playerGamePitching)
        .innerJoin(games, eq(playerGamePitching.gameId, games.id))
        .innerJoin(leagues, eq(games.leagueId, leagues.id))
        .innerJoin(seasons, eq(leagues.seasonId, seasons.id))
        .innerJoin(teams, eq(playerGamePitching.teamId, teams.id))
        .where(and(
          eq(playerGamePitching.playerId, player.id),
          eq(games.isFinalized, true),
          sql`${games.playoffSeriesId} IS NOT NULL`,
          sql`COALESCE(${seasons.seasonKind}, 'regular') <> 'playoff'`,
          ...(seasonIdNum ? [eq(seasons.id, seasonIdNum)] : []),
        ))
        .groupBy(seasons.id, seasons.year, teams.id, teams.name, playerGamePitching.teamId);

      const merged = [...stats, ...playoffRows].sort((a: any, b: any) => {
        const ay = Number(a.seasonYear ?? 0);
        const by = Number(b.seasonYear ?? 0);
        if (by !== ay) return by - ay;
        const aPo = a.seasonLabel ? 1 : 0;
        const bPo = b.seasonLabel ? 1 : 0;
        return aPo - bPo;
      });

      return reply.send(
        merged.map((r: Record<string, unknown>) => ({
          ...r,
          opponentAvg: formatOpponentBattingAvgPitch(r),
        })),
      );
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch pitching stats' });
    }
  });

  // GET /:slug/fielding-stats - ?seasonId=X for one season, omit for all seasons
  app.get<{ Params: { slug: string }; Querystring: { seasonId?: string } }>('/:slug/fielding-stats', async (request, reply) => {
    try {
      const player = await activePlayer(request.params.slug);
      if (!player) return reply.status(404).send({ message: 'Player not found' });

      const seasonIdNum = requestedSeason(request.query.seasonId);

      const baseSelect = db
        .select({
          id: playerSeasonFielding.id,
          seasonId: playerSeasonFielding.seasonId,
          teamId: playerSeasonFielding.teamId,
          seasonLabel: sql<string | null>`NULL`.as('season_label'),
          games: playerSeasonFielding.games,
          innings: playerSeasonFielding.innings,
          putouts: playerSeasonFielding.putouts,
          assists: playerSeasonFielding.assists,
          errors: playerSeasonFielding.errors,
          doublePlays: playerSeasonFielding.doublePlays,
          triplePlays: playerSeasonFielding.triplePlays,
          passedBalls: playerSeasonFielding.passedBalls,
          catcherStolenBases: playerSeasonFielding.catcherStolenBases,
          catcherCaughtStealing: playerSeasonFielding.catcherCaughtStealing,
          pickoffs: playerSeasonFielding.pickoffs,
          fieldingPct: playerSeasonFielding.fieldingPct,
          teamName: teams.name,
          seasonYear: seasons.year,
          leagueLevel: seasons.leagueLevel,
        })
        .from(playerSeasonFielding)
        .innerJoin(teams, eq(playerSeasonFielding.teamId, teams.id))
        .innerJoin(seasons, eq(playerSeasonFielding.seasonId, seasons.id));

      const stats = await (seasonIdNum === null
        ? baseSelect
            .where(eq(playerSeasonFielding.playerId, player.id))
            .orderBy(desc(seasons.year))
        : baseSelect
            .where(and(eq(playerSeasonFielding.playerId, player.id), eq(playerSeasonFielding.seasonId, seasonIdNum)))
            .orderBy(desc(seasons.year)));

      const hasPlayoffSeriesColumn = await gamesHavePlayoffSeriesId();
      const posRowsAll = await db
        .select({
          seasonId: seasons.id,
          teamId: playerGameFielding.teamId,
          position: playerGameFielding.position,
          games: sql<number>`count(*)::int`.as('games'),
        })
        .from(playerGameFielding)
        .innerJoin(games, eq(playerGameFielding.gameId, games.id))
        .innerJoin(leagues, eq(games.leagueId, leagues.id))
        .innerJoin(seasons, eq(leagues.seasonId, seasons.id))
        .where(
          and(
            eq(playerGameFielding.playerId, player.id),
            eq(games.isFinalized, true),
            isNotNull(playerGameFielding.position),
            ...(hasPlayoffSeriesColumn
              ? [sql`(
              ${games.playoffSeriesId} IS NULL
              OR COALESCE(${seasons.seasonKind}, 'regular') = 'playoff'
            )`]
              : []),
          ),
        )
        .groupBy(seasons.id, playerGameFielding.teamId, playerGameFielding.position);

      let posRowsPlayoff: PosCountRow[] = [];
      if (hasPlayoffSeriesColumn) {
        posRowsPlayoff = await db
          .select({
            seasonId: seasons.id,
            teamId: playerGameFielding.teamId,
            position: playerGameFielding.position,
            games: sql<number>`count(*)::int`.as('games'),
          })
          .from(playerGameFielding)
          .innerJoin(games, eq(playerGameFielding.gameId, games.id))
          .innerJoin(leagues, eq(games.leagueId, leagues.id))
          .innerJoin(seasons, eq(leagues.seasonId, seasons.id))
          .where(
            and(
              eq(playerGameFielding.playerId, player.id),
              eq(games.isFinalized, true),
              isNotNull(playerGameFielding.position),
              isNotNull(games.playoffSeriesId),
              sql`COALESCE(${seasons.seasonKind}, 'regular') <> 'playoff'`,
            ),
          )
          .groupBy(seasons.id, playerGameFielding.teamId, playerGameFielding.position);
      }

      const mapAll = fieldingPosMap(posRowsAll);
      const mapPlayoff = fieldingPosMap(posRowsPlayoff);

      const enrichFieldingRows = (rows: any[]) =>
        rows.map((row) => {
          const tid = row.teamId as number | undefined;
          const sid = row.seasonId as number | undefined;
          const isPlayoff = row.seasonLabel === 'Playoffs';
          const m = isPlayoff ? mapPlayoff : mapAll;
          const key = tid != null && sid != null ? `${sid}:${tid}` : null;
          const entries = key ? m.get(key) ?? [] : [];
          return {
            ...row,
            positionLabel: fieldingPositionLabel(entries),
          };
        });

      let playoffRows: any[] = [];
      if (await gamesHavePlayoffSeriesId()) playoffRows = await db.select({
        id: sql<number>`-(${seasons.id} * 1000 + ${playerGameFielding.teamId})`.as('id'),
        seasonId: seasons.id,
        teamId: playerGameFielding.teamId,
        seasonLabel: sql<string>`'Playoffs'`.as('season_label'),
        games: sql<number>`COUNT(DISTINCT ${playerGameFielding.gameId})`.as('games'),
        innings: sql<number>`COALESCE(SUM(COALESCE(${playerGameFielding.innings}, 0)), 0)`.as('innings'),
        putouts: sql<number>`COALESCE(SUM(${playerGameFielding.putouts}), 0)`.as('putouts'),
        assists: sql<number>`COALESCE(SUM(${playerGameFielding.assists}), 0)`.as('assists'),
        errors: sql<number>`COALESCE(SUM(${playerGameFielding.errors}), 0)`.as('errors'),
        doublePlays: sql<number>`COALESCE(SUM(${playerGameFielding.doublePlays}), 0)`.as('double_plays'),
        triplePlays: sql<number>`COALESCE(SUM(${playerGameFielding.triplePlays}), 0)`.as('triple_plays'),
        passedBalls: sql<number>`COALESCE(SUM(${playerGameFielding.passedBalls}), 0)`.as('passed_balls'),
        catcherStolenBases: sql<number>`COALESCE(SUM(${playerGameFielding.catcherStolenBases}), 0)`.as('catcher_stolen_bases'),
        catcherCaughtStealing: sql<number>`COALESCE(SUM(${playerGameFielding.catcherCaughtStealing}), 0)`.as('catcher_caught_stealing'),
        pickoffs: sql<number>`COALESCE(SUM(${playerGameFielding.pickoffs}), 0)`.as('pickoffs'),
        fieldingPct: sql<string | null>`CASE WHEN (COALESCE(SUM(${playerGameFielding.putouts}),0) + COALESCE(SUM(${playerGameFielding.assists}),0) + COALESCE(SUM(${playerGameFielding.errors}),0)) > 0 THEN ROUND((COALESCE(SUM(${playerGameFielding.putouts}),0) + COALESCE(SUM(${playerGameFielding.assists}),0))::numeric / (COALESCE(SUM(${playerGameFielding.putouts}),0) + COALESCE(SUM(${playerGameFielding.assists}),0) + COALESCE(SUM(${playerGameFielding.errors}),0)), 3)::text ELSE NULL END`.as('fielding_pct'),
        teamName: teams.name,
        seasonYear: seasons.year,
          leagueLevel: seasons.leagueLevel,
      })
        .from(playerGameFielding)
        .innerJoin(games, eq(playerGameFielding.gameId, games.id))
        .innerJoin(leagues, eq(games.leagueId, leagues.id))
        .innerJoin(seasons, eq(leagues.seasonId, seasons.id))
        .innerJoin(teams, eq(playerGameFielding.teamId, teams.id))
        .where(and(
          eq(playerGameFielding.playerId, player.id),
          eq(games.isFinalized, true),
          sql`${games.playoffSeriesId} IS NOT NULL`,
          sql`COALESCE(${seasons.seasonKind}, 'regular') <> 'playoff'`,
          ...(seasonIdNum ? [eq(seasons.id, seasonIdNum)] : []),
        ))
        .groupBy(seasons.id, seasons.year, teams.id, teams.name, playerGameFielding.teamId);

      const merged = [...stats, ...playoffRows].sort((a: any, b: any) => {
        const ay = Number(a.seasonYear ?? 0);
        const by = Number(b.seasonYear ?? 0);
        if (by !== ay) return by - ay;
        const aPo = a.seasonLabel ? 1 : 0;
        const bPo = b.seasonLabel ? 1 : 0;
        return aPo - bPo;
      });

      return reply.send(enrichFieldingRows(merged));
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch fielding stats' });
    }
  });

  // GET /:slug/fielding-by-position - aggregate fielding stats grouped by position; ?seasonId= filters to that season
  app.get<{ Params: { slug: string }; Querystring: { seasonId?: string } }>(
    '/:slug/fielding-by-position',
    async (request, reply) => {
    try {
      const player = await activePlayer(request.params.slug);
      if (!player) return reply.status(404).send({ message: 'Player not found' });

      return reply.send(await playerPositions(player.id, requestedSeason(request.query.seasonId)));
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch fielding by position' });
    }
  });

  // GET /:slug/game-log - per-game batting & pitching lines
  app.get<{ Params: { slug: string }; Querystring: { seasonId?: string } }>(
    '/:slug/game-log', async (request, reply) => {
    try {
      const player = await activePlayer(request.params.slug);
      if (!player) return reply.status(404).send({ message: 'Player not found' });

      const seasonFilter = requestedSeason(request.query.seasonId);

      const battingLog = await db.execute(sql`
        SELECT pgb.*, g.scheduled_at as date, g.home_score, g.away_score,
          ht.name as home_team, at.name as away_team,
          ht.logo_url as home_team_logo, at.logo_url as away_team_logo,
          g.home_team_id, g.away_team_id
        FROM player_game_batting pgb
        JOIN games g ON pgb.game_id = g.id
        JOIN teams ht ON g.home_team_id = ht.id
        JOIN teams at ON g.away_team_id = at.id
        JOIN leagues l ON g.league_id = l.id
        WHERE pgb.player_id = ${player.id}
        ${adultUnlessSeason(seasonFilter)}
        AND g.is_finalized = true
        ORDER BY g.scheduled_at DESC
      `);

      const pitchingLog = await db.execute(sql`
        SELECT pgp.*, g.scheduled_at as date, g.home_score, g.away_score,
          ht.name as home_team, at.name as away_team,
          ht.logo_url as home_team_logo, at.logo_url as away_team_logo,
          g.home_team_id, g.away_team_id
        FROM player_game_pitching pgp
        JOIN games g ON pgp.game_id = g.id
        JOIN teams ht ON g.home_team_id = ht.id
        JOIN teams at ON g.away_team_id = at.id
        JOIN leagues l ON g.league_id = l.id
        WHERE pgp.player_id = ${player.id}
        ${adultUnlessSeason(seasonFilter)}
        AND g.is_finalized = true
        ORDER BY g.scheduled_at DESC
      `);

      const bLog = rowsFromExecute<Record<string, unknown>>(battingLog);
      const pLog = rowsFromExecute<Record<string, unknown>>(pitchingLog);

      return reply.send({ batting: bLog, pitching: pLog });
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch game log' });
    }
  });

  // GET /:slug/splits - event-derived splits from game_events
  app.get<{ Params: { slug: string }; Querystring: { seasonId?: string } }>(
    '/:slug/splits', async (request, reply) => {
    try {
      const player = await activePlayer(request.params.slug);
      if (!player) return reply.status(404).send({ message: 'Player not found' });

      const seasonFilter = requestedSeason(request.query.seasonId);

      const battingEv = await db.execute(sql`
        SELECT ge.game_id, ge.event_type, ge.event_detail, ge.rbi, ge.outs_recorded, ge.hit_type,
          ge.event_number, ge.balls, ge.strikes,
          p.throws AS pitcher_throws
        FROM game_events ge
        JOIN games g ON ge.game_id = g.id
        JOIN leagues l ON g.league_id = l.id
        -- Coach pitch can leave a recorded defensive pitcher ID. Keep the
        -- plate appearance for batting-count splits without attributing it to a pitcher.
        LEFT JOIN players p ON ge.pitcher_id = p.id AND NOT l.coach_pitch
        WHERE ge.batter_id = ${player.id}
          AND ge.is_deleted = false
          AND g.is_finalized = true
          ${adultUnlessSeason(seasonFilter)}
      `);

      const hasBatterSideCol = await gameEventsHasBatterSideColumn();
      const pitchingEv = await db.execute(
        hasBatterSideCol
          ? sql`
        SELECT ge.game_id, ge.event_type, ge.event_detail, ge.rbi, ge.outs_recorded, ge.hit_type,
          ge.event_number, ge.balls, ge.strikes,
          COALESCE(
            NULLIF(TRIM(ge.batter_side::text), ''),
            CASE
              WHEN UPPER(TRIM(COALESCE(b.bats, ''))) IN ('R', 'L') THEN UPPER(TRIM(b.bats))
              ELSE NULL
            END
          ) AS batter_bats
        FROM game_events ge
        JOIN games g ON ge.game_id = g.id
        JOIN leagues l ON g.league_id = l.id
        LEFT JOIN players b ON ge.batter_id = b.id
        WHERE ge.pitcher_id = ${player.id}
          AND NOT l.coach_pitch
          AND ge.is_deleted = false
          AND g.is_finalized = true
          ${adultUnlessSeason(seasonFilter)}
      `
          : sql`
        SELECT ge.game_id, ge.event_type, ge.event_detail, ge.rbi, ge.outs_recorded, ge.hit_type,
          ge.event_number, ge.balls, ge.strikes,
          b.bats AS batter_bats
        FROM game_events ge
        JOIN games g ON ge.game_id = g.id
        JOIN leagues l ON g.league_id = l.id
        LEFT JOIN players b ON ge.batter_id = b.id
        WHERE ge.pitcher_id = ${player.id}
          AND NOT l.coach_pitch
          AND ge.is_deleted = false
          AND g.is_finalized = true
          ${adultUnlessSeason(seasonFilter)}
      `,
      );

      const bRows = rowsFromExecute<Record<string, unknown>>(battingEv);
      const pRows = rowsFromExecute<Record<string, unknown>>(pitchingEv);

      const battingIn: PlatoonBattingEventRow[] = (bRows as Record<string, unknown>[]).map((r) => ({
        eventType: String(r.event_type ?? ''),
        eventDetail: r.event_detail as string | null | undefined,
        rbi: r.rbi as number | null | undefined,
        outsRecorded: r.outs_recorded as number | null | undefined,
        hitType: r.hit_type as string | null | undefined,
        eventNumber: r.event_number as number | null | undefined,
        pitcherThrows: r.pitcher_throws as string | null | undefined,
      }));

      const pitchingIn: PlatoonPitchingEventRow[] = (pRows as Record<string, unknown>[]).map((r) => ({
        eventType: String(r.event_type ?? ''),
        eventDetail: r.event_detail as string | null | undefined,
        rbi: r.rbi as number | null | undefined,
        outsRecorded: r.outs_recorded as number | null | undefined,
        hitType: r.hit_type as string | null | undefined,
        eventNumber: r.event_number as number | null | undefined,
        batterBats: r.batter_bats as string | null | undefined,
      }));

      const battingCountIn: CountSplitEventRow[] = (bRows as Record<string, unknown>[]).map((r) => ({
        gameId: r.game_id as number | null | undefined,
        eventNumber: r.event_number as number | null | undefined,
        eventType: String(r.event_type ?? ''),
        eventDetail: r.event_detail as string | null | undefined,
        balls: r.balls as number | null | undefined,
        strikes: r.strikes as number | null | undefined,
        rbi: r.rbi as number | null | undefined,
        outsRecorded: r.outs_recorded as number | null | undefined,
        hitType: r.hit_type as string | null | undefined,
      }));

      const pitchingCountIn: CountSplitEventRow[] = (pRows as Record<string, unknown>[]).map((r) => ({
        gameId: r.game_id as number | null | undefined,
        eventNumber: r.event_number as number | null | undefined,
        eventType: String(r.event_type ?? ''),
        eventDetail: r.event_detail as string | null | undefined,
        balls: r.balls as number | null | undefined,
        strikes: r.strikes as number | null | undefined,
        rbi: r.rbi as number | null | undefined,
        outsRecorded: r.outs_recorded as number | null | undefined,
        hitType: r.hit_type as string | null | undefined,
      }));

      return reply.send({
        seasonId: seasonFilter,
        batting: aggregateBattingPlatoon(battingIn),
        pitching: aggregatePitchingPlatoon(pitchingIn),
        battingCounts: aggregateBattingCountSplits(battingCountIn),
        pitchingCounts: aggregatePitchingCountSplits(pitchingCountIn),
      });
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch platoon splits' });
    }
  });

  // GET /:slug/batting-by-pitcher — batting line vs each opposing pitcher (finalized games, event-derived)
  app.get<{ Params: { slug: string }; Querystring: { seasonId?: string } }>(
    '/:slug/batting-by-pitcher',
    async (request, reply) => {
      try {
        const player = await activePlayer(request.params.slug);
        if (!player) return reply.status(404).send({ message: 'Player not found' });

        const seasonFilter = requestedSeason(request.query.seasonId);

        const evRows = await db.execute(sql`
          SELECT ge.id, ge.game_id, ge.event_number, ge.inning, ge.half, ge.batter_id, ge.pitcher_id,
            ge.event_type, ge.event_detail, ge.rbi, ge.runs_scored, ge.outs_recorded, ge.errors_on_play,
            ge.balls, ge.strikes, ge.is_deleted,
            p.first_name AS pitcher_first_name, p.last_name AS pitcher_last_name, p.slug AS pitcher_slug,
            p.throws AS pitcher_throws
          FROM game_events ge
          JOIN games g ON ge.game_id = g.id
          JOIN leagues l ON g.league_id = l.id
          LEFT JOIN players p ON ge.pitcher_id = p.id
          WHERE ge.batter_id = ${player.id}
            AND NOT l.coach_pitch
            AND ge.is_deleted = false
            AND g.is_finalized = true
            ${adultUnlessSeason(seasonFilter)}
        `);

        const rows = rowsFromExecute<Record<string, unknown>>(evRows);
        const byPitcher = new Map<
          number,
          {
            meta: {
              pitcherId: number;
              firstName: string;
              lastName: string;
              slug: string | null;
              throws: string | null;
            };
            events: GameEvent[];
          }
        >();

        for (const r of rows) {
          const pid = r.pitcher_id != null ? Number(r.pitcher_id) : NaN;
          if (!Number.isFinite(pid) || pid <= 0) continue;
          let g = byPitcher.get(pid);
          if (!g) {
            g = {
              meta: {
                pitcherId: pid,
                firstName: String(r.pitcher_first_name ?? 'Unknown'),
                lastName: String(r.pitcher_last_name ?? ''),
                slug: r.pitcher_slug != null ? String(r.pitcher_slug) : null,
                throws: r.pitcher_throws != null ? String(r.pitcher_throws) : null,
              },
              events: [],
            };
            byPitcher.set(pid, g);
          }
          g.events.push(gameEventRowFromDb(r, player.id));
        }

        const out: Array<{
          pitcherId: number;
          pitcherFirstName: string;
          pitcherLastName: string;
          pitcherSlug: string | null;
          pitcherThrows: string | null;
          plateAppearances: number;
          atBats: number;
          hits: number;
          doubles: number;
          triples: number;
          homeRuns: number;
          walks: number;
          strikeouts: number;
          hitByPitch: number;
          rbi: number;
          runs: number;
          sacrificeFlies: number;
          sacrificeBunts: number;
          stolenBases: number;
          caughtStealing: number;
          battingAvg: number;
          onBasePct: number;
          sluggingPct: number;
          ops: number;
        }> = [];

        for (const { meta, events } of byPitcher.values()) {
          const raw = computeBattingStatsFromEvents(events, player.id);
          const derived = computeDerivedBattingStats(raw);
          if (raw.plateAppearances <= 0) continue;
          out.push({
            pitcherId: meta.pitcherId,
            pitcherFirstName: meta.firstName,
            pitcherLastName: meta.lastName,
            pitcherSlug: meta.slug,
            pitcherThrows: meta.throws,
            plateAppearances: raw.plateAppearances,
            atBats: raw.atBats,
            hits: raw.hits,
            doubles: raw.doubles,
            triples: raw.triples,
            homeRuns: raw.homeRuns,
            walks: raw.walks,
            strikeouts: raw.strikeouts,
            hitByPitch: raw.hitByPitch,
            rbi: raw.rbi,
            runs: raw.runs,
            sacrificeFlies: raw.sacrificeFlies,
            sacrificeBunts: raw.sacrificeBunts,
            stolenBases: raw.stolenBases,
            caughtStealing: raw.caughtStealing,
            battingAvg: derived.battingAvg,
            onBasePct: derived.onBasePct,
            sluggingPct: derived.sluggingPct,
            ops: derived.ops,
          });
        }

        out.sort((a, b) => b.plateAppearances - a.plateAppearances);

        return reply.send({ seasonId: seasonFilter, rows: out });
      } catch (err) {
        request.log.error(err);
        return reply.status(500).send({ message: 'Failed to fetch batting by pitcher' });
      }
    },
  );

  // GET /:slug/spray-chart - hit location data from events
  app.get<{ Params: { slug: string }; Querystring: { seasonId?: string } }>(
    '/:slug/spray-chart', async (request, reply) => {
    try {
      const player = await activePlayer(request.params.slug);
      if (!player) return reply.status(404).send({ message: 'Player not found' });

      const seasonFilter = requestedSeason(request.query.seasonId);

      const hitData = await db.execute(sql`
        SELECT ge.hit_location_x, ge.hit_location_y, ge.hit_type, ge.hit_hardness,
          ge.event_type, ge.outs_recorded,
          ge.game_id, ge.inning, ge.half, ge.balls, ge.strikes,
          g.scheduled_at AS played_on,
          away.name AS away_team,
          home.name AS home_team,
          pitcher.first_name AS pitcher_first,
          pitcher.last_name AS pitcher_last
        FROM game_events ge
        JOIN games g ON ge.game_id = g.id
        JOIN leagues l ON g.league_id = l.id
        LEFT JOIN teams away ON g.away_team_id = away.id
        LEFT JOIN teams home ON g.home_team_id = home.id
        LEFT JOIN players pitcher ON ge.pitcher_id = pitcher.id
        WHERE ge.batter_id = ${player.id}
          AND ge.is_deleted = false
          AND ge.hit_location_x IS NOT NULL
          AND ge.hit_location_y IS NOT NULL
          AND ge.event_type IN (
            'single', 'double', 'triple', 'home_run', 'inside_park_hr', 'ground_rule_double',
            'ground_out', 'fly_out', 'line_out', 'pop_out', 'bunt_out', 'bunt_single',
            'sacrifice_fly', 'sacrifice_bunt', 'infield_fly', 'fielders_choice',
            'error', 'sac_bunt_error', 'sac_fly_error'
          )
          ${adultUnlessSeason(seasonFilter)}
        ORDER BY ge.created_at DESC
      `);

      return reply.send(rowsFromExecute<Record<string, unknown>>(hitData));
    } catch (err) {
      request.log.error(err);
      return reply.status(500).send({ message: 'Failed to fetch spray chart data' });
    }
  });
}
