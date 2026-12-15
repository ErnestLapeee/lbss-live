-- Earlier deployments applied some DDL at startup or with push. Repair both
-- existing and empty databases without changing the order of historical entries.
ALTER TABLE player_game_pitching
  ADD COLUMN IF NOT EXISTS balls integer DEFAULT 0,
  ADD COLUMN IF NOT EXISTS strikes integer DEFAULT 0,
  ADD COLUMN IF NOT EXISTS first_pitch_strikes integer DEFAULT 0,
  ADD COLUMN IF NOT EXISTS first_pitch_total integer DEFAULT 0;
--> statement-breakpoint
ALTER TABLE player_season_pitching
  ADD COLUMN IF NOT EXISTS balls integer DEFAULT 0,
  ADD COLUMN IF NOT EXISTS strikes integer DEFAULT 0,
  ADD COLUMN IF NOT EXISTS first_pitch_strikes integer DEFAULT 0,
  ADD COLUMN IF NOT EXISTS first_pitch_total integer DEFAULT 0;
--> statement-breakpoint
ALTER TABLE games ADD COLUMN IF NOT EXISTS book_revision varchar(90) NOT NULL DEFAULT 'initial';
--> statement-breakpoint
ALTER TABLE "games" ADD COLUMN IF NOT EXISTS "umpire" varchar(200);
--> statement-breakpoint
ALTER TABLE "games" ADD COLUMN IF NOT EXISTS "official_scorer" varchar(200);
--> statement-breakpoint
-- Faster play-by-play and linescore queries: game + active rows + event order
CREATE INDEX IF NOT EXISTS "game_events_game_active_number_idx" ON "game_events" ("game_id", "is_deleted", "event_number");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS scoring_client_ops (
  game_id integer NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  client_op_id varchar(80) NOT NULL,
  created_at timestamptz DEFAULT now(),
  PRIMARY KEY (game_id, client_op_id)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS team_logos (
  team_id integer PRIMARY KEY REFERENCES teams(id) ON DELETE CASCADE,
  content_type varchar(40) NOT NULL,
  data bytea NOT NULL,
  updated_at timestamptz DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS game_stat_edits (
  id serial PRIMARY KEY,
  game_id integer NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  editor_id integer NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  reason varchar(240),
  changes jsonb NOT NULL,
  released_at timestamptz,
  released_by integer REFERENCES users(id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS game_stat_edits_game_idx ON game_stat_edits(game_id, id);
--> statement-breakpoint
ALTER TABLE seasons ADD COLUMN IF NOT EXISTS league_level varchar(20) NOT NULL DEFAULT 'adult';
--> statement-breakpoint
ALTER TABLE seasons ADD COLUMN IF NOT EXISTS youth_rules jsonb DEFAULT '{}'::jsonb;
--> statement-breakpoint
ALTER TABLE leagues ADD COLUMN IF NOT EXISTS coach_pitch boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS player_accolades (
  id serial PRIMARY KEY,
  player_id integer NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  season_id integer REFERENCES seasons(id) ON DELETE SET NULL,
  team_id integer REFERENCES teams(id) ON DELETE SET NULL,
  season_year integer NOT NULL,
  honor varchar(40) NOT NULL,
  label varchar(120),
  created_at timestamptz DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS player_accolades_player_id_idx ON player_accolades(player_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS stat_recompute_backups (
  id serial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by integer REFERENCES users(id),
  scope jsonb NOT NULL,
  payload jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS stat_recompute_audits (
  id serial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  user_id integer REFERENCES users(id),
  dry_run boolean NOT NULL,
  scope jsonb NOT NULL,
  totals_before jsonb NOT NULL,
  totals_after jsonb NOT NULL,
  backup_id integer
);
