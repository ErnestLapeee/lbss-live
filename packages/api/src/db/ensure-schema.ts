import { sql } from 'drizzle-orm';
import { db } from './index.js';

/**
 * Drizzle migrations are not always run on deploy (e.g. Railway).
 * Missing columns cause `SELECT` with the full Drizzle schema to 500 — e.g. public
 * `/games/:id/events` only touches `game_events`, while admin `GET /admin/scoring/:id/state`
 * also selects `game_lineups` including `exited_inning` / `exited_half` (migration 0009),
 * and backup export selects `games.umpire` / `games.official_scorer` (migration 0012).
 * All statements match the SQL migrations — safe to run repeatedly.
 */
export async function ensureOptionalSchemaColumns(): Promise<void> {
  await db.execute(
    sql`ALTER TABLE game_events ADD COLUMN IF NOT EXISTS batter_side varchar(1)`
  );
  await db.execute(
    sql`ALTER TABLE game_events ADD COLUMN IF NOT EXISTS runner_scored_reasons jsonb DEFAULT '[]'::jsonb`
  );

  await db.execute(
    sql`ALTER TABLE game_lineups ADD COLUMN IF NOT EXISTS exited_inning integer`
  );
  await db.execute(
    sql`ALTER TABLE game_lineups ADD COLUMN IF NOT EXISTS exited_half varchar(3)`
  );

  /** Migration 0013 — vacant batting-order rows (ejection); matches `0013_game_lineups_vacant_slots.sql`. */
  await db.execute(sql`ALTER TABLE game_lineups ALTER COLUMN player_id DROP NOT NULL`);
  await db.execute(sql`ALTER TABLE game_lineups ALTER COLUMN position DROP NOT NULL`);

  // Some deployments start the API before running migrations. Keep these
  // idempotent additions in sync with the forward repair in migration 0018.
  await db.execute(sql`ALTER TABLE player_game_pitching
    ADD COLUMN IF NOT EXISTS balls integer DEFAULT 0,
    ADD COLUMN IF NOT EXISTS strikes integer DEFAULT 0,
    ADD COLUMN IF NOT EXISTS first_pitch_strikes integer DEFAULT 0,
    ADD COLUMN IF NOT EXISTS first_pitch_total integer DEFAULT 0`);
  await db.execute(sql`ALTER TABLE player_season_pitching
    ADD COLUMN IF NOT EXISTS balls integer DEFAULT 0,
    ADD COLUMN IF NOT EXISTS strikes integer DEFAULT 0,
    ADD COLUMN IF NOT EXISTS first_pitch_strikes integer DEFAULT 0,
    ADD COLUMN IF NOT EXISTS first_pitch_total integer DEFAULT 0`);
  await db.execute(sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS book_revision varchar(90) NOT NULL DEFAULT 'initial'`);

  await db.execute(sql`ALTER TABLE players ADD COLUMN IF NOT EXISTS profile_views bigint NOT NULL DEFAULT 0`);

  // Match migration 0020 for hosts starting the API directly.
  await db.execute(sql`ALTER TABLE articles
    ADD COLUMN IF NOT EXISTS photo text,
    ADD COLUMN IF NOT EXISTS media_url varchar(2000),
    ADD COLUMN IF NOT EXISTS views bigint NOT NULL DEFAULT 0;`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS site_traffic (
    day date NOT NULL,
    section varchar(32) NOT NULL,
    source varchar(32) NOT NULL,
    views integer NOT NULL DEFAULT 0,
    visits integer NOT NULL DEFAULT 0,
    PRIMARY KEY (day, section, source)
  );`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS article_likes (
    article_id integer NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
    visitor uuid NOT NULL,
    PRIMARY KEY (article_id, visitor)
  );`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS article_comments (
    id serial PRIMARY KEY,
    article_id integer NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
    name varchar(48) NOT NULL,
    message varchar(800) NOT NULL,
    approved boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
  );`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS article_comments_post_idx ON article_comments(article_id, approved, id);`);

  // Match migration 0021 on deployments that start the API directly.
  await db.execute(sql`CREATE TABLE IF NOT EXISTS audience_daily (
    day date NOT NULL,
    country varchar(2) NOT NULL,
    source varchar(32) NOT NULL,
    section varchar(32) NOT NULL,
    target integer NOT NULL,
    detail varchar(32) NOT NULL,
    visits integer NOT NULL DEFAULT 0,
    views integer NOT NULL DEFAULT 0,
    opens integer NOT NULL DEFAULT 0,
    PRIMARY KEY (day, country, source, section, target, detail)
  );`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS audience_events (
    event uuid PRIMARY KEY,
    visit uuid NOT NULL,
    at_time timestamptz NOT NULL DEFAULT now(),
    country varchar(2) NOT NULL,
    source varchar(32) NOT NULL,
    device varchar(12) NOT NULL,
    section varchar(32) NOT NULL,
    target integer NOT NULL,
    detail varchar(32) NOT NULL,
    is_page boolean NOT NULL
  );`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS audience_events_time_idx ON audience_events(at_time);`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS audience_events_visit_idx ON audience_events(visit, at_time);`);

  await ensurePlayoffsTables();

  /** Migration 0012 — lineup / scoring officials on games row (backup export selects these). */
  await db.execute(sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS umpire varchar(200)`);
  await db.execute(sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS official_scorer varchar(200)`);

  /** Migration 0014 — linescore / PBP list queries by game + active + event order. */
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS game_events_game_active_number_idx ON game_events (game_id, is_deleted, event_number)`,
  );

  /** Uploaded club logos. The public site loads them from the API instead of an outside link. */
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS team_logos (
      team_id integer PRIMARY KEY REFERENCES teams(id) ON DELETE CASCADE,
      content_type varchar(40) NOT NULL,
      data bytea NOT NULL,
      updated_at timestamptz DEFAULT now()
    )
  `);

  /** Lets a phone retry a saved play without recording it twice. */
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS scoring_client_ops (
      game_id integer NOT NULL REFERENCES games(id) ON DELETE CASCADE,
      client_op_id varchar(80) NOT NULL,
      created_at timestamptz DEFAULT now(),
      PRIMARY KEY (game_id, client_op_id)
    )
  `);
}

/**
 * Playoffs tables (migration 0006) — if migrations never ran, admin `GET /playoffs` 500s with
 * undefined_table. Idempotent DDL aligned with `0006_playoffs.sql`.
 */
async function ensurePlayoffsTables(): Promise<void> {
  await db.execute(
    sql`ALTER TABLE seasons ADD COLUMN IF NOT EXISTS season_kind varchar(20) NOT NULL DEFAULT 'regular'`,
  );
  await db.execute(sql`ALTER TABLE seasons ADD COLUMN IF NOT EXISTS parent_season_id integer`);
  await db.execute(sql`ALTER TABLE seasons ADD COLUMN IF NOT EXISTS has_playoffs boolean DEFAULT false`);
  await db.execute(sql`ALTER TABLE seasons ADD COLUMN IF NOT EXISTS regular_season_games_per_team integer`);
  await db.execute(sql`ALTER TABLE seasons ADD COLUMN IF NOT EXISTS playoff_settings jsonb DEFAULT '{}'::jsonb`);
  await db.execute(
    sql`ALTER TABLE seasons ADD COLUMN IF NOT EXISTS league_level varchar(20) NOT NULL DEFAULT 'adult'`,
  );
  await db.execute(sql`ALTER TABLE seasons ADD COLUMN IF NOT EXISTS youth_rules jsonb DEFAULT '{}'::jsonb`);
  await db.execute(
    sql`ALTER TABLE leagues ADD COLUMN IF NOT EXISTS coach_pitch boolean NOT NULL DEFAULT false`,
  );

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS playoffs (
      id serial PRIMARY KEY,
      season_id integer NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
      name varchar(120) NOT NULL,
      is_active boolean DEFAULT true,
      config jsonb DEFAULT '{}'::jsonb,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS playoffs_season_id_idx ON playoffs(season_id)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS playoffs_active_idx ON playoffs(is_active)`);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS playoff_series (
      id serial PRIMARY KEY,
      playoffs_id integer NOT NULL REFERENCES playoffs(id) ON DELETE CASCADE,
      round_number integer NOT NULL,
      series_index integer NOT NULL,
      label varchar(120),
      higher_seed integer,
      lower_seed integer,
      higher_team_id integer REFERENCES teams(id),
      lower_team_id integer REFERENCES teams(id),
      best_of integer NOT NULL DEFAULT 1,
      winner_team_id integer REFERENCES teams(id),
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS playoff_series_playoffs_id_idx ON playoff_series(playoffs_id)`);
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS playoff_series_round_idx ON playoff_series(playoffs_id, round_number)`
  );

  await db.execute(
    sql`ALTER TABLE games ADD COLUMN IF NOT EXISTS playoff_series_id integer REFERENCES playoff_series(id) ON DELETE SET NULL`
  );
  await db.execute(sql`CREATE INDEX IF NOT EXISTS games_playoff_series_id_idx ON games(playoff_series_id)`);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS player_accolades (
      id serial PRIMARY KEY,
      player_id integer NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      season_id integer REFERENCES seasons(id) ON DELETE SET NULL,
      team_id integer REFERENCES teams(id) ON DELETE SET NULL,
      season_year integer NOT NULL,
      honor varchar(40) NOT NULL,
      label varchar(120),
      created_at timestamptz DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS player_accolades_player_id_idx ON player_accolades(player_id)`);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS stat_recompute_backups (
      id serial PRIMARY KEY,
      created_at timestamptz NOT NULL DEFAULT now(),
      created_by integer REFERENCES users(id),
      scope jsonb NOT NULL,
      payload jsonb NOT NULL
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS stat_recompute_audits (
      id serial PRIMARY KEY,
      created_at timestamptz NOT NULL DEFAULT now(),
      user_id integer REFERENCES users(id),
      dry_run boolean NOT NULL,
      scope jsonb NOT NULL,
      totals_before jsonb NOT NULL,
      totals_after jsonb NOT NULL,
      backup_id integer
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS game_stat_edits (
      id serial PRIMARY KEY,
      game_id integer NOT NULL REFERENCES games(id) ON DELETE CASCADE,
      editor_id integer NOT NULL REFERENCES users(id),
      created_at timestamptz NOT NULL DEFAULT now(),
      reason varchar(240),
      changes jsonb NOT NULL,
      released_at timestamptz,
      released_by integer REFERENCES users(id)
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS game_stat_edits_game_idx ON game_stat_edits(game_id, id)`);
}

/** @deprecated Use ensureOptionalSchemaColumns */
export async function ensureGameEventsBatterSideColumn(): Promise<void> {
  await ensureOptionalSchemaColumns();
}
