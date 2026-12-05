-- Requires supabase_community.sql and the final subscription runtime from
-- supabase_advance_credit_v3.sql. Run after v3, before deploy.
begin;
create table if not exists public.card_generation_jobs (
 id uuid primary key, user_id uuid not null references auth.users(id) on delete cascade,
 status text not null default 'queued' check(status in ('queued','running','succeeded','failed')),
 requested_count integer not null check(requested_count between 1 and 10),
 free_generation boolean not null, charged_credits integer not null default 0,
 subject text not null, chapter text not null, source_id text not null,
 source_context jsonb, request_payload jsonb, cards jsonb, note text not null default '',
 created_at timestamptz not null default now(), started_at timestamptz, last_dispatched_at timestamptz, finished_at timestamptz
);
alter table public.card_generation_jobs add column if not exists source_context jsonb;
create unique index if not exists card_generation_one_active on public.card_generation_jobs(user_id) where status in ('queued','running');
create index if not exists card_generation_user on public.card_generation_jobs(user_id,created_at desc);
alter table public.card_generation_jobs enable row level security;
revoke all on public.card_generation_jobs from public,anon,authenticated;
grant select,insert,update,delete on public.card_generation_jobs to service_role;

-- A regeneration is a durable single-card operation. It replaces only the
-- selected generated-card record after the provider result has been checked;
-- an already-saved local flashcard remains independent.
create table if not exists public.card_generation_replacements (
 id uuid primary key,
 user_id uuid not null references auth.users(id) on delete cascade,
 job_id uuid not null references public.card_generation_jobs(id) on delete cascade,
 card_key text not null check(length(trim(card_key)) between 1 and 200),
 expected_front text not null default '',
 status text not null default 'queued' check(status in ('queued','running','succeeded','failed')),
 free_generation boolean not null default false, charged_credits integer not null default 0,
 request_payload jsonb, card jsonb, note text not null default '',
 created_at timestamptz not null default now(), started_at timestamptz,
 last_dispatched_at timestamptz, finished_at timestamptz
);
create index if not exists card_generation_replacement_user
  on public.card_generation_replacements(user_id,created_at desc);
create index if not exists card_generation_replacement_job
  on public.card_generation_replacements(job_id,created_at desc);
alter table public.card_generation_replacements enable row level security;
revoke all on public.card_generation_replacements from public,anon,authenticated;
grant select,insert,update,delete on public.card_generation_replacements to service_role;

-- Keep the generated-card shelf bounded without touching local saved cards.
create or replace function public.prune_card_generated_cards(
 p_user uuid, p_limit integer default 20, p_max_remove integer default 20
)
returns integer language plpgsql security definer set search_path='' as $$
declare total_count integer; removed_count integer := 0; target record;
begin
 if p_limit < 1 or p_max_remove < 1 then return 0; end if;
 -- Older successful rows predate generatedId. Backfill stable keys before
 -- pruning so removing several cards from one legacy batch cannot renumber the
 -- later targets during this same transaction.
 update public.card_generation_jobs j set cards=(
   select coalesce(jsonb_agg(
     case
       when jsonb_typeof(item.value)='object' and not (item.value ? 'generatedId')
         then item.value || jsonb_build_object('generatedId',format('%s:%s',j.id,item.ordinality-1))
       else item.value
     end order by item.ordinality
   ),'[]'::jsonb)
   from jsonb_array_elements(coalesce(j.cards,'[]'::jsonb)) with ordinality as item(value,ordinality)
 )
 where j.user_id=p_user and j.status='succeeded'
   and exists(
     select 1 from jsonb_array_elements(coalesce(j.cards,'[]'::jsonb)) as item(value)
     where jsonb_typeof(item.value)='object' and not (item.value ? 'generatedId')
   );
 select count(*)::integer into total_count
 from public.card_generation_jobs j
 cross join lateral jsonb_array_elements(coalesce(j.cards,'[]'::jsonb)) as item(value)
 where j.user_id=p_user and j.status='succeeded';
 if total_count <= p_limit then return 0; end if;
 for target in
   select j.id,
     coalesce(item.value->>'generatedId',format('%s:%s',j.id,item.ordinality-1)) as card_key
   from public.card_generation_jobs j
   cross join lateral jsonb_array_elements(coalesce(j.cards,'[]'::jsonb)) with ordinality as item(value,ordinality)
   where j.user_id=p_user and j.status='succeeded'
   order by j.created_at asc, item.ordinality asc
   limit least(total_count-p_limit,p_max_remove)
 loop
   update public.card_generation_jobs j set cards=(
     select coalesce(jsonb_agg(item.value order by item.ordinality),'[]'::jsonb)
     from jsonb_array_elements(coalesce(j.cards,'[]'::jsonb)) with ordinality as item(value,ordinality)
     where coalesce(item.value->>'generatedId',format('%s:%s',j.id,item.ordinality-1)) <> target.card_key
   ) where j.id=target.id and j.user_id=p_user and j.status='succeeded';
   removed_count := removed_count + 1;
 end loop;
 return removed_count;
end; $$;
revoke all on function public.prune_card_generated_cards(uuid,integer,integer) from public,anon,authenticated;
grant execute on function public.prune_card_generated_cards(uuid,integer,integer) to service_role;

-- Result storage and billing share one transaction: a retry cannot charge twice.
create or replace function public.finish_card_generation(p_job uuid,p_cards jsonb,p_note text,p_failed boolean default false)
returns void language plpgsql security definer set search_path='' as $$
declare j public.card_generation_jobs%rowtype; n integer; usage_row record;
begin
 select * into j from public.card_generation_jobs where id=p_job for update;
 if not found or j.status not in ('queued','running') then return; end if;
 if exists(select 1 from public.account_restrictions where user_id=j.user_id and banned) then p_failed:=true; p_note:='账号已封禁，本次生成未扣量'; end if;
 if p_failed then
  update public.card_generation_jobs set status='failed',note=left(p_note,1000),request_payload=null,finished_at=now() where id=p_job;
  return;
 end if;
 if jsonb_typeof(p_cards) <> 'array' then raise exception 'invalid_cards'; end if;
 n:=jsonb_array_length(p_cards);
 if n>j.requested_count then raise exception 'invalid_cards'; end if;
 if n>0 and not j.free_generation then
  -- Feature entitlement is rechecked at settlement through the same resolver
  -- as submit/check-usage. This includes pending first-payment advances and
  -- expiry during generation; consume_subscription_usage remains the quota authority.
  if public.resolve_effective_plan_key(j.user_id)='free' then
   update public.card_generation_jobs set status='failed',note='套餐已到期，本次生成未扣量',request_payload=null,finished_at=now() where id=p_job; return;
  end if;
  select * into usage_row from public.consume_subscription_usage(j.user_id,'default',n);
  if not usage_row.ok then
   update public.card_generation_jobs set status='failed',note='生成期间额度已被其他请求使用，本次未扣量，请补充额度后重试',request_payload=null,finished_at=now() where id=p_job; return;
  end if;
 end if;
 update public.card_generation_jobs set status='succeeded',cards=p_cards,note=left(p_note,1000),charged_credits=case when j.free_generation then 0 else n end,request_payload=null,finished_at=now() where id=p_job;
 perform public.prune_card_generated_cards(j.user_id,20,20);
end; $$;
revoke all on function public.finish_card_generation(uuid,jsonb,text,boolean) from public,anon,authenticated;
grant execute on function public.finish_card_generation(uuid,jsonb,text,boolean) to service_role;
commit;
