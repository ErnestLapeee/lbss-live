ALTER TABLE articles
  ADD COLUMN IF NOT EXISTS photo text,
  ADD COLUMN IF NOT EXISTS media_url varchar(2000),
  ADD COLUMN IF NOT EXISTS views bigint NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS site_traffic (
  day date NOT NULL,
  section varchar(32) NOT NULL,
  source varchar(32) NOT NULL,
  views integer NOT NULL DEFAULT 0,
  visits integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, section, source)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS article_likes (
  article_id integer NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  visitor uuid NOT NULL,
  PRIMARY KEY (article_id, visitor)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS article_comments (
  id serial PRIMARY KEY,
  article_id integer NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  name varchar(48) NOT NULL,
  message varchar(800) NOT NULL,
  approved boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS article_comments_post_idx ON article_comments(article_id, approved, id);
