-- D1 caps LIKE/GLOB patterns at 50 bytes ("LIKE or GLOB pattern too complex", found in the 2026-10-20 cutover
-- rehearsal). The 107-byte timestamp GLOB in 0002/0003/0004 therefore rejects EVERY insert into study_records,
-- notebook_study_settings and study_conversations on real D1 (node:sqlite in the tests has no such cap).
-- Same rule, split into three short patterns over fixed substrings (length = 27 still pins the whole value):
--   1-10 YYYY-MM-DD | 11-19 THH:MM:SS | 20-27 .ffffffZ
-- SQLite cannot alter a CHECK, so each table is rebuilt: rows are parked in a plain copy, the table is dropped
-- (taking its indexes and triggers) and recreated with the identical definition except the checks, then rows,
-- indexes and triggers come back verbatim from the live schema, in their original creation order.
-- The tables are empty on live D1 today (active_source is still 'supabase'); the copy keeps it safe regardless.

-- study_records
CREATE TABLE study_records__0014_rows AS SELECT * FROM study_records;
DROP TABLE study_records;
CREATE TABLE study_records (
  id TEXT PRIMARY KEY CHECK (length(id) = 36 AND id = lower(id)),
  user_id TEXT NOT NULL CHECK (length(user_id) > 0),
  record_type TEXT NOT NULL CHECK (record_type IN ('mistake', 'flashcard', 'history', 'notebook')),
  local_id TEXT NOT NULL CHECK (length(trim(local_id)) > 0 AND length(local_id) <= 256),
  subject TEXT CHECK (subject IS NULL OR length(subject) <= 80),
  payload TEXT NOT NULL CHECK (json_valid(payload) AND json_type(payload) = 'object'),
  payload_bytes INTEGER NOT NULL CHECK (payload_bytes BETWEEN 2 AND 102400),
  deleted_at TEXT CHECK (deleted_at IS NULL OR (length(deleted_at) = 27 AND substr(deleted_at, 1, 10) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND substr(deleted_at, 11, 9) GLOB 'T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]' AND substr(deleted_at, 20, 8) GLOB '.[0-9][0-9][0-9][0-9][0-9][0-9]Z')),
  updated_at TEXT NOT NULL CHECK (length(updated_at) = 27 AND substr(updated_at, 1, 10) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND substr(updated_at, 11, 9) GLOB 'T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]' AND substr(updated_at, 20, 8) GLOB '.[0-9][0-9][0-9][0-9][0-9][0-9]Z'),
  created_at TEXT NOT NULL CHECK (length(created_at) = 27 AND substr(created_at, 1, 10) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND substr(created_at, 11, 9) GLOB 'T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]' AND substr(created_at, 20, 8) GLOB '.[0-9][0-9][0-9][0-9][0-9][0-9]Z'),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1)
);
INSERT INTO study_records SELECT * FROM study_records__0014_rows;
DROP TABLE study_records__0014_rows;
CREATE UNIQUE INDEX study_records_user_local ON study_records (user_id, record_type, local_id);
CREATE INDEX study_records_user_id_cursor ON study_records (user_id, id);
CREATE INDEX study_records_user_updated ON study_records (user_id, updated_at DESC);
CREATE INDEX study_records_user_type_active ON study_records (user_id, record_type, updated_at DESC) WHERE deleted_at IS NULL;
CREATE TRIGGER study_records_identity_immutable
BEFORE UPDATE OF id, user_id, record_type, local_id ON study_records
WHEN NEW.id IS NOT OLD.id OR NEW.user_id IS NOT OLD.user_id
  OR NEW.record_type IS NOT OLD.record_type OR NEW.local_id IS NOT OLD.local_id
BEGIN
  SELECT RAISE(ABORT, 'study_records identity columns are immutable');
END;
CREATE TRIGGER study_records_type_limit
BEFORE INSERT ON study_records
WHEN (SELECT count(*) FROM study_records WHERE user_id = NEW.user_id AND record_type = NEW.record_type) >= 5000
  -- 与 Postgres 版一致：已存在的 local_id 走的是更新（upsert），满额时也放行。
  AND NOT EXISTS (SELECT 1 FROM study_records WHERE user_id = NEW.user_id AND record_type = NEW.record_type AND local_id = NEW.local_id)
