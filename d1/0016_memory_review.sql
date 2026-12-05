-- S8: apply after 0015; additive and compatible with older Workers. Disabled by default.
CREATE TABLE IF NOT EXISTS memory_review_cursor (
 user_id TEXT NOT NULL, conversation_id TEXT NOT NULL, last_ordinal INTEGER NOT NULL DEFAULT -1,
 pending_until TEXT, reviewed_at TEXT, token TEXT, lease_id TEXT, lease_until TEXT, response TEXT, lines TEXT,
 call_started INTEGER NOT NULL DEFAULT 0, target_ordinal INTEGER, applied INTEGER NOT NULL DEFAULT 0, entries TEXT, retries INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(user_id, conversation_id)
);
CREATE TABLE IF NOT EXISTS free_model_usage (
 day TEXT NOT NULL, purpose TEXT NOT NULL, requests INTEGER NOT NULL DEFAULT 0,
 failures INTEGER NOT NULL DEFAULT 0, rate_limited INTEGER NOT NULL DEFAULT 0, warned INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(day,purpose)
);
CREATE TABLE IF NOT EXISTS memory_review_user_usage (
 user_id TEXT NOT NULL, day TEXT NOT NULL, requests INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(user_id,day)
);
CREATE TABLE IF NOT EXISTS learning_proposals (
 user_id TEXT NOT NULL, id TEXT NOT NULL, fingerprint TEXT NOT NULL, content TEXT NOT NULL,
 reason TEXT NOT NULL, evidence TEXT NOT NULL, accept_token TEXT, accept_until TEXT, status TEXT NOT NULL DEFAULT 'pending'
 CHECK(status IN ('pending','accepting','accepted','rejected')), created_at TEXT NOT NULL,
 PRIMARY KEY(user_id,id), UNIQUE(user_id,fingerprint)
);
CREATE TRIGGER IF NOT EXISTS memory_review_cursor_fence_insert BEFORE INSERT ON memory_review_cursor
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS memory_review_cursor_fence_update BEFORE UPDATE ON memory_review_cursor
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS memory_review_user_usage_fence_insert BEFORE INSERT ON memory_review_user_usage
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS memory_review_user_usage_fence_update BEFORE UPDATE ON memory_review_user_usage
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS learning_proposals_fence_insert BEFORE INSERT ON learning_proposals
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS learning_proposals_fence_update BEFORE UPDATE ON learning_proposals
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
