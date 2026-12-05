-- Scan-only billing receipt. Apply after provider-token billing v2. No learning
-- content or mutable entitlement balance is copied into this table.
BEGIN;
CREATE TABLE IF NOT EXISTS public.notebook_scan_billing_receipts (
  reservation_key text PRIMARY KEY,
  user_id uuid NOT NULL,
  page_id uuid NOT NULL,
  call_generation integer NOT NULL CHECK (call_generation >= 0),
  reserved_credits integer NOT NULL CHECK (reserved_credits > 0),
  provider text NOT NULL,
  provider_model text NOT NULL,
  price_hash text NOT NULL CHECK (price_hash ~ '^[a-f0-9]{64}$'),
  reserve_result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (reservation_key = 'scan:' || page_id::text || ':' || call_generation::text)
);
ALTER TABLE public.notebook_scan_billing_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notebook_scan_billing_receipts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.notebook_scan_billing_receipts TO service_role;

-- Registration and the ledger reserve occur in one Postgres transaction. An
-- existing receipt can only replay its original immutable reservation inputs.
CREATE OR REPLACE FUNCTION public.scan_billing_reserve(
  p_user_id uuid, p_page_id uuid, p_call_generation integer,
  p_reserved_credits integer, p_provider text, p_provider_model text, p_price_hash text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE k text; r public.notebook_scan_billing_receipts%ROWTYPE; billed record; answer jsonb;
BEGIN
  IF p_page_id IS NULL OR p_user_id IS NULL OR p_call_generation IS NULL OR p_call_generation < 0
    OR p_reserved_credits IS NULL OR p_reserved_credits < 1 OR p_provider IS NULL OR p_provider NOT IN ('deepseek','qwen')
    OR coalesce(length(p_provider_model), 0) NOT BETWEEN 1 AND 200 OR p_price_hash IS NULL OR p_price_hash !~ '^[a-f0-9]{64}$' THEN
    RETURN jsonb_build_object('ok',false,'reason','invalid');
  END IF;
  k := 'scan:' || p_page_id::text || ':' || p_call_generation::text;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(k, 0));
  -- begin_account_deletion locks this identity row first. Serialize only new
  -- scan reservations with that existing deletion boundary in Supabase.
  PERFORM 1 FROM auth.users WHERE id=p_user_id FOR SHARE;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM public.account_restrictions a
      WHERE a.user_id=p_user_id AND (a.banned OR a.deleting)) THEN
    RETURN jsonb_build_object('ok',false,'reason','locked');
  END IF;
  INSERT INTO public.notebook_scan_billing_receipts(reservation_key,user_id,page_id,call_generation,reserved_credits,provider,provider_model,price_hash)
    VALUES(k,p_user_id,p_page_id,p_call_generation,p_reserved_credits,p_provider,p_provider_model,p_price_hash)
    ON CONFLICT(reservation_key) DO NOTHING;
  SELECT * INTO r FROM public.notebook_scan_billing_receipts WHERE reservation_key=k FOR UPDATE;
  IF r.user_id IS DISTINCT FROM p_user_id OR r.page_id IS DISTINCT FROM p_page_id
    OR r.call_generation IS DISTINCT FROM p_call_generation OR r.reserved_credits IS DISTINCT FROM p_reserved_credits
    OR r.provider IS DISTINCT FROM p_provider OR r.provider_model IS DISTINCT FROM p_provider_model
    OR r.price_hash IS DISTINCT FROM p_price_hash THEN
    RETURN jsonb_build_object('ok',false,'reason','receipt_conflict');
  END IF;
  IF r.reserve_result IS NOT NULL THEN RETURN r.reserve_result; END IF;
  SELECT * INTO billed FROM public.reserve_provider_token_usage(p_user_id,k,'default',p_reserved_credits,p_provider,p_provider_model);
  answer := to_jsonb(billed);
  UPDATE public.notebook_scan_billing_receipts SET reserve_result=answer WHERE reservation_key=k;
  RETURN answer;
END; $$;

