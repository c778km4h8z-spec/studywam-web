-- StudyWAM payment release closure: expiry defense and maintenance queues.
--
-- Run after the current supabase_advance_credit_v3.sql and
-- supabase_payment_state_machine_v2.sql. Re-run the current
-- supabase_deepseek_token_billing.sql as part of the same rollout so its
-- idempotent reservation replay also uses the expiry-aware legacy guard.
-- This script is additive/idempotent and does not change prices, plans, quota
-- amounts, or the set of products users may buy.

begin;

create index if not exists payment_orders_active_expiry_idx
  on public.payment_orders (expires_at, order_id)
  where status in ('created', 'pending_review', 'approved', 'code_issued');

create index if not exists payment_orders_proof_cleanup_due_idx
  on public.payment_orders (proof_delete_due_at, order_id)
  where proof_path is not null and proof_deleted_at is null;

-- Real-time database entitlement defense. The maintenance scheduler is only a
-- state cleanup mechanism; access stops at expires_at even if status has not
-- yet been rewritten to expired.
create or replace function public.resolve_effective_plan_key(target_user_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  entitlement public.usage_entitlements%rowtype;
  base_plan text;
  advance_plan text;
begin
  select entitlement_row.*
  into entitlement
  from public.usage_entitlements as entitlement_row
  where entitlement_row.user_id = target_user_id;

  if not found then
    return 'free';
  end if;
  if entitlement.unlocked then
    return 'lifetime';
  end if;
  if entitlement.period_ends_at is not null and entitlement.period_ends_at <= now() then
    return 'free';
  end if;

  base_plan := lower(coalesce(nullif(entitlement.plan_key, ''), 'free'));
  if base_plan not in ('free', 'plus', 'pro', 'max') then
    base_plan := 'free';
  end if;

  if base_plan = 'free' then
    select lower(nullif(order_row.plan_key, ''))
    into advance_plan
    from public.payment_orders as order_row
    where order_row.user_id = target_user_id
      and order_row.status = 'pending_review'
      and order_row.payment_kind = 'new'
      and order_row.advance_tier = 'new'
      and order_row.plan_key in ('plus', 'pro', 'max')
      and order_row.expires_at > now()
    order by order_row.created_at desc
    limit 1;

    if advance_plan in ('plus', 'pro', 'max') then
      return advance_plan;
    end if;
  end if;
  return base_plan;
end;
$$;

-- There is no documented rejected-proof retention window. Preserve no
-- arbitrary number of days: every terminal transition makes an existing proof
-- immediately due, while deletion remains best-effort and retryable.
create or replace function public.schedule_payment_proof_cleanup_on_close()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status is distinct from old.status
     and new.status in ('activated', 'rejected', 'expired')
     and new.proof_path is not null
     and new.proof_deleted_at is null then
    new.proof_delete_due_at := coalesce(new.proof_delete_due_at, now());
  end if;
  return new;
end;
$$;

drop trigger if exists payment_orders_schedule_proof_cleanup on public.payment_orders;
create trigger payment_orders_schedule_proof_cleanup
before update of status on public.payment_orders
for each row execute function public.schedule_payment_proof_cleanup_on_close();

create or replace function public.payment_orders_expiry_due(p_batch_size integer)
returns table (order_id text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_batch_size is null or p_batch_size <= 0 or p_batch_size > 100 then
    raise exception 'invalid_batch_size' using errcode = 'P0001';
  end if;
  return query
    select order_row.order_id
    from public.payment_orders as order_row
    where order_row.status in ('created', 'pending_review', 'approved', 'code_issued')
      and order_row.expires_at <= now()
    order by order_row.expires_at, order_row.order_id
    limit p_batch_size;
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
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_batch_size is null or p_batch_size <= 0 or p_batch_size > 100 then
    raise exception 'invalid_batch_size' using errcode = 'P0001';
  end if;
  return query
    select
      order_row.order_id,
      order_row.user_id,
      order_row.status,
      order_row.proof_path,
      order_row.user_id::text || '/' || order_row.order_id,
      order_row.proof_delete_attempts
    from public.payment_orders as order_row
    where order_row.status in ('activated', 'rejected', 'expired')
      and order_row.proof_path is not null
      and order_row.proof_deleted_at is null
      and (
        order_row.proof_delete_due_at <= now()
        or (p_include_policy_pending and order_row.proof_delete_due_at is null)
      )
    order by order_row.proof_delete_due_at nulls last, order_row.order_id
    limit p_batch_size;
end;
$$;

create or replace function public.record_payment_proof_cleanup_failure(p_order_id text)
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
    and proof_deleted_at is null
  returning proof_delete_attempts into attempts;
  return attempts;
end;
$$;

-- payment_operations may use a finite retention only when operations staff set
-- an explicit cutoff. The scheduler calls this bounded helper only when the
-- corresponding environment configuration is present. entitlement_grants is
-- intentionally never included.
create or replace function public.cleanup_payment_operations_due(
  p_before timestamptz,
  p_batch_size integer
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  deleted_count integer;
begin
  if p_before is null then
    raise exception 'retention_cutoff_required' using errcode = 'P0001';
  end if;
  if p_batch_size is null or p_batch_size <= 0 or p_batch_size > 100 then
    raise exception 'invalid_batch_size' using errcode = 'P0001';
  end if;
  with due as (
    select operation_id
    from public.payment_operations
    where created_at < p_before
    order by created_at, operation_id
    limit p_batch_size
  )
  delete from public.payment_operations as operation_row
  using due
  where operation_row.operation_id = due.operation_id;
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

revoke all on function public.resolve_effective_plan_key(uuid) from public, anon, authenticated;
revoke all on function public.payment_orders_expiry_due(integer) from public, anon, authenticated;
revoke all on function public.payment_proof_cleanup_due(integer,boolean) from public, anon, authenticated;
revoke all on function public.record_payment_proof_cleanup_failure(text) from public, anon, authenticated;
revoke all on function public.cleanup_payment_operations_due(timestamptz,integer) from public, anon, authenticated;
grant execute on function public.resolve_effective_plan_key(uuid) to service_role;
grant execute on function public.payment_orders_expiry_due(integer) to service_role;
grant execute on function public.payment_proof_cleanup_due(integer,boolean) to service_role;
grant execute on function public.record_payment_proof_cleanup_failure(text) to service_role;
grant execute on function public.cleanup_payment_operations_due(timestamptz,integer) to service_role;

commit;
