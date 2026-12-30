-- Additive only. Compatible with Supabase Postgres (no extensions required beyond pgcrypto's gen_random_uuid, built in since PG13).
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  password_hash text NOT NULL,
  display_name text NOT NULL DEFAULT '',
  role text NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  language_pref text,
  genre_prefs text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_key ON users (lower(email));

CREATE TABLE IF NOT EXISTS taxonomy (
  kind text NOT NULL CHECK (kind IN ('language', 'genre', 'category')),
  name text NOT NULL,
  PRIMARY KEY (kind, name)
);

CREATE TABLE IF NOT EXISTS titles (
  id text PRIMARY KEY,
  type text NOT NULL CHECK (type IN ('movie', 'series')),
  title text NOT NULL,
  language text NOT NULL,
  genres text[] NOT NULL DEFAULT '{}',
  categories text[] NOT NULL DEFAULT '{}',
  year int,
  release_date date,
  rating numeric(3,1) NOT NULL DEFAULT 0,
  runtime_minutes int,
  duration text,
  description text NOT NULL DEFAULT '',
  poster text,
  backdrop text,
  popularity numeric NOT NULL DEFAULT 0,
  extra jsonb NOT NULL DEFAULT '{}',
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'seed', 'tmdb')),
  external_id text,
  locked boolean NOT NULL DEFAULT false, -- true once an admin edited it: sync must not overwrite
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'unpublished', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS titles_external_key ON titles (source, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS titles_dup_idx ON titles (lower(title), year, type);
CREATE INDEX IF NOT EXISTS titles_listing_idx ON titles (status, type, language, year);
CREATE INDEX IF NOT EXISTS titles_genres_gin ON titles USING gin (genres);

CREATE TABLE IF NOT EXISTS video_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title_id text NOT NULL REFERENCES titles(id),
  kind text NOT NULL CHECK (kind IN ('file', 'hls', 'subtitle')),
  label text NOT NULL DEFAULT '',         -- e.g. "1080p" or subtitle language
  storage_path text,                       -- file path inside MEDIA_DIR (private)
  external_url text,                       -- https .m3u8 for kind=hls
  mime text,
  size_bytes bigint,
  sha256 text,
  status text NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'validated', 'failed')),
  license_note text NOT NULL,              -- proof of authorisation, required
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS video_assets_sha_key ON video_assets (sha256) WHERE sha256 IS NOT NULL AND kind = 'file';
CREATE INDEX IF NOT EXISTS video_assets_title_idx ON video_assets (title_id, status);

CREATE TABLE IF NOT EXISTS watchlist (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title_id text NOT NULL REFERENCES titles(id),
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, title_id)
);

CREATE TABLE IF NOT EXISTS watch_history (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title_id text NOT NULL REFERENCES titles(id),
  position_seconds real NOT NULL DEFAULT 0,
  duration_seconds real NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, title_id)
);
CREATE INDEX IF NOT EXISTS watch_history_recent ON watch_history (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS sync_logs (
  id bigserial PRIMARY KEY,
  trigger text NOT NULL DEFAULT 'schedule',
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'success', 'partial', 'failed', 'skipped')),
  fetched int NOT NULL DEFAULT 0,
  created int NOT NULL DEFAULT 0,
  updated int NOT NULL DEFAULT 0,
  duplicates int NOT NULL DEFAULT 0,
  published int NOT NULL DEFAULT 0,
  failed int NOT NULL DEFAULT 0,
  message text
);
CREATE TABLE IF NOT EXISTS sync_failures (
  id bigserial PRIMARY KEY,
  log_id bigint REFERENCES sync_logs(id),
  external_id text,
  message text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS playback_errors (
  id bigserial PRIMARY KEY,
  title_id text,
  user_id uuid,
  message text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO taxonomy (kind, name) VALUES
 ('language','Tamil'),('language','Telugu'),('language','Malayalam'),('language','Hindi'),('language','English'),
 ('genre','Action'),('genre','Comedy'),('genre','Drama'),('genre','Thriller'),('genre','Romance'),('genre','Horror'),('genre','Sci-Fi'),('genre','Crime'),('genre','Mystery'),('genre','Fantasy'),('genre','Family'),('genre','Animation'),('genre','Documentary'),('genre','Political'),('genre','Adventure'),('genre','History'),('genre','Music'),('genre','War'),('genre','Western')
ON CONFLICT DO NOTHING;
