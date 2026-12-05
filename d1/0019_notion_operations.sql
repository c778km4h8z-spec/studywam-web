-- Notion operation receipts, stable authorization generations and an exact rolling export window.
-- Apply after 0018, before enabling Notion. Additive, rerunnable and compatible with the old Worker.
CREATE TABLE IF NOT EXISTS notion_connection_epochs (
 user_id TEXT PRIMARY KEY,
 generation TEXT NOT NULL
);
INSERT OR IGNORE INTO notion_connection_epochs(user_id,generation)
 SELECT c.user_id,lower(hex(randomblob(16))) FROM notion_connections c
 WHERE NOT EXISTS(SELECT 1 FROM notion_connection_epochs e WHERE e.user_id=c.user_id)
 AND NOT EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=c.user_id);
CREATE TABLE IF NOT EXISTS notion_import_receipts (
 user_id TEXT NOT NULL,
 preview_id TEXT NOT NULL,
 candidate_id TEXT NOT NULL,
 digest TEXT NOT NULL,
 outcome TEXT CHECK(outcome IS NULL OR json_valid(outcome)),
 lease_token TEXT NOT NULL,
 lease_until INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 PRIMARY KEY(user_id,preview_id,candidate_id)
);
CREATE TABLE IF NOT EXISTS notion_export_operations (
 user_id TEXT PRIMARY KEY,
 generation TEXT NOT NULL,
 lease_token TEXT NOT NULL,
 lease_until INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('idle','updating','creating','uncertain'))
);
CREATE TABLE IF NOT EXISTS notion_export_window (
 user_id TEXT NOT NULL,
 request_id TEXT NOT NULL,
 at INTEGER NOT NULL,
 PRIMARY KEY(user_id,request_id)
);
-- Old GCRA rows do not contain exact request times. Conservatively reserve three slots
-- for ten minutes at migration time; perform the migration with Notion disabled.
INSERT OR IGNORE INTO notion_export_window(user_id,request_id,at)
 SELECT t.user_id,'legacy-'||v.n,(CAST(strftime('%s','now') AS INTEGER)*1000+1000)
 FROM notion_export_throttle t CROSS JOIN (SELECT 1 AS n UNION ALL SELECT 2 UNION ALL SELECT 3) v
 WHERE t.next_at>(CAST(strftime('%s','now') AS INTEGER)*1000+1000)-600000
 AND NOT EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=t.user_id);
CREATE INDEX IF NOT EXISTS notion_export_window_at ON notion_export_window(user_id,at);
CREATE TRIGGER IF NOT EXISTS notion_connection_epochs_fence_insert BEFORE INSERT ON notion_connection_epochs
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notion_connection_epochs_fence_update BEFORE UPDATE ON notion_connection_epochs
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notion_import_receipts_fence_insert BEFORE INSERT ON notion_import_receipts
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notion_import_receipts_fence_update BEFORE UPDATE ON notion_import_receipts
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notion_export_operations_fence_insert BEFORE INSERT ON notion_export_operations
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notion_export_operations_fence_update BEFORE UPDATE ON notion_export_operations
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notion_export_window_fence_insert BEFORE INSERT ON notion_export_window
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notion_export_window_fence_update BEFORE UPDATE ON notion_export_window
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
