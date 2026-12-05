-- Study WAM: Supabase account, order and entitlement schema
-- Run in Supabase SQL Editor before supabase_subscription_runtime.sql.
-- Safe to rerun: it creates missing objects and backfills existing auth users.
-- It does not delete users, orders, proofs or entitlement history.

begin;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  email text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Older Study WAM projects already use profiles.id as the auth user key and
-- may not have an email column yet. Preserve those rows and add only the
-- missing nullable account-summary field.
alter table public.profiles
  add column if not exists email text;

create table if not exists public.admin_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.payment_orders (
  order_id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'created',
  amount_cents integer not null check (amount_cents > 0),
  currency text not null default 'CNY',
  proof_path text,
  claim_token_hash text,
  activation_code_hash text,
  rejection_reason text not null default '',
  reviewed_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  submitted_at timestamptz,
  reviewed_at timestamptz,
  code_issued_at timestamptz,
  activated_at timestamptz,
  proof_deleted_at timestamptz,
  expires_at timestamptz not null,
  plan_key text,
  payment_kind text not null default 'legacy',
  constraint payment_orders_status_check check (
    status in ('created', 'pending_review', 'approved', 'code_issued', 'activated', 'rejected', 'expired')
  )
);

create table if not exists public.usage_entitlements (
  user_id uuid primary key references auth.users(id) on delete cascade,
  free_limit integer not null default 30 check (free_limit >= 0),
  used_count integer not null default 0 check (used_count >= 0),
  unlocked boolean not null default false,
  plan_key text not null default 'free',
  quota_limit integer default 30 check (quota_limit is null or quota_limit >= 0),
  quota_used integer not null default 0 check (quota_used >= 0),
  model_usage jsonb not null default '{}'::jsonb,
  period_started_at timestamptz default now(),
  period_ends_at timestamptz default (now() + interval '30 days'),
  subscription_order_id text,
  activated_at timestamptz,
  activation_order_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists payment_orders_user_created_idx
  on public.payment_orders (user_id, created_at desc);
create index if not exists payment_orders_status_created_idx
  on public.payment_orders (status, created_at desc);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

drop trigger if exists payment_orders_set_updated_at on public.payment_orders;
create trigger payment_orders_set_updated_at
before update on public.payment_orders
for each row execute function public.set_updated_at();

drop trigger if exists usage_entitlements_set_updated_at on public.usage_entitlements;
create trigger usage_entitlements_set_updated_at
before update on public.usage_entitlements
for each row execute function public.set_updated_at();

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email)
  values (new.id, new.email)
  on conflict (id) do update set email = excluded.email;

  insert into public.usage_entitlements (user_id)
  values (new.id)
  on conflict (user_id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_auth_user();

-- Backfill accounts that were created before the trigger existed.
insert into public.profiles (id, email)
select id, email from auth.users
on conflict (id) do update set email = excluded.email;

insert into public.usage_entitlements (user_id)
select id from auth.users
on conflict (user_id) do nothing;

alter table public.profiles enable row level security;
alter table public.admin_users enable row level security;
alter table public.payment_orders enable row level security;
alter table public.usage_entitlements enable row level security;

-- Browser clients may only read their own non-sensitive account summary.
drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own
on public.profiles for select
to authenticated
using ((select auth.uid()) = id);

drop policy if exists usage_entitlements_select_own on public.usage_entitlements;
create policy usage_entitlements_select_own
on public.usage_entitlements for select
to authenticated
using ((select auth.uid()) = user_id);

revoke all on public.profiles, public.admin_users, public.payment_orders, public.usage_entitlements from anon;
revoke all on public.admin_users, public.payment_orders from authenticated;
grant select on public.profiles, public.usage_entitlements to authenticated;

-- Netlify Functions use the server-side service role. Keep these grants
-- explicit instead of relying on project defaults, which may differ between
-- an existing Supabase project and a newly created one.
grant select on table public.profiles to service_role;
grant select on table public.admin_users to service_role;
grant select, insert, update on table public.payment_orders to service_role;
grant select, insert, update on table public.usage_entitlements to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'payment-proofs',
  'payment-proofs',
  false,
  2097152,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

commit;

select tablename, rowsecurity
from pg_tables
where schemaname = 'public'
  and tablename in ('profiles', 'admin_users', 'payment_orders', 'usage_entitlements')
order by tablename;
