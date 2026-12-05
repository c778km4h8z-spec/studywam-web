-- F11 batch 5. Additive, rerunnable, service-role-only. WRITE ONLY: not executed by this task.
-- Prerequisites: supabase_notebook_study.sql and the existing subscription/runtime migrations.
begin;

create table if not exists public.notebook_materials (
 id uuid primary key,
 user_id uuid not null references auth.users(id) on delete cascade,
 notebook_id text not null,
 section_id text,
 kind text not null check(kind in ('pdf','image','note')),
 title text not null check(length(trim(title)) between 1 and 60),
 byte_size bigint not null check(byte_size between 1 and 52428800),
 page_count integer not null check(page_count between 1 and 300),
 sha256 text not null check(sha256 ~ '^[a-f0-9]{64}$'),
 content_type text not null,
 status text not null default 'pending' check(status in ('pending','uploaded','extracting','ready','failed','deleting')),
 original_key text,
 pages_key text,
 outline jsonb not null default '[]'::jsonb,
 text_tokens integer not null default 0 check(text_tokens >= 0),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 deleted_at timestamptz
);
create unique index if not exists notebook_materials_book_hash_idx
 on public.notebook_materials(user_id,notebook_id,sha256) where deleted_at is null;
create index if not exists notebook_materials_user_book_idx
 on public.notebook_materials(user_id,notebook_id,created_at) where deleted_at is null;

