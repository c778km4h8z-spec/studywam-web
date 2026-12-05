-- Run BEFORE deploying the matching functions. Rerunnable, preserves existing data.
begin;
create table if not exists public.account_restrictions (
 user_id uuid primary key references auth.users(id) on delete cascade,
 banned boolean not null default false, reason text not null check(length(reason) between 3 and 500),
 updated_by uuid not null references auth.users(id), updated_at timestamptz not null default now()
);
alter table public.account_restrictions add column if not exists banned_at timestamptz;
alter table public.account_restrictions add column if not exists delete_after timestamptz;
alter table public.account_restrictions add column if not exists purged_at timestamptz;
alter table public.account_restrictions add column if not exists retention_pending boolean not null default false;
update public.account_restrictions set banned_at=updated_at,delete_after=updated_at+interval '90 days' where banned and banned_at is null;
update public.account_restrictions set retention_pending=true where banned and (purged_at is null or purged_at<banned_at);
create table if not exists public.account_restriction_events (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
 admin_id uuid not null references auth.users(id), banned boolean not null, reason text not null,
 created_at timestamptz not null default now()
);
create table if not exists public.user_feedback (
 id uuid primary key, user_id uuid not null references auth.users(id) on delete cascade,
 category text not null check(category in ('bug','suggestion','appeal','other')),
 message text not null check(length(message) between 5 and 2000),
 status text not null default 'open' check(status in ('open','resolved')),
 handled_by uuid references auth.users(id), created_at timestamptz not null default now()
);
create index if not exists feedback_created_idx on public.user_feedback(created_at desc, id);
create index if not exists feedback_user_idx on public.user_feedback(user_id, created_at desc);
alter table public.account_restrictions enable row level security;
alter table public.account_restriction_events enable row level security;
alter table public.user_feedback enable row level security;
revoke all on public.account_restrictions, public.account_restriction_events, public.user_feedback from public, anon, authenticated;
grant select, insert, update on public.account_restrictions, public.account_restriction_events, public.user_feedback to service_role;

create or replace function public.submit_user_feedback(p_id uuid,p_user uuid,p_category text,p_message text)
returns void language plpgsql security definer set search_path='' as $$
declare first_feedback_at timestamptz; wait_seconds integer;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('feedback:'||p_user::text,0));
 if exists(select 1 from public.user_feedback where id=p_id and user_id=p_user) then return; end if;
 if (select count(*) from public.user_feedback where user_id=p_user and created_at > now()-interval '24 hours') >= 5 then
  select min(created_at) into first_feedback_at from public.user_feedback where user_id=p_user and created_at > now()-interval '24 hours';
  wait_seconds := greatest(1, ceil(extract(epoch from (first_feedback_at + interval '24 hours' - now())))::integer);
  raise exception 'feedback_limit:%', wait_seconds;
 end if;
 insert into public.user_feedback(id,user_id,category,message) values(p_id,p_user,p_category,p_message);
end; $$;

-- The service endpoint calls this after it has authenticated an admin. Keeping
-- the auth.users join inside SQL lets the inbox show the full email without
-- exposing auth tables directly to the browser.
create or replace function public.admin_feedback_inbox(
 p_admin uuid,
 p_status text default null,
 p_offset integer default 0,
 p_limit integer default 20
)
returns table(id uuid,user_id uuid,email text,category text,message text,status text,created_at timestamptz)
language plpgsql security definer set search_path='' as $$
begin
 -- admin_users.user_id 必须写全限定：returns table 里的 user_id 在 plpgsql 中是同名
 -- 输出变量，不限定就是 42702 column reference "user_id" is ambiguous。
 if not exists(select 1 from public.admin_users a where a.user_id=p_admin) then raise exception 'admin_required'; end if;
 return query
 select f.id,f.user_id,u.email::text,f.category,f.message,f.status,f.created_at
 from public.user_feedback f
 join auth.users u on u.id=f.user_id
 where p_status is null or f.status=p_status
 order by f.created_at desc,f.id
 offset greatest(0,coalesce(p_offset,0))
 limit least(20,greatest(1,coalesce(p_limit,20)));
