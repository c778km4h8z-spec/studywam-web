-- 书本资料与 R2 生命周期（D1 / SQLite 方言），对应 supabase_notebook_materials.sql
-- （docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md §1、§2，PR 2c）。可重复执行；需先执行 0002、0004（中止视图）。
-- 资料文件仍在 R2，这里只存元数据、计入配额的对象记录、留存标记和删号后的迟到清扫。
-- 账号、管理员和套餐在 Supabase：「能不能写」由 Worker 只读查询后传入（cloudflare/api/studyDomain/materials.ts）。
-- revision 是 D1 独有的版本号：每次改动资料行都加 1，多步操作在 batch 里按它复核，相当于 Postgres 的按用户咨询锁。

CREATE TABLE IF NOT EXISTS notebook_materials (
  id TEXT PRIMARY KEY CHECK (length(id) = 36 AND id = lower(id)),
  user_id TEXT NOT NULL CHECK (length(user_id) > 0),
  notebook_id TEXT NOT NULL,
  section_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('pdf', 'image', 'note')),
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 60),
  byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND 52428800),
  page_count INTEGER NOT NULL CHECK (page_count BETWEEN 1 AND 300),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^a-f0-9]*'),
  content_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'uploaded', 'extracting', 'ready', 'failed', 'deleting')),
  original_key TEXT,
  pages_key TEXT,
  outline TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(outline) AND json_type(outline) = 'array'),
  text_tokens INTEGER NOT NULL DEFAULT 0 CHECK (text_tokens >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1)
);
CREATE UNIQUE INDEX IF NOT EXISTS notebook_materials_book_hash_idx ON notebook_materials (user_id, notebook_id, sha256) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS notebook_materials_user_book_idx ON notebook_materials (user_id, notebook_id, created_at) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS notebook_materials_unfinished_idx ON notebook_materials (updated_at) WHERE deleted_at IS NULL AND status IN ('pending', 'deleting');
CREATE INDEX IF NOT EXISTS notebook_materials_tombstone_idx ON notebook_materials (deleted_at) WHERE deleted_at IS NOT NULL;

-- 原件、文字页和扫描页（包括还没确认的写入）都计入 2 GiB；对象按内容寻址，不会覆盖仍被引用的字节。
CREATE TABLE IF NOT EXISTS notebook_material_assets (
  user_id TEXT NOT NULL CHECK (length(user_id) > 0),
  material_id TEXT NOT NULL REFERENCES notebook_materials (id) ON DELETE CASCADE,
  part TEXT NOT NULL CHECK (part IN ('original', 'pages') OR part GLOB 'scan-[1-9]' OR part GLOB 'scan-[1-9][0-9]' OR part GLOB 'scan-[1-9][0-9][0-9]'),
  object_key TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^a-f0-9]*'),
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'deleting')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notebook_material_assets_user_idx ON notebook_material_assets (user_id);
CREATE INDEX IF NOT EXISTS notebook_material_assets_material_idx ON notebook_material_assets (material_id, part);
CREATE INDEX IF NOT EXISTS notebook_material_assets_updated_idx ON notebook_material_assets (updated_at);

-- 失去 Max / 永久 / 开发者权益的首次观察时间；重新获得权益时清空。90 天计时从这里开始。
CREATE TABLE IF NOT EXISTS notebook_material_retention (
  user_id TEXT PRIMARY KEY CHECK (length(user_id) > 0),
  access_lost_at TEXT,
  updated_at TEXT NOT NULL
);

-- 故意没有和账号关联：注销后迟到的上传也能被清扫。
CREATE TABLE IF NOT EXISTS notebook_material_account_sweeps (
  user_id TEXT PRIMARY KEY CHECK (length(user_id) > 0),
  not_before TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notebook_material_account_sweeps_due_idx ON notebook_material_account_sweeps (not_before);

-- 中止原因新增 material_quota（移动资料时超过 20 份或有重复）。触发器整体重建，原因清单只在这一处。
DROP TRIGGER IF EXISTS study_batch_abort_raise;
CREATE TRIGGER study_batch_abort_raise INSTEAD OF INSERT ON study_batch_abort
BEGIN
  SELECT CASE NEW.reason
    WHEN 'cas_miss' THEN RAISE(ABORT, 'cas_miss')
    WHEN 'notebook_not_found' THEN RAISE(ABORT, 'notebook_not_found')
    WHEN 'material_quota' THEN RAISE(ABORT, 'material_quota')
    ELSE RAISE(ABORT, 'batch_abort')
  END;
END;
