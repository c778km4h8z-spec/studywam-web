-- StudyWAM: restore the payment-proof cleanup trigger that production never had (2026-10-18).
--
-- The trigger was defined in supabase_payment_release_closure.sql, but that file must NOT be re-run as a whole
-- (docs/BUILD_RECOVERY_2026-09-28.md: it overwrites a newer entitlement function). This script contains only the
-- trigger, copied unchanged.
--
-- What it does: when an order becomes activated, rejected or expired and still has a proof screenshot, it marks
-- the proof as due for deletion (proof_delete_due_at). The Worker's payment maintenance (cron every 10 minutes)
-- deletes due proofs from storage and records it. Approved orders already delete their proof at once in the
-- app; without this trigger, proofs of rejected and expired orders were never marked and stayed in storage.
--
-- Part 1 changes only future status changes. Part 2 (optional, commented out) marks proofs of orders that are
-- already closed, so the next maintenance run deletes them; deleted screenshots cannot be recovered.
-- Safe to re-run; compatible with the running app (it only fills a column the maintenance job already reads).

begin;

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

commit;

-- Part 2 (optional): proofs of orders that are already closed. Check how many first (read-only):
--   select status, count(*) from public.payment_orders
--   where status in ('activated', 'rejected', 'expired')
--     and proof_path is not null and proof_deleted_at is null and proof_delete_due_at is null
--   group by status;
-- Then, to have them deleted on the next maintenance run:
--   update public.payment_orders
--   set proof_delete_due_at = now()
--   where status in ('activated', 'rejected', 'expired')
--     and proof_path is not null and proof_deleted_at is null and proof_delete_due_at is null;

-- Read-only check after running Part 1:
-- select tgname from pg_trigger
-- where tgrelid = 'public.payment_orders'::regclass and tgname = 'payment_orders_schedule_proof_cleanup';
