-- Apply after 0001 and 0008. A late memory append cannot resurrect a deleted
-- account; the existing deleteUser path still uses DELETE and can finish.
CREATE TRIGGER IF NOT EXISTS learning_memories_account_fence_insert
BEFORE INSERT ON learning_memories
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;

CREATE TRIGGER IF NOT EXISTS learning_memories_account_fence_update
BEFORE UPDATE ON learning_memories
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