BEGIN
  SELECT RAISE(ABORT, 'study_records per-user record limit reached');
END;
CREATE TRIGGER study_records_protect_mcp_review_version
BEFORE UPDATE ON study_records
WHEN OLD.record_type = 'flashcard'
  AND EXISTS (SELECT 1 FROM study_mcp_review_grants WHERE user_id = OLD.user_id AND card_id = OLD.local_id AND receipt IS NOT NULL)
  AND (NEW.updated_at < OLD.updated_at OR (NEW.updated_at = OLD.updated_at AND (
    NEW.payload IS NOT OLD.payload OR NEW.deleted_at IS NOT OLD.deleted_at OR NEW.subject IS NOT OLD.subject)))
BEGIN
  SELECT RAISE(IGNORE);
END;
CREATE TRIGGER study_records_fence_insert BEFORE INSERT ON study_records
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER study_records_fence_update BEFORE UPDATE ON study_records
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;

-- notebook_study_settings
CREATE TABLE notebook_study_settings__0014_rows AS SELECT * FROM notebook_study_settings;
DROP TABLE notebook_study_settings;
CREATE TABLE notebook_study_settings (
  user_id TEXT NOT NULL CHECK (length(user_id) > 0),
  notebook_id TEXT NOT NULL CHECK (
    length(notebook_id) BETWEEN 1 AND 256
    AND substr(notebook_id, 1, 1) GLOB '[A-Za-z0-9]'
    AND notebook_id NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  brief TEXT NOT NULL DEFAULT '' CHECK (length(brief) <= 500),
  updated_at TEXT NOT NULL CHECK (length(updated_at) = 27 AND substr(updated_at, 1, 10) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND substr(updated_at, 11, 9) GLOB 'T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]' AND substr(updated_at, 20, 8) GLOB '.[0-9][0-9][0-9][0-9][0-9][0-9]Z'),
  PRIMARY KEY (user_id, notebook_id)
);
INSERT INTO notebook_study_settings SELECT * FROM notebook_study_settings__0014_rows;
DROP TABLE notebook_study_settings__0014_rows;
CREATE TRIGGER notebook_study_settings_fence_insert BEFORE INSERT ON notebook_study_settings
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER notebook_study_settings_fence_update BEFORE UPDATE ON notebook_study_settings
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;

-- study_conversations
CREATE TABLE study_conversations__0014_rows AS SELECT * FROM study_conversations;
DROP TABLE study_conversations;
CREATE TABLE study_conversations (
  user_id TEXT NOT NULL CHECK (length(user_id) > 0),
  conversation_id TEXT NOT NULL CHECK (length(conversation_id) BETWEEN 1 AND 256),
  revision INTEGER NOT NULL CHECK (revision > 0),
  content_hash TEXT NOT NULL CHECK (length(content_hash) = 64 AND content_hash NOT GLOB '*[^a-f0-9]*'),
  object_key TEXT NOT NULL,
  image_mode TEXT NOT NULL CHECK (image_mode IN ('text', 'full')),
  updated_at TEXT NOT NULL CHECK (length(updated_at) = 27 AND substr(updated_at, 1, 10) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND substr(updated_at, 11, 9) GLOB 'T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]' AND substr(updated_at, 20, 8) GLOB '.[0-9][0-9][0-9][0-9][0-9][0-9]Z'),
  PRIMARY KEY (user_id, conversation_id)
);
INSERT INTO study_conversations SELECT * FROM study_conversations__0014_rows;
DROP TABLE study_conversations__0014_rows;
CREATE INDEX study_conversations_recent ON study_conversations (user_id, updated_at DESC, conversation_id);
CREATE TRIGGER study_conversations_fence_insert BEFORE INSERT ON study_conversations
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER study_conversations_fence_update BEFORE UPDATE ON study_conversations
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
