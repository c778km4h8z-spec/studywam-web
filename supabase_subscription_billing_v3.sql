-- StudyWAM subscription and fixed-cost billing v3.
-- Run after payment_state_machine_v2, advance_credit_v3, card/practice jobs,
-- deepseek_token_billing and provider_token_billing_v2. Safe to rerun.
-- This migration intentionally does not change public.app_settings.

begin;

alter table public.usage_entitlements
  alter column free_limit set default 30,
  alter column quota_limit set default 30,
  alter column period_started_at set default now(),
  alter column period_ends_at set default (now() + interval '30 days'),
  add column if not exists topup_granted integer not null default 0
    check (topup_granted >= 0);

-- Existing balance is the minimum reliably known denominator. Future grants are
-- recorded by the payment grant function below.
update public.usage_entitlements
set topup_granted = greatest(topup_granted, coalesce(topup_balance, 0));

-- Free users receive a rolling 30-day window. This one-time initialization
-- preserves usage already recorded in the current row and is therefore safe to rerun.
update public.usage_entitlements
set
  free_limit = 30,
  quota_limit = 30,
  quota_used = least(coalesce(quota_used, used_count, 0), 30),
  period_started_at = coalesce(period_started_at, now()),
  period_ends_at = coalesce(period_ends_at, now() + interval '30 days'),
  updated_at = now()
where not unlocked
  and coalesce(plan_key, 'free') = 'free';

create or replace function public.refresh_usage_period(p_target_user_id uuid)
returns public.usage_entitlements
language plpgsql
security definer
set search_path = ''
as $$
declare
  entitlement public.usage_entitlements%rowtype;
begin
  insert into public.usage_entitlements (
    user_id, free_limit, plan_key, quota_limit, quota_used,
    used_count, model_usage, period_started_at, period_ends_at
  ) values (
    p_target_user_id, 30, 'free', 30, 0,
    0, '{}'::jsonb, now(), now() + interval '30 days'
  )
  on conflict (user_id) do nothing;

  select row_value.* into entitlement
  from public.usage_entitlements as row_value
  where row_value.user_id = p_target_user_id
  for update;

  if entitlement.unlocked then
    return entitlement;
  end if;

  if coalesce(entitlement.plan_key, 'free') = 'free' then
    if entitlement.period_started_at is null or entitlement.period_ends_at is null then
      update public.usage_entitlements
      set free_limit = 30, quota_limit = 30,
          period_started_at = now(), period_ends_at = now() + interval '30 days',
          updated_at = now()
      where user_id = p_target_user_id
      returning * into entitlement;
    elsif entitlement.period_ends_at <= now() then
      update public.usage_entitlements
      set free_limit = 30, quota_limit = 30, quota_used = 0, used_count = 0,
          model_usage = '{}'::jsonb,
          period_started_at = now(), period_ends_at = now() + interval '30 days',
          updated_at = now()
      where user_id = p_target_user_id
      returning * into entitlement;
    end if;
    return entitlement;
  end if;

  -- Paid plans do not silently renew. When their fixed 30-day term expires,
  -- the same row becomes a fresh Free 30-day entitlement.
  if entitlement.period_ends_at is null or entitlement.period_ends_at <= now() then
    update public.usage_entitlements
    set unlocked = false, plan_key = 'free', free_limit = 30, quota_limit = 30,
        quota_used = 0, used_count = 0, model_usage = '{}'::jsonb,
        period_started_at = now(), period_ends_at = now() + interval '30 days',
        subscription_order_id = null, advance_model_access = false,
        updated_at = now()
    where user_id = p_target_user_id
    returning * into entitlement;
  end if;

  return entitlement;
end;
$$;

revoke all on function public.refresh_usage_period(uuid) from public, anon, authenticated;
grant execute on function public.refresh_usage_period(uuid) to service_role;

