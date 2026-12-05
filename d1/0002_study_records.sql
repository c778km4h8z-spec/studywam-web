-- 云备份记录（D1 / SQLite 方言），对应 supabase_cloud_backup.sql 与 supabase_cloud_backup_cas.sql
-- （docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md §1、§4，PR 2a）。可重复执行。
-- D1 没有 RLS：所有访问只经 Worker，每条查询都必须带 user_id（test/study-domain-store-contract.test.ts 守住）。
-- user_id 是 Supabase auth.users.id 的文本形式；D1 不能外键到 Supabase，删号和封禁清理由 Worker 显式删除（PR 2e）。
-- 时间统一存成定宽的 UTC 微秒字符串 YYYY-MM-DDTHH:MM:SS.ffffffZ（与 Postgres timestamptz 同精度），
--   相同时刻是相同字符串，字符串顺序就是时间顺序。
-- payload 存成 jsonb 键序的紧凑 JSON 文本；payload_bytes 是 Postgres 里 octet_length(payload::text) 的值，
--   由 Worker 按 jsonb 的打印格式算出（cloudflare/api/backup/d1Encoding.ts），100 KiB 上限按它判断。
-- revision 是 D1 独有的 CAS 版本号：每次写入加 1，条件更新只比较它。

CREATE TABLE IF NOT EXISTS study_records (
  id TEXT PRIMARY KEY CHECK (length(id) = 36 AND id = lower(id)),
  user_id TEXT NOT NULL CHECK (length(user_id) > 0),
  record_type TEXT NOT NULL CHECK (record_type IN ('mistake', 'flashcard', 'history', 'notebook')),
  local_id TEXT NOT NULL CHECK (length(trim(local_id)) > 0 AND length(local_id) <= 256),
  subject TEXT CHECK (subject IS NULL OR length(subject) <= 80),
  payload TEXT NOT NULL CHECK (json_valid(payload) AND json_type(payload) = 'object'),
  payload_bytes INTEGER NOT NULL CHECK (payload_bytes BETWEEN 2 AND 102400),
  deleted_at TEXT CHECK (deleted_at IS NULL OR (length(deleted_at) = 27 AND deleted_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9]Z')),
  updated_at TEXT NOT NULL CHECK (length(updated_at) = 27 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9]Z'),
  created_at TEXT NOT NULL CHECK (length(created_at) = 27 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9]Z'),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1)
);

CREATE UNIQUE INDEX IF NOT EXISTS study_records_user_local ON study_records (user_id, record_type, local_id);
-- 全量 / 游标拉取按不可变的 id 排序，与逻辑修改时间无关。
CREATE INDEX IF NOT EXISTS study_records_user_id_cursor ON study_records (user_id, id);
CREATE INDEX IF NOT EXISTS study_records_user_updated ON study_records (user_id, updated_at DESC);
-- 状态统计与历史修剪：按类型找有效记录。
CREATE INDEX IF NOT EXISTS study_records_user_type_active ON study_records (user_id, record_type, updated_at DESC) WHERE deleted_at IS NULL;

-- 记录身份不可变：冲突解决只改内容和时间，从不改 (id, user_id, record_type, local_id)。
CREATE TRIGGER IF NOT EXISTS study_records_identity_immutable
BEFORE UPDATE OF id, user_id, record_type, local_id ON study_records
WHEN NEW.id IS NOT OLD.id OR NEW.user_id IS NOT OLD.user_id
  OR NEW.record_type IS NOT OLD.record_type OR NEW.local_id IS NOT OLD.local_id
BEGIN
  SELECT RAISE(ABORT, 'study_records identity columns are immutable');
END;

-- 每个用户每种类型至多 5,000 条（墓碑也算）。Worker 的插入语句本身带条件，这个触发器是最后一道保护。
CREATE TRIGGER IF NOT EXISTS study_records_type_limit
BEFORE INSERT ON study_records
WHEN (SELECT count(*) FROM study_records WHERE user_id = NEW.user_id AND record_type = NEW.record_type) >= 5000
  -- 与 Postgres 版一致：已存在的 local_id 走的是更新（upsert），满额时也放行。
  AND NOT EXISTS (SELECT 1 FROM study_records WHERE user_id = NEW.user_id AND record_type = NEW.record_type AND local_id = NEW.local_id)
BEGIN
  SELECT RAISE(ABORT, 'study_records per-user record limit reached');
END;

CREATE TABLE IF NOT EXISTS study_backup_sync_state (
  user_id TEXT PRIMARY KEY CHECK (length(user_id) > 0),
  last_sync_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
