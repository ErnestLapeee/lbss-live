import { and, eq, inArray, sql } from 'drizzle-orm';
import type { db } from '../db/index.js';
import { games, leagues, playoffSeries, seasons } from '../db/schema/index.js';
import { lockScoringGame } from '../lib/scoring-game-lock.js';
import {
  recomputeSeasonBatting, recomputeSeasonPitching, recomputeSeasonFielding, recomputeStandings,
} from './finalize-game.js';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Call after locking the season, including when its kind changes. */
export async function refreshSeasonTotals(tx: Tx, seasonId: number) {
  await recomputeSeasonBatting(seasonId, tx);
  await recomputeSeasonPitching(seasonId, tx);
  await recomputeSeasonFielding(seasonId, tx);
}

/** Only eligibility changed. Rebuild summaries from the official game rows,
 * preserving manual corrections. Lock all affected groups in a stable order. */
export async function refreshPlayoffTotals(tx: Tx, leagueIds: number[]) {
  if (!leagueIds.length) return;
  const affected = await tx.select({ id: leagues.id, season: leagues.seasonId })
    .from(leagues).where(inArray(leagues.id, leagueIds)).orderBy(leagues.id).for('share');
  const scope = await tx.select({ id: seasons.id }).from(seasons)
    .where(inArray(seasons.id, affected.map(l => l.season))).orderBy(seasons.id).for('no key update');
  for (const { id } of scope) await refreshSeasonTotals(tx, id);
  for (const { id } of affected) await recomputeStandings(id, tx);
}

export async function setGameSeries(tx: Tx, ids: number[], seriesId: number | null, onlySeries?: number[]) {
  if (!ids.length) return 0;
  for (const id of [...new Set(ids)].sort((a, b) => a - b)) await lockScoringGame(tx, id);
  if (!onlySeries) {
    const found = await tx.select({ id: games.id }).from(games).where(inArray(games.id, ids))
      .orderBy(games.id).for('no key update');
    if (found.length !== new Set(ids).size) return null;
  }
  const updated = await tx.update(games).set({ playoffSeriesId: seriesId, updatedAt: new Date() })
    .where(and(
      inArray(games.id, ids),
      onlySeries && inArray(games.playoffSeriesId, onlySeries),
      sql`${games.playoffSeriesId} IS DISTINCT FROM ${seriesId}`,
    )).returning({ leagueId: games.leagueId, final: games.isFinalized });
  await refreshPlayoffTotals(tx, updated.filter(g => g.final).map(g => g.leagueId));
  return updated.length;
}

/** Hold the series rows until deletion, so a concurrent link cannot be
 * silently nulled by the foreign key after the affected games are read. */
export async function unlinkSeries(tx: Tx, scope: { bracket: number } | { series: number }) {
  const series = await tx.select({ id: playoffSeries.id }).from(playoffSeries)
    .where('bracket' in scope ? eq(playoffSeries.playoffsId, scope.bracket) : eq(playoffSeries.id, scope.series))
    .orderBy(playoffSeries.id).for('update');
  const ids = series.map(s => s.id);
  if (!ids.length) return;
  const linked = await tx.select({ id: games.id }).from(games).where(inArray(games.playoffSeriesId, ids));
  await setGameSeries(tx, linked.map(g => g.id), null, ids);
}