-- All original/text/scan artifacts, including pending writes, count towards the 2 GiB limit.
-- Content-addressed objects avoid replacing bytes still referenced by a published pointer.
create table if not exists public.notebook_material_assets (
 user_id uuid not null references auth.users(id) on delete cascade,
 material_id uuid not null references public.notebook_materials(id) on delete cascade,
 part text not null check(part ~ '^(original|pages|scan-[1-9][0-9]{0,2})$'),
 object_key text primary key,
 sha256 text not null check(sha256 ~ '^[a-f0-9]{64}$'),
 byte_size bigint not null check(byte_size > 0),
 status text not null default 'pending' check(status in ('pending','ready','deleting')),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create index if not exists notebook_material_assets_user_idx on public.notebook_material_assets(user_id);
create index if not exists notebook_material_assets_material_idx on public.notebook_material_assets(material_id,part);

-- A conservative marker survives Max -> Pro changes that replace period_ends_at.
-- First observed loss starts the 90-day clock; regained Max/lifetime/developer access clears it.
create table if not exists public.notebook_material_retention (
 user_id uuid primary key references auth.users(id) on delete cascade,
 access_lost_at timestamptz,
 updated_at timestamptz not null default now()
);

-- Deliberately no auth FK: a late/unknown upload can outlive Auth's cascading deletion.
create table if not exists public.notebook_material_account_sweeps (
 user_id uuid primary key,
 not_before timestamptz not null
);
create index if not exists notebook_material_account_sweeps_due_idx on public.notebook_material_account_sweeps(not_before);

alter table public.notebook_materials enable row level security;
alter table public.notebook_material_assets enable row level security;
alter table public.notebook_material_retention enable row level security;
alter table public.notebook_material_account_sweeps enable row level security;
revoke all on public.notebook_materials,public.notebook_material_assets,public.notebook_material_retention,public.notebook_material_account_sweeps from public,anon,authenticated;
grant select,insert,update,delete on public.notebook_materials,public.notebook_material_assets,public.notebook_material_retention,public.notebook_material_account_sweeps to service_role;
-- The cleanup guard reads only Auth IDs; no browser role or Auth data is exposed.
grant usage on schema auth to service_role;
grant select(id) on table auth.users to service_role;

create or replace function public.notebook_material_can_write(p_user_id uuid)
returns boolean language sql security invoker set search_path='' as $$
 select (exists(select 1 from public.admin_users a where a.user_id=p_user_id)
   or public.resolve_effective_plan_key(p_user_id) in ('max','lifetime'))
   and not exists(select 1 from public.account_restrictions r where r.user_id=p_user_id and (r.banned or r.deleting));
$$;

create or replace function public.notebook_material_refresh_retention(p_user_id uuid)
returns void language plpgsql security invoker set search_path='' as $$
begin
 if not exists(select 1 from public.notebook_materials m where m.user_id=p_user_id and m.deleted_at is null) then return; end if;
 insert into public.notebook_material_retention(user_id,access_lost_at)
 values(p_user_id,case when public.notebook_material_can_write(p_user_id) then null else now() end)
 on conflict on constraint notebook_material_retention_pkey do update set
  access_lost_at=case when public.notebook_material_can_write(p_user_id) then null else coalesce(notebook_material_retention.access_lost_at,now()) end,updated_at=now();
end; $$;

-- F11 marker only. Never update credits, billing totals, plan values or existing RPCs.
-- Empty materials => no marker work. The comparison skips ordinary quota/accounting updates.
create or replace function public.notebook_material_entitlement_changed()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if tg_op='UPDATE' and jsonb_build_array(to_jsonb(new)->'plan_key',to_jsonb(new)->'unlocked',to_jsonb(new)->'period_ends_at',to_jsonb(new)->'max_gift_ends_at',to_jsonb(new)->'max_gift_queue_ends_at')
  =jsonb_build_array(to_jsonb(old)->'plan_key',to_jsonb(old)->'unlocked',to_jsonb(old)->'period_ends_at',to_jsonb(old)->'max_gift_ends_at',to_jsonb(old)->'max_gift_queue_ends_at') then return new; end if;
 perform public.notebook_material_refresh_retention(new.user_id);
 return new;
end; $$;
drop trigger if exists notebook_material_entitlement_changed on public.usage_entitlements;
create trigger notebook_material_entitlement_changed after insert or update on public.usage_entitlements
 for each row execute function public.notebook_material_entitlement_changed();

create or replace function public.notebook_material_assert_book(p_user_id uuid,p_notebook_id text)
returns void language plpgsql security invoker set search_path='' as $$
declare book public.study_records%rowtype;
begin
 select * into book from public.study_records r where r.user_id=p_user_id and r.record_type='notebook' and r.local_id=p_notebook_id for share;
 if not found or book.deleted_at is not null or book.payload->>'id' is distinct from p_notebook_id then
  raise exception 'notebook_not_found';
 end if;
end; $$;

create or replace function public.prepare_notebook_material(
 p_user_id uuid,p_id uuid,p_notebook_id text,p_section_id text,p_kind text,p_title text,
 p_byte_size bigint,p_page_count integer,p_sha256 text,p_content_type text
)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare existing public.notebook_materials%rowtype; count_items integer;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,611));
 if not public.notebook_material_can_write(p_user_id) then return jsonb_build_object('ok',false,'reason','locked'); end if;
 perform public.notebook_material_refresh_retention(p_user_id);
 perform public.notebook_material_assert_book(p_user_id,p_notebook_id);
 select * into existing from public.notebook_materials m where m.user_id=p_user_id and m.notebook_id=p_notebook_id
  and m.sha256=p_sha256 and m.deleted_at is null;
 if found then return jsonb_build_object('ok',true,'duplicate',true,'material',to_jsonb(existing)); end if;
 select count(*) into count_items from public.notebook_materials m where m.user_id=p_user_id and m.notebook_id=p_notebook_id and m.deleted_at is null;
 if count_items>=20 then return jsonb_build_object('ok',false,'reason','quota'); end if;
 insert into public.notebook_materials(id,user_id,notebook_id,section_id,kind,title,byte_size,page_count,sha256,content_type)
 values(p_id,p_user_id,p_notebook_id,p_section_id,p_kind,p_title,p_byte_size,p_page_count,p_sha256,p_content_type) returning * into existing;
 return jsonb_build_object('ok',true,'duplicate',false,'material',to_jsonb(existing));
