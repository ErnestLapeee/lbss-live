CREATE TABLE IF NOT EXISTS audience_daily (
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
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS audience_events (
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
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS audience_events_time_idx ON audience_events(at_time);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS audience_events_visit_idx ON audience_events(visit, at_time);