CREATE OR REPLACE FUNCTION public.scan_billing_read(p_user_id uuid,p_reservation_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.notebook_scan_billing_receipts%ROWTYPE; ledger public.token_usage_ledger%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.notebook_scan_billing_receipts WHERE reservation_key=p_reservation_key AND user_id=p_user_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO ledger FROM public.token_usage_ledger WHERE reservation_key=r.reservation_key AND user_id=r.user_id;
  RETURN jsonb_build_object('user_id',r.user_id,'page_id',r.page_id,'call_generation',r.call_generation,
    'reservation_key',r.reservation_key,'reserved_credits',r.reserved_credits,'provider',r.provider,
    'provider_model',r.provider_model,'price_hash',r.price_hash,'reserve_result',r.reserve_result,
    'status',CASE WHEN ledger.reservation_key IS NULL THEN 'none' ELSE ledger.status END,
    'charged_credits',ledger.charged_credits,'provider_started_at',ledger.provider_started_at,
    'provider_completed_at',ledger.provider_completed_at);
END; $$;

CREATE OR REPLACE FUNCTION public.scan_billing_mark_started(p_user_id uuid,p_reservation_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE billed record;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.notebook_scan_billing_receipts r WHERE r.user_id=p_user_id AND r.reservation_key=p_reservation_key)
    THEN RETURN jsonb_build_object('ok',false,'reason','receipt_missing'); END IF;
  SELECT * INTO billed FROM public.mark_deepseek_provider_started(p_user_id,p_reservation_key);
  RETURN to_jsonb(billed);
END; $$;

CREATE OR REPLACE FUNCTION public.scan_billing_record(
  p_user_id uuid,p_reservation_key text,p_input_tokens integer,p_output_tokens integer,p_reasoning_tokens integer,
  p_image_tokens integer,p_calculated_credits integer,p_provider_usage_available boolean,p_image_tokens_reported boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE billed record;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.notebook_scan_billing_receipts r WHERE r.user_id=p_user_id AND r.reservation_key=p_reservation_key)
    THEN RETURN jsonb_build_object('ok',false,'reason','receipt_missing'); END IF;
  SELECT * INTO billed FROM public.record_deepseek_provider_usage(p_user_id,p_reservation_key,p_input_tokens,p_output_tokens,p_reasoning_tokens,
    p_image_tokens,p_calculated_credits,p_provider_usage_available,p_image_tokens_reported);
  RETURN to_jsonb(billed);
END; $$;

CREATE OR REPLACE FUNCTION public.scan_billing_settle(
  p_user_id uuid,p_reservation_key text,p_input_tokens integer,p_output_tokens integer,p_reasoning_tokens integer,
  p_image_tokens integer,p_charged_credits integer,p_provider_usage_available boolean,p_image_tokens_reported boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE billed record;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.notebook_scan_billing_receipts r WHERE r.user_id=p_user_id AND r.reservation_key=p_reservation_key)
    THEN RETURN jsonb_build_object('ok',false,'reason','receipt_missing'); END IF;
  SELECT * INTO billed FROM public.settle_deepseek_token_usage(p_user_id,p_reservation_key,p_input_tokens,p_output_tokens,p_reasoning_tokens,
    p_image_tokens,p_charged_credits,p_provider_usage_available,p_image_tokens_reported);
  RETURN to_jsonb(billed);
END; $$;

CREATE OR REPLACE FUNCTION public.scan_billing_release(p_user_id uuid,p_reservation_key text,p_release_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE billed record;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.notebook_scan_billing_receipts r WHERE r.user_id=p_user_id AND r.reservation_key=p_reservation_key)
    THEN RETURN jsonb_build_object('ok',false,'reason','receipt_missing'); END IF;
  SELECT * INTO billed FROM public.release_deepseek_token_usage(p_user_id,p_reservation_key,p_release_reason);
  RETURN to_jsonb(billed);
END; $$;

REVOKE ALL ON FUNCTION public.scan_billing_reserve(uuid,uuid,integer,integer,text,text,text),
  public.scan_billing_read(uuid,text),public.scan_billing_mark_started(uuid,text),
  public.scan_billing_record(uuid,text,integer,integer,integer,integer,integer,boolean,boolean),
  public.scan_billing_settle(uuid,text,integer,integer,integer,integer,integer,boolean,boolean),
  public.scan_billing_release(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.scan_billing_reserve(uuid,uuid,integer,integer,text,text,text),
  public.scan_billing_read(uuid,text),public.scan_billing_mark_started(uuid,text),
  public.scan_billing_record(uuid,text,integer,integer,integer,integer,integer,boolean,boolean),
  public.scan_billing_settle(uuid,text,integer,integer,integer,integer,integer,boolean,boolean),
  public.scan_billing_release(uuid,text,text) TO service_role;
COMMIT;
