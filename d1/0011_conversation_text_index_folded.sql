-- 历史对话索引：加一列 text_folded，存 JS 侧折叠后的文字（text.normalize("NFC").toLowerCase()），搜索就和关键词用同一种方式比对
-- （docs/TEACHER_HISTORY_PLAN.md H2 补丁）。原因：SQLite 的 lower() 只转英文字母 A–Z，搜 δ 找不到 Δ、搜 é 找不到 É。
-- 需先执行 0010。只有一条语句，不删表、不丢行；新列可以为空，所以仍在运行的旧代码（插入时不写这一列）照常工作。
-- 重复执行：SQLite 没有 ADD COLUMN IF NOT EXISTS，第二次执行会报 "duplicate column name: text_folded" 并且什么都不改，可以放心忽略。
-- 旧行的 text_folded 为空，搜索时退回 lower(text)（英文照常、非英文字母只能按原大小写匹配）；该会话下次同步或补索引时会写上。

ALTER TABLE conversation_text_index ADD COLUMN text_folded TEXT;
