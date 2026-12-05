-- StudyWAM historical payment grant ledger backfill.
--
-- Run after supabase_payment_state_machine_v2.sql and before deploying server
-- code that assumes every historical activated order has a grant marker.
-- This migration records that the historical entitlement was already applied.
-- It never calls a grant RPC and never updates usage_entitlements, balances,
-- subscription periods, quota usage, prices, or product eligibility.

begin;

insert into public.entitlement_grants (
  order_id,
  user_id,
  kind,
  plan_key,
  amount,
  applied_at
)
select
  order_row.order_id,
  order_row.user_id,
  case
    when lower(coalesce(order_row.payment_kind, '')) = 'topup' then 'topup'
    when order_row.plan_key is null or lower(coalesce(order_row.payment_kind, '')) = 'legacy' then 'lifetime'
    else 'plan'
  end,
  case
    when lower(coalesce(order_row.payment_kind, '')) = 'topup' then null
    when order_row.plan_key is null or lower(coalesce(order_row.payment_kind, '')) = 'legacy' then 'lifetime'
    else order_row.plan_key
  end,
  null,
  coalesce(order_row.activated_at, order_row.updated_at, order_row.created_at, now())
from public.payment_orders as order_row
where order_row.status = 'activated'
on conflict (order_id) do nothing;

-- Only metadata that follows directly from the stored terminal status is
-- inferred. Rejected rows are intentionally not classified as user/admin
-- rejection because older data may not prove which path produced them.
update public.payment_orders
set closed_reason = 'activated'
where status = 'activated'
  and closed_reason is null;

update public.payment_orders
set closed_reason = 'ttl'
where status = 'expired'
  and closed_reason is null;

-- Current activated and expired policy is immediate best-effort deletion. A
-- historical proof enters the retry queue without making the business result
-- depend on Storage availability.
update public.payment_orders
set proof_delete_due_at = now()
where status in ('activated', 'expired')
  and proof_path is not null
  and proof_deleted_at is null
  and proof_delete_due_at is null;

commit;

