-- StudyWAM: provider-agnostic token ledger compatibility upgrade
--
-- Run this after supabase_deepseek_token_billing.sql. It keeps the existing
-- reservation/settlement state machine and historical RPCs intact, while
-- allowing new requests to record the provider and provider-side model that
-- actually incurred the cost. Safe to run repeatedly.

begin;

alter table public.token_usage_ledger
  add column if not exists provider_model text;

alter table public.token_usage_ledger
  drop constraint if exists token_usage_ledger_provider_check;
alter table public.token_usage_ledger
  add constraint token_usage_ledger_provider_check
  check (provider in ('deepseek', 'qwen'));

comment on table public.token_usage_ledger is
  'Server-only provider token billing ledger. One reservation key can be settled or released once.';

-- The original four-argument reserve RPC remains in place for the synchronous
-- DeepSeek path. This wrapper calls it atomically, then records the explicit
-- provider/model before returning the same result shape to the caller.
create or replace function public.reserve_provider_token_usage(
  p_target_user_id uuid,
  p_reservation_key text,
  p_requested_model text default 'default',
  p_reserved_credits integer default 1,
  p_provider text default 'deepseek',
  p_provider_model text default null
)
returns table (
  ok boolean,
  reservation_key text,
  reserved_credits integer,
  used_topup boolean,
  access_mode text,
  unlocked boolean,
  plan_key text,
  plan_label text,
  quota_limit integer,
  quota_used integer,
  remaining integer,
  topup_balance integer,
  model_usage jsonb,
  period_ends_at timestamptz,
  model_allowed boolean,
  reason text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  reserved_row record;
  normalized_provider text := lower(trim(coalesce(p_provider, '')));
  normalized_provider_model text := nullif(trim(coalesce(p_provider_model, '')), '');
begin
  if normalized_provider not in ('deepseek', 'qwen') then
    raise exception 'unsupported token provider';
  end if;
  if normalized_provider_model is null then
    raise exception 'provider model is required';
  end if;

  select *
  into reserved_row
  from public.reserve_deepseek_token_usage(
    p_target_user_id,
    p_reservation_key,
    p_requested_model,
    p_reserved_credits
  );

  if reserved_row.ok then
    update public.token_usage_ledger as ledger
    set
      provider = normalized_provider,
      provider_model = normalized_provider_model,
      metadata = ledger.metadata || jsonb_build_object(
        'provider', normalized_provider,
        'provider_model', normalized_provider_model
      )
    where ledger.reservation_key = trim(p_reservation_key)
      and ledger.user_id = p_target_user_id;
  end if;

  return query select
    reserved_row.ok,
    reserved_row.reservation_key,
    reserved_row.reserved_credits,
    reserved_row.used_topup,
    reserved_row.access_mode,
    reserved_row.unlocked,
    reserved_row.plan_key,
    reserved_row.plan_label,
    reserved_row.quota_limit,
    reserved_row.quota_used,
    reserved_row.remaining,
    reserved_row.topup_balance,
    reserved_row.model_usage,
    reserved_row.period_ends_at,
    reserved_row.model_allowed,
    reserved_row.reason;
end;
$$;

revoke all on function public.reserve_provider_token_usage(uuid, text, text, integer, text, text)
  from public, anon, authenticated;
grant execute on function public.reserve_provider_token_usage(uuid, text, text, integer, text, text)
  to service_role;

commit;
