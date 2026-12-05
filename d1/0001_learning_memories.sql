-- 学习记忆（D1 / SQLite 方言），与 supabase_learning_memory.sql 的表逐条对应（docs/D1_MIGRATION_PLAN.md §4 第 1 批）。
-- 可重复执行。D1 没有 RLS：所有访问只经 Worker，每条查询都必须带 user_id（test/memory-store-contract.test.ts 守住）。
-- user_id 对应 Supabase auth.users.id（文本形式的 UUID）；D1 不能外键到 Supabase，删号由 Worker 显式删除（第 2 批）。
-- 时间统一是 UTC 的 ISO 8601 字符串（YYYY-MM-DDTHH:MM:SS.sssZ），可以直接按字符串比较大小。
-- evidence 存成 TEXT 形式的 JSON 数组（至多 5 项）。

CREATE TABLE IF NOT EXISTS learning_memories (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL CHECK (length(user_id) > 0),
  source TEXT NOT NULL CHECK (source IN ('ai', 'user')),
  kind TEXT NOT NULL CHECK (kind IN ('preference', 'goal', 'background', 'misconception', 'other')),
  subject TEXT CHECK (subject IS NULL OR subject IN ('math', 'physics', 'chemistry', 'biology', 'general')),
  content TEXT,
  evidence TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(evidence) AND json_type(evidence) = 'array' AND json_array_length(evidence) <= 5),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted')),
  deleted_by TEXT CHECK (deleted_by IS NULL OR deleted_by IN ('user', 'ai', 'undo')),
  fingerprint TEXT NOT NULL CHECK (length(fingerprint) = 64 AND fingerprint NOT GLOB '*[^a-f0-9]*'),
  previous_content TEXT,
  previous_fingerprint TEXT CHECK (
    previous_fingerprint IS NULL
    OR (length(previous_fingerprint) = 64 AND previous_fingerprint NOT GLOB '*[^a-f0-9]*')
  ),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deleted_at TEXT,
  last_used_at TEXT,
  -- 有效记录必须有 1–200 字内容；墓碑在保留期后可以清空内容，只留指纹防止复活。
  CONSTRAINT learning_memories_active_content CHECK (
    status = 'deleted' OR (content IS NOT NULL AND length(content) BETWEEN 1 AND 200)
  ),
  CONSTRAINT learning_memories_deleted_state CHECK (
    (status = 'active' AND deleted_at IS NULL AND deleted_by IS NULL)
    OR (status = 'deleted' AND deleted_at IS NOT NULL AND deleted_by IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS learning_memories_user_status ON learning_memories (user_id, status);
CREATE INDEX IF NOT EXISTS learning_memories_user_fingerprint ON learning_memories (user_id, fingerprint);
-- Postgres 版靠按用户串行的咨询锁防止重复；D1 没有锁，所以让数据库本身保证：同一用户的有效指纹唯一。
CREATE UNIQUE INDEX IF NOT EXISTS learning_memories_user_active_fingerprint
  ON learning_memories (user_id, fingerprint) WHERE status = 'active';
-- 墓碑清理按 deleted_at 扫描。
CREATE INDEX IF NOT EXISTS learning_memories_tombstones ON learning_memories (deleted_at) WHERE status = 'deleted';
