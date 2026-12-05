-- Study WAM: quota top-up packs (额度补充包) runtime
-- Run in Supabase SQL Editor after supabase_subscription_runtime.sql.
-- Safe to rerun. Adds a topup_key column to payment_orders and a permanent
-- topup_balance column to usage_entitlements; updates consume_subscription_usage
-- so a call draws from topup_balance once the monthly plan quota is exhausted,
-- and adds grant_topup_balance() to credit a purchased pack atomically.

begin;

alter table public.payment_orders
  add column if not exists topup_key text;

alter table public.usage_entitlements
  add column if not exists topup_balance integer not null default 0 check (topup_balance >= 0);

-- 这次改动给返回结果多加了 topup_balance 一列，Postgres 不允许 CREATE OR REPLACE
-- 直接改变已有函数的返回列（哪怕只是加一列），必须先 DROP 再重建。
drop function if exists public.consume_subscription_usage(uuid, text, integer);

create or replace function public.consume_subscription_usage(
  target_user_id uuid,
  requested_model text default 'default',
  usage_weight integer default 1
)
returns table (
  ok boolean,
  access_mode text,
  unlocked boolean,
  plan_key text,
  plan_label text,
  quota_limit integer,
  quota_used integer,
  remaining integer,
  topup_balance integer,
  model_usage jsonb,
  period_ends_at timestamptz,
  model_allowed boolean,
  reason text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  entitlement public.usage_entitlements%rowtype;
  model_key text := lower(trim(coalesce(requested_model, 'default')));
  plan text;
  allowed boolean;
  weight integer := greatest(1, coalesce(usage_weight, 1));
  plan_limit integer;
  monthly_remaining integer;
  next_used integer;
  next_topup integer;
  next_model_usage jsonb;
  failure_reason text := null;
  use_topup boolean := false;
begin
  insert into public.usage_entitlements (user_id, free_limit, plan_key, quota_limit)
  values (target_user_id, 3, 'free', 3)
  on conflict (user_id) do nothing;

  select entitlement_row.*
  into entitlement
  from public.usage_entitlements as entitlement_row
  where entitlement_row.user_id = target_user_id
  for update;

  if entitlement.unlocked then
    plan := 'lifetime';
  else
    plan := lower(coalesce(nullif(entitlement.plan_key, ''), 'free'));
    if plan not in ('free', 'plus', 'pro', 'max') then
      plan := 'free';
    end if;

    if entitlement.period_ends_at is not null and entitlement.period_ends_at <= now() then
      update public.usage_entitlements as expired_entitlement
      set
        plan_key = 'free',
        free_limit = 3,
        quota_limit = 3,
        quota_used = 0,
        used_count = 0,
        model_usage = '{}'::jsonb,
        period_started_at = null,
        period_ends_at = null,
        subscription_order_id = null
      where expired_entitlement.user_id = target_user_id
      returning expired_entitlement.* into entitlement;
      plan := 'free';
    end if;
  end if;

  if model_key not in ('default', 'sonnet', 'opus', 'fable') then
    model_key := 'default';
  end if;

  allowed :=
    plan = 'lifetime'
    or model_key = 'default'
    or (plan in ('pro', 'max') and model_key in ('sonnet', 'opus'))
    or (plan = 'max' and model_key = 'fable');

  -- 月度额度上限：账号自带的 quota_limit 优先，否则按方案默认值算。
  plan_limit := coalesce(
    entitlement.quota_limit,
    case plan
      when 'free' then 3
      when 'plus' then 100
      when 'pro' then 300
      when 'max' then 1000
    end
  );
  monthly_remaining := plan_limit - coalesce(entitlement.quota_used, 0);

  if not allowed then
    failure_reason := 'model_locked';
  elsif plan <> 'lifetime' and monthly_remaining < weight then
    -- 月度额度不够这次请求了，看看永久补充包余额能不能补上；
    -- 补充包不解锁模型权限，只在 allowed 已经成立的前提下顶额度。
    if coalesce(entitlement.topup_balance, 0) >= weight then
      use_topup := true;
    else
      failure_reason := 'quota_exhausted';
    end if;
  end if;

  next_used := coalesce(entitlement.quota_used, 0);
  next_topup := coalesce(entitlement.topup_balance, 0);
  next_model_usage := coalesce(entitlement.model_usage, '{}'::jsonb);

  if failure_reason is null then
    if use_topup then
      next_topup := next_topup - weight;
    else
      next_used := next_used + weight;
    end if;
    next_model_usage := next_model_usage || jsonb_build_object(
      model_key,
      coalesce(nullif(next_model_usage ->> model_key, '')::integer, 0) + weight
    );

    update public.usage_entitlements as current_entitlement
    set
      quota_used = next_used,
      topup_balance = next_topup,
      used_count = current_entitlement.used_count + 1,
      model_usage = next_model_usage,
      updated_at = now()
    where current_entitlement.user_id = target_user_id
    returning current_entitlement.* into entitlement;
  end if;

  return query select
    failure_reason is null,
    case when plan = 'lifetime' then 'lifetime' when plan = 'free' then 'free' else 'subscription' end,
    plan = 'lifetime',
    plan,
    case plan
      when 'free' then '免费'
      when 'plus' then 'Plus'
      when 'pro' then 'Pro'
      when 'max' then 'Max'
      else '永久权益'
    end,
    case when plan = 'lifetime' then null else plan_limit end,
    coalesce(entitlement.quota_used, 0),
    case when plan = 'lifetime' then null else greatest(0, plan_limit - coalesce(entitlement.quota_used, 0)) end,
    coalesce(entitlement.topup_balance, 0),
    coalesce(entitlement.model_usage, '{}'::jsonb),
    entitlement.period_ends_at,
    allowed,
    failure_reason;
end;
$$;

revoke all on function public.consume_subscription_usage(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.consume_subscription_usage(uuid, text, integer) to service_role;

-- 补充包激活时调用：给账号永久余额累加，不影响月度 quota_used/quota_limit。
create or replace function public.grant_topup_balance(
  target_user_id uuid,
  topup_amount integer
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_balance integer;
begin
  if topup_amount is null or topup_amount <= 0 then
    raise exception 'topup_amount must be a positive integer';
  end if;

  insert into public.usage_entitlements (user_id, free_limit, plan_key, quota_limit, topup_balance)
  values (target_user_id, 3, 'free', 3, topup_amount)
  on conflict (user_id) do update
    set topup_balance = public.usage_entitlements.topup_balance + excluded.topup_balance
  returning topup_balance into new_balance;

  return new_balance;
end;
$$;

revoke all on function public.grant_topup_balance(uuid, integer) from public, anon, authenticated;
grant execute on function public.grant_topup_balance(uuid, integer) to service_role;

comment on function public.grant_topup_balance(uuid, integer) is
  'Atomically credits a purchased top-up pack to the account''s permanent quota balance.';

commit;

select routine_name, security_type
from information_schema.routines
where routine_schema = 'public'
  and routine_name in ('consume_subscription_usage', 'grant_topup_balance')
order by routine_name;
