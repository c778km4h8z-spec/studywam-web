-- F22 N2: Notion 导出限流（docs/NOTION_MCP_PLAN.md）。在 0017 之后执行；只新增表，兼容仍在运行的旧版 Worker，可重复执行。
-- 每个用户一行，next_at 是「理论到达时间」（GCRA）：每次导出把它往后推 200 秒，允许最多 3 次连续导出（10 分钟内 3 次）。
-- 代码默认关闭（NOTION_MCP_ENABLED 不是 "true" 时不会读写这张表），所以先迁移、后开开关。
CREATE TABLE IF NOT EXISTS notion_export_throttle (
 user_id TEXT PRIMARY KEY,
 next_at INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS notion_export_throttle_fence_insert BEFORE INSERT ON notion_export_throttle
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notion_export_throttle_fence_update BEFORE UPDATE ON notion_export_throttle
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
