import { pitchingRatesFromOuts } from '@lbss/shared';
import { db } from '../db/index.js';
import {
  playerSeasonBatting,
  playerSeasonPitching,
  playerGamePitching,
  playerSeasonFielding,
  players,
  teams,
  seasons,
  games,
  leagues,
} from '../db/schema/index.js';
import {
  eq,
  desc,
  asc,
  and,
  sql,
  gte,
  ne,
} from 'drizzle-orm';
import { sqlAllTimeSeasonWhere } from './all-time-stats.js';
import { formatOpponentBattingAvgPitch } from './opponent-batting-avg.js';
import { getQualificationThresholds, outsFromInningsNotation } from './stat-qualification.js';
import {
  overviewForScope,
  battingLeadersForScope,
  battingLinesForScope,
  fieldingLinesForScope,
  pitchingLeadersForScope,
  pitchingLinesForScope,
  resolveGameStatsScope,
} from './league-stat-lines.js';

type StatsDb = Pick<typeof db, 'select' | 'execute'>;
type StatsRead = { seasonIdNum: number | null; isAllTime: boolean; includePlayoffs: boolean };
type QualifiedRead = StatsRead & { limits: Awaited<ReturnType<typeof getQualificationThresholds>> };
export type StatsFilter = StatsRead & { leagueId: number | null };
export const sections = ['overview', 'batting', 'leaders', 'pitching', 'pitching-leaders', 'fielding'] as const;
type Section = typeof sections[number];

