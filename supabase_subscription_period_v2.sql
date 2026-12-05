-- Study WAM: repair active subscription periods to fixed 30-day windows
-- Run after supabase_advance_credit_v3.sql and supabase_usage_refund_runtime.sql.
-- Safe to rerun: it only repairs currently active paid rows that have an
-- activated new-subscription order. Legacy rows without that anchor are left
-- untouched for manual review.

begin;

with latest_new_subscription as (
  select distinct on (po.user_id)
    po.user_id,
    po.created_at as order_created_at
  from public.payment_orders as po
  where po.status = 'activated'
    and po.payment_kind = 'new'
    and po.plan_key in ('plus', 'pro', 'max')
  order by po.user_id, po.activated_at desc nulls last, po.created_at desc
),
repaired as (
  update public.usage_entitlements as ue
  set
    period_started_at = anchor.order_created_at,
    period_ends_at = anchor.order_created_at + interval '30 days',
    updated_at = now()
  from latest_new_subscription as anchor
  where ue.user_id = anchor.user_id
    and ue.unlocked = false
    and ue.plan_key in ('plus', 'pro', 'max')
    and ue.period_ends_at is not null
    and ue.period_ends_at > now()
    and (
      ue.period_started_at is distinct from anchor.order_created_at
      or ue.period_ends_at is distinct from anchor.order_created_at + interval '30 days'
    )
  returning ue.user_id
)
select count(*) as repaired_rows from repaired;

commit;

-- After this repair, an active subscription should show:
--   period_started_at = the matching new order's created_at
--   period_ends_at   = period_started_at + 30 days
-- Rows without an activated new-subscription order are intentionally not
-- guessed here; inspect their payment history before correcting them.