end; $$;

create or replace function public.reserve_notebook_material_asset(
 p_user_id uuid,p_material_id uuid,p_part text,p_object_key text,p_sha256 text,p_byte_size bigint,p_expected_pages_sha256 text default null
)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare m public.notebook_materials%rowtype; asset public.notebook_material_assets%rowtype; used_bytes bigint; max_bytes bigint;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,611));
 select * into m from public.notebook_materials n where n.id=p_material_id and n.user_id=p_user_id and n.deleted_at is null for update;
 if not found then return jsonb_build_object('ok',false,'reason','missing'); end if;
 if m.status='deleting' then return jsonb_build_object('ok',false,'reason','conflict'); end if;
 if not public.notebook_material_can_write(p_user_id) then return jsonb_build_object('ok',false,'reason','locked'); end if;
 perform public.notebook_material_refresh_retention(p_user_id);
 perform public.notebook_material_assert_book(p_user_id,m.notebook_id);
 update public.notebook_materials set updated_at=now() where id=p_material_id;
 max_bytes:=case when p_part='original' then 52428800 when p_part='pages' then 9437184 else 921600 end;
 if p_part !~ '^(original|pages|scan-[1-9][0-9]{0,2})$' or p_byte_size is null or p_byte_size<1 or p_byte_size>max_bytes
   or p_sha256 !~ '^[a-f0-9]{64}$' or p_object_key<>p_user_id::text||'/materials/'||p_material_id::text||'/'||p_part||'/'||p_sha256 then
  return jsonb_build_object('ok',false,'reason','invalid');
 end if;
 if p_part='original' and (p_byte_size<>m.byte_size or p_sha256<>m.sha256) then return jsonb_build_object('ok',false,'reason','invalid'); end if;
 if p_part<>'original' and m.original_key is null then return jsonb_build_object('ok',false,'reason','incomplete'); end if;
 if p_part='pages' and coalesce(right(m.pages_key,64),'')<>coalesce(p_expected_pages_sha256,'') and m.pages_key is distinct from p_object_key then
  return jsonb_build_object('ok',false,'reason','conflict');
 end if;
 select * into asset from public.notebook_material_assets a where a.object_key=p_object_key and a.user_id=p_user_id and a.material_id=p_material_id;
 if found then
  if asset.byte_size<>p_byte_size or asset.sha256<>p_sha256 then return jsonb_build_object('ok',false,'reason','invalid'); end if;
  if asset.status='deleting' then return jsonb_build_object('ok',false,'reason','conflict'); end if;
  update public.notebook_material_assets set updated_at=now() where object_key=p_object_key;
  return jsonb_build_object('ok',true,'status',asset.status);
 end if;
 if exists(select 1 from public.notebook_material_assets a where a.material_id=p_material_id and a.part=p_part and a.status='pending') then
  return jsonb_build_object('ok',false,'reason','conflict');
 end if;
 select coalesce(sum(a.byte_size),0) into used_bytes from public.notebook_material_assets a where a.user_id=p_user_id;
 if used_bytes+p_byte_size>2147483648 then return jsonb_build_object('ok',false,'reason','quota'); end if;
 insert into public.notebook_material_assets(user_id,material_id,part,object_key,sha256,byte_size)
 values(p_user_id,p_material_id,p_part,p_object_key,p_sha256,p_byte_size);
 return jsonb_build_object('ok',true,'status','pending');
end; $$;