-- One product AI experience: requested_model is accepted for legacy callers but
-- new consumption always records the canonical default key. Extra usage is used
-- only when the 30-day balance is exactly zero; a request never straddles pools.
create or replace function public.consume_subscription_usage(
  target_user_id uuid,
  requested_model text default 'default',
  usage_weight integer default 1
)
returns table (
  ok boolean, access_mode text, unlocked boolean, plan_key text, plan_label text,
  quota_limit integer, quota_used integer, remaining integer, topup_balance integer,
  model_usage jsonb, period_ends_at timestamptz, model_allowed boolean,
  reason text, used_topup boolean
)
language plpgsql security definer set search_path = '' as $$
declare
  entitlement public.usage_entitlements%rowtype;
  plan text;
  weight integer := greatest(1, coalesce(usage_weight, 1));
  plan_limit integer;
  cycle_remaining integer;
  failure_reason text := null;
  use_topup boolean := false;
begin
  entitlement := public.refresh_usage_period(target_user_id);
  select e.* into entitlement from public.usage_entitlements e
    where e.user_id = target_user_id for update;

  plan := case when entitlement.unlocked then 'lifetime'
    else public.resolve_effective_plan_key(target_user_id) end;
  plan_limit := coalesce(entitlement.quota_limit, case plan
    when 'free' then 30 when 'plus' then 200 when 'pro' then 400 when 'max' then 1000 end);
  cycle_remaining := greatest(0, coalesce(plan_limit, 0) - coalesce(entitlement.quota_used, 0));

  if lower(trim(coalesce(requested_model, 'default'))) <> 'default' then
    failure_reason := 'model_locked';
  end if;

  if failure_reason is null and plan <> 'lifetime' and cycle_remaining < weight then
    if cycle_remaining = 0 and coalesce(entitlement.topup_balance, 0) >= weight then
      use_topup := true;
    else
      failure_reason := 'quota_exhausted';
    end if;
  end if;

  if failure_reason is null then
    update public.usage_entitlements e set
      quota_used = case when use_topup or plan = 'lifetime' then e.quota_used else e.quota_used + weight end,
      topup_balance = case when use_topup then e.topup_balance - weight else e.topup_balance end,
      used_count = e.used_count + 1,
      model_usage = coalesce(e.model_usage, '{}'::jsonb) || jsonb_build_object(
        'default', coalesce(nullif(e.model_usage ->> 'default', '')::integer, 0) + weight
      ),
      updated_at = now()
    where e.user_id = target_user_id returning e.* into entitlement;
  end if;

  return query select
    failure_reason is null,
    case when plan='lifetime' then 'lifetime' when plan='free' then 'free' else 'subscription' end,
    plan='lifetime', plan,
    case plan when 'free' then '免费' when 'plus' then 'Plus' when 'pro' then 'Pro'
      when 'max' then 'Max' else '永久权益' end,
    case when plan='lifetime' then null else plan_limit end,
    coalesce(entitlement.quota_used, 0),
    case when plan='lifetime' then null else greatest(0, plan_limit-coalesce(entitlement.quota_used,0)) end,
    coalesce(entitlement.topup_balance,0), coalesce(entitlement.model_usage,'{}'::jsonb),
    entitlement.period_ends_at, failure_reason <> 'model_locked', failure_reason,
    failure_reason is null and use_topup;
end;
$$;

revoke all on function public.consume_subscription_usage(uuid,text,integer) from public,anon,authenticated;
grant execute on function public.consume_subscription_usage(uuid,text,integer) to service_role;

-- Fixed-cost actions share the same entitlement row and token ledger as token
-- billing. The operation key is locked and inserted once, making retries idempotent.
alter table public.token_usage_ledger drop constraint if exists token_usage_ledger_provider_check;
alter table public.token_usage_ledger add constraint token_usage_ledger_provider_check
  check (provider in ('deepseek', 'qwen', 'fixed'));

