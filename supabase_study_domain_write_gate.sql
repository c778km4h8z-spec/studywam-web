-- Apply before freezing the learning domain. Default open preserves current
-- clients. PostgREST/service_role cannot bypass this trigger via RLS or GUCs.
-- Direct owner connection is reserved for the separately approved frozen copy
-- and reverse-import procedure; the Worker never has that credential.
BEGIN;
CREATE TABLE IF NOT EXISTS public.study_domain_write_gate (
  id integer PRIMARY KEY CHECK (id=1),
  state text NOT NULL CHECK (state IN ('open','frozen')),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.study_domain_write_gate(id,state) VALUES (1,'open') ON CONFLICT(id) DO NOTHING;
ALTER TABLE public.study_domain_write_gate ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.study_domain_write_gate FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.study_domain_reject_frozen_write()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE owner_id uuid; target_material_id uuid; allowed_delete boolean := false; payable boolean := false;
BEGIN
  IF (SELECT state FROM public.study_domain_write_gate WHERE id=1)='open' THEN
    IF tg_op='DELETE' THEN RETURN old; END IF;
    RETURN new;
  END IF;
  -- SECURITY DEFINER changes current_user, but never session_user. Only the
  -- direct owner connection used by the supervised migration may import.
  IF session_user='postgres' THEN
    IF tg_op='DELETE' THEN RETURN old; END IF;
    RETURN new;
  END IF;
  IF tg_op='INSERT' THEN owner_id := (to_jsonb(new)->>'user_id')::uuid;
  ELSE owner_id := (to_jsonb(old)->>'user_id')::uuid; END IF;
  IF tg_op='DELETE' AND owner_id IS NOT NULL THEN
    SELECT coalesce(r.deleting,false) OR
      (coalesce(r.banned,false) AND r.delete_after<=now() AND (r.purged_at IS NULL OR r.purged_at<r.banned_at))
      INTO allowed_delete FROM public.account_restrictions r WHERE r.user_id=owner_id;
    IF coalesce(allowed_delete,false) THEN RETURN old; END IF;
  END IF;
  -- One already-started scan can persist a receipt while the domain is frozen.
  -- No new generation, source, owner, approval or provider grant can enter.
  IF tg_op='UPDATE' AND tg_table_name='notebook_material_recognition_pages' THEN
    IF old.provider_started_at IS NULL AND new.provider_started_at IS NULL
      AND old.reservation_key IS NOT NULL AND new.reservation_key=old.reservation_key
      AND new.billing_status='released'
      AND (new.status IN ('failed','canceled') OR
        (new.status=old.status AND old.status IN ('pending_upload','queued','running')))
      AND EXISTS(SELECT 1 FROM public.token_usage_ledger l WHERE l.user_id=old.user_id
        AND l.reservation_key=old.reservation_key AND l.status='released')
      AND to_jsonb(new)-ARRAY['status','billing_status','token_reservation','failure_kind',
        'last_heartbeat_at','updated_at']
        =to_jsonb(old)-ARRAY['status','billing_status','token_reservation','failure_kind',
        'last_heartbeat_at','updated_at'] THEN RETURN new; END IF;
    IF old.provider_started_at IS NOT NULL AND new.provider_started_at=old.provider_started_at
      AND new.provider_completed_at IS NOT NULL AND new.call_generation=old.call_generation
      AND new.reservation_key=old.reservation_key
      AND new.user_id=old.user_id AND new.job_id=old.job_id AND new.material_id=old.material_id
      AND new.source_key IS NOT DISTINCT FROM old.source_key AND new.approved_at IS NOT DISTINCT FROM old.approved_at
      AND new.status IN ('provider_completed','succeeded','failed','unknown')
      AND to_jsonb(new)-ARRAY['status','attempt_count','last_heartbeat_at','last_dispatched_at','dispatch_attempt_count',
        'provider_usage','provider_completed_at','recognized_text','title','finish_reason','provider_request_id','failure_kind',
        'billing_status','reserved_credits','charged_credits','token_reservation','updated_at']
        =to_jsonb(old)-ARRAY['status','attempt_count','last_heartbeat_at','last_dispatched_at','dispatch_attempt_count',
        'provider_usage','provider_completed_at','recognized_text','title','finish_reason','provider_request_id','failure_kind',
        'billing_status','reserved_credits','charged_credits','token_reservation','updated_at']
      AND (new.attempt_count=old.attempt_count OR
        (old.status='provider_completed' AND new.status='provider_completed' AND new.attempt_count=old.attempt_count+1))
      THEN RETURN new; END IF;
  END IF;
  -- The legacy S receipt publisher writes an asset and its material pointer
  -- after the charge is settled. Its existing RPC verifies owner, book and
  -- attempt; this trigger independently limits the resulting row mutation.
  IF tg_table_name IN ('notebook_materials','notebook_material_assets') THEN
    IF tg_table_name='notebook_materials' THEN
      target_material_id := CASE WHEN tg_op='DELETE' THEN (to_jsonb(old)->>'id')::uuid ELSE (to_jsonb(new)->>'id')::uuid END;
    ELSE
      target_material_id := CASE WHEN tg_op='DELETE' THEN (to_jsonb(old)->>'material_id')::uuid ELSE (to_jsonb(new)->>'material_id')::uuid END;
    END IF;
    SELECT EXISTS(
      SELECT 1 FROM public.notebook_material_recognition_pages p
      WHERE p.user_id=owner_id AND p.material_id=target_material_id
        AND p.status='provider_completed' AND p.approved_at IS NOT NULL
        AND p.provider_started_at IS NOT NULL AND p.provider_completed_at IS NOT NULL
        AND p.recognized_text IS NOT NULL AND p.failure_kind IS NULL
        AND p.billing_status IN ('settled','not_required')
        AND (p.billing_status='settled' OR p.billing_skipped)
        AND NOT EXISTS (SELECT 1 FROM public.account_restrictions r
          WHERE r.user_id=p.user_id AND (r.banned OR r.deleting))
    ) INTO payable;
    IF payable AND tg_table_name='notebook_materials' AND tg_op='UPDATE' THEN
      IF to_jsonb(new)-ARRAY['pages_key','status','outline','text_tokens','updated_at']
        =to_jsonb(old)-ARRAY['pages_key','status','outline','text_tokens','updated_at']
        AND new.status IN ('uploaded','ready') AND new.deleted_at IS NULL
        AND (new.pages_key IS NOT DISTINCT FROM old.pages_key OR EXISTS(
          SELECT 1 FROM public.notebook_material_assets a WHERE a.object_key=new.pages_key
            AND a.user_id=new.user_id AND a.material_id=new.id AND a.part='pages'
            AND a.object_key=new.user_id::text||'/materials/'||new.id::text||'/pages/'||a.sha256
        )) THEN RETURN new; END IF;
    END IF;
    IF payable AND tg_table_name='notebook_material_assets' THEN
      IF tg_op='INSERT' AND new.part='pages' AND new.status='pending'
        AND new.object_key=new.user_id::text||'/materials/'||new.material_id::text||'/pages/'||new.sha256
        THEN RETURN new; END IF;
      IF tg_op='UPDATE' AND to_jsonb(new)-ARRAY['status','updated_at']
        =to_jsonb(old)-ARRAY['status','updated_at']
        AND (new.status=old.status OR (old.status='pending' AND new.status IN ('ready','deleting'))
          OR (old.status='ready' AND new.status='deleting'))
        AND new.object_key=new.user_id::text||'/materials/'||new.material_id::text||'/pages/'||new.sha256
        THEN RETURN new; END IF;
      IF tg_op='DELETE' AND old.status='deleting' AND old.part='pages'
        AND old.object_key=old.user_id::text||'/materials/'||old.material_id::text||'/pages/'||old.sha256
        THEN RETURN old; END IF;
    END IF;
  END IF;
  RAISE EXCEPTION 'study_domain_frozen' USING ERRCODE='55000';
END; $$;

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'study_records','study_backup_sync_state','notebook_study_settings','notebook_study_conversation_placement',
    'study_conversations','study_conversation_receipts','study_conversation_search_metadata',
    'notebook_materials','notebook_material_assets','notebook_material_retention','notebook_material_account_sweeps',
    'notebook_material_recognition_jobs','notebook_material_recognition_pages',
    'study_mcp_learning_writes','study_mcp_review_grants'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS study_domain_frozen_write ON public.%I',table_name);
    EXECUTE format('CREATE TRIGGER study_domain_frozen_write BEFORE INSERT OR UPDATE OR DELETE ON public.%I
      FOR EACH ROW EXECUTE FUNCTION public.study_domain_reject_frozen_write()',table_name);
  END LOOP;
END $$;

-- Plan changes must continue to succeed. In frozen mode the old retention
-- table is stale by design; D1 recomputes it on admission and maintenance.
CREATE OR REPLACE FUNCTION public.notebook_material_entitlement_changed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF (SELECT state FROM public.study_domain_write_gate WHERE id=1)='frozen' THEN RETURN new; END IF;
  IF tg_op='UPDATE' AND jsonb_build_array(to_jsonb(new)->'plan_key',to_jsonb(new)->'unlocked',to_jsonb(new)->'period_ends_at',to_jsonb(new)->'max_gift_ends_at',to_jsonb(new)->'max_gift_queue_ends_at')
    =jsonb_build_array(to_jsonb(old)->'plan_key',to_jsonb(old)->'unlocked',to_jsonb(old)->'period_ends_at',to_jsonb(old)->'max_gift_ends_at',to_jsonb(old)->'max_gift_queue_ends_at') THEN RETURN new; END IF;
  PERFORM public.notebook_material_refresh_retention(new.user_id);
  RETURN new;
END; $$;
COMMIT;
