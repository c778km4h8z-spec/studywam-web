-- Run after supabase_community.sql and before publishing self-service deletion.
-- Rerunnable. Does not delete accounts or archive any existing order on installation.
begin;
alter table public.account_restrictions add column if not exists deleting boolean not null default false;

-- Deliberately contains no user ID, email, provider payload, proof or payment identity.
create table if not exists public.deleted_account_transactions (
  order_id text primary key,
  amount_cents integer not null,
  currency text not null,
  created_at timestamptz not null,
  status text not null
);
alter table public.deleted_account_transactions enable row level security;
revoke all on public.deleted_account_transactions from public, anon, authenticated;
grant select on public.deleted_account_transactions to service_role;

create or replace function public.archive_deleted_account_transactions()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists(select 1 from public.admin_users where user_id = old.id) then
    raise exception 'admin_protected';
  end if;
  perform 1 from public.payment_orders where user_id = old.id for update;
  insert into public.deleted_account_transactions(order_id, amount_cents, currency, created_at, status)
    select order_id, amount_cents, currency, created_at, status
    from public.payment_orders where user_id = old.id
    on conflict(order_id) do update set status = excluded.status;
  return old;
end;
$$;
revoke all on function public.archive_deleted_account_transactions() from public, anon, authenticated;
drop trigger if exists archive_deleted_account_transactions on auth.users;
create trigger archive_deleted_account_transactions before delete on auth.users
  for each row execute function public.archive_deleted_account_transactions();

-- Freeze new learning operations before removing files. A failed cleanup is retried
-- through account-status; it must never silently reactivate a partially deleted account.
create or replace function public.begin_account_deletion(p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from auth.users where id = p_user for update;
  if not found then raise exception 'account_not_found'; end if;
  if exists(select 1 from public.admin_users where user_id = p_user) then
    raise exception 'admin_protected';
  end if;
  insert into public.account_restrictions(user_id, banned, reason, updated_by, banned_at, deleting)
    values(p_user, true, 'account_deletion_requested', p_user, now(), true)
    on conflict(user_id) do update set banned=true, deleting=true;
end;
$$;
revoke all on function public.begin_account_deletion(uuid) from public, anon, authenticated;
grant execute on function public.begin_account_deletion(uuid) to service_role;
commit;
