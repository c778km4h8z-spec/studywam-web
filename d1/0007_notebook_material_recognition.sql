-- Recognition metadata and one-call provider fence. Billing authority stays in
-- Supabase token_usage_ledger, linked by scan:<page id>:<call_generation>.
CREATE TABLE IF NOT EXISTS notebook_material_recognition_jobs (
  id TEXT NOT NULL PRIMARY KEY, user_id TEXT NOT NULL, material_id TEXT NOT NULL REFERENCES notebook_materials(id) ON DELETE CASCADE,
  selected_pages TEXT NOT NULL CHECK (json_valid(selected_pages) AND json_type(selected_pages) = 'array'
    AND json_array_length(selected_pages) BETWEEN 1 AND 300),
  expected_pages_sha256 TEXT NOT NULL CHECK (length(expected_pages_sha256)=64 AND expected_pages_sha256 NOT GLOB '*[^a-f0-9]*'),
  approval_hash TEXT NOT NULL CHECK (length(approval_hash)=64 AND approval_hash NOT GLOB '*[^a-f0-9]*'), user_approved_at TEXT,
  expires_at TEXT NOT NULL, estimated_credits INTEGER NOT NULL CHECK (estimated_credits BETWEEN 0 AND 2147483647),
  per_page_credits INTEGER NOT NULL CHECK (per_page_credits BETWEEN 0 AND 7158278),
  pricing TEXT NOT NULL CHECK (json_valid(pricing) AND json_type(pricing) = 'object'),
  billing_policy TEXT NOT NULL CHECK (json_valid(billing_policy) AND json_type(billing_policy) = 'object'),
  max_tokens INTEGER NOT NULL CHECK (max_tokens BETWEEN 1 AND 16000), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  CHECK (user_approved_at IS NULL OR expires_at > user_approved_at),
  CHECK (estimated_credits = json_array_length(selected_pages) * per_page_credits)
);
CREATE TRIGGER IF NOT EXISTS notebook_material_recognition_jobs_pages_valid
BEFORE INSERT ON notebook_material_recognition_jobs BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM json_each(NEW.selected_pages) WHERE type != 'integer' OR value NOT BETWEEN 1 AND 300)
    OR (SELECT count(DISTINCT value) FROM json_each(NEW.selected_pages)) != json_array_length(NEW.selected_pages)
    THEN RAISE(ABORT,'recognition_pages_invalid') END;
END;
CREATE INDEX IF NOT EXISTS notebook_material_recognition_jobs_material_idx ON notebook_material_recognition_jobs(user_id, material_id, created_at);

CREATE TABLE IF NOT EXISTS notebook_material_recognition_pages (
  id TEXT NOT NULL PRIMARY KEY, user_id TEXT NOT NULL,
  job_id TEXT NOT NULL REFERENCES notebook_material_recognition_jobs(id) ON DELETE CASCADE,
  material_id TEXT NOT NULL REFERENCES notebook_materials(id) ON DELETE CASCADE,
  page_number INTEGER NOT NULL CHECK (page_number BETWEEN 1 AND 300),
  status TEXT NOT NULL DEFAULT 'pending_upload' CHECK (status IN ('pending_upload','queued','running','provider_completed','succeeded','failed','unknown','canceled')),
  source_key TEXT, source_sha256 TEXT CHECK (source_sha256 IS NULL OR (length(source_sha256)=64 AND source_sha256 NOT GLOB '*[^a-f0-9]*')),
  source_byte_size INTEGER CHECK (source_byte_size IS NULL OR source_byte_size BETWEEN 1 AND 921600),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  call_generation INTEGER NOT NULL DEFAULT 0 CHECK (call_generation >= 0),
  reservation_key TEXT, token_reservation TEXT CHECK (token_reservation IS NULL OR json_valid(token_reservation)),
  provider_started_at TEXT, provider_usage TEXT CHECK (provider_usage IS NULL OR json_valid(provider_usage)),
  provider_completed_at TEXT, approved_at TEXT, recognized_text TEXT CHECK (recognized_text IS NULL OR length(recognized_text) <= 30000),
  title TEXT CHECK (title IS NULL OR length(title) <= 120), finish_reason TEXT,
  provider_request_id TEXT CHECK (provider_request_id IS NULL OR length(provider_request_id) <= 200), failure_kind TEXT,
  billing_skipped INTEGER NOT NULL DEFAULT 0 CHECK (billing_skipped IN (0, 1)),
  billing_status TEXT NOT NULL DEFAULT 'none' CHECK (billing_status IN ('none','reserved','provider_started','provider_completed','settled','released','over_budget','not_required')),
  reserved_credits INTEGER NOT NULL DEFAULT 0 CHECK (reserved_credits >= 0),
  charged_credits INTEGER NOT NULL DEFAULT 0 CHECK (charged_credits >= 0),
  last_heartbeat_at TEXT, last_dispatched_at TEXT,
  dispatch_attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (dispatch_attempt_count >= 0),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(job_id, page_number),
  CHECK ((source_key IS NULL) = (source_sha256 IS NULL) AND (source_key IS NULL) = (source_byte_size IS NULL)),
  CHECK (reservation_key IS NULL OR reservation_key = 'scan:' || id || ':' || call_generation),
  CHECK (provider_started_at IS NULL OR reservation_key IS NOT NULL),
  CHECK (billing_skipped = 0 OR (reserved_credits = 0 AND charged_credits = 0 AND billing_status = 'not_required'))
);
CREATE UNIQUE INDEX IF NOT EXISTS notebook_material_recognition_pages_active_idx
 ON notebook_material_recognition_pages(user_id, material_id, page_number)
 WHERE approved_at IS NOT NULL AND status NOT IN ('failed','canceled');
CREATE INDEX IF NOT EXISTS notebook_material_recognition_pages_dispatch_idx
 ON notebook_material_recognition_pages(status, last_dispatched_at, updated_at)
 WHERE status IN ('queued','running','provider_completed');
CREATE INDEX IF NOT EXISTS notebook_material_recognition_pages_job_idx ON notebook_material_recognition_pages(user_id, job_id, page_number);