end; $$;
create or replace function public.lookup_moderation_account(p_query text)
returns table(user_id uuid,email text,banned boolean,reason text,updated_at timestamptz)
language sql security definer set search_path='' as $$
 select u.id,u.email::text,coalesce(r.banned,false),r.reason,r.updated_at from auth.users u
 left join public.account_restrictions r on r.user_id=u.id
 where lower(u.email)=lower(trim(p_query)) or u.id::text=trim(p_query) limit 1;
$$;
create or replace function public.set_account_restriction(p_admin uuid,p_user uuid,p_banned boolean,p_reason text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if not exists(select 1 from public.admin_users where user_id=p_admin) then raise exception 'admin_required'; end if;
 if p_admin=p_user or exists(select 1 from public.admin_users where user_id=p_user) then raise exception 'admin_protected'; end if;
 if not exists(select 1 from auth.users where id=p_user) then raise exception 'account_not_found'; end if;
 insert into public.account_restrictions(user_id,banned,reason,updated_by,banned_at,delete_after,retention_pending)
 values(p_user,p_banned,p_reason,p_admin,case when p_banned then now() end,case when p_banned then now()+interval '90 days' end,p_banned)
 on conflict(user_id) do update set banned=excluded.banned,reason=excluded.reason,updated_by=excluded.updated_by,updated_at=now(),retention_pending=case when excluded.banned then case when public.account_restrictions.banned then public.account_restrictions.retention_pending else true end else false end,
 banned_at=case when excluded.banned then case when public.account_restrictions.banned then public.account_restrictions.banned_at else now() end end,
 delete_after=case when excluded.banned then case when public.account_restrictions.banned then public.account_restrictions.delete_after else now()+interval '90 days' end end;
 insert into public.account_restriction_events(user_id,admin_id,banned,reason) values(p_user,p_admin,p_banned,p_reason);
end; $$;
revoke all on function public.submit_user_feedback(uuid,uuid,text,text),public.admin_feedback_inbox(uuid,text,integer,integer),public.lookup_moderation_account(text),public.set_account_restriction(uuid,uuid,boolean,text) from public,anon,authenticated;
grant execute on function public.submit_user_feedback(uuid,uuid,text,text),public.admin_feedback_inbox(uuid,text,integer,integer),public.lookup_moderation_account(text),public.set_account_restriction(uuid,uuid,boolean,text) to service_role;
-- Protect the pre-existing direct cloud-backup policies as well as the API.
create or replace function public.current_account_active()
returns boolean language sql stable security definer set search_path='' as $$
 select not exists(select 1 from public.account_restrictions where user_id=(select auth.uid()) and banned);
$$;
revoke all on function public.current_account_active() from public,anon;
grant execute on function public.current_account_active() to authenticated,service_role;
do $$ declare t text; begin
 foreach t in array array['study_records','study_backup_sync_state'] loop
  if to_regclass('public.'||t) is not null then
   execute format('drop policy if exists account_must_be_active on public.%I',t);
   execute format('create policy account_must_be_active on public.%I as restrictive for all to authenticated using ((select public.current_account_active())) with check ((select public.current_account_active()))',t);
  end if;
 end loop;
end $$;
-- Keep the banned identity for appeals; erase only learning data at the deadline.
create or replace function public.purge_banned_learning_data(p_user uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare r public.account_restrictions%rowtype; t text;
begin
 select * into r from public.account_restrictions where user_id=p_user for update;
 if not found or not r.banned or r.delete_after is null or r.delete_after>now() or (r.purged_at is not null and r.purged_at>=r.banned_at) then return false; end if;
 foreach t in array array['study_records','study_backup_sync_state','batch_check_jobs','study_reply_jobs','card_generation_jobs','card_generation_replacements'] loop
  if to_regclass('public.'||t) is not null then execute format('delete from public.%I where user_id=$1',t) using p_user; end if;
 end loop;
 update public.account_restrictions set purged_at=now(),retention_pending=false where user_id=p_user;
 return true;
end; $$;
revoke all on function public.purge_banned_learning_data(uuid) from public,anon,authenticated;
grant execute on function public.purge_banned_learning_data(uuid) to service_role;
commit;
