-- Study WAM: payment state machine v2, constraint and permission tightening
--
-- Run only after the v2 server path is deployed and the read-only inventory is
-- clean.  This script intentionally stops on historical anomalies instead of
-- inventing proof metadata, submission times, grants, or retention dates.
-- It contains no product prices, quota values, plan-feature maps, or model
-- policy.

begin;

do $$
begin
  if exists (
    select 1
    from public.payment_orders
    where status = 'pending_review'
      and (proof_path is null or submitted_at is null)
  ) then
    raise exception 'payment_state_machine_backfill_required: pending_review_without_proof';
  end if;

  if exists (
    select 1
    from public.payment_orders
    where status = 'created'
      and (
        advance_tier is not null
        or advance_baseline is not null
        or advance_quota_used is not null
        or advance_model_unlocked
      )
  ) then
    raise exception 'payment_state_machine_backfill_required: created_with_advance';
  end if;

  if exists (
    select user_id, order_group
    from public.payment_orders
    where status in ('created', 'pending_review', 'approved', 'code_issued')
    group by user_id, order_group
    having count(*) > 1
  ) then
    raise exception 'payment_state_machine_backfill_required: duplicate_open_order_group';
  end if;
end;
$$;

create unique index if not exists payment_orders_one_open_per_group
  on public.payment_orders (user_id, order_group)
  where status in ('created', 'pending_review', 'approved', 'code_issued');

drop index if exists public.payment_orders_one_pending_per_user;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.payment_orders'::regclass
      and conname = 'payment_orders_created_fields_check'
  ) then
    alter table public.payment_orders
      add constraint payment_orders_created_fields_check check (
        status <> 'created'
        or (
          submitted_at is null
          and advance_tier is null
          and advance_baseline is null
          and advance_quota_used is null
          and advance_model_unlocked = false
        )
      );
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.payment_orders'::regclass
      and conname = 'payment_orders_pending_review_fields_check'
  ) then
    alter table public.payment_orders
      add constraint payment_orders_pending_review_fields_check check (
        status <> 'pending_review'
        or (proof_path is not null and submitted_at is not null)
      );
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.payment_orders'::regclass
      and conname = 'payment_orders_proof_path_canonical_check'
  ) then
    alter table public.payment_orders
      add constraint payment_orders_proof_path_canonical_check check (
        proof_path is null
        or proof_path = user_id::text || '/' || order_id
      );
  end if;
end;
$$;

create or replace function public.validate_payment_order_transition()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status is distinct from old.status then
    if not (
      (old.status = 'created' and new.status in ('pending_review', 'rejected', 'expired'))
      or (old.status = 'pending_review' and new.status in ('activated', 'approved', 'rejected', 'expired'))
      or (old.status = 'approved' and new.status in ('code_issued', 'approved', 'expired'))
      or (old.status = 'code_issued' and new.status in ('activated', 'approved', 'expired'))
    ) then
      raise exception 'invalid_payment_order_transition:%->%', old.status, new.status
        using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists payment_orders_validate_transition on public.payment_orders;
create trigger payment_orders_validate_transition
before update of status on public.payment_orders
for each row execute function public.validate_payment_order_transition();

-- The server repository keeps read access and uses the protected RPCs for all
-- payment state/entitlement writes.  Storage cleanup also records its metadata
-- through dedicated RPCs, so no direct table DML is needed by the browser or
-- by the payment Function.
revoke insert, update, delete on table public.payment_orders from service_role;
revoke all on table public.payment_operations, public.entitlement_grants from service_role;
grant select on table public.payment_orders to service_role;

commit;

select
  indexname
from pg_indexes
where schemaname = 'public'
  and tablename = 'payment_orders'
  and indexname = 'payment_orders_one_open_per_group';