create or replace function public.settle_fixed_product_usage(
  p_target_user_id uuid,
  p_operation_key text,
  p_action text,
  p_cost integer,
  p_metadata jsonb default '{}'::jsonb
)
returns table(ok boolean, status text, charged_credits integer, quota_used integer,
  topup_balance integer, reason text)
language plpgsql security definer set search_path = '' as $$
declare
  existing public.token_usage_ledger%rowtype;
  usage_row record;
  effective_plan text;
  expected_cost integer;
  allowed boolean := false;
begin
  if length(trim(coalesce(p_operation_key,''))) not between 1 and 128 then
    raise exception 'invalid_operation_key';
  end if;
  perform pg_advisory_xact_lock(hashtext(trim(p_operation_key)));
  select l.* into existing from public.token_usage_ledger l
    where l.reservation_key=trim(p_operation_key) and l.user_id=p_target_user_id;
  if found then
    return query select existing.status='settled', existing.status,
      coalesce(existing.charged_credits,0), coalesce(e.quota_used,0),
      coalesce(e.topup_balance,0), null::text
      from public.usage_entitlements e where e.user_id=p_target_user_id;
    return;
  end if;

  perform public.refresh_usage_period(p_target_user_id);
  effective_plan := public.resolve_effective_plan_key(p_target_user_id);
  expected_cost := case p_action
    when 'card_generation' then 3 when 'card_generation_regenerate' then 3
    when 'practice_generation' then 5
    when 'practice_generation_replace' then 1
    when 'weak_knowledge' then 4 when 'long_term_report' then 8
    when 'review_plan' then 4 when 'batch_wrong_book_10' then 6
    when 'batch_wrong_book_20' then 9 when 'batch_wrong_book_30' then 12 else 0 end;
  allowed := effective_plan='lifetime'
  or (p_action in ('card_generation','card_generation_regenerate','practice_generation','practice_generation_replace') and effective_plan in ('pro','max'))
    or (p_action in ('weak_knowledge','long_term_report','review_plan','batch_wrong_book_10','batch_wrong_book_20','batch_wrong_book_30') and effective_plan='max');
  if not allowed then
    return query select false,'rejected',0,0,0,'feature_locked'; return;
  end if;
  if expected_cost=0 or p_cost<>expected_cost then
    return query select false,'rejected',0,0,0,'invalid_cost'; return;
  end if;

  select * into usage_row from public.consume_subscription_usage(
    p_target_user_id,'default',expected_cost);
  if not usage_row.ok then
    return query select false,'rejected',0,usage_row.quota_used,
      usage_row.topup_balance,usage_row.reason; return;
  end if;

  insert into public.token_usage_ledger(
    reservation_key,user_id,provider,provider_model,model_key,reserved_credits,
    charged_credits,calculated_credits,status,used_topup,provider_usage_available,
    metadata,expires_at,provider_started_at,provider_completed_at,settled_at
  ) values (
    trim(p_operation_key),p_target_user_id,'fixed',p_action,'default',expected_cost,
    expected_cost,expected_cost,'settled',coalesce(usage_row.used_topup,false),false,
    jsonb_build_object('action',p_action,'billing_kind','fixed','charged_points',expected_cost)
      || coalesce(p_metadata,'{}'::jsonb),now(),now(),now(),now()
  );
  return query select true,'settled',expected_cost,usage_row.quota_used,
    usage_row.topup_balance,null::text;
end;
$$;

revoke all on function public.settle_fixed_product_usage(uuid,text,text,integer,jsonb) from public,anon,authenticated;
grant execute on function public.settle_fixed_product_usage(uuid,text,text,integer,jsonb) to service_role;

