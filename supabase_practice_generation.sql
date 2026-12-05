-- 「根据错题出题」。需要先跑过 supabase_community.sql 和最终的
-- supabase_advance_credit_v3.sql。部署前执行，可重复执行。
-- 与 card_generation_jobs 完全独立：出题排队不会挡住学习卡片生成。
begin;
create table if not exists public.practice_generation_jobs (
 id uuid primary key, user_id uuid not null references auth.users(id) on delete cascade,
 status text not null default 'queued' check(status in ('queued','running','succeeded','failed')),
 requested_count integer not null check(requested_count between 1 and 6),
 free_generation boolean not null, charged_credits integer not null default 0,
 subject text not null, source_ids jsonb not null, source_context jsonb,
 request_payload jsonb, questions jsonb, note text not null default '',
 created_at timestamptz not null default now(), started_at timestamptz, last_dispatched_at timestamptz, finished_at timestamptz
);
alter table public.practice_generation_jobs add column if not exists source_context jsonb;
create unique index if not exists practice_generation_one_active on public.practice_generation_jobs(user_id) where status in ('queued','running');
create index if not exists practice_generation_user on public.practice_generation_jobs(user_id,created_at desc);
alter table public.practice_generation_jobs enable row level security;
revoke all on public.practice_generation_jobs from public,anon,authenticated;
grant select,insert,update,delete on public.practice_generation_jobs to service_role;

-- 用户主动换一道的 durable operation。question_key 只标识生成题副本，
-- 不引用错题本 entry，因此两边可以独立删除。
create table if not exists public.practice_generation_replacements (
 id uuid primary key,
 user_id uuid not null references auth.users(id) on delete cascade,
 job_id uuid not null references public.practice_generation_jobs(id) on delete cascade,
 question_key text not null check(length(trim(question_key)) between 1 and 200),
 expected_stem text not null default '',
 intent text not null check(intent in ('easier','similar','harder','rephrase')),
 status text not null default 'queued' check(status in ('queued','running','succeeded','failed')),
 free_generation boolean not null default false,
 charged_credits integer not null default 0,
 request_payload jsonb, question jsonb, note text not null default '',
 created_at timestamptz not null default now(), started_at timestamptz,
 last_dispatched_at timestamptz, finished_at timestamptz
);
create index if not exists practice_generation_replacement_user
  on public.practice_generation_replacements(user_id,created_at desc);
create index if not exists practice_generation_replacement_job
  on public.practice_generation_replacements(job_id,created_at desc);
alter table public.practice_generation_replacements enable row level security;
revoke all on public.practice_generation_replacements from public,anon,authenticated;
grant select,insert,update,delete on public.practice_generation_replacements to service_role;

-- Keep the temporary generated-question area bounded without purging on page load.
-- At most 20 old unlinked records are removed per successful generation. Legacy
-- rows without generatedId are intentionally left alone until an explicit user
-- cleanup action can safely identify them.
create or replace function public.prune_practice_generated_questions(
 p_user uuid, p_limit integer default 20, p_max_remove integer default 20
)
returns integer language plpgsql security definer set search_path='' as $$
declare total_count integer; removed_count integer := 0; target record;
begin
 if p_limit < 1 or p_max_remove < 1 then return 0; end if;
 select count(*)::integer into total_count
 from public.practice_generation_jobs j
 cross join lateral jsonb_array_elements(coalesce(j.questions,'[]'::jsonb)) as item(value)
 where j.user_id=p_user and j.status='succeeded';
 if total_count <= p_limit then return 0; end if;
 for target in
   select j.id, item.value->>'generatedId' as question_key
   from public.practice_generation_jobs j
   cross join lateral jsonb_array_elements(coalesce(j.questions,'[]'::jsonb)) with ordinality as item(value,ordinality)
   where j.user_id=p_user and j.status='succeeded'
     and item.value ? 'generatedId'
     and coalesce(item.value->>'wrongBookEntryId','')=''
     and coalesce(item.value->>'retain','false') <> 'true'
   order by j.created_at asc, item.ordinality asc
   limit least(total_count-p_limit,p_max_remove)
 loop
   update public.practice_generation_jobs j set questions=(
     select coalesce(jsonb_agg(item.value order by item.ordinality),'[]'::jsonb)
     from jsonb_array_elements(coalesce(j.questions,'[]'::jsonb)) with ordinality as item(value,ordinality)
     where coalesce(item.value->>'generatedId','') <> target.question_key
   ) where j.id=target.id and j.user_id=p_user and j.status='succeeded';
   removed_count := removed_count + 1;
 end loop;
 return removed_count;
