import { getTableColumns, sql, type SQL } from 'drizzle-orm';
import type { db } from '../db/index.js';
import {
  playerGameBatting, playerGamePitching, playerGameFielding,
  playerSeasonBatting, playerSeasonPitching, playerSeasonFielding,
  type StatEditChange,
} from '../db/schema/index.js';
import { seasonTotalQueries, type GameLines } from './finalize-game.js';

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export const categories = ['batting', 'pitching', 'fielding'] as const;
type Kind = typeof categories[number];
const gameTables = { batting: playerGameBatting, pitching: playerGamePitching, fielding: playerGameFielding };
const seasonTables = { batting: playerSeasonBatting, pitching: playerSeasonPitching, fielding: playerSeasonFielding };

type Total = { playerId: number | null; teamId: number; stats: Record<string, number | null> };
export type Totals = Record<Kind, Total[]>;
export type Change = StatEditChange & { gameId: number };

// Convert the proposed rows to Postgres column names. A typed recordset lets
// the normal aggregation run in a read-only transaction without using IDs.
function proposedRows(kind: Kind, rows: GameLines[Kind]): SQL {
  const table = gameTables[kind];
  const columns = Object.entries(getTableColumns(table));
  const records = rows.map((row: Record<string, unknown>) =>
    Object.fromEntries(columns.map(([key, col]) => [col.name, row[key]])));
  return sql`jsonb_populate_recordset(NULL::${table}, ${JSON.stringify(records)}::jsonb)`;
}

async function aggregate(tx: Tx, seasonId: number, kind: Kind, byTeam: boolean, source?: SQL): Promise<Total[]> {
  const query = seasonTotalQueries[kind];
  const result = await tx.execute<{ data: Record<string, number | null> }>(sql`
    WITH totals (${query.columns}) AS (${query.select(seasonId, source, byTeam)})
    SELECT to_jsonb(totals) - 'last_computed_at' AS data FROM totals ORDER BY team_id, player_id
  `);
  const columns = Object.entries(getTableColumns(seasonTables[kind]));
  return result.map(({ data }) => {
    const row = Object.fromEntries(columns.map(([key, column]) => [key, data[column.name]]));
    return total(row);
  });
}

function total(row: Record<string, unknown>): Total {
  const { id, seasonId, lastComputedAt, playerId, teamId, ...values } = row;
  return { playerId: playerId == null ? null : Number(playerId), teamId: Number(teamId),
    stats: Object.fromEntries(Object.entries(values).map(([field, value]) => [field, value == null ? null : Number(value)])) };
}

export function storedTotals(stored: Record<Kind, Record<string, unknown>[]>): Totals {
  return {
    batting: stored.batting.map(total),
    pitching: stored.pitching.map(total),
    fielding: stored.fielding.map(total),
  };
}

export async function compareTotals(tx: Tx, seasonId: number, stored: Totals, proposed: GameLines) {
  const before = { players: stored, teams: {} as Totals };
  const after = { players: {} as Totals, teams: {} as Totals };
  for (const kind of categories) {
    // Teams have no season table. Roll up their actual game lines, counting
    // distinct games, converting innings to outs and recomputing all rates.
    const source = proposedRows(kind, proposed[kind]);
    before.teams[kind] = await aggregate(tx, seasonId, kind, true);
    after.players[kind] = await aggregate(tx, seasonId, kind, false, source);
    after.teams[kind] = await aggregate(tx, seasonId, kind, true, source);
  }
  return { before, after };
}

export function gameChanges(gameId: number, before: GameLines, after: GameLines): Change[] {
  const changes: Change[] = [];
  for (const kind of categories) {
    const fields = Object.keys(getTableColumns(gameTables[kind]))
      .filter(field => !['id', 'gameId', 'playerId', 'teamId'].includes(field));
    const rows = new Map<string, { playerId: number; teamId: number;
      before?: Record<string, unknown>; after?: Record<string, unknown> }>();
    for (const [side, lines] of [['before', before], ['after', after]] as const) {
      for (const row of lines[kind]) {
        const { playerId, teamId } = row;
        const key = teamId + ':' + playerId;
        rows.set(key, { ...rows.get(key), playerId, teamId, [side]: row });
      }
    }
    for (const row of rows.values()) {
      const { playerId, teamId } = row;
      for (const field of fields) {
        const from = (row.before?.[field] ?? null) as Change['before'];
        const to = (row.after?.[field] ?? null) as Change['after'];
        if (from !== to) changes.push({ gameId, kind, teamId, playerId, field, before: from, after: to });
      }
    }
  }
  return changes;
}