create or replace function public.finalize_notebook_material_asset(
 p_user_id uuid,p_material_id uuid,p_object_key text,p_status text default 'uploaded',p_outline jsonb default '[]',p_text_tokens integer default 0,p_expected_pages_sha256 text default null
)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare m public.notebook_materials%rowtype; asset public.notebook_material_assets%rowtype; old_key text;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,611));
 select * into m from public.notebook_materials n where n.id=p_material_id and n.user_id=p_user_id and n.deleted_at is null for update;
 if not found then return jsonb_build_object('ok',false,'reason','missing'); end if;
 if m.status='deleting' then return jsonb_build_object('ok',false,'reason','conflict'); end if;
 if not public.notebook_material_can_write(p_user_id) then return jsonb_build_object('ok',false,'reason','locked'); end if;
 perform public.notebook_material_assert_book(p_user_id,m.notebook_id);
 select * into asset from public.notebook_material_assets a where a.user_id=p_user_id and a.material_id=p_material_id and a.object_key=p_object_key for update;
 if not found then return jsonb_build_object('ok',false,'reason','missing'); end if;
 if asset.status='deleting' then return jsonb_build_object('ok',false,'reason','conflict'); end if;
 if asset.part='original' then
  old_key:=m.original_key;
  update public.notebook_materials set original_key=p_object_key,status=case when pages_key is null then 'uploaded' else status end,updated_at=now() where id=p_material_id returning * into m;
 elsif asset.part='pages' then
  if coalesce(right(m.pages_key,64),'')<>coalesce(p_expected_pages_sha256,'') and m.pages_key is distinct from p_object_key then return jsonb_build_object('ok',false,'reason','conflict'); end if;
  if p_status not in ('uploaded','ready') or jsonb_typeof(p_outline)<>'array' or p_text_tokens<0 then return jsonb_build_object('ok',false,'reason','invalid'); end if;
  old_key:=m.pages_key;
  update public.notebook_materials set pages_key=p_object_key,status=p_status,outline=p_outline,text_tokens=p_text_tokens,updated_at=now() where id=p_material_id returning * into m;
 end if;
 update public.notebook_material_assets set status='ready',updated_at=now() where object_key=p_object_key;
 return jsonb_build_object('ok',true,'material',to_jsonb(m),'obsoleteKey',case when old_key<>p_object_key then old_key else null end);
end; $$;

create or replace function public.rollback_notebook_material_asset(p_user_id uuid,p_material_id uuid,p_object_key text)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,611));
 -- A bounded in-flight PUT may finish after the first delete. Keep counted metadata
 -- for the 24-hour resweep window; no content hash can be reused while deleting.
 update public.notebook_material_assets a set status='deleting',updated_at=case when a.status='deleting' then a.updated_at else now() end
  where a.user_id=p_user_id and a.material_id=p_material_id and a.object_key=p_object_key
  and not exists(select 1 from public.notebook_materials m where m.id=p_material_id and (m.original_key=p_object_key or m.pages_key=p_object_key));
 return found;
end; $$;

create or replace function public.claim_notebook_material_asset_cleanup(p_user_id uuid,p_material_id uuid,p_object_key text,p_before timestamptz)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,611));
 update public.notebook_material_assets a set status='deleting',updated_at=case when a.status='deleting' then a.updated_at else now() end
  where a.user_id=p_user_id and a.material_id=p_material_id and a.object_key=p_object_key and (p_before is null or a.updated_at<p_before)
  and not exists(select 1 from public.notebook_materials m where m.id=p_material_id and (m.original_key=p_object_key or m.pages_key=p_object_key));
 return found;
end; $$;

create or replace function public.finish_notebook_material_asset_cleanup(p_user_id uuid,p_material_id uuid,p_object_key text,p_before timestamptz)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,611));
 delete from public.notebook_material_assets a where a.user_id=p_user_id and a.material_id=p_material_id and a.object_key=p_object_key
  and a.status='deleting' and a.updated_at<least(p_before,now()-interval '24 hours')
  and not exists(select 1 from public.notebook_materials m where m.id=p_material_id and (m.original_key=p_object_key or m.pages_key=p_object_key));
 return found;
end; $$;

