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
CREATE INDEX IF NOT EXISTS game_stat_edits_game_idx ON game_stat_edits(game_id, id);