export async function readStats(section: Section, filter: StatsFilter) {
  if (section !== 'overview') return readSection(db, section, filter);

  // A concurrent finalization must appear in every section or none of them.
  return db.transaction(async tx => {
    await tx.execute(sql`SET LOCAL statement_timeout = '10s'`);
    return readSection(tx, section, filter);
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

async function readSection(conn: StatsDb, section: Section, filter: StatsFilter): Promise<unknown> {
  const { seasonIdNum, leagueId, includePlayoffs } = filter;
  const scope = await resolveGameStatsScope(leagueId, seasonIdNum, conn);
  if (scope) {
    switch (section) {
      case 'overview': return overviewForScope(scope, conn);
      case 'batting': return battingLinesForScope(scope, conn);
      case 'leaders': return battingLeadersForScope(scope);
      case 'pitching': return pitchingLinesForScope(scope, conn);
      case 'pitching-leaders': return pitchingLeadersForScope(scope);
      case 'fielding': return fieldingLinesForScope(scope, null, conn);
    }
  }

  if (section === 'fielding') return readFielding(conn, filter);
  const limits = await getQualificationThresholds(seasonIdNum, includePlayoffs, conn);
  const qualified = { ...filter, limits };
  switch (section) {
    case 'batting': return readBatting(conn, qualified);
    case 'leaders': return readBattingLeaders(conn, qualified);
    case 'pitching': return readPitching(conn, qualified);
    case 'pitching-leaders': return readPitchingLeaders(conn, qualified);
    case 'overview': {
      const [batting, battingLeaders, pitching, pitchingLeaders, fielding] = await Promise.all([
        readBatting(conn, qualified),
        readBattingLeaders(conn, qualified),
        readPitching(conn, qualified),
        readPitchingLeaders(conn, qualified),
        readFielding(conn, filter),
      ]);
      return { batting, battingLeaders, pitching, pitchingLeaders, fielding };
    }
  }
}

/**
 * Innings are stored in baseball notation (7.1 = 7⅓, 6.2 = 6⅔), so they cannot be summed as decimals.
 * Returns SQL for the out count of one row; `col` must be a trusted column reference.
 */
function outsFromInningsSql(col: string) {
  return sql.raw(
    `TRUNC(COALESCE(${col}, 0)::numeric) * 3 + ROUND((COALESCE(${col}, 0)::numeric - TRUNC(COALESCE(${col}, 0)::numeric)) * 10)`,
  );
}

function inningsNotationFromOuts(outs: number): string {
  return `${Math.floor(outs / 3)}.${outs % 3}`;
}

function computeBattingRates(t: {
  atBats: number;
  hits: number; walks: number; hitByPitch: number; sacrificeFlies: number;
  totalBases: number; homeRuns: number; strikeouts: number;
}) {
  const ab = t.atBats ?? 0;
  const h = t.hits ?? 0;
  const bb = t.walks ?? 0;
  const hbp = t.hitByPitch ?? 0;
  const sf = t.sacrificeFlies ?? 0;
  const tb = t.totalBases ?? 0;
  const hr = t.homeRuns ?? 0;
  const so = t.strikeouts ?? 0;
  const obDenom = ab + bb + hbp + sf;
  const babipDenom = ab - so - hr + sf;
  const obp = obDenom > 0 ? (h + bb + hbp) / obDenom : 0;
  const slg = ab > 0 ? tb / ab : 0;
  const rc = ab + bb > 0 ? ((h + bb) * tb) / (ab + bb) : 0;
  const gpa = (1.8 * obp + slg) / 4;
  return {
    battingAvg: ab > 0 ? (h / ab).toFixed(3) : null,
    onBasePct: obDenom > 0 ? obp.toFixed(3) : null,
    sluggingPct: ab > 0 ? slg.toFixed(3) : null,
    babip: babipDenom > 0 ? ((h - hr) / babipDenom).toFixed(3) : null,
    runsCreated: rc > 0 ? rc.toFixed(1) : null,
    gpa: (obp > 0 || slg > 0) ? gpa.toFixed(3) : null,
  };
}

async function readBatting(db: StatsDb, { isAllTime, seasonIdNum, includePlayoffs, limits }: QualifiedRead) {
  const { minPlateAppearances } = limits;

  if (!isAllTime && seasonIdNum) {
    const result = await db
      .select({
        playerId: players.id,
        playerSlug: players.slug,
        firstName: players.firstName,
        lastName: players.lastName,
        teamName: teams.name,
        teamShortName: teams.shortName,
        teamLogoUrl: teams.logoUrl,
        id: playerSeasonBatting.id,
        teamId: playerSeasonBatting.teamId,
        seasonId: playerSeasonBatting.seasonId,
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
      })
      .from(playerSeasonBatting)
      .innerJoin(players, eq(playerSeasonBatting.playerId, players.id))
      .innerJoin(teams, eq(playerSeasonBatting.teamId, teams.id))
      .where(eq(playerSeasonBatting.seasonId, seasonIdNum))
      .orderBy(desc(playerSeasonBatting.battingAvg));
    const withRcGpa = result.map((row: Record<string, unknown>) => {
      const rates = computeBattingRates({
        atBats: Number(row.atBats ?? 0),
        hits: Number(row.hits ?? 0),
        walks: Number(row.walks ?? 0),
        hitByPitch: Number(row.hitByPitch ?? 0),
        sacrificeFlies: Number(row.sacrificeFlies ?? 0),
        totalBases: Number(row.totalBases ?? 0),
        homeRuns: Number(row.homeRuns ?? 0),
        strikeouts: Number(row.strikeouts ?? 0),
      });
      return {
        ...row,
        runsCreated: rates.runsCreated,
        gpa: rates.gpa,
        qualified: Number(row.plateAppearances ?? 0) >= minPlateAppearances,
      };
    });
    return withRcGpa;
  }

  const skWhere = sqlAllTimeSeasonWhere(includePlayoffs);
  const rows = await db.execute(sql`
    WITH totals AS (
      SELECT
        psb.player_id,
        SUM(COALESCE(psb.games, 0))::int AS games,
        SUM(COALESCE(psb.plate_appearances, 0))::int AS plate_appearances,
        SUM(COALESCE(psb.at_bats, 0))::int AS at_bats,
        SUM(COALESCE(psb.hits, 0))::int AS hits,
        SUM(COALESCE(psb.singles, 0))::int AS singles,
        SUM(COALESCE(psb.doubles, 0))::int AS doubles,
        SUM(COALESCE(psb.triples, 0))::int AS triples,
        SUM(COALESCE(psb.home_runs, 0))::int AS home_runs,
        SUM(COALESCE(psb.rbi, 0))::int AS rbi,
        SUM(COALESCE(psb.runs, 0))::int AS runs,
        SUM(COALESCE(psb.walks, 0))::int AS walks,
        SUM(COALESCE(psb.strikeouts, 0))::int AS strikeouts,
        SUM(COALESCE(psb.hit_by_pitch, 0))::int AS hit_by_pitch,
        SUM(COALESCE(psb.stolen_bases, 0))::int AS stolen_bases,
        SUM(COALESCE(psb.caught_stealing, 0))::int AS caught_stealing,
        SUM(COALESCE(psb.sacrifice_flies, 0))::int AS sacrifice_flies,
        SUM(COALESCE(psb.sacrifice_bunts, 0))::int AS sacrifice_bunts,
        SUM(COALESCE(psb.ground_outs, 0))::int AS ground_outs,
        SUM(COALESCE(psb.fly_outs, 0))::int AS fly_outs,
        SUM(COALESCE(psb.grounded_into_double_plays, 0))::int AS grounded_into_double_plays,
        SUM(COALESCE(psb.intentional_walks, 0))::int AS intentional_walks,
        SUM(COALESCE(psb.reached_on_error, 0))::int AS reached_on_error,
        SUM(COALESCE(psb.total_bases, 0))::int AS total_bases,
        SUM(COALESCE(psb.bunt_singles, 0))::int AS bunt_singles,
        SUM(COALESCE(psb.strikeouts_looking, 0))::int AS strikeouts_looking,
        SUM(COALESCE(psb.strikeouts_swinging, 0))::int AS strikeouts_swinging,
        SUM(COALESCE(psb.picked_off, 0))::int AS picked_off,
        SUM(COALESCE(psb.fielders_choice, 0))::int AS fielders_choice,
        SUM(COALESCE(psb.catcher_interference, 0))::int AS catcher_interference,
        SUM(COALESCE(psb.grounded_into_triple_play, 0))::int AS grounded_into_triple_play
      FROM player_season_batting psb
      INNER JOIN seasons s_psb ON s_psb.id = psb.season_id
      WHERE ${skWhere}
      GROUP BY psb.player_id
    ),
    latest AS (
      SELECT DISTINCT ON (psb.player_id) psb.player_id, psb.team_id
      FROM player_season_batting psb
      INNER JOIN seasons s_psb ON s_psb.id = psb.season_id
      WHERE ${skWhere}
      ORDER BY psb.player_id, psb.season_id DESC
    )
    SELECT
      p.id AS player_id, p.slug AS player_slug, p.first_name, p.last_name,
      t.name AS team_name, t.short_name AS team_short_name, t.logo_url AS team_logo_url,
      tot.games, tot.plate_appearances, tot.at_bats, tot.hits, tot.singles, tot.doubles,
      tot.triples, tot.home_runs, tot.rbi, tot.runs, tot.walks, tot.strikeouts,
      tot.hit_by_pitch, tot.stolen_bases, tot.caught_stealing, tot.sacrifice_flies,
      tot.sacrifice_bunts, tot.ground_outs, tot.fly_outs, tot.grounded_into_double_plays,
      tot.intentional_walks, tot.reached_on_error, tot.total_bases,
      tot.bunt_singles, tot.strikeouts_looking, tot.strikeouts_swinging,
      tot.picked_off, tot.fielders_choice, tot.catcher_interference, tot.grounded_into_triple_play,
      ls.team_id
    FROM totals tot
    JOIN latest ls ON tot.player_id = ls.player_id
    JOIN players p ON p.id = tot.player_id
    JOIN teams t ON t.id = ls.team_id
    ORDER BY CASE WHEN tot.at_bats > 0 THEN tot.hits::numeric / tot.at_bats ELSE 0 END DESC
  `);

  const raw = (rows as { rows?: unknown[] }).rows ?? (rows as unknown[]);
  const result = Array.isArray(raw) ? raw.map((row: unknown) => {
    const r = (row as Record<string, number | string | null>);
    const rates = computeBattingRates({
      atBats: Number(r.at_bats ?? 0),
      hits: Number(r.hits ?? 0),
      walks: Number(r.walks ?? 0),
      hitByPitch: Number(r.hit_by_pitch ?? 0),
      sacrificeFlies: Number(r.sacrifice_flies ?? 0),
      totalBases: Number(r.total_bases ?? 0),
      homeRuns: Number(r.home_runs ?? 0),
      strikeouts: Number(r.strikeouts ?? 0),
    });
    const obp = rates.onBasePct ? parseFloat(rates.onBasePct) : 0;
    const slg = rates.sluggingPct ? parseFloat(rates.sluggingPct) : 0;
    const ops = (obp + slg).toFixed(3);
    return {
      playerId: r.player_id,
      playerSlug: r.player_slug,
      firstName: r.first_name,
      lastName: r.last_name,
      teamName: r.team_name,
      teamShortName: r.team_short_name,
      teamLogoUrl: r.team_logo_url,
      id: null,
      teamId: r.team_id,
      seasonId: null,
      games: r.games ?? 0,
      plateAppearances: r.plate_appearances ?? 0,
      atBats: r.at_bats ?? 0,
      hits: r.hits ?? 0,
      singles: r.singles ?? 0,
      doubles: r.doubles ?? 0,
      triples: r.triples ?? 0,
      homeRuns: r.home_runs ?? 0,
      rbi: r.rbi ?? 0,
      runs: r.runs ?? 0,
      walks: r.walks ?? 0,
      strikeouts: r.strikeouts ?? 0,
      hitByPitch: r.hit_by_pitch ?? 0,
      stolenBases: r.stolen_bases ?? 0,
      caughtStealing: r.caught_stealing ?? 0,
      sacrificeFlies: r.sacrifice_flies ?? 0,
      sacrificeBunts: r.sacrifice_bunts ?? 0,
      groundOuts: r.ground_outs ?? 0,
      flyOuts: r.fly_outs ?? 0,
      groundedIntoDoublePlays: r.grounded_into_double_plays ?? 0,
      intentionalWalks: r.intentional_walks ?? 0,
      reachedOnError: r.reached_on_error ?? 0,
      totalBases: r.total_bases ?? 0,
      buntSingles: r.bunt_singles ?? 0,
      strikeoutsLooking: r.strikeouts_looking ?? 0,
      strikeoutsSwinging: r.strikeouts_swinging ?? 0,
      pickedOff: r.picked_off ?? 0,
      fieldersChoice: r.fielders_choice ?? 0,
      catcherInterference: r.catcher_interference ?? 0,
      groundedIntoTriplePlay: r.grounded_into_triple_play ?? 0,
      battingAvg: rates.battingAvg,
      onBasePct: rates.onBasePct,
      sluggingPct: rates.sluggingPct,
      ops,
      babip: rates.babip,
      runsCreated: rates.runsCreated,
      gpa: rates.gpa,
      qualified: Number(r.plate_appearances ?? 0) >= minPlateAppearances,
    };
  }) : [];
  return result;
}

async function readBattingLeaders(db: StatsDb, { isAllTime, seasonIdNum, includePlayoffs, limits }: QualifiedRead) {
  const categories = [
    { key: 'battingAvg', label: 'Batting Average', desc: true, getVal: (r: Record<string, unknown>) => r.battingAvg != null ? parseFloat(String(r.battingAvg)) : 0 },
    { key: 'homeRuns', label: 'Home Runs', desc: true, getVal: (r: Record<string, unknown>) => Number(r.homeRuns ?? 0) },
    { key: 'rbi', label: 'RBI', desc: true, getVal: (r: Record<string, unknown>) => Number(r.rbi ?? 0) },
    { key: 'hits', label: 'Hits', desc: true, getVal: (r: Record<string, unknown>) => Number(r.hits ?? 0) },
    { key: 'stolenBases', label: 'Stolen Bases', desc: true, getVal: (r: Record<string, unknown>) => Number(r.stolenBases ?? 0) },
    { key: 'ops', label: 'OPS', desc: true, getVal: (r: Record<string, unknown>) => r.ops != null ? parseFloat(String(r.ops)) : 0 },
    { key: 'runs', label: 'Runs', desc: true, getVal: (r: Record<string, unknown>) => Number(r.runs ?? 0) },
  ];
  const { minPlateAppearances } = limits;

  if (!isAllTime && seasonIdNum) {
    const baseFields = {
      playerId: players.id,
      playerSlug: players.slug,
      firstName: players.firstName,
      lastName: players.lastName,
      teamName: teams.name,
      teamShortName: teams.shortName,
      teamLogoUrl: teams.logoUrl,
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const colMap: Record<string, any> = {
      battingAvg: playerSeasonBatting.battingAvg,
      homeRuns: playerSeasonBatting.homeRuns,
      rbi: playerSeasonBatting.rbi,
      hits: playerSeasonBatting.hits,
      stolenBases: playerSeasonBatting.stolenBases,
      ops: playerSeasonBatting.ops,
      runs: playerSeasonBatting.runs,
    };
    const leaders: Record<string, { label: string; players: any[] }> = {};
    for (const cat of categories) {
      const col = colMap[cat.key];
      const qualifiesRates = cat.key === 'battingAvg' || cat.key === 'ops';
      const rows = await db
        .select({ ...baseFields, value: col })
        .from(playerSeasonBatting)
        .innerJoin(players, eq(playerSeasonBatting.playerId, players.id))
        .innerJoin(teams, eq(playerSeasonBatting.teamId, teams.id))
        .where(
          qualifiesRates
            ? and(
                eq(playerSeasonBatting.seasonId, seasonIdNum),
                gte(playerSeasonBatting.plateAppearances, minPlateAppearances),
              )
            : eq(playerSeasonBatting.seasonId, seasonIdNum),
        )
        .orderBy(cat.desc ? desc(col) : asc(col))
        .limit(5);
      leaders[cat.key] = { label: cat.label, players: rows };
    }
    return leaders;
  }

  const skWhereLeaders = sqlAllTimeSeasonWhere(includePlayoffs);
  const battingRes = await db.execute(sql`
    WITH totals AS (
      SELECT psb.player_id,
        SUM(COALESCE(psb.games, 0))::int AS games,
        SUM(COALESCE(psb.plate_appearances, 0))::int AS plate_appearances,
        SUM(COALESCE(psb.at_bats, 0))::int AS at_bats,
        SUM(COALESCE(psb.hits, 0))::int AS hits,
        SUM(COALESCE(psb.home_runs, 0))::int AS home_runs,
        SUM(COALESCE(psb.rbi, 0))::int AS rbi,
        SUM(COALESCE(psb.runs, 0))::int AS runs,
        SUM(COALESCE(psb.walks, 0))::int AS walks,
        SUM(COALESCE(psb.strikeouts, 0))::int AS strikeouts,
        SUM(COALESCE(psb.hit_by_pitch, 0))::int AS hit_by_pitch,
        SUM(COALESCE(psb.stolen_bases, 0))::int AS stolen_bases,
        SUM(COALESCE(psb.sacrifice_flies, 0))::int AS sacrifice_flies,
        SUM(COALESCE(psb.total_bases, 0))::int AS total_bases
      FROM player_season_batting psb
      INNER JOIN seasons s_psb ON s_psb.id = psb.season_id
      WHERE ${skWhereLeaders}
      GROUP BY psb.player_id
    ),
    latest AS (
      SELECT DISTINCT ON (psb.player_id) psb.player_id, psb.team_id FROM player_season_batting psb
      INNER JOIN seasons s_psb ON s_psb.id = psb.season_id
      WHERE ${skWhereLeaders}
      ORDER BY psb.player_id, psb.season_id DESC
    )
    SELECT p.id AS player_id, p.slug AS player_slug, p.first_name, p.last_name,
      t.name AS team_name, t.short_name AS team_short_name, t.logo_url AS team_logo_url,
      tot.plate_appearances, tot.at_bats, tot.hits, tot.home_runs, tot.rbi, tot.runs, tot.stolen_bases,
      tot.walks, tot.hit_by_pitch, tot.sacrifice_flies, tot.total_bases, tot.strikeouts
    FROM totals tot
    JOIN latest ls ON tot.player_id = ls.player_id
    JOIN players p ON p.id = tot.player_id
    JOIN teams t ON t.id = ls.team_id
  `);
  const raw = (battingRes as { rows?: Record<string, unknown>[] }).rows ?? battingRes as Record<string, unknown>[];
  const rows = Array.isArray(raw) ? raw : [];
  const withRates = rows.map((r: Record<string, unknown>) => {
    const ab = Number(r.at_bats ?? 0);
    const h = Number(r.hits ?? 0);
    const obDenom = ab + Number(r.walks ?? 0) + Number(r.hit_by_pitch ?? 0) + Number(r.sacrifice_flies ?? 0);
    const obp = obDenom > 0 ? (h + Number(r.walks ?? 0) + Number(r.hit_by_pitch ?? 0)) / obDenom : 0;
    const slg = ab > 0 ? Number(r.total_bases ?? 0) / ab : 0;
    return {
      playerId: r.player_id,
      playerSlug: r.player_slug,
      firstName: r.first_name,
      lastName: r.last_name,
      teamName: r.team_name,
      teamShortName: r.team_short_name,
      teamLogoUrl: r.team_logo_url,
      atBats: ab,
      plateAppearances: Number(r.plate_appearances ?? 0),
      battingAvg: ab > 0 ? (h / ab).toFixed(3) : null,
      homeRuns: r.home_runs,
      rbi: r.rbi,
      hits: r.hits,
      stolenBases: r.stolen_bases,
      ops: (obp + slg).toFixed(3),
      runs: r.runs,
    };
  });
  const leaders: Record<string, { label: string; players: any[] }> = {};
  for (const cat of categories) {
    const pool =
      cat.key === 'battingAvg' || cat.key === 'ops'
        ? withRates.filter((r) => r.plateAppearances >= minPlateAppearances)
        : withRates;
    const sorted = [...pool].sort((a, b) => {
      const va = cat.getVal(a);
      const vb = cat.getVal(b);
      return cat.desc ? (vb > va ? 1 : vb < va ? -1 : 0) : (va > vb ? 1 : va < vb ? -1 : 0);
    });
    leaders[cat.key] = {
      label: cat.label,
      players: sorted.slice(0, 5).map(p => ({ ...p, value: cat.getVal(p) })),
    };
  }
  return leaders;
}

async function readPitching(db: StatsDb, { isAllTime, seasonIdNum, includePlayoffs, limits }: QualifiedRead) {
  const { minOuts } = limits;

  if (!isAllTime && seasonIdNum) {
    const result = await db
      .select({
        playerId: players.id,
        playerSlug: players.slug,
        firstName: players.firstName,
        lastName: players.lastName,
        teamName: teams.name,
        teamShortName: teams.shortName,
        teamLogoUrl: teams.logoUrl,
        id: playerSeasonPitching.id,
        teamId: playerSeasonPitching.teamId,
        seasonId: playerSeasonPitching.seasonId,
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
        holds: playerSeasonPitching.holds,
        saveOpportunities: playerSeasonPitching.saveOpportunities,
        blownSaves: playerSeasonPitching.blownSaves,
        completeGames: playerSeasonPitching.completeGames,
        gameScore: playerSeasonPitching.gameScore,
        qualityStarts: playerSeasonPitching.qualityStarts,
        shutouts: playerSeasonPitching.shutouts,
        inheritedRunners: playerSeasonPitching.inheritedRunners,
        inheritedRunnersScored: playerSeasonPitching.inheritedRunnersScored,
        strikeoutsLooking: playerSeasonPitching.strikeoutsLooking,
        strikeoutsSwinging: playerSeasonPitching.strikeoutsSwinging,
        balls: playerSeasonPitching.balls,
        strikes: playerSeasonPitching.strikes,
        firstPitchStrikes: playerSeasonPitching.firstPitchStrikes,
        firstPitchTotal: playerSeasonPitching.firstPitchTotal,
        era: playerSeasonPitching.era,
        whip: playerSeasonPitching.whip,
        strikeoutRate: playerSeasonPitching.strikeoutRate,
        walkRate: playerSeasonPitching.walkRate,
        fip: playerSeasonPitching.fip,
        k9: playerSeasonPitching.k9,
        bb9: playerSeasonPitching.bb9,
        h9: playerSeasonPitching.h9,
        babip: playerSeasonPitching.babip,
      })
      .from(playerSeasonPitching)
      .innerJoin(players, eq(playerSeasonPitching.playerId, players.id))
      .innerJoin(teams, eq(playerSeasonPitching.teamId, teams.id))
      .where(eq(playerSeasonPitching.seasonId, seasonIdNum))
      .orderBy(
        asc(
          sql`CASE WHEN ${playerSeasonPitching.inningsPitched}::numeric > 0 THEN ${playerSeasonPitching.era}::numeric ELSE 999 END`,
        ),
      );
    const pgPitchCounts = await db
      .select({
        playerId: playerGamePitching.playerId,
        balls: sql<number>`SUM(COALESCE(${playerGamePitching.balls}, 0))::int`.as('balls'),
        strikes: sql<number>`SUM(COALESCE(${playerGamePitching.strikes}, 0))::int`.as('strikes'),
      })
      .from(playerGamePitching)
      .innerJoin(games, eq(playerGamePitching.gameId, games.id))
      .innerJoin(leagues, eq(games.leagueId, leagues.id))
      .where(
        and(
          eq(leagues.seasonId, seasonIdNum),
          eq(games.isFinalized, true),
        ),
      )
      .groupBy(playerGamePitching.playerId);
    const pitchCountMap = new Map<number, { balls: number; strikes: number }>(
      pgPitchCounts.map((r) => [r.playerId, { balls: Number(r.balls ?? 0), strikes: Number(r.strikes ?? 0) }]),
    );
    const withGoAo = result.map((row: Record<string, unknown>) => {
      const go = Number(row.groundOuts ?? 0);
      const ao = Number(row.flyOuts ?? 0);
      const fallbackCounts = pitchCountMap.get(Number(row.playerId ?? 0));
      const seasonBalls = Number(row.balls ?? 0);
      const seasonStrikes = Number(row.strikes ?? 0);
      const balls = seasonBalls + seasonStrikes > 0 ? seasonBalls : Number(fallbackCounts?.balls ?? 0);
      const strikes = seasonBalls + seasonStrikes > 0 ? seasonStrikes : Number(fallbackCounts?.strikes ?? 0);
      const strikePct = (balls + strikes) > 0 ? ((strikes / (balls + strikes)) * 100).toFixed(1) : null;
      const fpStrikes = Number(row.firstPitchStrikes ?? 0);
      const fpTotal = Number(row.firstPitchTotal ?? 0);
      const firstPitchStrikePct = fpTotal > 0 ? ((fpStrikes / fpTotal) * 100).toFixed(1) : null;
      return {
        ...row,
        balls,
        strikes,
        goAo: ao > 0 ? (go / ao).toFixed(2) : null,
        strikePercentage: strikePct,
        firstPitchStrikePct,
        opponentAvg: formatOpponentBattingAvgPitch(row as Record<string, unknown>),
        qualified: outsFromInningsNotation(row.inningsPitched) >= minOuts,
      };
    });
    return withGoAo;
  }

  const skWherePitch = sqlAllTimeSeasonWhere(includePlayoffs);
  const rows = await db.execute(sql`
    WITH totals AS (
      SELECT psb.player_id,
        SUM(COALESCE(psb.games, 0))::int AS games,
        SUM(COALESCE(psb.games_started, 0))::int AS games_started,
        SUM(COALESCE(psb.wins, 0))::int AS wins,
        SUM(COALESCE(psb.losses, 0))::int AS losses,
        SUM(COALESCE(psb.saves, 0))::int AS saves,
        SUM(${outsFromInningsSql('psb.innings_pitched')})::int AS total_outs,
        SUM(COALESCE(psb.hits_allowed, 0))::int AS hits_allowed,
        SUM(COALESCE(psb.runs_allowed, 0))::int AS runs_allowed,
        SUM(COALESCE(psb.earned_runs, 0))::int AS earned_runs,
        SUM(COALESCE(psb.walks_allowed, 0))::int AS walks_allowed,
        SUM(COALESCE(psb.strikeouts, 0))::int AS strikeouts,
        SUM(COALESCE(psb.home_runs_allowed, 0))::int AS home_runs_allowed,
        SUM(COALESCE(psb.hit_batters, 0))::int AS hit_batters,
        SUM(COALESCE(psb.wild_pitches, 0))::int AS wild_pitches,
        SUM(COALESCE(psb.batters_faced, 0))::int AS batters_faced,
        SUM(COALESCE(psb.balks, 0))::int AS balks,
        SUM(COALESCE(psb.intentional_walks, 0))::int AS intentional_walks,
        SUM(COALESCE(psb.ground_outs, 0))::int AS ground_outs,
        SUM(COALESCE(psb.fly_outs, 0))::int AS fly_outs,
        SUM(COALESCE(psb.holds, 0))::int AS holds,
        SUM(COALESCE(psb.save_opportunities, 0))::int AS save_opportunities,
        SUM(COALESCE(psb.blown_saves, 0))::int AS blown_saves,
        SUM(COALESCE(psb.complete_games, 0))::int AS complete_games,
        (AVG(psb.game_score))::int AS game_score,
        SUM(COALESCE(psb.quality_starts, 0))::int AS quality_starts,
        SUM(COALESCE(psb.shutouts, 0))::int AS shutouts,
        SUM(COALESCE(psb.inherited_runners, 0))::int AS inherited_runners,
        SUM(COALESCE(psb.inherited_runners_scored, 0))::int AS inherited_runners_scored,
        SUM(COALESCE(psb.strikeouts_looking, 0))::int AS strikeouts_looking,
        SUM(COALESCE(psb.strikeouts_swinging, 0))::int AS strikeouts_swinging,
        SUM(COALESCE(psb.balls, 0))::int AS balls,
        SUM(COALESCE(psb.strikes, 0))::int AS strikes,
        SUM(COALESCE(psb.first_pitch_strikes, 0))::int AS first_pitch_strikes,
        SUM(COALESCE(psb.first_pitch_total, 0))::int AS first_pitch_total
      FROM player_season_pitching psb
      INNER JOIN seasons s_psb ON s_psb.id = psb.season_id
      WHERE ${skWherePitch}
      GROUP BY psb.player_id
    ),
    latest AS (
      SELECT DISTINCT ON (psb.player_id) psb.player_id, psb.team_id FROM player_season_pitching psb
      INNER JOIN seasons s_psb ON s_psb.id = psb.season_id
      WHERE ${skWherePitch}
      ORDER BY psb.player_id, psb.season_id DESC
    )
    SELECT p.id AS player_id, p.slug AS player_slug, p.first_name, p.last_name,
      t.name AS team_name, t.short_name AS team_short_name, t.logo_url AS team_logo_url,
      tot.games, tot.games_started, tot.wins, tot.losses, tot.saves,
      tot.total_outs, tot.hits_allowed, tot.runs_allowed, tot.earned_runs,
      tot.walks_allowed, tot.strikeouts, tot.home_runs_allowed, tot.hit_batters,
      tot.wild_pitches, tot.batters_faced, tot.balks, tot.intentional_walks,
      tot.ground_outs, tot.fly_outs,
      tot.holds, tot.save_opportunities, tot.blown_saves, tot.complete_games, tot.game_score,
      tot.quality_starts, tot.shutouts, tot.inherited_runners, tot.inherited_runners_scored,
      tot.strikeouts_looking, tot.strikeouts_swinging, tot.balls, tot.strikes, tot.first_pitch_strikes, tot.first_pitch_total,
      ls.team_id
    FROM totals tot
    JOIN latest ls ON tot.player_id = ls.player_id
    JOIN players p ON p.id = tot.player_id
    JOIN teams t ON t.id = ls.team_id
    ORDER BY CASE WHEN tot.total_outs > 0 THEN tot.earned_runs::numeric * 27 / tot.total_outs ELSE 999 END ASC
  `);

  const raw = (rows as { rows?: unknown[] }).rows ?? (rows as unknown[]);
  const pgAllTimePitchCounts = await db
    .select({
      playerId: playerGamePitching.playerId,
      balls: sql<number>`SUM(COALESCE(${playerGamePitching.balls}, 0))::int`.as('balls'),
      strikes: sql<number>`SUM(COALESCE(${playerGamePitching.strikes}, 0))::int`.as('strikes'),
    })
    .from(playerGamePitching)
    .innerJoin(games, eq(playerGamePitching.gameId, games.id))
    .innerJoin(leagues, eq(games.leagueId, leagues.id))
    .innerJoin(seasons, eq(leagues.seasonId, seasons.id))
    .where(
      and(
        eq(games.isFinalized, true),
        includePlayoffs ? sql`true` : ne(seasons.seasonKind, 'playoff'),
        sql`COALESCE(${seasons.leagueLevel}, 'adult') <> 'youth'`,
      ),
    )
    .groupBy(playerGamePitching.playerId);
  const allTimePitchCountMap = new Map<number, { balls: number; strikes: number }>(
    pgAllTimePitchCounts.map((r) => [r.playerId, { balls: Number(r.balls ?? 0), strikes: Number(r.strikes ?? 0) }]),
  );
  const result = Array.isArray(raw) ? raw.map((row: unknown) => {
    const r = row as Record<string, number | string | null>;
    const outs = Number(r.total_outs ?? 0);
    const rates = pitchingRatesFromOuts({
      outs,
      earnedRuns: Number(r.earned_runs ?? 0),
      hitsAllowed: Number(r.hits_allowed ?? 0),
      walksAllowed: Number(r.walks_allowed ?? 0),
      strikeouts: Number(r.strikeouts ?? 0),
      battersFaced: Number(r.batters_faced ?? 0),
      homeRunsAllowed: Number(r.home_runs_allowed ?? 0),
      hitBatters: Number(r.hit_batters ?? 0),
    });
    const seasonBalls = Number(r.balls ?? 0);
    const seasonStrikes = Number(r.strikes ?? 0);
    const fallbackCounts = allTimePitchCountMap.get(Number(r.player_id ?? 0));
    const balls = seasonBalls + seasonStrikes > 0 ? seasonBalls : Number(fallbackCounts?.balls ?? 0);
    const strikes = seasonBalls + seasonStrikes > 0 ? seasonStrikes : Number(fallbackCounts?.strikes ?? 0);
    return {
      playerId: r.player_id,
      playerSlug: r.player_slug,
      firstName: r.first_name,
      lastName: r.last_name,
      teamName: r.team_name,
      teamShortName: r.team_short_name,
      teamLogoUrl: r.team_logo_url,
      id: null,
      teamId: r.team_id,
      seasonId: null,
      games: r.games ?? 0,
      gamesStarted: r.games_started ?? 0,
      wins: r.wins ?? 0,
      losses: r.losses ?? 0,
      saves: r.saves ?? 0,
      inningsPitched: inningsNotationFromOuts(outs),
      hitsAllowed: r.hits_allowed ?? 0,
      runsAllowed: r.runs_allowed ?? 0,
      earnedRuns: r.earned_runs ?? 0,
      walksAllowed: r.walks_allowed ?? 0,
      strikeouts: r.strikeouts ?? 0,
      homeRunsAllowed: r.home_runs_allowed ?? 0,
      hitBatters: r.hit_batters ?? 0,
      wildPitches: r.wild_pitches ?? 0,
      battersFaced: r.batters_faced ?? 0,
      balks: r.balks ?? 0,
      intentionalWalks: r.intentional_walks ?? 0,
      groundOuts: r.ground_outs ?? 0,
      flyOuts: r.fly_outs ?? 0,
      holds: r.holds ?? 0,
      saveOpportunities: r.save_opportunities ?? 0,
      blownSaves: r.blown_saves ?? 0,
      completeGames: r.complete_games ?? 0,
      gameScore: r.game_score ?? null,
      qualityStarts: r.quality_starts ?? 0,
      shutouts: r.shutouts ?? 0,
      inheritedRunners: r.inherited_runners ?? 0,
      inheritedRunnersScored: r.inherited_runners_scored ?? 0,
      strikeoutsLooking: r.strikeouts_looking ?? 0,
      strikeoutsSwinging: r.strikeouts_swinging ?? 0,
      balls,
      strikes,
      strikePercentage: (balls + strikes) > 0
        ? ((strikes / (balls + strikes)) * 100).toFixed(1)
        : null,
      firstPitchStrikes: r.first_pitch_strikes ?? 0,
      firstPitchTotal: r.first_pitch_total ?? 0,
      firstPitchStrikePct: Number(r.first_pitch_total ?? 0) > 0
        ? ((Number(r.first_pitch_strikes ?? 0) / Number(r.first_pitch_total ?? 0)) * 100).toFixed(1)
        : null,
      era: rates.era,
      whip: rates.whip,
      strikeoutRate: rates.strikeoutRate,
      walkRate: rates.walkRate,
      fip: rates.fip,
      k9: rates.k9,
      bb9: rates.bb9,
      h9: rates.h9,
      babip: rates.babip,
      goAo: Number(r.fly_outs ?? 0) > 0 ? (Number(r.ground_outs ?? 0) / Number(r.fly_outs ?? 0)).toFixed(2) : null,
      opponentAvg: formatOpponentBattingAvgPitch(r as Record<string, unknown>),
      qualified: outs >= minOuts,
    };
  }) : [];
  return result;
}

async function readPitchingLeaders(db: StatsDb, { isAllTime, seasonIdNum, includePlayoffs, limits }: QualifiedRead) {
  const { minOuts } = limits;

  if (!isAllTime && seasonIdNum) {
    const baseFields = {
      playerId: players.id,
      playerSlug: players.slug,
      firstName: players.firstName,
      lastName: players.lastName,
      teamName: teams.name,
      teamShortName: teams.shortName,
      teamLogoUrl: teams.logoUrl,
    };
    const qualifiedPitcherSql = sql`${outsFromInningsSql('player_season_pitching.innings_pitched')} >= ${minOuts}`;
    const eraLeaders = await db
      .select({ ...baseFields, value: playerSeasonPitching.era })
      .from(playerSeasonPitching)
      .innerJoin(players, eq(playerSeasonPitching.playerId, players.id))
      .innerJoin(teams, eq(playerSeasonPitching.teamId, teams.id))
      .where(
        and(
          eq(playerSeasonPitching.seasonId, seasonIdNum),
          qualifiedPitcherSql,
        ),
      )
      .orderBy(asc(playerSeasonPitching.era))
      .limit(5);
    const whipLeaders = await db
      .select({ ...baseFields, value: playerSeasonPitching.whip })
      .from(playerSeasonPitching)
      .innerJoin(players, eq(playerSeasonPitching.playerId, players.id))
      .innerJoin(teams, eq(playerSeasonPitching.teamId, teams.id))
      .where(
        and(
          eq(playerSeasonPitching.seasonId, seasonIdNum),
          qualifiedPitcherSql,
        ),
      )
      .orderBy(asc(playerSeasonPitching.whip))
      .limit(5);
    const descCategories = [
      { key: 'strikeouts', column: playerSeasonPitching.strikeouts, label: 'Strikeouts' },
      { key: 'wins', column: playerSeasonPitching.wins, label: 'Wins' },
      { key: 'strikes', column: playerSeasonPitching.strikes, label: 'Strikes' },
      { key: 'inningsPitched', column: playerSeasonPitching.inningsPitched, label: 'Innings Pitched' },
    ];
    const leaders: Record<string, { label: string; players: any[] }> = {
      era: { label: 'ERA', players: eraLeaders },
      whip: { label: 'WHIP', players: whipLeaders },
    };
    for (const cat of descCategories) {
      const rows = await db
        .select({ ...baseFields, value: cat.column })
        .from(playerSeasonPitching)
        .innerJoin(players, eq(playerSeasonPitching.playerId, players.id))
        .innerJoin(teams, eq(playerSeasonPitching.teamId, teams.id))
        .where(eq(playerSeasonPitching.seasonId, seasonIdNum))
        .orderBy(desc(cat.column))
        .limit(5);
      leaders[cat.key] = { label: cat.label, players: rows };
    }
    return leaders;
  }

  const skWherePitchLeaders = sqlAllTimeSeasonWhere(includePlayoffs);
  const pitchRows = await db.execute(sql`
    WITH totals AS (
      SELECT psb.player_id,
        SUM(${outsFromInningsSql('psb.innings_pitched')})::int AS outs,
        SUM(COALESCE(psb.earned_runs, 0))::int AS er,
        SUM(COALESCE(psb.hits_allowed, 0))::int AS h,
        SUM(COALESCE(psb.walks_allowed, 0))::int AS bb,
        SUM(COALESCE(psb.strikeouts, 0))::int AS k,
        SUM(COALESCE(psb.wins, 0))::int AS wins,
        SUM(COALESCE(psb.strikes, 0))::int AS strikes,
        SUM(COALESCE(psb.home_runs_allowed, 0))::int AS hr
      FROM player_season_pitching psb
      INNER JOIN seasons s_psb ON s_psb.id = psb.season_id
      WHERE ${skWherePitchLeaders}
      GROUP BY psb.player_id
    ),
    latest AS (
      SELECT DISTINCT ON (psb.player_id) psb.player_id, psb.team_id FROM player_season_pitching psb
      INNER JOIN seasons s_psb ON s_psb.id = psb.season_id
      WHERE ${skWherePitchLeaders}
      ORDER BY psb.player_id, psb.season_id DESC
    )
    SELECT p.id AS player_id, p.slug AS player_slug, p.first_name, p.last_name,
      t.name AS team_name, t.short_name AS team_short_name, t.logo_url AS team_logo_url,
      tot.outs, tot.er, tot.h, tot.bb, tot.k, tot.wins, tot.strikes, tot.hr
    FROM totals tot
    JOIN latest ls ON tot.player_id = ls.player_id
    JOIN players p ON p.id = tot.player_id
    JOIN teams t ON t.id = ls.team_id
  `);
  const raw = (pitchRows as { rows?: Record<string, unknown>[] }).rows ?? pitchRows as Record<string, unknown>[];
  const rows = Array.isArray(raw) ? raw : [];
  const withRates = rows.map((r: Record<string, unknown>) => {
    const outs = Number(r.outs ?? 0);
    const ip = outs / 3;
    const er = Number(r.er ?? 0);
    const h = Number(r.h ?? 0);
    const bb = Number(r.bb ?? 0);
    const k = Number(r.k ?? 0);
    const hr = Number(r.hr ?? 0);
    return {
      playerId: r.player_id,
      playerSlug: r.player_slug,
      firstName: r.first_name,
      lastName: r.last_name,
      teamName: r.team_name,
      teamShortName: r.team_short_name,
      teamLogoUrl: r.team_logo_url,
      era: ip > 0 ? ((er / ip) * 9).toFixed(2) : null,
      whip: ip > 0 ? ((bb + h) / ip).toFixed(2) : null,
      strikeouts: Number(r.k ?? 0),
      wins: Number(r.wins ?? 0),
      strikes: Number(r.strikes ?? 0),
      saves: Number(r.saves ?? 0),
      inningsPitched: inningsNotationFromOuts(outs),
      outs,
    };
  });
  const qualifiedPitching = withRates.filter((p) => p.outs >= minOuts);
  const leaders: Record<string, { label: string; players: any[] }> = {};
  const eraSorted = [...qualifiedPitching].sort((a, b) => (parseFloat(a.era ?? '999') - parseFloat(b.era ?? '999')));
  leaders.era = { label: 'ERA', players: eraSorted.slice(0, 5).map(p => ({ ...p, value: p.era })) };
  const whipSorted = [...qualifiedPitching].sort((a, b) => (parseFloat(a.whip ?? '999') - parseFloat(b.whip ?? '999')));
  leaders.whip = { label: 'WHIP', players: whipSorted.slice(0, 5).map(p => ({ ...p, value: p.whip })) };
  ['strikeouts', 'wins', 'strikes', 'inningsPitched'].forEach(key => {
    const sortKey = key === 'inningsPitched' ? 'outs' : key;
    const sorted = [...withRates].sort((a, b) => (Number((b as Record<string, unknown>)[sortKey]) - Number((a as Record<string, unknown>)[sortKey])));
    const label = key === 'inningsPitched' ? 'Innings Pitched' : key.charAt(0).toUpperCase() + key.slice(1);
    leaders[key] = { label, players: sorted.slice(0, 5).map(p => ({ ...p, value: (p as Record<string, unknown>)[key] })) };
  });
  return leaders;
}

async function readFielding(db: StatsDb, { isAllTime, seasonIdNum, includePlayoffs }: StatsRead) {
  if (!isAllTime && seasonIdNum) {
    const result = await db
      .select({
        playerId: players.id,
        playerSlug: players.slug,
        firstName: players.firstName,
        lastName: players.lastName,
        teamName: teams.name,
        teamShortName: teams.shortName,
        teamLogoUrl: teams.logoUrl,
        id: playerSeasonFielding.id,
        teamId: playerSeasonFielding.teamId,
        seasonId: playerSeasonFielding.seasonId,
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
      })
      .from(playerSeasonFielding)
      .innerJoin(players, eq(playerSeasonFielding.playerId, players.id))
      .innerJoin(teams, eq(playerSeasonFielding.teamId, teams.id))
      .where(eq(playerSeasonFielding.seasonId, seasonIdNum))
      .orderBy(desc(playerSeasonFielding.fieldingPct));
    return result;
  }

  const skWhereFld = sqlAllTimeSeasonWhere(includePlayoffs);
  const rows = await db.execute(sql`
    WITH totals AS (
      SELECT psb.player_id,
        SUM(COALESCE(psb.games, 0))::int AS games,
        SUM(${outsFromInningsSql('psb.innings')})::int AS innings_outs,
        SUM(COALESCE(psb.putouts, 0))::int AS putouts,
        SUM(COALESCE(psb.assists, 0))::int AS assists,
        SUM(COALESCE(psb.errors, 0))::int AS errors,
        SUM(COALESCE(psb.double_plays, 0))::int AS double_plays,
        SUM(COALESCE(psb.triple_plays, 0))::int AS triple_plays,
        SUM(COALESCE(psb.passed_balls, 0))::int AS passed_balls,
        SUM(COALESCE(psb.catcher_stolen_bases, 0))::int AS catcher_stolen_bases,
        SUM(COALESCE(psb.catcher_caught_stealing, 0))::int AS catcher_caught_stealing,
        SUM(COALESCE(psb.pickoffs, 0))::int AS pickoffs
      FROM player_season_fielding psb
      INNER JOIN seasons s_psb ON s_psb.id = psb.season_id
      WHERE ${skWhereFld}
      GROUP BY psb.player_id
    ),
    latest AS (
      SELECT DISTINCT ON (psb.player_id) psb.player_id, psb.team_id FROM player_season_fielding psb
      INNER JOIN seasons s_psb ON s_psb.id = psb.season_id
      WHERE ${skWhereFld}
      ORDER BY psb.player_id, psb.season_id DESC
    )
    SELECT p.id AS player_id, p.slug AS player_slug, p.first_name, p.last_name,
      t.name AS team_name, t.short_name AS team_short_name, t.logo_url AS team_logo_url,
      tot.games, tot.innings_outs, tot.putouts, tot.assists, tot.errors,
      tot.double_plays, tot.triple_plays, tot.passed_balls,
      tot.catcher_stolen_bases, tot.catcher_caught_stealing, tot.pickoffs,
      ls.team_id
    FROM totals tot
    JOIN latest ls ON tot.player_id = ls.player_id
    JOIN players p ON p.id = tot.player_id
    JOIN teams t ON t.id = ls.team_id
    ORDER BY CASE WHEN (tot.putouts + tot.assists + tot.errors) > 0 THEN (tot.putouts + tot.assists)::numeric / (tot.putouts + tot.assists + tot.errors) ELSE 0 END DESC
  `);

  const raw = (rows as { rows?: unknown[] }).rows ?? (rows as unknown[]);
  const result = Array.isArray(raw) ? raw.map((row: unknown) => {
    const r = row as Record<string, number | string | null>;
    const po = Number(r.putouts ?? 0);
    const a = Number(r.assists ?? 0);
    const e = Number(r.errors ?? 0);
    const tc = po + a + e;
    const fp = tc > 0 ? ((po + a) / tc).toFixed(3) : null;
    return {
      playerId: r.player_id,
      playerSlug: r.player_slug,
      firstName: r.first_name,
      lastName: r.last_name,
      teamName: r.team_name,
      teamShortName: r.team_short_name,
      teamLogoUrl: r.team_logo_url,
      id: null,
      teamId: r.team_id,
      seasonId: null,
      games: r.games ?? 0,
      innings: inningsNotationFromOuts(Number(r.innings_outs ?? 0)),
      putouts: po,
      assists: a,
      errors: e,
      doublePlays: r.double_plays ?? 0,
      triplePlays: r.triple_plays ?? 0,
      passedBalls: r.passed_balls ?? 0,
      catcherStolenBases: r.catcher_stolen_bases ?? 0,
      catcherCaughtStealing: r.catcher_caught_stealing ?? 0,
      pickoffs: r.pickoffs ?? 0,
      fieldingPct: fp,
    };
  }) : [];
  return result;
}
