-- Study WAM: payment state machine v2, additive runtime boundary
--
-- This migration deliberately does not contain product catalog policy.  It does
-- not enumerate plan keys, prices, quotas, model names, or feature flags.
-- Those values stay in the trusted application/catalog layer and are passed to
-- the transaction RPCs as facts for the current order.
--
-- Run this migration after the existing payment/entitlement migrations and
-- before supabase_payment_state_machine_v2_tighten.sql.  It is additive: the
-- final unique index, status trigger, row checks, and direct-DML revocation are
-- intentionally in the separate tightening migration for staged rollout.

begin;

alter table public.payment_orders
  add column if not exists closed_reason text,
  add column if not exists order_group text,
  add column if not exists proof_delete_due_at timestamptz,
  add column if not exists proof_delete_attempts integer not null default 0,
  add column if not exists advance_reverted_at timestamptz,
  add column if not exists advance_tier text,
  add column if not exists advance_baseline integer,
  add column if not exists advance_quota_used integer,
  add column if not exists advance_model_unlocked boolean not null default false,
  add column if not exists topup_key text;

alter table public.usage_entitlements
  add column if not exists advance_granted_at timestamptz,
  add column if not exists rejected_count integer not null default 0,
  add column if not exists advance_model_access boolean not null default false,
  add column if not exists self_cancel_advance_count integer not null default 0,
  add column if not exists topup_balance integer not null default 0;

update public.payment_orders
set order_group = case
  when lower(coalesce(payment_kind, '')) = 'topup' then 'topup'
  else 'subscription'
end
where order_group is distinct from case
  when lower(coalesce(payment_kind, '')) = 'topup' then 'topup'
  else 'subscription'
end;

alter table public.payment_orders
  alter column order_group set default 'subscription',
  alter column order_group set not null;

