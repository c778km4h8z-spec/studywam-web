-- 学习记忆 V1（docs/LEARNING_MEMORY_PLAN.md §3、§8）。
-- 在 supabase_community.sql 与 supabase_practice_generation.sql 之后执行；可重复执行，不改任何已有数据。
-- 浏览器只能读自己的 active 记录；所有写入只经 Worker（service_role）调用下面的函数。
begin;

create table if not exists public.learning_memories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  source text not null check (source in ('ai', 'user')),
  kind text not null check (kind in ('preference', 'goal', 'background', 'misconception', 'other')),
  subject text check (subject is null or subject in ('math', 'physics', 'chemistry', 'biology', 'general')),
  content text,
  evidence jsonb not null default '[]'::jsonb
    check (jsonb_typeof(evidence) = 'array' and jsonb_array_length(evidence) <= 5),
  status text not null default 'active' check (status in ('active', 'deleted')),
  deleted_by text check (deleted_by is null or deleted_by in ('user', 'ai', 'undo')),
  fingerprint text not null check (fingerprint ~ '^[a-f0-9]{64}$'),
  previous_content text,
  previous_fingerprint text check (previous_fingerprint is null or previous_fingerprint ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  last_used_at timestamptz,
  -- 有效记录必须有 1–200 字内容；墓碑在保留期后可以清空内容，只留指纹防止复活。
  constraint learning_memories_active_content check (
    status = 'deleted' or (content is not null and char_length(content) between 1 and 200)
  ),
  constraint learning_memories_deleted_state check (
    (status = 'active' and deleted_at is null and deleted_by is null)
    or (status = 'deleted' and deleted_at is not null and deleted_by is not null)
  )
);

create index if not exists learning_memories_user_status on public.learning_memories (user_id, status);
create index if not exists learning_memories_user_fingerprint on public.learning_memories (user_id, fingerprint);

alter table public.learning_memories enable row level security;
revoke all on public.learning_memories from public, anon, authenticated;
grant select on public.learning_memories to authenticated;
grant all on public.learning_memories to service_role;

drop policy if exists learning_memories_read_own_active on public.learning_memories;
create policy learning_memories_read_own_active on public.learning_memories
  for select to authenticated
  using (user_id = (select auth.uid()) and status = 'active');

-- 与学习数据一致：封禁账号不能读取（supabase_community.sql 的 current_account_active）。
do $$ begin
  if to_regprocedure('public.current_account_active()') is not null then
    execute 'drop policy if exists account_must_be_active on public.learning_memories';
    execute 'create policy account_must_be_active on public.learning_memories as restrictive for all to authenticated using ((select public.current_account_active())) with check ((select public.current_account_active()))';
  end if;
end $$;

-- 同一账号的写操作串行执行，保证上限与去重检查不被并发穿透。
create or replace function public.learning_memory_lock(p_user uuid)
returns void language sql volatile set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended('learning_memory:' || p_user::text, 0));
$$;

-- 新增。AI 不能记回学生删除 / 撤销过的内容（M-6）；学生自己可以再写。
create or replace function public.learning_memory_add(
  p_user uuid, p_source text, p_kind text, p_subject text, p_content text,
  p_fingerprint text, p_evidence jsonb, p_limit integer
) returns jsonb language plpgsql volatile set search_path = '' as $$
declare r public.learning_memories;
begin
  perform public.learning_memory_lock(p_user);
  if exists (select 1 from public.learning_memories where user_id = p_user and fingerprint = p_fingerprint and status = 'active') then
    return jsonb_build_object('ok', false, 'reason', 'duplicate');
  end if;
  if p_source = 'ai' and exists (select 1 from public.learning_memories where user_id = p_user and fingerprint = p_fingerprint and status = 'deleted') then
    return jsonb_build_object('ok', false, 'reason', 'forgotten');
  end if;
  if (select count(*) from public.learning_memories where user_id = p_user and status = 'active') >= greatest(p_limit, 0) then
    return jsonb_build_object('ok', false, 'reason', 'limit_reached');
  end if;
  insert into public.learning_memories (user_id, source, kind, subject, content, fingerprint, evidence)
  values (p_user, p_source, p_kind, nullif(p_subject, ''), p_content, p_fingerprint, coalesce(p_evidence, '[]'::jsonb))
  returning * into r;
  return jsonb_build_object('ok', true, 'memory', to_jsonb(r));
