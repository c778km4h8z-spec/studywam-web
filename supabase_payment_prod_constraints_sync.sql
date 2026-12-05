-- StudyWAM: rules that existed only in the production database, now written down here (2026-10-18).
--
-- A read-only export of production (constraints, indexes, triggers on the payment and billing tables) was compared
-- with these scripts. Everything below was found in production but in no script, so a new environment restored
-- from the scripts behaved differently, and the code could not "see" these rules (one of them caused the
-- payment_rpc_failed incident, see supabase_payment_active_order_index_fix.sql).
--
-- Production effect:
--   * The check constraints are added only when missing, so on production they are no-ops.
--   * payment_orders_one_active_topup_per_user is rebuilt without 'rejected': it had the same defect as the
--     subscription index, so one rejected top-up order blocked every later top-up for that account. This is the
--     only behaviour change, and it only allows orders create_payment_order already treats as allowed.
-- Not repeated here (already in the scripts under the names Postgres generates for column checks):
--   payment_orders_amount_positive (= amount_cents > 0), usage_entitlements_used_count_valid (= used_count >= 0).
-- Safe to re-run; compatible with the running app.

begin;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.payment_orders'::regclass and conname = 'payment_orders_order_id_format') then
    alter table public.payment_orders add constraint payment_orders_order_id_format
      check (order_id ~ '^MSC-[0-9]{6}-[A-Z2-9]{6}$');
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.payment_orders'::regclass and conname = 'payment_orders_currency_format') then
    alter table public.payment_orders add constraint payment_orders_currency_format
      check (currency ~ '^[A-Z]{3}$');
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.payment_orders'::regclass and conname = 'payment_orders_status_valid') then
    alter table public.payment_orders add constraint payment_orders_status_valid
      check (status in ('created', 'pending_review', 'approved', 'code_issued', 'activated', 'rejected', 'expired'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.payment_orders'::regclass and conname = 'payment_orders_rejection_reason_length') then
    alter table public.payment_orders add constraint payment_orders_rejection_reason_length
      check (rejection_reason is null or char_length(rejection_reason) <= 500);
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.usage_entitlements'::regclass and conname = 'usage_entitlements_free_limit_valid') then
    alter table public.usage_entitlements add constraint usage_entitlements_free_limit_valid
      check (free_limit >= 0 and free_limit <= 1000);
  end if;
end;
$$;

drop index if exists public.payment_orders_one_active_topup_per_user;
create unique index payment_orders_one_active_topup_per_user
  on public.payment_orders (user_id)
  where status in ('created', 'pending_review', 'approved', 'code_issued')
    and payment_kind = 'topup';

commit;

notify pgrst, 'reload schema';

-- Read-only check after running (both indexes must list only the four open states, no 'rejected'):
-- select indexname, indexdef from pg_indexes
-- where indexname in ('payment_orders_one_active_topup_per_user', 'payment_orders_one_active_subscription_per_user');
