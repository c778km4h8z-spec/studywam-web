-- Additive and rerunnable. Run only after explicit production migration authorization.
-- Stores one counter per account, never the query, result, snippet, or source URL.
begin;

create table if not exists public.web_search_usage (
  user_id uuid primary key references auth.users(id) on delete cascade,
  search_day date not null,
  used integer not null check (used >= 1 and used <= 30)
);
alter table public.web_search_usage enable row level security;
revoke all on public.web_search_usage from public, anon, authenticated;
grant select, insert, update, delete on public.web_search_usage to service_role;

-- Service role already has BYPASSRLS; invoker keeps privileges explicit.
-- INSERT ... ON CONFLICT locks the account row and checks/increments atomically.
create or replace function public.consume_web_search_quota(p_user uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  v_day date := (clock_timestamp() at time zone 'UTC')::date;
  v_allowed boolean;
begin
  if p_user is null then raise exception 'web_search_user_required'; end if;
  insert into public.web_search_usage as usage (user_id, search_day, used)
  values (p_user, v_day, 1)
  on conflict (user_id) do update
    set search_day = v_day,
        used = case when usage.search_day = v_day then usage.used + 1 else 1 end
    where usage.search_day <> v_day or usage.used < 30
  returning true into v_allowed;
  return coalesce(v_allowed, false);
end $$;

revoke all on function public.consume_web_search_quota(uuid) from public, anon, authenticated;
grant execute on function public.consume_web_search_quota(uuid) to service_role;
commit;

-- Read-only verification after authorized migration:
-- select to_regclass('public.web_search_usage') is not null as table_exists,
--   (select relrowsecurity from pg_class where oid='public.web_search_usage'::regclass) as rls_enabled,
--   has_function_privilege('service_role', 'public.consume_web_search_quota(uuid)', 'execute') as service_can_execute,
--   not has_function_privilege('anon', 'public.consume_web_search_quota(uuid)', 'execute') as anon_denied,
--   not has_function_privilege('authenticated', 'public.consume_web_search_quota(uuid)', 'execute') as authenticated_denied;