create or replace function public.notebook_material_quota(p_user_id uuid,p_notebook_id text default null)
returns jsonb language sql security invoker set search_path='' as $$
 select jsonb_build_object('byteTotal',(select coalesce(sum(a.byte_size),0) from public.notebook_material_assets a where a.user_id=p_user_id),
  'materialCount',(select count(*) from public.notebook_materials m where m.user_id=p_user_id and m.deleted_at is null and (p_notebook_id is null or m.notebook_id=p_notebook_id)));
$$;

create or replace function public.notebook_material_assets_cleanup_due(p_before timestamptz,p_limit integer default 30)
returns setof public.notebook_material_assets language sql security invoker set search_path='' as $$
 select a.* from public.notebook_material_assets a join public.notebook_materials m on m.id=a.material_id
 where a.part in ('original','pages') and a.updated_at<p_before and a.object_key is distinct from m.original_key and a.object_key is distinct from m.pages_key
 order by a.updated_at limit greatest(1,least(100,coalesce(p_limit,30)));
$$;

create or replace function public.begin_notebook_material_delete(p_user_id uuid,p_material_id uuid)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,611));
 update public.notebook_materials m set status='deleting',updated_at=now() where m.user_id=p_user_id and m.id=p_material_id and m.deleted_at is null;
 return found;
end; $$;
create or replace function public.begin_notebook_material_banned_delete(p_user_id uuid,p_material_id uuid)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,611));
 perform 1 from public.account_restrictions r where r.user_id=p_user_id and r.banned and r.delete_after<=now()
  and (r.purged_at is null or r.purged_at<r.banned_at) for share;
 if not found then return false; end if;
 update public.notebook_materials m set status='deleting',updated_at=now() where m.user_id=p_user_id and m.id=p_material_id and m.deleted_at is null;
 return found;
end; $$;
create or replace function public.finish_notebook_material_delete(p_user_id uuid,p_material_id uuid)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,611));
 update public.notebook_materials m set deleted_at=now(),updated_at=now(),original_key=null,pages_key=null,outline='[]',text_tokens=0
  where m.user_id=p_user_id and m.id=p_material_id and m.status='deleting' and m.deleted_at is null;
 if not found then return false; end if;
 update public.notebook_material_assets a set status='deleting',updated_at=now() where a.user_id=p_user_id and a.material_id=p_material_id;
 return true;
end; $$;

create or replace function public.begin_notebook_material_retention_delete(p_user_id uuid,p_material_id uuid,p_cutoff timestamptz)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,611));
 -- A due list is advisory: renewal must be checked again at the destructive claim.
 if public.notebook_material_can_write(p_user_id) or not exists(select 1 from public.notebook_material_retention r where r.user_id=p_user_id and r.access_lost_at<p_cutoff) then
  return false;
 end if;
 return public.begin_notebook_material_delete(p_user_id,p_material_id);
end; $$;

create or replace function public.begin_notebook_material_tombstone_delete(p_user_id uuid,p_material_id uuid,p_notebook_id text)
returns boolean language plpgsql security invoker set search_path='' as $$
declare removed_at timestamptz;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,611));
 select r.deleted_at into removed_at from public.study_records r where r.user_id=p_user_id and r.record_type='notebook' and r.local_id=p_notebook_id for update;
 if not found or removed_at is null then return false; end if;
 update public.notebook_materials m set status='deleting',updated_at=now() where m.user_id=p_user_id and m.id=p_material_id and m.notebook_id=p_notebook_id and m.deleted_at is null;
 return found;
end; $$;

create or replace function public.begin_notebook_material_abandoned_delete(p_user_id uuid,p_material_id uuid,p_before timestamptz)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,611));
 update public.notebook_materials m set status='deleting',updated_at=now() where m.user_id=p_user_id and m.id=p_material_id and m.deleted_at is null
  and (m.status='deleting' or (m.status='pending' and m.updated_at<p_before));
 return found;
end; $$;

