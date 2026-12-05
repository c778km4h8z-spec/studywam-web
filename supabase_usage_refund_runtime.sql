-- Study WAM: 请求失败时退回加权额度
-- Run in Supabase SQL Editor before supabase_advance_credit_v3.sql.
-- supabase_advance_credit_v3.sql must be run last because it rebuilds the final
-- consume_subscription_usage RPC with first-purchase pre-advance authorization.
-- Safe to rerun.
--
-- 问题：额度是在调用模型之前扣的（consume_subscription_usage），扣完之后如果
-- 模型服务超时、返回 500、或者返回空内容，这次扣的额度不会退回去——用户什么都
-- 没得到，钱却花了。对付费用户来说这是最伤信任的一种 bug。
--
-- 这份脚本做两件事：
--   1. consume_subscription_usage 增加一个返回列 used_topup，告诉调用方这次到底
--      扣的是月度额度还是永久补充包余额。没有这个信息就没法准确退回：退错地方
--      要么用户白亏，要么把月度额度洗成永久余额。返回列有变化，必须先 drop 再
--      建（直接 create or replace 会报 42P13）。加在最后一列，前端/函数都是按
--      列名读的，不受影响。
--   2. 新增 refund_subscription_usage，把这一次扣的量精确退回原处，同时把
--      used_count 和 model_usage 里的计数一起回滚，保证统计不会虚高。

begin;

drop function if exists public.consume_subscription_usage(uuid, text, integer);

create function public.consume_subscription_usage(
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
  reason text,
  used_topup boolean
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
    or (plan = 'max' and model_key = 'fable')
    -- 老用户预支期间的临时开关：跟 plan_key 无关，只在预支窗口内生效，
    -- 审核通过/拒绝/取消时 manual-payment.js 都会把它改回 false。
    or coalesce(entitlement.advance_model_access, false);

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
    failure_reason,
    -- 这次到底扣的是哪一边；失败退回时要按这个原样退回去。
    (failure_reason is null and use_topup);
end;
$$;

revoke all on function public.consume_subscription_usage(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.consume_subscription_usage(uuid, text, integer) to service_role;

-- 模型调用失败时把刚扣的额度原样退回：扣的是月度额度就减 quota_used，扣的是
-- 补充包就把余额加回去。used_count 和 model_usage 也一起回滚，否则"这个月用了
-- 多少次、各模型分别用了多少"的统计会把失败的请求算进去。
-- 全部用 greatest(0, ...) 兜底，任何情况下都不会把计数退成负数。
create or replace function public.refund_subscription_usage(
  target_user_id uuid,
  requested_model text default 'default',
  usage_weight integer default 1,
  refund_to_topup boolean default false
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  entitlement public.usage_entitlements%rowtype;
  model_key text := lower(trim(coalesce(requested_model, 'default')));
  weight integer := greatest(1, coalesce(usage_weight, 1));
  current_model_usage jsonb;
begin
  if model_key not in ('default', 'sonnet', 'opus', 'fable') then
    model_key := 'default';
  end if;

  select entitlement_row.*
  into entitlement
  from public.usage_entitlements as entitlement_row
  where entitlement_row.user_id = target_user_id
  for update;

  -- 没有这一行说明本来就没扣成功，直接返回，不要凭空造出额度。
  if not found then
    return;
  end if;

  current_model_usage := coalesce(entitlement.model_usage, '{}'::jsonb);

  update public.usage_entitlements as current_entitlement
  set
    quota_used = case
      when refund_to_topup then current_entitlement.quota_used
      else greatest(0, coalesce(current_entitlement.quota_used, 0) - weight)
    end,
    topup_balance = case
      when refund_to_topup then coalesce(current_entitlement.topup_balance, 0) + weight
      else current_entitlement.topup_balance
    end,
    used_count = greatest(0, coalesce(current_entitlement.used_count, 0) - 1),
    model_usage = current_model_usage || jsonb_build_object(
      model_key,
      greatest(0, coalesce(nullif(current_model_usage ->> model_key, '')::integer, 0) - weight)
    ),
    updated_at = now()
  where current_entitlement.user_id = target_user_id;
end;
$$;

revoke all on function public.refund_subscription_usage(uuid, text, integer, boolean) from public, anon, authenticated;
grant execute on function public.refund_subscription_usage(uuid, text, integer, boolean) to service_role;

commit;

-- 跑完确认：两个函数都应该是 SECURITY DEFINER，consume 的返回类型末尾应该带
-- used_topup boolean。
select
  p.proname as function_name,
  p.prosecdef as security_definer,
  pg_get_function_result(p.oid) as returns
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('consume_subscription_usage', 'refund_subscription_usage')
order by p.proname;