end; $$;
revoke all on function public.prune_practice_generated_questions(uuid,integer,integer) from public,anon,authenticated;
grant execute on function public.prune_practice_generated_questions(uuid,integer,integer) to service_role;

-- 结果保存与扣量共用一个事务：重试不会重复扣量。
drop function if exists public.finish_practice_generation(uuid,jsonb,text,boolean);
create or replace function public.finish_practice_generation(
 p_job uuid,p_questions jsonb,p_note text,p_failed boolean default false,p_metadata jsonb default '{}'::jsonb
)
returns void language plpgsql security definer set search_path='' as $$
declare j public.practice_generation_jobs%rowtype; n integer; usage_row record;
begin
 select * into j from public.practice_generation_jobs where id=p_job for update;
 if not found or j.status not in ('queued','running') then return; end if;
 if exists(select 1 from public.account_restrictions where user_id=j.user_id and banned) then p_failed:=true; p_note:='账号已封禁，本次出题未扣量'; end if;
 if p_failed then
  update public.practice_generation_jobs set status='failed',note=left(p_note,1000),request_payload=null,finished_at=now() where id=p_job;
  return;
 end if;
 if jsonb_typeof(p_questions) <> 'array' then raise exception 'invalid_questions'; end if;
 n:=jsonb_array_length(p_questions);
 if n>j.requested_count then raise exception 'invalid_questions'; end if;
 if n=0 then
  update public.practice_generation_jobs set status='failed',note='AI 未返回可交付练习，本次未扣量',request_payload=null,finished_at=now() where id=p_job;
  return;
 end if;
 if not j.free_generation then
  -- 结算时通过统一解析器重新核对权益，覆盖 pending advance 和“生成期间套餐到期”。
  -- consume_subscription_usage 仍然是实际额度扣减的唯一权威。
  if public.resolve_effective_plan_key(j.user_id)='free' then
   update public.practice_generation_jobs set status='failed',note='套餐已到期，本次出题未扣量',request_payload=null,finished_at=now() where id=p_job; return;
  end if;
  -- 这是一次 batch operation，无论交付 1 道还是 6 道都固定消耗 5。
  select * into usage_row from public.consume_subscription_usage(j.user_id,'default',5);
  if not usage_row.ok then
   update public.practice_generation_jobs set status='failed',note='出题期间额度已被其他请求使用，本次未扣量，请补充额度后重试',request_payload=null,finished_at=now() where id=p_job; return;
  end if;
 end if;
 update public.practice_generation_jobs set status='succeeded',questions=p_questions,note=left(p_note,1000),charged_credits=case when j.free_generation then 0 else 5 end,request_payload=null,finished_at=now() where id=p_job;
 perform public.prune_practice_generated_questions(j.user_id,20,20);
end; $$;
revoke all on function public.finish_practice_generation(uuid,jsonb,text,boolean,jsonb) from public,anon,authenticated;
grant execute on function public.finish_practice_generation(uuid,jsonb,text,boolean,jsonb) to service_role;

-- 封禁账号 90 天到期的清理要连新表一起删，否则出的题会留在库里。
create or replace function public.purge_banned_learning_data(p_user uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare r public.account_restrictions%rowtype; t text;
begin
 select * into r from public.account_restrictions where user_id=p_user for update;
 if not found or not r.banned or r.delete_after is null or r.delete_after>now() or (r.purged_at is not null and r.purged_at>=r.banned_at) then return false; end if;
 foreach t in array array['study_records','study_backup_sync_state','batch_check_jobs','study_reply_jobs','card_generation_jobs','card_generation_replacements','practice_generation_jobs','practice_generation_replacements'] loop
  if to_regclass('public.'||t) is not null then execute format('delete from public.%I where user_id=$1',t) using p_user; end if;
 end loop;
 update public.account_restrictions set purged_at=now() where user_id=p_user;
 return true;
end; $$;
revoke all on function public.purge_banned_learning_data(uuid) from public,anon,authenticated;
grant execute on function public.purge_banned_learning_data(uuid) to service_role;
commit;
