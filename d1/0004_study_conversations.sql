-- 完整对话目录（D1 / SQLite 方言），对应 supabase_conversations.sql、supabase_notebook_study.sql 的 placement 表
-- 与 supabase_conversation_search_metadata.sql（docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md §2，PR 2b-2）。
-- 可重复执行；需先执行 0002、0003。对话正文和图片仍在 R2，这里只存服务端确认过的指针、回执和附属信息。
-- 一次提交 = 一个 D1 batch（一个事务）：正文指针 CAS、操作回执、书本 placement、搜索元数据同成同败
-- （cloudflare/api/studyDomain/conversations.ts）。

CREATE TABLE IF NOT EXISTS study_conversations (
  user_id TEXT NOT NULL CHECK (length(user_id) > 0),
  conversation_id TEXT NOT NULL CHECK (length(conversation_id) BETWEEN 1 AND 256),
  revision INTEGER NOT NULL CHECK (revision > 0),
  content_hash TEXT NOT NULL CHECK (length(content_hash) = 64 AND content_hash NOT GLOB '*[^a-f0-9]*'),
  object_key TEXT NOT NULL,
  image_mode TEXT NOT NULL CHECK (image_mode IN ('text', 'full')),
  updated_at TEXT NOT NULL CHECK (length(updated_at) = 27 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9]Z'),
  PRIMARY KEY (user_id, conversation_id)
);
CREATE INDEX IF NOT EXISTS study_conversations_recent ON study_conversations (user_id, updated_at DESC, conversation_id);

-- 同一 operation_id 重放只返回原回执；同一 id 换了内容是错误（operation_reused）。
CREATE TABLE IF NOT EXISTS study_conversation_receipts (
  user_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  operation_id TEXT NOT NULL CHECK (length(operation_id) = 64 AND operation_id NOT GLOB '*[^a-f0-9]*'),
  content_hash TEXT NOT NULL,
  revision INTEGER NOT NULL,
  PRIMARY KEY (user_id, conversation_id, operation_id)
);

-- 会话属于哪本书、哪种学习模式；不放进不可变的 R2 正文，旧客户端的哈希回执因此不变。书本删除后保留，历史仍能认出它。
CREATE TABLE IF NOT EXISTS notebook_study_conversation_placement (
  user_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  notebook_id TEXT CHECK (notebook_id IS NULL OR (
    length(notebook_id) BETWEEN 1 AND 256
    AND substr(notebook_id, 1, 1) GLOB '[A-Za-z0-9]'
    AND notebook_id NOT GLOB '*[^A-Za-z0-9._:-]*'
  )),
  study_mode TEXT CHECK (study_mode IS NULL OR study_mode IN ('preview', 'learn', 'review', 'practice', 'ask')),
  revision INTEGER NOT NULL CHECK (revision > 0),
  PRIMARY KEY (user_id, conversation_id)
);

-- 联网搜索的来源等附属信息，按消息哈希对应到正文里的消息。
CREATE TABLE IF NOT EXISTS study_conversation_search_metadata (
  user_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  metadata TEXT NOT NULL CHECK (
    json_valid(metadata) AND json_type(metadata) = 'object'
    AND json_extract(metadata, '$.schemaVersion') = 1 AND json_type(metadata, '$.schemaVersion') = 'integer'
    AND json_type(metadata, '$.entries') = 'array'
  ),
  PRIMARY KEY (user_id, conversation_id)
);

-- 事务内的条件中止。D1 的 batch 里，条件 UPDATE 影响 0 行不会自动回滚，必须在同一事务里报错：
--   INSERT INTO study_batch_abort(reason) SELECT 'cas_miss' WHERE changes() <> 1;
-- 条件成立时什么也不插入；不成立时触发器按原因 RAISE，整个 batch 回滚。原因清单只在这一个触发器里，
-- 以后新增原因时用新的迁移 DROP 后重建它（SQLite 同一事件的多个触发器执行顺序不可依赖，所以只用一个）。
CREATE VIEW IF NOT EXISTS study_batch_abort AS SELECT NULL AS reason WHERE 0;
DROP TRIGGER IF EXISTS study_batch_abort_raise;
CREATE TRIGGER study_batch_abort_raise INSTEAD OF INSERT ON study_batch_abort
BEGIN
  SELECT CASE NEW.reason
    WHEN 'cas_miss' THEN RAISE(ABORT, 'cas_miss')
    WHEN 'notebook_not_found' THEN RAISE(ABORT, 'notebook_not_found')
    ELSE RAISE(ABORT, 'batch_abort')
  END;
END;
