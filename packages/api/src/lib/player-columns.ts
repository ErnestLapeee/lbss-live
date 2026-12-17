import { sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { rowsFromExecute } from './pg-result.js';

const COLUMN_FLAGS_TTL_MS = 5 * 60 * 1000;

type PlayerRouteColumnFlags = {
  gamesHavePlayoffSeriesId: boolean;
  gameEventsHaveBatterSide: boolean;
};

let playerRouteColumnFlags: PlayerRouteColumnFlags | null = null;
let playerRouteColumnFlagsCachedAt = 0;

async function getPlayerRouteColumnFlags(): Promise<PlayerRouteColumnFlags> {
  const now = Date.now();
  if (playerRouteColumnFlags && now - playerRouteColumnFlagsCachedAt < COLUMN_FLAGS_TTL_MS) {
    return playerRouteColumnFlags;
  }

  let flags: PlayerRouteColumnFlags = {
    gamesHavePlayoffSeriesId: false,
    gameEventsHaveBatterSide: false,
  };
  try {
    const rows = await db.execute(sql`
      select table_name, column_name
      from information_schema.columns
      where table_schema = 'public'
        and (
          (table_name = 'games' and column_name = 'playoff_series_id')
          or (table_name = 'game_events' and column_name = 'batter_side')
        )
    `);
    const columns = new Set(
      rowsFromExecute<Record<string, unknown>>(rows)
        .map((row) => `${String(row.table_name ?? '')}.${String(row.column_name ?? '')}`),
    );
    flags = {
      gamesHavePlayoffSeriesId: columns.has('games.playoff_series_id'),
      gameEventsHaveBatterSide: columns.has('game_events.batter_side'),
    };
  } catch {
    flags = {
      gamesHavePlayoffSeriesId: false,
      gameEventsHaveBatterSide: false,
    };
  }

  playerRouteColumnFlags = flags;
  playerRouteColumnFlagsCachedAt = now;
  return flags;
}

export async function gamesHavePlayoffSeriesId(): Promise<boolean> {
  return (await getPlayerRouteColumnFlags()).gamesHavePlayoffSeriesId;
}

/** Migration 0010 — when not applied, platoon SQL must not reference ge.batter_side. */
export async function gameEventsHasBatterSideColumn(): Promise<boolean> {
  return (await getPlayerRouteColumnFlags()).gameEventsHaveBatterSide;
}
