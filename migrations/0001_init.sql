-- ULTIMATE SOCIAL DOWNLOADER BOT — initial schema.
-- Idempotent: every statement uses IF NOT EXISTS so re-running is safe.
-- All timestamps are UNIX epoch seconds (UTC).

CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id     INTEGER NOT NULL UNIQUE,
  username        TEXT,
  first_name      TEXT,
  language        TEXT    NOT NULL DEFAULT 'ar',
  is_banned       INTEGER NOT NULL DEFAULT 0 CHECK (is_banned IN (0, 1)),
  ban_reason      TEXT,
  bot_blocked     INTEGER NOT NULL DEFAULT 0 CHECK (bot_blocked IN (0, 1)),
  created_at      INTEGER NOT NULL,
  last_active_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_created_at ON users (created_at);
CREATE INDEX IF NOT EXISTS idx_users_last_active ON users (last_active_at);
CREATE INDEX IF NOT EXISTS idx_users_username ON users (username COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS user_notes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  admin_id    INTEGER NOT NULL,
  note        TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_notes_user ON user_notes (user_id, created_at);

CREATE TABLE IF NOT EXISTS admins (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id  INTEGER NOT NULL UNIQUE,
  role         TEXT    NOT NULL CHECK (role IN ('owner', 'admin', 'moderator', 'support')),
  permissions  TEXT,            -- optional JSON array of extra permissions
  added_by     INTEGER,
  created_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS channels (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id          INTEGER NOT NULL UNIQUE,
  title            TEXT    NOT NULL,
  invite_url       TEXT    NOT NULL,
  is_active        INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  position         INTEGER NOT NULL DEFAULT 0,
  bot_ok           INTEGER CHECK (bot_ok IN (0, 1)),   -- NULL = never checked
  last_error       TEXT,
  last_checked_at  INTEGER,
  created_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_channels_active_pos ON channels (is_active, position);

CREATE TABLE IF NOT EXISTS downloads (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id            INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  chat_id            INTEGER NOT NULL,
  status_message_id  INTEGER,
  platform           TEXT,
  source_url         TEXT    NOT NULL,   -- sanitized: no credentials, fragments or tracking params
  media_type         TEXT,
  status             TEXT    NOT NULL DEFAULT 'RECEIVED'
                     CHECK (status IN ('RECEIVED','VALIDATING','PROCESSING','READY','SENDING','COMPLETED','FAILED','EXPIRED')),
  metadata           TEXT,               -- JSON MediaInfo produced by the analysis step
  selected_format    TEXT,
  file_size          INTEGER,
  error_code         TEXT,
  attempts           INTEGER NOT NULL DEFAULT 0,
  processing_ms      INTEGER,
  dedupe_key         TEXT    NOT NULL,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  completed_at       INTEGER,
  expires_at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_downloads_user ON downloads (user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_downloads_status ON downloads (status, updated_at);
CREATE INDEX IF NOT EXISTS idx_downloads_platform ON downloads (platform, created_at);
CREATE INDEX IF NOT EXISTS idx_downloads_created ON downloads (created_at);
-- Prevents duplicate in-flight jobs for the same user+link, even under concurrent requests.
CREATE UNIQUE INDEX IF NOT EXISTS uq_downloads_active_dedupe ON downloads (dedupe_key)
  WHERE status IN ('RECEIVED','VALIDATING','PROCESSING','READY','SENDING');

CREATE TABLE IF NOT EXISTS download_cache (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  cache_key   TEXT    NOT NULL UNIQUE,
  metadata    TEXT    NOT NULL,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_download_cache_expires ON download_cache (expires_at);

CREATE TABLE IF NOT EXISTS pending_requests (
  user_id     INTEGER PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  chat_id     INTEGER NOT NULL,
  url         TEXT    NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS broadcasts (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id         INTEGER NOT NULL,
  message_type     TEXT    NOT NULL
                   CHECK (message_type IN ('text','photo','video','buttons','update','maintenance','important')),
  message_content  TEXT    NOT NULL,   -- JSON (see BroadcastContent)
  status           TEXT    NOT NULL DEFAULT 'RUNNING'
                   CHECK (status IN ('RUNNING','COMPLETED','CANCELLED','FAILED')),
  total_targets    INTEGER NOT NULL DEFAULT 0,
  success_count    INTEGER NOT NULL DEFAULT 0,
  failure_count    INTEGER NOT NULL DEFAULT 0,
  blocked_count    INTEGER NOT NULL DEFAULT 0,
  next_run_at      INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL,
  completed_at     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_broadcasts_status ON broadcasts (status, next_run_at);

CREATE TABLE IF NOT EXISTS broadcast_recipients (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  broadcast_id  INTEGER NOT NULL REFERENCES broadcasts (id) ON DELETE CASCADE,
  user_id       INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  status        TEXT    NOT NULL DEFAULT 'PENDING'
                CHECK (status IN ('PENDING','SENDING','SENT','FAILED','BLOCKED')),
  error_code    TEXT,
  sent_at       INTEGER,
  UNIQUE (broadcast_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_bcr_status ON broadcast_recipients (broadcast_id, status);

CREATE TABLE IF NOT EXISTS settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS system_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  level       TEXT    NOT NULL CHECK (level IN ('debug','info','warn','error')),
  event       TEXT    NOT NULL,
  details     TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_system_logs_level ON system_logs (level, created_at);

CREATE TABLE IF NOT EXISTS admin_state (
  telegram_id  INTEGER PRIMARY KEY,
  state        TEXT    NOT NULL,
  data         TEXT,
  updated_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS processed_updates (
  update_id    INTEGER PRIMARY KEY,
  received_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_processed_updates_time ON processed_updates (received_at);

CREATE TABLE IF NOT EXISTS rate_limits (
  key           TEXT PRIMARY KEY,
  count         INTEGER NOT NULL,
  window_start  INTEGER NOT NULL
);