create or replace function public.payment_order_group_for_kind(p_payment_kind text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when lower(coalesce(p_payment_kind, '')) = 'topup' then 'topup'
    else 'subscription'
  end
$$;

create or replace function public.set_payment_order_group()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.order_group := public.payment_order_group_for_kind(new.payment_kind);
  return new;
end;
$$;

drop trigger if exists payment_orders_set_order_group on public.payment_orders;
create trigger payment_orders_set_order_group
before insert or update of payment_kind on public.payment_orders
for each row execute function public.set_payment_order_group();

create table if not exists public.payment_operations (
  operation_id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null,
  order_id text,
  request_digest text not null,
  status text not null default 'succeeded',
  result_status text not null,
  replay_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint payment_operations_operation_id_check
    check (length(operation_id) between 1 and 128),
  constraint payment_operations_status_check
    check (status in ('succeeded', 'failed'))
);

create index if not exists payment_operations_user_created_idx
  on public.payment_operations (user_id, created_at desc);
create index if not exists payment_operations_order_created_idx
  on public.payment_operations (order_id, created_at desc)
  where order_id is not null;

create table if not exists public.entitlement_grants (
  order_id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null,
  plan_key text,
  amount integer,
  applied_at timestamptz not null default now()
);

create index if not exists entitlement_grants_user_applied_idx
  on public.entitlement_grants (user_id, applied_at desc);

-- These tables are private implementation ledgers.  The RPCs below execute as
-- their owner; callers receive only the small replay payload returned by them.
alter table public.payment_operations enable row level security;
alter table public.entitlement_grants enable row level security;

revoke all on table public.payment_operations from public, anon, authenticated;
revoke all on table public.entitlement_grants from public, anon, authenticated;
grant select on table public.payment_operations, public.entitlement_grants to service_role;

create or replace function public.payment_operation_replay(
  p_operation_id text,
  p_user_id uuid,
  p_action text,
  p_request_digest text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  operation_row public.payment_operations%rowtype;
begin
  if p_operation_id is null or length(trim(p_operation_id)) = 0
     or length(p_operation_id) > 128 then
    raise exception 'operation_id_required' using errcode = 'P0001';
  end if;
  if p_request_digest is null or length(trim(p_request_digest)) = 0 then
    raise exception 'request_digest_required' using errcode = 'P0001';
  end if;

  -- Serialize concurrent retries of the same logical write before reading or
  -- creating the ledger row.  This keeps a lost response from producing a
  -- second entitlement grant or a second status transition.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('payment-operation:' || p_operation_id, 0)
  );

  select operation_row_value.*
  into operation_row
  from public.payment_operations as operation_row_value
  where operation_row_value.operation_id = p_operation_id
  for update;

  if not found then
    return null;
  end if;

  if operation_row.user_id is distinct from p_user_id
     or operation_row.action is distinct from p_action
     or operation_row.request_digest is distinct from p_request_digest then
    raise exception 'operation_id_reused' using errcode = 'P0001';
  end if;

  if operation_row.status = 'succeeded' then
    return coalesce(operation_row.replay_payload, '{}'::jsonb)
      || jsonb_build_object('replayed', true);
  end if;

  raise exception 'operation_not_replayable' using errcode = 'P0001';
end;
$$;

create or replace function public.payment_operation_record(
  p_operation_id text,
  p_user_id uuid,
  p_action text,
  p_order_id text,
  p_request_digest text,
  p_result_status text,
  p_replay_payload jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.payment_operations (
    operation_id,
    user_id,
    action,
    order_id,
    request_digest,
    status,
    result_status,
    replay_payload
  ) values (
    p_operation_id,
    p_user_id,
    p_action,
    p_order_id,
    p_request_digest,
    'succeeded',
    p_result_status,
    coalesce(p_replay_payload, '{}'::jsonb)
  );
end;
$$;

create or replace function public.create_payment_order(
  p_operation_id text,
  p_request_digest text,
  p_order_id text,
  p_user_id uuid,
  p_amount_cents integer,
  p_currency text,
  p_plan_key text,
  p_payment_kind text,
  p_topup_key text,
  p_expires_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  replay jsonb;
  group_key text;
  existing_order_id text;
  result jsonb;
begin
  replay := public.payment_operation_replay(
    p_operation_id, p_user_id, 'create', p_request_digest
  );
  if replay is not null then
    return replay;
  end if;

  if p_order_id is null or length(trim(p_order_id)) = 0 then
    raise exception 'order_id_required' using errcode = 'P0001';
  end if;
  if p_user_id is null then
    raise exception 'user_id_required' using errcode = 'P0001';
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'invalid_amount' using errcode = 'P0001';
  end if;
  if p_currency is null or length(trim(p_currency)) = 0 then
    raise exception 'currency_required' using errcode = 'P0001';
  end if;
  if p_payment_kind is null or length(trim(p_payment_kind)) = 0 then
    raise exception 'payment_kind_required' using errcode = 'P0001';
  end if;
  if p_expires_at is null or p_expires_at <= now() then
    raise exception 'invalid_expiry' using errcode = 'P0001';
  end if;

  group_key := public.payment_order_group_for_kind(p_payment_kind);
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_user_id::text || ':' || group_key, 0)
  );

  select order_row.order_id
  into existing_order_id
  from public.payment_orders as order_row
  where order_row.user_id = p_user_id
    and order_row.order_group = group_key
    and order_row.status in ('created', 'pending_review', 'approved', 'code_issued')
  order by order_row.created_at desc
  limit 1;

  if existing_order_id is not null then
    raise exception 'pending_order_exists' using errcode = 'P0001';
  end if;

  insert into public.payment_orders (
    order_id,
    user_id,
    status,
    amount_cents,
    currency,
    expires_at,
    plan_key,
    payment_kind,
    topup_key,
    proof_path,
    submitted_at,
    advance_tier,
    advance_baseline,
    advance_quota_used,
    advance_model_unlocked
  ) values (
    p_order_id,
    p_user_id,
    'created',
    p_amount_cents,
    p_currency,
    p_expires_at,
    nullif(trim(p_plan_key), ''),
    lower(trim(p_payment_kind)),
    nullif(trim(p_topup_key), ''),
    null,
    null,
    null,
    null,
    null,
    false
  );

  result := jsonb_build_object(
    'orderId', p_order_id,
    'status', 'created',
    'advanceGranted', false
  );
  perform public.payment_operation_record(
    p_operation_id,
    p_user_id,
    'create',
    p_order_id,
    p_request_digest,
    'created',
    result
  );
  return result;
end;
$$;

create or replace function public.register_payment_proof(
  p_operation_id text,
  p_request_digest text,
  p_order_id text,
  p_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  replay jsonb;
  order_row public.payment_orders%rowtype;
  canonical_path text;
  result jsonb;
begin
  replay := public.payment_operation_replay(
    p_operation_id, p_user_id, 'register_proof', p_request_digest
  );
  if replay is not null then
    return replay;
  end if;

  select order_row_value.*
  into order_row
  from public.payment_orders as order_row_value
  where order_row_value.order_id = p_order_id
  for update;
  if not found then
    raise exception 'order_not_found' using errcode = 'P0001';
  end if;
  if order_row.user_id is distinct from p_user_id then
    raise exception 'order_access_denied' using errcode = 'P0001';
  end if;
  if order_row.status <> 'created' then
    raise exception 'invalid_order_state' using errcode = 'P0001';
  end if;
  if order_row.expires_at <= now() then
    raise exception 'order_expired' using errcode = 'P0001';
  end if;

  canonical_path := p_user_id::text || '/' || p_order_id;
  update public.payment_orders
  set
    proof_path = canonical_path,
    proof_deleted_at = null,
    proof_delete_due_at = null
  where order_id = p_order_id;

  result := jsonb_build_object(
    'orderId', p_order_id,
    'status', 'created',
    'proofRegistered', true
  );
  perform public.payment_operation_record(
    p_operation_id,
    p_user_id,
    'register_proof',
    p_order_id,
    p_request_digest,
    'created',
    result
  );
  return result;
end;
$$;

create or replace function public.finalize_payment_submission(
  p_operation_id text,
  p_request_digest text,
  p_order_id text,
  p_user_id uuid,
  p_advance_tier text default null,
  p_advance_quota integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  replay jsonb;
  order_row public.payment_orders%rowtype;
  entitlement public.usage_entitlements%rowtype;
  canonical_path text;
  advance_granted boolean := false;
  baseline integer;
  quota_used_at_grant integer;
  result jsonb;
begin
  replay := public.payment_operation_replay(
    p_operation_id, p_user_id, 'finalize', p_request_digest
  );
  if replay is not null then
    return replay;
  end if;

  select order_row_value.*
  into order_row
  from public.payment_orders as order_row_value
  where order_row_value.order_id = p_order_id
  for update;
  if not found then
    raise exception 'order_not_found' using errcode = 'P0001';
  end if;
  if order_row.user_id is distinct from p_user_id then
    raise exception 'order_access_denied' using errcode = 'P0001';
  end if;
  if order_row.status = 'pending_review' then
    result := jsonb_build_object(
      'orderId', p_order_id,
      'status', 'pending_review',
      'advanceGranted', order_row.advance_tier is not null,
      'alreadyApplied', true
    );
    return result;
  end if;
  if order_row.status <> 'created' then
    raise exception 'invalid_order_state' using errcode = 'P0001';
  end if;
  if order_row.expires_at <= now() then
    raise exception 'order_expired' using errcode = 'P0001';
  end if;

  canonical_path := p_user_id::text || '/' || p_order_id;
  if order_row.proof_path is null then
    raise exception 'missing_proof' using errcode = 'P0001';
  end if;
  if order_row.proof_path <> canonical_path then
    raise exception 'invalid_proof_path' using errcode = 'P0001';
  end if;
  if order_row.proof_deleted_at is not null then
    raise exception 'proof_deleted' using errcode = 'P0001';
  end if;

  insert into public.usage_entitlements (user_id)
  values (p_user_id)
  on conflict (user_id) do nothing;

  select entitlement_row.*
  into entitlement
  from public.usage_entitlements as entitlement_row
  where entitlement_row.user_id = p_user_id
  for update;

  -- The RPC only applies an advance when the trusted caller supplies a
  -- positive catalog-derived amount for a non-top-up order.  It does not know
  -- which product owns that amount.  The account-level once-only guards are
  -- enforced here, inside the same transaction as the status transition.
  if nullif(trim(coalesce(p_advance_tier, '')), '') is not null
     and p_advance_quota is not null
     and p_advance_quota > 0
     and lower(coalesce(order_row.payment_kind, '')) <> 'topup'
     and nullif(trim(coalesce(order_row.plan_key, '')), '') is not null
     and entitlement.advance_granted_at is null
     and coalesce(entitlement.rejected_count, 0) = 0
     and not exists (
       select 1
       from public.payment_orders as activated_order
       where activated_order.user_id = p_user_id
         and activated_order.status = 'activated'
     ) then
    baseline := greatest(0, coalesce(entitlement.quota_limit, entitlement.free_limit, 0));
    quota_used_at_grant := greatest(0, coalesce(entitlement.quota_used, entitlement.used_count, 0));
    update public.usage_entitlements
    set
      quota_limit = baseline + p_advance_quota,
      advance_granted_at = now(),
      advance_model_access = false,
      updated_at = now()
    where user_id = p_user_id;
    advance_granted := true;
  end if;

  update public.payment_orders
  set
    status = 'pending_review',
    submitted_at = now(),
    advance_tier = case when advance_granted then nullif(trim(p_advance_tier), '') else null end,
    advance_baseline = case when advance_granted then baseline else null end,
    advance_quota_used = case when advance_granted then quota_used_at_grant else null end,
    advance_model_unlocked = false
  where order_id = p_order_id;

  result := jsonb_build_object(
    'orderId', p_order_id,
    'status', 'pending_review',
    'advanceGranted', advance_granted,
    'advanceTier', case when advance_granted then nullif(trim(p_advance_tier), '') else null end
  );
  perform public.payment_operation_record(
    p_operation_id,
    p_user_id,
    'finalize',
    p_order_id,
    p_request_digest,
    'pending_review',
    result
  );
  return result;
end;
$$;

create or replace function public.revert_payment_order_advance(
  p_order_id text,
  p_user_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  order_row public.payment_orders%rowtype;
  current_entitlement public.usage_entitlements%rowtype;
begin
  select order_row_value.*
  into order_row
  from public.payment_orders as order_row_value
  where order_row_value.order_id = p_order_id
    and order_row_value.user_id = p_user_id
  for update;
  if not found or order_row.advance_tier is null or order_row.advance_reverted_at is not null then
    return;
  end if;

  select entitlement_row.*
  into current_entitlement
  from public.usage_entitlements as entitlement_row
  where entitlement_row.user_id = p_user_id
  for update;

  if lower(coalesce(order_row.payment_kind, '')) = 'topup' then
    update public.usage_entitlements
    set
      topup_balance = least(
        coalesce(topup_balance, 0),
        greatest(0, coalesce(order_row.advance_baseline, 0))
      ),
      advance_model_access = false,
      updated_at = now()
    where user_id = p_user_id;
  else
    update public.usage_entitlements
    set
      quota_limit = greatest(0, coalesce(order_row.advance_baseline, quota_limit, 0)),
      advance_model_access = false,
      updated_at = now()
    where user_id = p_user_id;
  end if;

  update public.payment_orders
  set advance_reverted_at = now()
  where order_id = p_order_id;
end;
$$;

create or replace function public.cancel_payment_order(
  p_operation_id text,
  p_request_digest text,
  p_order_id text,
  p_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  replay jsonb;
  order_row public.payment_orders%rowtype;
  result jsonb;
begin
  replay := public.payment_operation_replay(
    p_operation_id, p_user_id, 'cancel', p_request_digest
  );
  if replay is not null then
    return replay;
  end if;

  select order_row_value.*
  into order_row
  from public.payment_orders as order_row_value
  where order_row_value.order_id = p_order_id
  for update;
  if not found then
    raise exception 'order_not_found' using errcode = 'P0001';
  end if;
  if order_row.user_id is distinct from p_user_id then
    raise exception 'order_access_denied' using errcode = 'P0001';
  end if;
  if order_row.status not in ('created', 'pending_review') then
    raise exception 'invalid_order_state' using errcode = 'P0001';
  end if;

  perform public.revert_payment_order_advance(p_order_id, p_user_id);
  update public.payment_orders
  set
    status = 'rejected',
    closed_reason = 'user_cancel',
    rejection_reason = '用户取消',
    reviewed_at = now()
  where order_id = p_order_id;

  result := jsonb_build_object('orderId', p_order_id, 'status', 'rejected');
  perform public.payment_operation_record(
    p_operation_id,
    p_user_id,
    'cancel',
    p_order_id,
    p_request_digest,
    'rejected',
    result
  );
  return result;
end;
$$;

create or replace function public.reject_payment_order(
  p_operation_id text,
  p_request_digest text,
  p_order_id text,
  p_admin_id uuid,
  p_rejection_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  replay jsonb;
  order_row public.payment_orders%rowtype;
  result jsonb;
begin
  replay := public.payment_operation_replay(
    p_operation_id, p_admin_id, 'reject', p_request_digest
  );
  if replay is not null then
    return replay;
  end if;
  if not exists (select 1 from public.admin_users where user_id = p_admin_id) then
    raise exception 'admin_required' using errcode = 'P0001';
  end if;

  select order_row_value.*
  into order_row
  from public.payment_orders as order_row_value
  where order_row_value.order_id = p_order_id
  for update;
  if not found then
    raise exception 'order_not_found' using errcode = 'P0001';
  end if;
  if order_row.status <> 'pending_review' then
    raise exception 'invalid_order_state' using errcode = 'P0001';
  end if;
  if order_row.proof_path is null or order_row.submitted_at is null then
    raise exception 'missing_proof' using errcode = 'P0001';
  end if;

  perform public.revert_payment_order_advance(p_order_id, order_row.user_id);
  if order_row.advance_tier is not null then
    update public.usage_entitlements
    set rejected_count = coalesce(rejected_count, 0) + 1, updated_at = now()
    where user_id = order_row.user_id;
  end if;
  update public.payment_orders
  set
    status = 'rejected',
    closed_reason = 'admin_reject',
    reviewed_by = p_admin_id,
    reviewed_at = now(),
    rejection_reason = left(coalesce(p_rejection_reason, ''), 120)
  where order_id = p_order_id;

  result := jsonb_build_object('orderId', p_order_id, 'status', 'rejected');
  perform public.payment_operation_record(
    p_operation_id,
    p_admin_id,
    'reject',
    p_order_id,
    p_request_digest,
    'rejected',
    result
  );
  return result;
end;
$$;

create or replace function public.apply_payment_entitlement_grant(
  p_order_id text,
  p_user_id uuid,
  p_kind text,
  p_plan_key text,
  p_quota_limit integer,
  p_period_started_at timestamptz,
  p_period_ends_at timestamptz,
  p_unlocked boolean,
  p_topup_amount integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  inserted_order_id text;
  current_entitlement public.usage_entitlements%rowtype;
begin
  if p_kind is null or length(trim(p_kind)) = 0 then
    raise exception 'grant_kind_required' using errcode = 'P0001';
  end if;

  insert into public.entitlement_grants (order_id, user_id, kind, plan_key, amount)
  values (
    p_order_id,
    p_user_id,
    p_kind,
    nullif(trim(p_plan_key), ''),
    p_topup_amount
  )
  on conflict (order_id) do nothing
  returning order_id into inserted_order_id;

  if inserted_order_id is null then
    return false;
  end if;

  insert into public.usage_entitlements (user_id)
  values (p_user_id)
  on conflict (user_id) do nothing;

  select entitlement_row.*
  into current_entitlement
  from public.usage_entitlements as entitlement_row
  where entitlement_row.user_id = p_user_id
  for update;

  if p_topup_amount is not null then
    if p_topup_amount <= 0 then
      raise exception 'invalid_grant_amount' using errcode = 'P0001';
    end if;
    update public.usage_entitlements
    set
      topup_balance = coalesce(topup_balance, 0) + p_topup_amount,
      advance_model_access = false,
      updated_at = now()
    where user_id = p_user_id;
  else
    update public.usage_entitlements
    set
      unlocked = coalesce(p_unlocked, false),
      plan_key = nullif(trim(p_plan_key), ''),
      quota_limit = p_quota_limit,
      quota_used = case
        when current_entitlement.period_ends_at is not null
             and current_entitlement.period_ends_at > now()
          then coalesce(current_entitlement.quota_used, 0)
        when current_entitlement.advance_granted_at is not null
          then coalesce(current_entitlement.quota_used, 0)
        else 0
      end,
      used_count = case
        when current_entitlement.period_ends_at is not null
             and current_entitlement.period_ends_at > now()
          then coalesce(current_entitlement.used_count, 0)
        when current_entitlement.advance_granted_at is not null
          then coalesce(current_entitlement.used_count, 0)
        else 0
      end,
      model_usage = case
        when current_entitlement.period_ends_at is not null
             and current_entitlement.period_ends_at > now()
          then coalesce(current_entitlement.model_usage, '{}'::jsonb)
        when current_entitlement.advance_granted_at is not null
          then coalesce(current_entitlement.model_usage, '{}'::jsonb)
        else '{}'::jsonb
      end,
      period_started_at = p_period_started_at,
      period_ends_at = p_period_ends_at,
      -- p_order_id is also the exactly-once ledger key.  An admin grant uses
      -- admin-grant:<grantId> here, so it must not be treated as a payment
      -- order source.  The current subscription source is payment-specific;
      -- an admin plan grant has no payment order behind it.
      subscription_order_id = case
        when p_kind = 'admin_plan' then null
        when coalesce(p_unlocked, false) then current_entitlement.subscription_order_id
        else p_order_id
      end,
      activated_at = now(),
      -- activation_order_id is historical payment-source metadata.  Preserve
      -- an existing valid payment activation when an admin grant changes the
      -- entitlement; a fresh/free entitlement remains NULL.  Real payment
      -- callers still write their real payment_orders.order_id.
      activation_order_id = case
        when p_kind = 'admin_plan' then current_entitlement.activation_order_id
        else p_order_id
      end,
      advance_model_access = false,
      updated_at = now()
    where user_id = p_user_id;
  end if;
  return true;
end;
$$;

drop function if exists public.approve_payment_order(text,text,text,uuid,boolean,text,text,text,integer,timestamptz,timestamptz,boolean,integer);
create or replace function public.approve_payment_order(
  p_operation_id text,
  p_request_digest text,
  p_order_id text,
  p_admin_id uuid,
  p_reviewed_at timestamptz default null,
  p_direct_activate boolean default false,
  p_claim_token_hash text default null,
  p_grant_kind text default null,
  p_grant_plan_key text default null,
  p_grant_quota_limit integer default null,
  p_grant_period_started_at timestamptz default null,
  p_grant_period_ends_at timestamptz default null,
  p_grant_unlocked boolean default false,
  p_grant_topup_amount integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  replay jsonb;
  order_row public.payment_orders%rowtype;
  result jsonb;
begin
  replay := public.payment_operation_replay(
    p_operation_id, p_admin_id, 'approve', p_request_digest
  );
  if replay is not null then
    return replay;
  end if;
  if not exists (select 1 from public.admin_users where user_id = p_admin_id) then
    raise exception 'admin_required' using errcode = 'P0001';
  end if;

  select order_row_value.*
  into order_row
  from public.payment_orders as order_row_value
  where order_row_value.order_id = p_order_id
  for update;
  if not found then
    raise exception 'order_not_found' using errcode = 'P0001';
  end if;
  if order_row.status = 'activated' and p_direct_activate then
    result := jsonb_build_object(
      'orderId', p_order_id,
      'status', 'activated',
      'alreadyApplied', true
    );
    return result;
  end if;
  if order_row.status <> 'pending_review' then
    raise exception 'invalid_order_state' using errcode = 'P0001';
  end if;
  if order_row.proof_path is null or order_row.submitted_at is null then
    raise exception 'missing_proof' using errcode = 'P0001';
  end if;

  if p_direct_activate then
    perform public.apply_payment_entitlement_grant(
      p_order_id,
      order_row.user_id,
      p_grant_kind,
      p_grant_plan_key,
      p_grant_quota_limit,
      p_grant_period_started_at,
      p_grant_period_ends_at,
      p_grant_unlocked,
      p_grant_topup_amount
    );
    update public.payment_orders
    set
      status = 'activated',
      reviewed_by = p_admin_id,
      reviewed_at = coalesce(p_reviewed_at, now()),
      activated_at = coalesce(p_reviewed_at, now()),
      rejection_reason = ''
    where order_id = p_order_id;
    result := jsonb_build_object('orderId', p_order_id, 'status', 'activated');
  else
    if p_claim_token_hash is null or length(trim(p_claim_token_hash)) = 0 then
      raise exception 'claim_token_required' using errcode = 'P0001';
    end if;
    update public.payment_orders
    set
      status = 'approved',
      reviewed_by = p_admin_id,
      reviewed_at = coalesce(p_reviewed_at, now()),
      claim_token_hash = p_claim_token_hash,
      rejection_reason = ''
    where order_id = p_order_id;
    result := jsonb_build_object('orderId', p_order_id, 'status', 'approved');
  end if;

  perform public.payment_operation_record(
    p_operation_id,
    p_admin_id,
    'approve',
    p_order_id,
    p_request_digest,
    result ->> 'status',
    result
  );
  return result;
end;
$$;

create or replace function public.redeem_payment_claim(
  p_operation_id text,
  p_request_digest text,
  p_order_id text,
  p_claim_token_hash text,
  p_activation_code_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  replay jsonb;
  order_row public.payment_orders%rowtype;
  result jsonb;
begin
  select order_row_value.*
  into order_row
  from public.payment_orders as order_row_value
  where order_row_value.order_id = p_order_id
  for update;
  if not found then
    raise exception 'order_not_found' using errcode = 'P0001';
  end if;

  replay := public.payment_operation_replay(
    p_operation_id,
    order_row.user_id,
    'redeem_claim',
    p_request_digest
  );
  if replay is not null then
    return replay;
  end if;
  if order_row.status <> 'approved' then
    raise exception 'claim_already_used' using errcode = 'P0001';
  end if;
  if order_row.claim_token_hash is null
     or order_row.claim_token_hash is distinct from p_claim_token_hash then
    raise exception 'invalid_claim' using errcode = 'P0001';
  end if;
  if p_activation_code_hash is null or length(trim(p_activation_code_hash)) = 0 then
    raise exception 'activation_code_required' using errcode = 'P0001';
  end if;

  update public.payment_orders
  set
    status = 'code_issued',
    activation_code_hash = p_activation_code_hash,
    code_issued_at = now(),
    claim_token_hash = null
  where order_id = p_order_id;

  result := jsonb_build_object('orderId', p_order_id, 'status', 'code_issued');
  perform public.payment_operation_record(
    p_operation_id,
    order_row.user_id,
    'redeem_claim',
    p_order_id,
    p_request_digest,
    'code_issued',
    result
  );
  return result;
end;
$$;

create or replace function public.activate_payment_order(
  p_operation_id text,
  p_request_digest text,
  p_order_id text,
  p_user_id uuid,
  p_activation_code_hash text,
  p_grant_kind text,
  p_grant_plan_key text,
  p_grant_quota_limit integer,
  p_grant_period_started_at timestamptz,
  p_grant_period_ends_at timestamptz,
  p_grant_unlocked boolean,
  p_grant_topup_amount integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  replay jsonb;
  order_row public.payment_orders%rowtype;
  result jsonb;
begin
  replay := public.payment_operation_replay(
    p_operation_id, p_user_id, 'activate', p_request_digest
  );
  if replay is not null then
    return replay;
  end if;

  select order_row_value.*
  into order_row
  from public.payment_orders as order_row_value
  where order_row_value.order_id = p_order_id
  for update;
  if not found then
    raise exception 'order_not_found' using errcode = 'P0001';
  end if;
  if order_row.user_id is distinct from p_user_id then
    raise exception 'order_access_denied' using errcode = 'P0001';
  end if;
  if order_row.status = 'activated'
     and exists (select 1 from public.entitlement_grants where order_id = p_order_id) then
    result := jsonb_build_object(
      'orderId', p_order_id,
      'status', 'activated',
      'alreadyApplied', true
    );
    return result;
  end if;
  if order_row.status <> 'code_issued' then
    raise exception 'invalid_order_state' using errcode = 'P0001';
  end if;
  if order_row.activation_code_hash is null
     or order_row.activation_code_hash is distinct from p_activation_code_hash then
    raise exception 'invalid_code' using errcode = 'P0001';
  end if;

  perform public.apply_payment_entitlement_grant(
    p_order_id,
    p_user_id,
    p_grant_kind,
    p_grant_plan_key,
    p_grant_quota_limit,
    p_grant_period_started_at,
    p_grant_period_ends_at,
    p_grant_unlocked,
    p_grant_topup_amount
  );
  update public.payment_orders
  set
    status = 'activated',
    activated_at = now(),
    activation_code_hash = null
  where order_id = p_order_id;

  result := jsonb_build_object('orderId', p_order_id, 'status', 'activated');
  perform public.payment_operation_record(
    p_operation_id,
    p_user_id,
    'activate',
    p_order_id,
    p_request_digest,
    'activated',
    result
  );
  return result;
end;
$$;

create or replace function public.reset_payment_claim(
  p_operation_id text,
  p_request_digest text,
  p_order_id text,
  p_admin_id uuid,
  p_reviewed_at timestamptz,
  p_claim_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  replay jsonb;
  order_row public.payment_orders%rowtype;
  result jsonb;
begin
  replay := public.payment_operation_replay(
    p_operation_id, p_admin_id, 'reset_claim', p_request_digest
  );
  if replay is not null then
    return replay;
  end if;
  if not exists (select 1 from public.admin_users where user_id = p_admin_id) then
    raise exception 'admin_required' using errcode = 'P0001';
  end if;
  if p_claim_token_hash is null or length(trim(p_claim_token_hash)) = 0 then
    raise exception 'claim_token_required' using errcode = 'P0001';
  end if;

  select order_row_value.*
  into order_row
  from public.payment_orders as order_row_value
  where order_row_value.order_id = p_order_id
  for update;
  if not found then
    raise exception 'order_not_found' using errcode = 'P0001';
  end if;
  if order_row.status not in ('approved', 'code_issued') then
    raise exception 'invalid_order_state' using errcode = 'P0001';
  end if;

  update public.payment_orders
  set
    status = 'approved',
    reviewed_by = p_admin_id,
    reviewed_at = p_reviewed_at,
    claim_token_hash = p_claim_token_hash,
    activation_code_hash = null,
    code_issued_at = null
  where order_id = p_order_id;

  result := jsonb_build_object('orderId', p_order_id, 'status', 'approved');
  perform public.payment_operation_record(
    p_operation_id,
    p_admin_id,
    'reset_claim',
    p_order_id,
    p_request_digest,
    'approved',
    result
  );
  return result;
end;
$$;

create or replace function public.expire_payment_order(
  p_operation_id text,
  p_request_digest text,
  p_order_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  replay jsonb;
  order_row public.payment_orders%rowtype;
  result jsonb;
begin
  select order_row_value.*
  into order_row
  from public.payment_orders as order_row_value
  where order_row_value.order_id = p_order_id
  for update;
  if not found then
    raise exception 'order_not_found' using errcode = 'P0001';
  end if;

  replay := public.payment_operation_replay(
    p_operation_id,
    order_row.user_id,
    'expire',
    p_request_digest
  );
  if replay is not null then
    return replay;
  end if;
  if order_row.status not in ('created', 'pending_review', 'approved', 'code_issued') then
    result := jsonb_build_object('orderId', p_order_id, 'status', order_row.status, 'alreadyApplied', true);
    return result;
  end if;
  if order_row.expires_at > now() then
    return jsonb_build_object('orderId', p_order_id, 'status', order_row.status, 'notDue', true);
  end if;

  perform public.revert_payment_order_advance(p_order_id, order_row.user_id);
  update public.payment_orders
  set status = 'expired', closed_reason = 'ttl'
  where order_id = p_order_id;

  result := jsonb_build_object('orderId', p_order_id, 'status', 'expired');
  perform public.payment_operation_record(
    p_operation_id,
    order_row.user_id,
    'expire',
    p_order_id,
    p_request_digest,
    'expired',
    result
  );
  return result;
end;
$$;

create or replace function public.expire_payment_orders_due(p_batch_size integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  expired_count integer := 0;
  due_order record;
begin
  if p_batch_size is null or p_batch_size <= 0 then
    raise exception 'invalid_batch_size' using errcode = 'P0001';
  end if;

  for due_order in
    select order_row.order_id, order_row.user_id
    from public.payment_orders as order_row
    where order_row.status in ('created', 'pending_review', 'approved', 'code_issued')
      and order_row.expires_at <= now()
    order by order_row.expires_at
    limit p_batch_size
    for update skip locked
  loop
    perform public.revert_payment_order_advance(due_order.order_id, due_order.user_id);
    update public.payment_orders
    set status = 'expired', closed_reason = 'ttl'
    where order_id = due_order.order_id;
    expired_count := expired_count + 1;
  end loop;
  return expired_count;
end;
$$;

create or replace function public.payment_proof_cleanup_due(
  p_batch_size integer,
  p_include_policy_pending boolean default false
)
returns table (
  order_id text,
  user_id uuid,
  status text,
  proof_path text,
  canonical_path text,
  proof_delete_attempts integer
)
language sql
security definer
set search_path = ''
as $$
  select
    order_row.order_id,
    order_row.user_id,
    order_row.status,
    order_row.proof_path,
    order_row.user_id::text || '/' || order_row.order_id,
    order_row.proof_delete_attempts
  from public.payment_orders as order_row
  where order_row.status in ('activated', 'rejected', 'expired')
    and order_row.proof_deleted_at is null
    and (
      order_row.proof_delete_due_at <= now()
      or (p_include_policy_pending and order_row.proof_delete_due_at is null)
    )
  order by order_row.created_at
  limit p_batch_size
$$;

create or replace function public.mark_payment_proof_deleted(
  p_order_id text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.payment_orders
  set proof_deleted_at = coalesce(proof_deleted_at, now()), proof_delete_due_at = null
  where order_id = p_order_id;
  return found;
end;
$$;

create or replace function public.record_payment_proof_cleanup_failure(
  p_order_id text
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  attempts integer;
begin
  update public.payment_orders
  set proof_delete_attempts = coalesce(proof_delete_attempts, 0) + 1
  where order_id = p_order_id
  returning proof_delete_attempts into attempts;
  return attempts;
end;
$$;

create or replace function public.cleanup_payment_operations(p_before timestamptz)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  deleted_count integer;
begin
  delete from public.payment_operations
  where created_at < p_before;
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

do $$
declare
  function_name text;
begin
  foreach function_name in array array[
    'payment_operation_replay(text,uuid,text,text)',
    'payment_operation_record(text,uuid,text,text,text,text,jsonb)',
    'create_payment_order(text,text,text,uuid,integer,text,text,text,text,timestamptz)',
    'register_payment_proof(text,text,text,uuid)',
    'finalize_payment_submission(text,text,text,uuid,text,integer)',
    'revert_payment_order_advance(text,uuid)',
    'cancel_payment_order(text,text,text,uuid)',
    'reject_payment_order(text,text,text,uuid,text)',
    'apply_payment_entitlement_grant(text,uuid,text,text,integer,timestamptz,timestamptz,boolean,integer)',
    'approve_payment_order(text,text,text,uuid,timestamptz,boolean,text,text,text,integer,timestamptz,timestamptz,boolean,integer)',
    'redeem_payment_claim(text,text,text,text,text)',
    'activate_payment_order(text,text,text,uuid,text,text,text,integer,timestamptz,timestamptz,boolean,integer)',
    'reset_payment_claim(text,text,text,uuid,timestamptz,text)',
    'expire_payment_order(text,text,text)',
    'expire_payment_orders_due(integer)',
    'payment_proof_cleanup_due(integer,boolean)',
    'mark_payment_proof_deleted(text)',
    'record_payment_proof_cleanup_failure(text)',
    'cleanup_payment_operations(timestamptz)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', function_name);
    execute format('grant execute on function public.%s to service_role', function_name);
  end loop;
end;
$$;

commit;

select
  table_name,
  column_name
from information_schema.columns
where table_schema = 'public'
  and table_name in ('payment_orders', 'payment_operations', 'entitlement_grants')
order by table_name, ordinal_position;
