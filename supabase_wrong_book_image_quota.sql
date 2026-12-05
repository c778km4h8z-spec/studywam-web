-- Wrong-book cloud image quota and O(k) object index. Safe to rerun.
-- SQL cannot enumerate Supabase Storage; run scripts/rebuild-wrong-book-image-usage.mjs
-- once before enabling this boundary for an installation with existing objects.
begin;

create table if not exists public.wrong_book_image_objects (
  user_id uuid not null references auth.users(id) on delete cascade,
  entry_id text not null,
  image_id text not null,
  object_path text not null unique,
  byte_size bigint not null check(byte_size > 0),
  status text not null default 'pending' check(status in ('pending','ready')),
  reservation_key text,
  previous_byte_size bigint,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key(user_id,entry_id,image_id)
);
create index if not exists wrong_book_image_objects_user_entry_idx
  on public.wrong_book_image_objects(user_id,entry_id);

create table if not exists public.wrong_book_image_usage (
  user_id uuid primary key references auth.users(id) on delete cascade,
  entry_count integer not null default 0 check(entry_count >= 0),
  byte_total bigint not null default 0 check(byte_total >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.wrong_book_image_quota_config (
  plan_key text primary key check(plan_key in ('pro','max')),
  entry_limit integer not null check(entry_limit > 0),
  byte_limit bigint not null check(byte_limit > 0),
  updated_at timestamptz not null default now()
);
insert into public.wrong_book_image_quota_config(plan_key,entry_limit,byte_limit) values
  ('pro',300,402653184),
  ('max',1000,1073741824)
on conflict(plan_key) do update set entry_limit=excluded.entry_limit,
  byte_limit=excluded.byte_limit,updated_at=now();

alter table public.wrong_book_image_objects enable row level security;
alter table public.wrong_book_image_usage enable row level security;
alter table public.wrong_book_image_quota_config enable row level security;
revoke all on public.wrong_book_image_objects from public,anon,authenticated;
revoke all on public.wrong_book_image_usage from public,anon,authenticated;
revoke all on public.wrong_book_image_quota_config from public,anon,authenticated;
grant select,insert,update,delete on public.wrong_book_image_objects to service_role;
grant select,insert,update,delete on public.wrong_book_image_usage to service_role;
grant select on public.wrong_book_image_quota_config to service_role;

create or replace function public.rebuild_wrong_book_image_usage(p_user_id uuid)
returns public.wrong_book_image_usage language plpgsql security definer set search_path='' as $$
declare result public.wrong_book_image_usage%rowtype;
begin
 insert into public.wrong_book_image_usage(user_id,entry_count,byte_total)
 select p_user_id,count(distinct entry_id)::integer,coalesce(sum(byte_size),0)::bigint
 from public.wrong_book_image_objects where user_id=p_user_id
 on conflict(user_id) do update set entry_count=excluded.entry_count,
   byte_total=excluded.byte_total,updated_at=now()
 returning * into result;
 return result;
end; $$;
revoke all on function public.rebuild_wrong_book_image_usage(uuid) from public,anon,authenticated;
grant execute on function public.rebuild_wrong_book_image_usage(uuid) to service_role;

create or replace function public.reserve_wrong_book_image_upload(
 p_user_id uuid,p_entry_id text,p_image_id text,p_object_path text,
 p_byte_size bigint,p_reservation_key text
)
returns table(ok boolean,status text,entry_count integer,byte_total bigint,reason text)
language plpgsql security definer set search_path='' as $$
declare usage public.wrong_book_image_usage%rowtype;
 existing public.wrong_book_image_objects%rowtype;
 plan text; entry_limit integer; byte_limit bigint; is_new_entry boolean; has_existing boolean;
 next_entries integer; next_bytes bigint;
begin
 if p_byte_size is null or p_byte_size<=0 or length(trim(coalesce(p_reservation_key,'')))=0 then
  return query select false,'rejected',0,0::bigint,'invalid_upload'; return;
 end if;
 perform public.refresh_usage_period(p_user_id);
 plan:=public.resolve_effective_plan_key(p_user_id);
 if exists(select 1 from public.admin_users where user_id=p_user_id) or plan='lifetime' then
  entry_limit:=null; byte_limit:=null;
 else
  select config.entry_limit,config.byte_limit into entry_limit,byte_limit
   from public.wrong_book_image_quota_config config where config.plan_key=plan;
  if not found then return query select false,'rejected',0,0::bigint,'feature_locked'; return; end if;
 end if;

 insert into public.wrong_book_image_usage(user_id) values(p_user_id) on conflict do nothing;
 select * into usage from public.wrong_book_image_usage where user_id=p_user_id for update;
 select * into existing from public.wrong_book_image_objects
  where user_id=p_user_id and entry_id=p_entry_id and image_id=p_image_id for update;
 has_existing:=found;
 if has_existing and existing.reservation_key=trim(p_reservation_key) and existing.status='ready' then
  return query select true,'ready',usage.entry_count,usage.byte_total,null::text; return;
 end if;
 if has_existing and existing.reservation_key=trim(p_reservation_key) and existing.status='pending' then
  return query select true,'pending',usage.entry_count,usage.byte_total,null::text; return;
 end if;

 is_new_entry:=not exists(select 1 from public.wrong_book_image_objects
  where user_id=p_user_id and entry_id=p_entry_id);
 next_entries:=usage.entry_count+case when is_new_entry then 1 else 0 end;
 next_bytes:=usage.byte_total+p_byte_size-case when has_existing then existing.byte_size else 0 end;
 if entry_limit is not null and next_entries>entry_limit then
  return query select false,'rejected',usage.entry_count,usage.byte_total,'entry_limit'; return;
 end if;
 if byte_limit is not null and next_bytes>byte_limit then
  return query select false,'rejected',usage.entry_count,usage.byte_total,'byte_limit'; return;
 end if;

 insert into public.wrong_book_image_objects(user_id,entry_id,image_id,object_path,byte_size,status,reservation_key,previous_byte_size)
 values(p_user_id,p_entry_id,p_image_id,p_object_path,p_byte_size,'pending',trim(p_reservation_key),case when has_existing then existing.byte_size else null end)
 on conflict(user_id,entry_id,image_id) do update set object_path=excluded.object_path,
  byte_size=excluded.byte_size,status='pending',reservation_key=excluded.reservation_key,
  previous_byte_size=excluded.previous_byte_size,updated_at=now();
 update public.wrong_book_image_usage set entry_count=next_entries,byte_total=next_bytes,updated_at=now()
  where user_id=p_user_id;
 return query select true,'pending',next_entries,next_bytes,null::text;
end; $$;
revoke all on function public.reserve_wrong_book_image_upload(uuid,text,text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.reserve_wrong_book_image_upload(uuid,text,text,text,bigint,text) to service_role;

create or replace function public.finalize_wrong_book_image_upload(p_user_id uuid,p_reservation_key text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 update public.wrong_book_image_objects set status='ready',previous_byte_size=null,updated_at=now()
  where user_id=p_user_id and reservation_key=trim(p_reservation_key) and status='pending';
 return found;
end; $$;
revoke all on function public.finalize_wrong_book_image_upload(uuid,text) from public,anon,authenticated;
grant execute on function public.finalize_wrong_book_image_upload(uuid,text) to service_role;

create or replace function public.rollback_wrong_book_image_upload(p_user_id uuid,p_reservation_key text)
returns boolean language plpgsql security definer set search_path='' as $$
declare item public.wrong_book_image_objects%rowtype;
begin
 select * into item from public.wrong_book_image_objects where user_id=p_user_id
  and reservation_key=trim(p_reservation_key) and status='pending' for update;
 if not found then return false; end if;
 if item.previous_byte_size is null then
  delete from public.wrong_book_image_objects where user_id=item.user_id and entry_id=item.entry_id and image_id=item.image_id;
 else
  update public.wrong_book_image_objects set byte_size=item.previous_byte_size,status='ready',
   reservation_key=null,previous_byte_size=null,updated_at=now()
   where user_id=item.user_id and entry_id=item.entry_id and image_id=item.image_id;
 end if;
 perform public.rebuild_wrong_book_image_usage(p_user_id);
 return true;
end; $$;
revoke all on function public.rollback_wrong_book_image_upload(uuid,text) from public,anon,authenticated;
grant execute on function public.rollback_wrong_book_image_upload(uuid,text) to service_role;

create or replace function public.delete_wrong_book_image_entry(p_user_id uuid,p_entry_id text)
returns integer language plpgsql security definer set search_path='' as $$
declare deleted integer;
begin
 delete from public.wrong_book_image_objects where user_id=p_user_id and entry_id=p_entry_id;
 get diagnostics deleted=row_count;
 perform public.rebuild_wrong_book_image_usage(p_user_id);
 return deleted;
end; $$;
revoke all on function public.delete_wrong_book_image_entry(uuid,text) from public,anon,authenticated;
grant execute on function public.delete_wrong_book_image_entry(uuid,text) to service_role;

create or replace function public.clear_wrong_book_image_usage(p_user_id uuid)
returns integer language plpgsql security definer set search_path='' as $$
declare deleted integer;
begin
 delete from public.wrong_book_image_objects where user_id=p_user_id;
 get diagnostics deleted=row_count;
 insert into public.wrong_book_image_usage(user_id,entry_count,byte_total) values(p_user_id,0,0)
  on conflict(user_id) do update set entry_count=0,byte_total=0,updated_at=now();
 return deleted;
end; $$;
revoke all on function public.clear_wrong_book_image_usage(uuid) from public,anon,authenticated;
grant execute on function public.clear_wrong_book_image_usage(uuid) to service_role;

commit;
