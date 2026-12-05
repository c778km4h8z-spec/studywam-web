-- StudyWAM payment release inventory / post-deploy validation.
-- Read-only and safe to run before and after supabase_payment_backfill.sql.

select
  count(*) filter (where order_row.status = 'activated') as activated_order_count,
  count(*) filter (
    where order_row.status = 'activated'
      and grant_row.order_id is null
  ) as activated_missing_grant_count,
  count(*) filter (
    where grant_row.order_id is not null
      and grant_row.user_id is distinct from order_row.user_id
  ) as grant_user_conflict_count,
  count(*) filter (
    where grant_row.order_id is not null
      and grant_row.kind is distinct from case
        when lower(coalesce(order_row.payment_kind, '')) = 'topup' then 'topup'
        when order_row.plan_key is null or lower(coalesce(order_row.payment_kind, '')) = 'legacy' then 'lifetime'
        else 'plan'
      end
  ) as grant_kind_conflict_count
from public.payment_orders as order_row
left join public.entitlement_grants as grant_row
  on grant_row.order_id = order_row.order_id;

select
  count(*) filter (
    where status in ('created', 'pending_review', 'approved', 'code_issued')
      and expires_at <= now()
  ) as expired_but_active_count,
  count(*) filter (
    where status = 'pending_review'
      and (proof_path is null or submitted_at is null)
  ) as pending_without_proof_count,
  count(*) filter (
    where status = 'created'
      and (
        advance_tier is not null
        or advance_baseline is not null
        or advance_quota_used is not null
        or advance_model_unlocked
      )
  ) as created_with_advance_count
from public.payment_orders;

select count(*) as duplicate_open_order_group_count
from (
  select user_id, order_group
  from public.payment_orders
  where status in ('created', 'pending_review', 'approved', 'code_issued')
  group by user_id, order_group
  having count(*) > 1
) as duplicates;

select
  count(*) as terminal_proof_cleanup_pending_count,
  min(coalesce(proof_delete_due_at, updated_at, created_at)) as oldest_pending_cleanup_at,
  max(proof_delete_attempts) as highest_cleanup_attempts
from public.payment_orders
where status in ('activated', 'rejected', 'expired')
  and proof_path is not null
  and proof_deleted_at is null;

select
  count(*) as admin_grant_ledger_conflict_count
from public.admin_grants as admin_row
join public.entitlement_grants as ledger_row
  on ledger_row.order_id = 'admin-grant:' || admin_row.id::text
where ledger_row.user_id is distinct from admin_row.user_id
   or ledger_row.kind is distinct from case
     when admin_row.kind = 'credits' then 'admin_credits'
     else 'admin_plan'
   end
   or ledger_row.plan_key is distinct from admin_row.plan_key
   or ledger_row.amount is distinct from admin_row.amount;
