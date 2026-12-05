-- 历史对话文字索引（D1 / SQLite 方言），老师的「搜索历史对话」工具用（docs/TEACHER_HISTORY_PLAN.md H2）。
-- 可重复执行。新数据，不依赖 F14 的搬迁开关；对话正文仍在 R2，这里只存每条消息的文字（每条最多 2,000 字），图片不进索引。
-- 每次对话同步提交后，按会话整体重写它的行；revision 是对话目录的版本号，较旧的提交不会覆盖较新的索引。
-- D1 没有 RLS：每条查询都必须带 user_id（test/history-search.test.ts 守住）。注销和封禁清理时整户删除。

CREATE TABLE IF NOT EXISTS conversation_text_index (
  user_id TEXT NOT NULL CHECK (length(user_id) > 0),
  conversation_id TEXT NOT NULL CHECK (length(conversation_id) BETWEEN 1 AND 256),
  revision INTEGER NOT NULL CHECK (revision > 0),
  message_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  at TEXT NOT NULL,
  text TEXT NOT NULL CHECK (length(text) <= 2000),
  PRIMARY KEY (user_id, conversation_id, message_id)
);
CREATE INDEX IF NOT EXISTS conversation_text_index_recent ON conversation_text_index (user_id, at DESC, ordinal DESC);
CREATE INDEX IF NOT EXISTS conversation_text_index_order ON conversation_text_index (user_id, conversation_id, ordinal);