end $$;

-- 修改。AI 只能改自己记的（M-5）；旧内容留作「撤销修改」。
create or replace function public.learning_memory_update(
  p_user uuid, p_id uuid, p_actor text, p_content text, p_fingerprint text
) returns jsonb language plpgsql volatile set search_path = '' as $$
declare r public.learning_memories;
begin
  perform public.learning_memory_lock(p_user);
  select * into r from public.learning_memories where id = p_id and user_id = p_user and status = 'active' for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if p_actor = 'ai' and r.source <> 'ai' then return jsonb_build_object('ok', false, 'reason', 'forbidden'); end if;
  if r.fingerprint = p_fingerprint then return jsonb_build_object('ok', true, 'memory', to_jsonb(r), 'unchanged', true); end if;
  if exists (select 1 from public.learning_memories where user_id = p_user and fingerprint = p_fingerprint and status = 'active' and id <> p_id) then
    return jsonb_build_object('ok', false, 'reason', 'duplicate');
  end if;
  if p_actor = 'ai' and exists (select 1 from public.learning_memories where user_id = p_user and fingerprint = p_fingerprint and status = 'deleted') then
    return jsonb_build_object('ok', false, 'reason', 'forgotten');
  end if;
  update public.learning_memories
     set previous_content = content, previous_fingerprint = fingerprint,
         content = p_content, fingerprint = p_fingerprint, updated_at = now()
   where id = p_id
  returning * into r;
  return jsonb_build_object('ok', true, 'memory', to_jsonb(r));
end $$;

-- 删除（软删除，留墓碑）。AI 只能删自己记的。
create or replace function public.learning_memory_delete(p_user uuid, p_id uuid, p_actor text)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare r public.learning_memories;
begin
  perform public.learning_memory_lock(p_user);
  select * into r from public.learning_memories where id = p_id and user_id = p_user and status = 'active' for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if p_actor = 'ai' and r.source <> 'ai' then return jsonb_build_object('ok', false, 'reason', 'forbidden'); end if;
  update public.learning_memories
     set status = 'deleted', deleted_by = p_actor, deleted_at = now(), updated_at = now()
   where id = p_id
  returning * into r;
  return jsonb_build_object('ok', true, 'memory', to_jsonb(r));
end $$;

-- 撤销回答下方提示里的一次操作（§7.1）：
--   add    → 删除并记墓碑（deleted_by = 'undo'，AI 不能再记回）
--   update → 恢复上一版内容
--   forget → 恢复被 AI 删除的记录
create or replace function public.learning_memory_undo(p_user uuid, p_id uuid, p_op text)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare r public.learning_memories;
begin
  perform public.learning_memory_lock(p_user);
  select * into r from public.learning_memories where id = p_id and user_id = p_user for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if p_op = 'add' then
    if r.status <> 'active' then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
    update public.learning_memories set status = 'deleted', deleted_by = 'undo', deleted_at = now(), updated_at = now()
     where id = p_id returning * into r;
  elsif p_op = 'update' then
    if r.status <> 'active' or r.previous_content is null then return jsonb_build_object('ok', false, 'reason', 'nothing_to_undo'); end if;
    if exists (select 1 from public.learning_memories where user_id = p_user and fingerprint = r.previous_fingerprint and status = 'active' and id <> p_id) then
      return jsonb_build_object('ok', false, 'reason', 'duplicate');
    end if;
    update public.learning_memories
       set content = previous_content, fingerprint = previous_fingerprint,
           previous_content = null, previous_fingerprint = null, updated_at = now()
     where id = p_id returning * into r;
  elsif p_op = 'forget' then
    if r.status <> 'deleted' or r.deleted_by <> 'ai' or r.content is null then return jsonb_build_object('ok', false, 'reason', 'nothing_to_undo'); end if;
    if exists (select 1 from public.learning_memories where user_id = p_user and fingerprint = r.fingerprint and status = 'active') then
      return jsonb_build_object('ok', false, 'reason', 'duplicate');
    end if;
    update public.learning_memories set status = 'active', deleted_by = null, deleted_at = null, updated_at = now()
     where id = p_id returning * into r;
  else
    return jsonb_build_object('ok', false, 'reason', 'invalid_operation');
  end if;
  return jsonb_build_object('ok', true, 'memory', to_jsonb(r));
