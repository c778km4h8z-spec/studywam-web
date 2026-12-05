-- MCP 写回回执与复习卡授权（D1 / SQLite 方言），对应 supabase_mcp_learning_writes.sql 与 supabase_mcp_review_widgets.sql
-- （docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md §2，PR 2b-3）。可重复执行；需先执行 0002、0004（中止视图）。
-- 回执里不存学生内容；授权只存 token 的哈希，明文 token 不入库。
-- 记录写入和回执在同一个 batch 里提交（cloudflare/api/studyDomain/mcp.ts）。

CREATE TABLE IF NOT EXISTS study_mcp_learning_writes (
  user_id TEXT NOT NULL CHECK (length(user_id) > 0),
  operation_id TEXT NOT NULL,
  input_hash TEXT NOT NULL CHECK (length(input_hash) = 64 AND input_hash NOT GLOB '*[^a-f0-9]*'),
  receipt TEXT NOT NULL CHECK (json_valid(receipt) AND json_type(receipt) = 'object'),
  PRIMARY KEY (user_id, operation_id)
);

CREATE TABLE IF NOT EXISTS study_mcp_review_grants (
  user_id TEXT NOT NULL CHECK (length(user_id) > 0),
  operation_id TEXT NOT NULL CHECK (length(operation_id) BETWEEN 16 AND 80 AND operation_id NOT GLOB '*[^A-Za-z0-9_-]*'),
  client_id TEXT NOT NULL CHECK (length(client_id) BETWEEN 1 AND 2048),
  card_id TEXT NOT NULL CHECK (
    length(card_id) BETWEEN 1 AND 256 AND substr(card_id, 1, 1) GLOB '[A-Za-z0-9]' AND card_id NOT GLOB '*[^A-Za-z0-9._:-]*'
  ),
  expected_updated_at TEXT NOT NULL CHECK (length(expected_updated_at) = 27),
  tz TEXT NOT NULL,
  choice TEXT NOT NULL CHECK (choice IN ('know', 'again')),
  token_hash TEXT NOT NULL CHECK (length(token_hash) = 64 AND token_hash NOT GLOB '*[^a-f0-9]*'),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL CHECK (length(expires_at) = 27),
  receipt TEXT CHECK (receipt IS NULL OR (json_valid(receipt) AND json_type(receipt) = 'object')),
  PRIMARY KEY (user_id, operation_id)
);
CREATE INDEX IF NOT EXISTS study_mcp_review_grants_card_receipt ON study_mcp_review_grants (user_id, card_id) WHERE receipt IS NOT NULL;

-- 评分保护（对应 protect_mcp_review_version 触发器）：被复习卡评过分的卡片，浏览器同步不能用更旧、
-- 或时间相同但内容不同的版本覆盖它。和 Postgres 返回 null 一样静默跳过这一行（RAISE(IGNORE)），
-- 调用方看到 0 行受影响，按冲突重读。
DROP TRIGGER IF EXISTS study_records_protect_mcp_review_version;
CREATE TRIGGER study_records_protect_mcp_review_version
BEFORE UPDATE ON study_records
WHEN OLD.record_type = 'flashcard'
  AND EXISTS (SELECT 1 FROM study_mcp_review_grants WHERE user_id = OLD.user_id AND card_id = OLD.local_id AND receipt IS NOT NULL)
  AND (NEW.updated_at < OLD.updated_at OR (NEW.updated_at = OLD.updated_at AND (
    NEW.payload IS NOT OLD.payload OR NEW.deleted_at IS NOT OLD.deleted_at OR NEW.subject IS NOT OLD.subject)))
BEGIN
  SELECT RAISE(IGNORE);
END;