create or replace function public.move_notebook_materials(p_user_id uuid,p_source_id text,p_destination_id text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare count_items integer;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,611));
 if not public.notebook_material_can_write(p_user_id) then return jsonb_build_object('ok',false,'reason','locked'); end if;
 if p_source_id=p_destination_id then return jsonb_build_object('ok',false,'reason','invalid'); end if;
 perform public.notebook_material_assert_book(p_user_id,p_source_id);
 perform public.notebook_material_assert_book(p_user_id,p_destination_id);
 select count(*) into count_items from public.notebook_materials m where m.user_id=p_user_id and m.notebook_id in(p_source_id,p_destination_id) and m.deleted_at is null;
 if count_items>20 or exists(select 1 from public.notebook_materials a join public.notebook_materials b on a.sha256=b.sha256 and a.user_id=b.user_id
  where a.user_id=p_user_id and a.notebook_id=p_source_id and b.notebook_id=p_destination_id and a.deleted_at is null and b.deleted_at is null) then
  return jsonb_build_object('ok',false,'reason','quota');
 end if;
 update public.notebook_materials m set notebook_id=p_destination_id,section_id=null,updated_at=now() where m.user_id=p_user_id and m.notebook_id=p_source_id and m.deleted_at is null;
 return jsonb_build_object('ok',true);
end; $$;

create or replace function public.notebook_material_retention_due(p_cutoff timestamptz,p_limit integer default 20)
returns table(user_id uuid) language plpgsql security invoker set search_path='' as $$
begin
 insert into public.notebook_material_retention(user_id,access_lost_at)
 select distinct m.user_id,case when public.notebook_material_can_write(m.user_id) then null else now() end from public.notebook_materials m where m.deleted_at is null
 on conflict on constraint notebook_material_retention_pkey do update set
  access_lost_at=case when public.notebook_material_can_write(excluded.user_id) then null else coalesce(notebook_material_retention.access_lost_at,now()) end,updated_at=now();
 return query select r.user_id from public.notebook_material_retention r where r.access_lost_at<p_cutoff
  and not public.notebook_material_can_write(r.user_id) and exists(select 1 from public.notebook_materials m where m.user_id=r.user_id and m.deleted_at is null)
 order by r.access_lost_at limit greatest(1,least(100,coalesce(p_limit,20)));
end; $$;

create or replace function public.schedule_notebook_material_account_sweep(p_user_id uuid)
returns void language plpgsql security invoker set search_path='' as $$
begin
 if not exists(select 1 from public.account_restrictions r where r.user_id=p_user_id and r.deleting) then raise exception 'account_not_deleting'; end if;
 insert into public.notebook_material_account_sweeps(user_id,not_before) values(p_user_id,now()+interval '24 hours')
 on conflict(user_id) do update set not_before=greatest(notebook_material_account_sweeps.not_before,excluded.not_before);
end; $$;
create or replace function public.notebook_material_account_sweeps_due(p_before timestamptz,p_limit integer default 20)
returns setof public.notebook_material_account_sweeps language sql security invoker set search_path='' as $$
 select s.* from public.notebook_material_account_sweeps s where s.not_before<p_before and not exists(select 1 from auth.users u where u.id=s.user_id)
 order by s.not_before limit greatest(1,least(100,coalesce(p_limit,20)));
$$;
create or replace function public.finish_notebook_material_account_sweep(p_user_id uuid)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 if exists(select 1 from auth.users u where u.id=p_user_id) then return false; end if;
 delete from public.notebook_material_account_sweeps s where s.user_id=p_user_id;
 return found;
end; $$;
create or replace function public.notebook_material_tombstone_cleanup_due(p_before timestamptz,p_limit integer default 20)
returns setof public.notebook_materials language sql security invoker set search_path='' as $$
 select m.* from public.notebook_materials m where m.deleted_at<p_before
 order by m.deleted_at limit greatest(1,least(100,coalesce(p_limit,20)));
