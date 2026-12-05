-- Persistent per-account deletion fence. It survives removal of all learning rows and Auth.
-- A deletion marker is not a general cross-database transaction lock.
CREATE TABLE IF NOT EXISTS study_domain_account_fences (
  user_id TEXT PRIMARY KEY CHECK (length(user_id) > 0),
  reason TEXT NOT NULL CHECK (reason IN ('deleting', 'banned')),
  source_banned_at TEXT,
  domain_deleted_at TEXT,
  created_at TEXT NOT NULL
);

-- Written by the frozen, verified cutover procedure. Readonly uses this
-- durable source marker to finish accepted receipts in the correct database.
CREATE TABLE IF NOT EXISTS study_domain_runtime (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  active_source TEXT NOT NULL CHECK (active_source IN ('supabase','d1')),
  updated_at TEXT NOT NULL
);
INSERT OR IGNORE INTO study_domain_runtime(id,active_source,updated_at)
VALUES (1,'supabase',strftime('%Y-%m-%dT%H:%M:%fZ','now'));

-- Every ordinary D1 learning write is guarded by a trigger. Migration imports and
-- paid recognition completion use separate, narrowly scoped entry points.
-- Database-level fence. Deletes remain available to the account cleanup path.
CREATE TRIGGER IF NOT EXISTS study_records_fence_insert BEFORE INSERT ON study_records
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS study_records_fence_update BEFORE UPDATE ON study_records
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS study_backup_sync_state_fence_insert BEFORE INSERT ON study_backup_sync_state
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS study_backup_sync_state_fence_update BEFORE UPDATE ON study_backup_sync_state
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notebook_study_settings_fence_insert BEFORE INSERT ON notebook_study_settings
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notebook_study_settings_fence_update BEFORE UPDATE ON notebook_study_settings
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notebook_study_conversation_placement_fence_insert BEFORE INSERT ON notebook_study_conversation_placement
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notebook_study_conversation_placement_fence_update BEFORE UPDATE ON notebook_study_conversation_placement
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS study_conversations_fence_insert BEFORE INSERT ON study_conversations
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS study_conversations_fence_update BEFORE UPDATE ON study_conversations
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS study_conversation_receipts_fence_insert BEFORE INSERT ON study_conversation_receipts
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS study_conversation_receipts_fence_update BEFORE UPDATE ON study_conversation_receipts
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS study_conversation_search_metadata_fence_insert BEFORE INSERT ON study_conversation_search_metadata
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS study_conversation_search_metadata_fence_update BEFORE UPDATE ON study_conversation_search_metadata
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notebook_material_retention_fence_insert BEFORE INSERT ON notebook_material_retention
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notebook_material_retention_fence_update BEFORE UPDATE ON notebook_material_retention
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notebook_material_recognition_jobs_fence_insert BEFORE INSERT ON notebook_material_recognition_jobs
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notebook_material_recognition_jobs_fence_update BEFORE UPDATE ON notebook_material_recognition_jobs
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS study_mcp_learning_writes_fence_insert BEFORE INSERT ON study_mcp_learning_writes
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS study_mcp_learning_writes_fence_update BEFORE UPDATE ON study_mcp_learning_writes
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS study_mcp_review_grants_fence_insert BEFORE INSERT ON study_mcp_review_grants
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS study_mcp_review_grants_fence_update BEFORE UPDATE ON study_mcp_review_grants
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notebook_materials_fence_insert BEFORE INSERT ON notebook_materials
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notebook_materials_fence_update BEFORE UPDATE ON notebook_materials
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
  AND NOT (NEW.id IS OLD.id AND NEW.user_id IS OLD.user_id AND NEW.notebook_id IS OLD.notebook_id
    AND NEW.section_id IS OLD.section_id AND NEW.kind IS OLD.kind AND NEW.title IS OLD.title
    AND NEW.byte_size IS OLD.byte_size AND NEW.page_count IS OLD.page_count AND NEW.sha256 IS OLD.sha256
    AND NEW.content_type IS OLD.content_type AND NEW.original_key IS OLD.original_key
    AND NEW.pages_key IS OLD.pages_key AND NEW.outline IS OLD.outline AND NEW.text_tokens IS OLD.text_tokens
    AND NEW.created_at IS OLD.created_at AND NEW.deleted_at IS OLD.deleted_at
    AND NEW.status='deleting' AND NEW.revision=OLD.revision+1)
  AND NOT (OLD.status='deleting' AND NEW.status='deleting' AND NEW.deleted_at IS NOT NULL
    AND NEW.original_key IS NULL AND NEW.pages_key IS NULL AND NEW.outline='[]' AND NEW.text_tokens=0
    AND NEW.id IS OLD.id AND NEW.user_id IS OLD.user_id AND NEW.notebook_id IS OLD.notebook_id
    AND NEW.section_id IS OLD.section_id AND NEW.kind IS OLD.kind AND NEW.title IS OLD.title
    AND NEW.byte_size IS OLD.byte_size AND NEW.page_count IS OLD.page_count AND NEW.sha256 IS OLD.sha256
    AND NEW.content_type IS OLD.content_type AND NEW.created_at IS OLD.created_at
    AND NEW.revision=OLD.revision+1) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notebook_material_assets_fence_insert BEFORE INSERT ON notebook_material_assets
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notebook_material_assets_fence_update BEFORE UPDATE ON notebook_material_assets
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
  AND NOT (NEW.status='deleting' AND NEW.user_id IS OLD.user_id AND NEW.material_id IS OLD.material_id
    AND NEW.part IS OLD.part AND NEW.object_key IS OLD.object_key AND NEW.sha256 IS OLD.sha256
    AND NEW.byte_size IS OLD.byte_size AND NEW.created_at IS OLD.created_at)
  BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notebook_material_recognition_pages_fence_insert BEFORE INSERT ON notebook_material_recognition_pages
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id) BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notebook_material_recognition_pages_fence_update BEFORE UPDATE ON notebook_material_recognition_pages
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id)
  AND NOT (OLD.provider_started_at IS NULL AND NEW.status='failed' AND NEW.billing_status='released'
    AND NEW.reserved_credits=0 AND NEW.failure_kind='account_deleting'
    AND NEW.id IS OLD.id AND NEW.user_id IS OLD.user_id AND NEW.job_id IS OLD.job_id
    AND NEW.material_id IS OLD.material_id AND NEW.page_number IS OLD.page_number
    AND NEW.source_key IS OLD.source_key AND NEW.source_sha256 IS OLD.source_sha256
    AND NEW.source_byte_size IS OLD.source_byte_size AND NEW.attempt_count IS OLD.attempt_count
    AND NEW.call_generation IS OLD.call_generation AND NEW.reservation_key IS OLD.reservation_key
    AND NEW.token_reservation IS OLD.token_reservation AND NEW.provider_started_at IS OLD.provider_started_at
    AND NEW.provider_usage IS OLD.provider_usage AND NEW.provider_completed_at IS OLD.provider_completed_at
    AND NEW.approved_at IS OLD.approved_at AND NEW.recognized_text IS OLD.recognized_text
    AND NEW.title IS OLD.title AND NEW.finish_reason IS OLD.finish_reason
    AND NEW.provider_request_id IS OLD.provider_request_id AND NEW.billing_skipped IS OLD.billing_skipped
    AND NEW.charged_credits IS OLD.charged_credits AND NEW.last_heartbeat_at IS OLD.last_heartbeat_at
    AND NEW.last_dispatched_at IS OLD.last_dispatched_at AND NEW.dispatch_attempt_count IS OLD.dispatch_attempt_count
    AND NEW.created_at IS OLD.created_at)
  BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notebook_material_account_sweeps_fence_insert BEFORE INSERT ON notebook_material_account_sweeps
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id AND f.reason='banned') BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
CREATE TRIGGER IF NOT EXISTS notebook_material_account_sweeps_fence_update BEFORE UPDATE ON notebook_material_account_sweeps
WHEN EXISTS(SELECT 1 FROM study_domain_account_fences f WHERE f.user_id=NEW.user_id AND f.reason='banned') BEGIN SELECT RAISE(ABORT,'study_account_fenced'); END;