end $$;

-- 全部清除：所有有效记录转为墓碑（学生删除），AI 不能再记回。
create or replace function public.learning_memory_clear_all(p_user uuid)
returns integer language plpgsql volatile set search_path = '' as $$
declare n integer;
begin
  perform public.learning_memory_lock(p_user);
  update public.learning_memories
     set status = 'deleted', deleted_by = 'user', deleted_at = now(), updated_at = now()
   where user_id = p_user and status = 'active';
  get diagnostics n = row_count;
  return n;
end $$;

-- 墓碑保留期（§8）：软删除满 30 天后清空内容，只留指纹。由定时任务调用。
create or replace function public.learning_memory_purge_tombstones(p_older_than interval default interval '30 days')
returns integer language plpgsql volatile set search_path = '' as $$
declare n integer;
begin
  update public.learning_memories
     set content = null, previous_content = null, previous_fingerprint = null, evidence = '[]'::jsonb
   where status = 'deleted' and deleted_at < now() - p_older_than
     and (content is not null or previous_content is not null or evidence <> '[]'::jsonb);
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function
  public.learning_memory_lock(uuid),
  public.learning_memory_add(uuid, text, text, text, text, text, jsonb, integer),
  public.learning_memory_update(uuid, uuid, text, text, text),
  public.learning_memory_delete(uuid, uuid, text),
  public.learning_memory_undo(uuid, uuid, text),
  public.learning_memory_clear_all(uuid),
  public.learning_memory_purge_tombstones(interval)
  from public, anon, authenticated;
grant execute on function
  public.learning_memory_lock(uuid),
  public.learning_memory_add(uuid, text, text, text, text, text, jsonb, integer),
  public.learning_memory_update(uuid, uuid, text, text, text),
  public.learning_memory_delete(uuid, uuid, text),
  public.learning_memory_undo(uuid, uuid, text),
  public.learning_memory_clear_all(uuid),
  public.learning_memory_purge_tombstones(interval)
  to service_role;

-- 封禁到期清理要连记忆一起删（在 supabase_practice_generation.sql 的表清单上加入 learning_memories）。
do $$ begin
  if to_regclass('public.account_restrictions') is not null then
    execute $f$
create or replace function public.purge_banned_learning_data(p_user uuid)
returns boolean language plpgsql security definer set search_path='' as $body$
declare r public.account_restrictions%rowtype; t text;
begin
 select * into r from public.account_restrictions where user_id=p_user for update;
 if not found or not r.banned or r.delete_after is null or r.delete_after>now() or (r.purged_at is not null and r.purged_at>=r.banned_at) then return false; end if;
 foreach t in array array['study_records','study_backup_sync_state','batch_check_jobs','study_reply_jobs','card_generation_jobs','card_generation_replacements','practice_generation_jobs','practice_generation_replacements','learning_memories'] loop
  if to_regclass('public.'||t) is not null then execute format('delete from public.%I where user_id=$1',t) using p_user; end if;
 end loop;
 update public.account_restrictions set purged_at=now(),retention_pending=false where user_id=p_user;
 return true;
end; $body$;
$f$;
    execute 'revoke all on function public.purge_banned_learning_data(uuid) from public,anon,authenticated';
    execute 'grant execute on function public.purge_banned_learning_data(uuid) to service_role';
  end if;
end $$;

commit;