create table if not exists public.max_learning_insight_results (
  operation_key text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists max_learning_insight_results_user_created_idx
  on public.max_learning_insight_results(user_id,created_at desc);
alter table public.max_learning_insight_results enable row level security;
revoke all on public.max_learning_insight_results from public,anon,authenticated;
grant select,insert on public.max_learning_insight_results to service_role;

create or replace function public.finish_max_learning_insight(
 p_user_id uuid,p_operation_key text,p_action text,p_cost integer,
 p_result jsonb,p_metadata jsonb default '{}'::jsonb
)
returns jsonb language plpgsql security definer set search_path='' as $$
declare charged record; stored jsonb;
begin
 select result into stored from public.max_learning_insight_results
  where operation_key=trim(p_operation_key) and user_id=p_user_id;
 if found then return jsonb_build_object('ok',true,'status','settled','result',stored); end if;
 select * into charged from public.settle_fixed_product_usage(
  p_user_id,p_operation_key,p_action,p_cost,p_metadata);
 if not charged.ok then return jsonb_build_object('ok',false,'status',charged.status,'reason',charged.reason); end if;
 insert into public.max_learning_insight_results(operation_key,user_id,action,result)
  values(trim(p_operation_key),p_user_id,p_action,p_result)
  on conflict(operation_key) do nothing;
 select result into stored from public.max_learning_insight_results
  where operation_key=trim(p_operation_key) and user_id=p_user_id;
 return jsonb_build_object('ok',true,'status','settled','result',stored);
end; $$;
revoke all on function public.finish_max_learning_insight(uuid,text,text,integer,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.finish_max_learning_insight(uuid,text,text,integer,jsonb,jsonb) to service_role;

-- Record future top-up grants. Existing idempotency remains owned by entitlement_grants.
create table if not exists public.topup_grant_tracking (
  order_id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  amount integer not null check (amount > 0),
  created_at timestamptz not null default now()
);
alter table public.topup_grant_tracking enable row level security;
revoke all on public.topup_grant_tracking from public,anon,authenticated;
grant select,insert on public.topup_grant_tracking to service_role;

create or replace function public.note_topup_grant(p_order_id text, p_target_user_id uuid, p_amount integer)
returns integer language plpgsql security definer set search_path='' as $$
declare result integer; inserted text;
begin
  if length(trim(coalesce(p_order_id,'')))=0 or p_amount is null or p_amount <= 0 then
    raise exception 'invalid_grant';
  end if;
  insert into public.topup_grant_tracking(order_id,user_id,amount)
    values(trim(p_order_id),p_target_user_id,p_amount)
    on conflict(order_id) do nothing returning order_id into inserted;
  if inserted is null then
    select topup_granted into result from public.usage_entitlements where user_id=p_target_user_id;
    return coalesce(result,0);
  end if;
  update public.usage_entitlements set topup_granted=topup_granted+p_amount,updated_at=now()
    where user_id=p_target_user_id returning topup_granted into result;
  return result;
end; $$;
revoke all on function public.note_topup_grant(text,uuid,integer) from public,anon,authenticated;
grant execute on function public.note_topup_grant(text,uuid,integer) to service_role;

-- Delivery and fixed settlement happen in one transaction. Empty/failed output
-- never reaches the fixed settlement function.
drop function if exists public.finish_card_generation(uuid,jsonb,text,boolean);
create or replace function public.finish_card_generation(p_job uuid,p_cards jsonb,p_note text,p_failed boolean default false,p_metadata jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare j public.card_generation_jobs%rowtype; n integer; charged record;
begin
 select * into j from public.card_generation_jobs where id=p_job for update;
 if not found or j.status not in ('queued','running') then return; end if;
 if exists(select 1 from public.account_restrictions where user_id=j.user_id and banned) then p_failed:=true; p_note:='账号已封禁，本次生成未扣量'; end if;
 if p_failed then update public.card_generation_jobs set status='failed',note=left(p_note,1000),request_payload=null,finished_at=now() where id=p_job; return; end if;
 if jsonb_typeof(p_cards)<>'array' then raise exception 'invalid_cards'; end if;
 n:=jsonb_array_length(p_cards);
 if n>j.requested_count then raise exception 'invalid_cards'; end if;
 if n=0 then update public.card_generation_jobs set status='failed',note='AI 未返回可交付卡片，本次未扣量',request_payload=null,finished_at=now() where id=p_job; return; end if;
 if n>0 and not j.free_generation then
  select * into charged from public.settle_fixed_product_usage(j.user_id,'card:'||j.id,'card_generation',3,
    jsonb_build_object('feature','card_generation','requested_count',j.requested_count)||coalesce(p_metadata,'{}'::jsonb));
  if not charged.ok then update public.card_generation_jobs set status='failed',note='生成期间 AI 用量不足或套餐已变化，本次未扣量',request_payload=null,finished_at=now() where id=p_job; return; end if;
 end if;
 update public.card_generation_jobs set status='succeeded',cards=p_cards,note=left(p_note,1000),charged_credits=case when j.free_generation or n=0 then 0 else 3 end,request_payload=null,finished_at=now() where id=p_job;
 perform public.prune_card_generated_cards(j.user_id,20,20);
end; $$;
revoke all on function public.finish_card_generation(uuid,jsonb,text,boolean,jsonb) from public,anon,authenticated;
grant execute on function public.finish_card_generation(uuid,jsonb,text,boolean,jsonb) to service_role;

-- A regeneration replaces one generated card only after the provider result and
-- the expected old front have both been checked. It is independent from any
-- local flashcard the user may already have saved.
drop function if exists public.finish_card_generation_replacement(uuid,jsonb,text,boolean,jsonb);
create or replace function public.finish_card_generation_replacement(
 p_replacement uuid,p_card jsonb,p_note text,p_failed boolean default false,p_metadata jsonb default '{}'::jsonb
)
returns void language plpgsql security definer set search_path='' as $$
declare r public.card_generation_replacements%rowtype; j public.card_generation_jobs%rowtype; target_exists boolean; updated_cards jsonb; charged record;
begin
 select * into r from public.card_generation_replacements where id=p_replacement for update;
 if not found or r.status not in ('queued','running') then return; end if;
 if exists(select 1 from public.account_restrictions where user_id=r.user_id and banned) then
  update public.card_generation_replacements set status='failed',note='账号已封禁，本次重新生成未扣量',request_payload=null,finished_at=now() where id=r.id;
  return;
 end if;
 if p_failed or coalesce(jsonb_typeof(p_card),'') <> 'object'
    or coalesce(p_card->>'front','')='' or coalesce(p_card->>'back','')='' then
  update public.card_generation_replacements set status='failed',note=left(coalesce(p_note,'本次未能生成可靠的知识点卡片，原卡片没有变化；本次不扣量'),1000),request_payload=null,finished_at=now() where id=r.id;
  return;
 end if;
 select * into j from public.card_generation_jobs where id=r.job_id for update;
 if not found or j.status <> 'succeeded' then
  update public.card_generation_replacements set status='failed',note='原生成记录已不可用，原卡片没有变化；本次不扣量',request_payload=null,finished_at=now() where id=r.id;
  return;
 end if;
 select exists(
   select 1 from jsonb_array_elements(coalesce(j.cards,'[]'::jsonb)) with ordinality as item(value,ordinality)
   where coalesce(item.value->>'generatedId',format('%s:%s',j.id,item.ordinality-1))=r.card_key
     and coalesce(item.value->>'front','')=r.expected_front
 ) into target_exists;
 if not target_exists then
  update public.card_generation_replacements set status='failed',note='这张卡片已经被其他操作修改，原卡片没有变化；本次不扣量',request_payload=null,finished_at=now() where id=r.id;
  return;
 end if;
 if not r.free_generation then
  select * into charged from public.settle_fixed_product_usage(
    r.user_id,'card-regenerate:'||r.id,'card_generation_regenerate',3,
    jsonb_build_object('feature','card_generation_regenerate','job_id',r.job_id,'card_key',r.card_key)
      ||coalesce(p_metadata,'{}'::jsonb)
  );
  if not charged.ok then
   update public.card_generation_replacements set status='failed',note='重新生成期间 AI 用量不足或套餐已变化，原卡片没有变化；本次不扣量',request_payload=null,finished_at=now() where id=r.id;
   return;
  end if;
 end if;
 select coalesce(jsonb_agg(
   case when coalesce(item.value->>'generatedId',format('%s:%s',j.id,item.ordinality-1))=r.card_key
     then p_card || jsonb_build_object('generatedId',r.card_key)
     else item.value end order by item.ordinality
 ),'[]'::jsonb) into updated_cards
 from jsonb_array_elements(coalesce(j.cards,'[]'::jsonb)) with ordinality as item(value,ordinality);
 update public.card_generation_jobs set cards=updated_cards where id=j.id;
 update public.card_generation_replacements set status='succeeded',card=p_card || jsonb_build_object('generatedId',r.card_key),note=left(coalesce(p_note,''),1000),charged_credits=case when r.free_generation then 0 else 3 end,request_payload=null,finished_at=now() where id=r.id;
end; $$;
revoke all on function public.finish_card_generation_replacement(uuid,jsonb,text,boolean,jsonb) from public,anon,authenticated;
grant execute on function public.finish_card_generation_replacement(uuid,jsonb,text,boolean,jsonb) to service_role;

drop function if exists public.finish_practice_generation(uuid,jsonb,text,boolean);
create or replace function public.finish_practice_generation(p_job uuid,p_questions jsonb,p_note text,p_failed boolean default false,p_metadata jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare j public.practice_generation_jobs%rowtype; n integer; charged record;
begin
 select * into j from public.practice_generation_jobs where id=p_job for update;
 if not found or j.status not in ('queued','running') then return; end if;
 if exists(select 1 from public.account_restrictions where user_id=j.user_id and banned) then p_failed:=true; p_note:='账号已封禁，本次出题未扣量'; end if;
 if p_failed then update public.practice_generation_jobs set status='failed',note=left(p_note,1000),request_payload=null,finished_at=now() where id=p_job; return; end if;
 if jsonb_typeof(p_questions)<>'array' then raise exception 'invalid_questions'; end if;
 n:=jsonb_array_length(p_questions);
 if n>j.requested_count then raise exception 'invalid_questions'; end if;
 if n=0 then update public.practice_generation_jobs set status='failed',note='AI 未返回可交付练习，本次未扣量',request_payload=null,finished_at=now() where id=p_job; return; end if;
 if n>0 and not j.free_generation then
  select * into charged from public.settle_fixed_product_usage(j.user_id,'practice:'||j.id,'practice_generation',5,
    jsonb_build_object('feature','practice_generation','requested_count',j.requested_count)||coalesce(p_metadata,'{}'::jsonb));
  if not charged.ok then update public.practice_generation_jobs set status='failed',note='出题期间 AI 用量不足或套餐已变化，本次未扣量',request_payload=null,finished_at=now() where id=p_job; return; end if;
 end if;
 update public.practice_generation_jobs set status='succeeded',questions=p_questions,note=left(p_note,1000),charged_credits=case when j.free_generation or n=0 then 0 else 5 end,request_payload=null,finished_at=now() where id=p_job;
 perform public.prune_practice_generated_questions(j.user_id,20,20);
end; $$;
revoke all on function public.finish_practice_generation(uuid,jsonb,text,boolean,jsonb) from public,anon,authenticated;
grant execute on function public.finish_practice_generation(uuid,jsonb,text,boolean,jsonb) to service_role;

-- User-requested single-question replacement. The parent batch is locked and
-- checked against the original stem so a stale retry cannot overwrite another
-- replacement or any sibling question. The fixed settlement key makes replay
-- exactly-once even when the client lost the worker response.
create or replace function public.finish_practice_replacement(
 p_replacement uuid,p_question jsonb,p_note text,p_failed boolean default false,p_metadata jsonb default '{}'::jsonb
)
returns void language plpgsql security definer set search_path='' as $$
declare r public.practice_generation_replacements%rowtype;
  j public.practice_generation_jobs%rowtype; charged record; target_exists boolean; updated_questions jsonb;
begin
 select * into r from public.practice_generation_replacements where id=p_replacement for update;
 if not found or r.status not in ('queued','running') then return; end if;
 if exists(select 1 from public.account_restrictions where user_id=r.user_id and banned) then
   update public.practice_generation_replacements set status='failed',note='账号已封禁，本次未扣量',request_payload=null,finished_at=now() where id=p_replacement;
   return;
 end if;
 if p_failed or coalesce(jsonb_typeof(p_question),'') <> 'object' then
   update public.practice_generation_replacements set status='failed',note=left(coalesce(p_note,'换题失败，本次未扣量'),1000),request_payload=null,finished_at=now() where id=p_replacement;
   return;
 end if;
 select * into j from public.practice_generation_jobs where id=r.job_id for update;
 if not found or j.status <> 'succeeded' then
   update public.practice_generation_replacements set status='failed',note='原生成批次已不可用，原题没有变化，本次未扣量',request_payload=null,finished_at=now() where id=p_replacement;
   return;
 end if;
 select exists(
   select 1 from jsonb_array_elements(coalesce(j.questions,'[]'::jsonb)) with ordinality as item(value,ordinality)
   where coalesce(item.value->>'generatedId',format('%s:%s',j.id,item.ordinality-1))=r.question_key
     and coalesce(item.value->>'stem',item.value->>'question','')=r.expected_stem
 ) into target_exists;
 if not target_exists then
   update public.practice_generation_replacements set status='failed',note='这道题已经被其他操作替换，原操作未扣量',request_payload=null,finished_at=now() where id=p_replacement;
   return;
 end if;
 if not r.free_generation then
   select * into charged from public.settle_fixed_product_usage(
     r.user_id,'practice-replace:'||r.id,'practice_generation_replace',1,
     jsonb_build_object('feature','practice_generation_replace','job_id',r.job_id,'question_key',r.question_key)
       ||coalesce(p_metadata,'{}'::jsonb)
   );
   if not charged.ok then
     update public.practice_generation_replacements set status='failed',note='换题期间 AI 用量不足或套餐已变化，本次未扣量',request_payload=null,finished_at=now() where id=r.id;
     return;
   end if;
 end if;
 select coalesce(jsonb_agg(
   case when coalesce(item.value->>'generatedId',format('%s:%s',j.id,item.ordinality-1))=r.question_key
     then p_question || jsonb_build_object('generatedId',r.question_key)
     else item.value end order by item.ordinality
 ),'[]'::jsonb) into updated_questions
 from jsonb_array_elements(coalesce(j.questions,'[]'::jsonb)) with ordinality as item(value,ordinality);
 update public.practice_generation_jobs set questions=updated_questions where id=j.id;
 update public.practice_generation_replacements set status='succeeded',question=p_question || jsonb_build_object('generatedId',r.question_key),note=left(coalesce(p_note,''),1000),charged_credits=case when r.free_generation then 0 else 1 end,request_payload=null,finished_at=now() where id=r.id;
end; $$;
revoke all on function public.finish_practice_replacement(uuid,jsonb,text,boolean,jsonb) from public,anon,authenticated;
grant execute on function public.finish_practice_replacement(uuid,jsonb,text,boolean,jsonb) to service_role;

commit;

select plan_key, count(*) as rows, min(quota_limit) as min_limit,
  max(quota_limit) as max_limit from public.usage_entitlements group by plan_key;
