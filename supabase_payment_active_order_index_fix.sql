-- StudyWAM: a rejected order must not block the next order (2026-10-18).
--
-- Production had a unique index, created outside these scripts, that counted 'rejected' as an active
-- subscription order. 'rejected' is terminal (validate_payment_order_transition allows no move out of it and
-- the cleanup jobs treat it as closed), so after one rejection the user could never create another order:
-- create_payment_order's own check passed, the insert then hit the index (23505) and the app showed
-- payment_rpc_failed. This keeps the same index name and covers only the states create_payment_order treats
-- as active. Safe to re-run; the old app version keeps working (it never relies on 'rejected' being blocked).

begin;

drop index if exists public.payment_orders_one_active_subscription_per_user;

create unique index payment_orders_one_active_subscription_per_user
  on public.payment_orders (user_id)
  where status in ('created', 'pending_review', 'approved', 'code_issued')
    and coalesce(payment_kind, 'legacy') <> 'topup';

commit;

notify pgrst, 'reload schema';

-- Read-only check after running:
-- select indexdef from pg_indexes where indexname = 'payment_orders_one_active_subscription_per_user';
-- Expect the WHERE clause to list created, pending_review, approved, code_issued and not rejected.