$$;
create or replace function public.finish_notebook_material_tombstone_cleanup(p_user_id uuid,p_material_id uuid,p_before timestamptz)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,611));
 delete from public.notebook_materials m where m.user_id=p_user_id and m.id=p_material_id and m.deleted_at<p_before;
 return found;
end; $$;

revoke all on function public.notebook_material_can_write(uuid),public.notebook_material_assert_book(uuid,text),
 public.prepare_notebook_material(uuid,uuid,text,text,text,text,bigint,integer,text,text),
 public.reserve_notebook_material_asset(uuid,uuid,text,text,text,bigint,text),
 public.finalize_notebook_material_asset(uuid,uuid,text,text,jsonb,integer,text),
 public.rollback_notebook_material_asset(uuid,uuid,text),public.begin_notebook_material_delete(uuid,uuid),public.begin_notebook_material_banned_delete(uuid,uuid),public.finish_notebook_material_delete(uuid,uuid),
 public.claim_notebook_material_asset_cleanup(uuid,uuid,text,timestamptz),public.finish_notebook_material_asset_cleanup(uuid,uuid,text,timestamptz),public.notebook_material_quota(uuid,text),
 public.begin_notebook_material_retention_delete(uuid,uuid,timestamptz),
 public.begin_notebook_material_tombstone_delete(uuid,uuid,text),public.notebook_material_assets_cleanup_due(timestamptz,integer),
 public.begin_notebook_material_abandoned_delete(uuid,uuid,timestamptz),
 public.notebook_material_refresh_retention(uuid),public.notebook_material_entitlement_changed(),
 public.schedule_notebook_material_account_sweep(uuid),public.notebook_material_account_sweeps_due(timestamptz,integer),public.finish_notebook_material_account_sweep(uuid),
 public.notebook_material_tombstone_cleanup_due(timestamptz,integer),public.finish_notebook_material_tombstone_cleanup(uuid,uuid,timestamptz),
 public.move_notebook_materials(uuid,text,text),public.notebook_material_retention_due(timestamptz,integer) from public,anon,authenticated;
grant execute on function public.notebook_material_can_write(uuid),public.notebook_material_assert_book(uuid,text),
 public.prepare_notebook_material(uuid,uuid,text,text,text,text,bigint,integer,text,text),
 public.reserve_notebook_material_asset(uuid,uuid,text,text,text,bigint,text),
 public.finalize_notebook_material_asset(uuid,uuid,text,text,jsonb,integer,text),
 public.rollback_notebook_material_asset(uuid,uuid,text),public.begin_notebook_material_delete(uuid,uuid),public.begin_notebook_material_banned_delete(uuid,uuid),public.finish_notebook_material_delete(uuid,uuid),
 public.claim_notebook_material_asset_cleanup(uuid,uuid,text,timestamptz),public.finish_notebook_material_asset_cleanup(uuid,uuid,text,timestamptz),public.notebook_material_quota(uuid,text),
 public.begin_notebook_material_retention_delete(uuid,uuid,timestamptz),
 public.begin_notebook_material_tombstone_delete(uuid,uuid,text),public.notebook_material_assets_cleanup_due(timestamptz,integer),
 public.begin_notebook_material_abandoned_delete(uuid,uuid,timestamptz),
 public.notebook_material_refresh_retention(uuid),public.notebook_material_entitlement_changed(),
 public.schedule_notebook_material_account_sweep(uuid),public.notebook_material_account_sweeps_due(timestamptz,integer),public.finish_notebook_material_account_sweep(uuid),
 public.notebook_material_tombstone_cleanup_due(timestamptz,integer),public.finish_notebook_material_tombstone_cleanup(uuid,uuid,timestamptz),
 public.move_notebook_materials(uuid,text,text),public.notebook_material_retention_due(timestamptz,integer) to service_role;
commit;
