-- Study WAM: 首次订阅预支权限 v3
-- Run in Supabase SQL Editor after the existing subscription/payment migrations.
-- For an existing deployment, this is the only new SQL script needed for P0-A/P0-A2.
-- Safe to rerun. It does not delete users, orders, payment proofs, or study data.
--
-- v3 的规则：
--   1. 新代码只给账号第一次订阅购买预支；升级、续费/重复订阅和补充包等管理员核对。
--   2. 首次预支在免费基线上临时增加 10 个加权额度。
--   3. pending_review 期间，消费 RPC 从对应待审核订单读取目标 plan_key，按目标套餐
--      开放模型；额度上限仍使用预支后的 quota_limit。审核通过后 manual-payment.js
--      将 plan_key 正式写入权益行，拒绝/取消则回收临时上限。
--   4. advance_model_access 只为兼容 v2 历史 returning 订单保留，新订单不依赖它。

begin;

alter table public.payment_orders
  add column if not exists advance_tier text check (advance_tier in ('new', 'returning')),
  add column if not exists advance_baseline integer,
  add column if not exists advance_quota_used integer,
  add column if not exists advance_model_unlocked boolean not null default false;

alter table public.usage_entitlements
  add column if not exists advance_granted_at timestamptz,
  add column if not exists rejected_count integer not null default 0 check (rejected_count >= 0),
  add column if not exists advance_model_access boolean not null default false,
  add column if not exists self_cancel_advance_count integer not null default 0 check (self_cancel_advance_count >= 0);

create index if not exists payment_orders_pending_advance_user_idx
  on public.payment_orders (user_id, created_at desc)
  where status = 'pending_review' and advance_tier is not null;

-- All server paths use this read-only resolver for feature/model entitlement.
-- It deliberately does not change quota_used, topup_balance, or any payment
-- order state. A pending order can overlay a free base plan only while it is
-- the first-subscription advance order; quota remains the stored allowance.
create or replace function public.resolve_effective_plan_key(target_user_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  entitlement public.usage_entitlements%rowtype;
  base_plan text;
  advance_plan text;
begin
  select entitlement_row.*
  into entitlement
  from public.usage_entitlements as entitlement_row
  where entitlement_row.user_id = target_user_id;

  if not found then
    return 'free';
  end if;
  if entitlement.unlocked then
    return 'lifetime';
  end if;
  if entitlement.period_ends_at is not null and entitlement.period_ends_at <= now() then
    return 'free';
  end if;

  base_plan := lower(coalesce(nullif(entitlement.plan_key, ''), 'free'));
  if base_plan not in ('free', 'plus', 'pro', 'max') then
    base_plan := 'free';
  end if;

  if base_plan = 'free' then
    select lower(nullif(order_row.plan_key, ''))
    into advance_plan
    from public.payment_orders as order_row
    where order_row.user_id = target_user_id
      and order_row.status = 'pending_review'
      and order_row.payment_kind = 'new'
      and order_row.advance_tier = 'new'
      and order_row.plan_key in ('plus', 'pro', 'max')
      and order_row.expires_at > now()
    order by order_row.created_at desc
    limit 1;

    if advance_plan in ('plus', 'pro', 'max') then
      return advance_plan;
    end if;
  end if;
  return base_plan;
end;
$$;

revoke all on function public.resolve_effective_plan_key(uuid) from public, anon, authenticated;
grant execute on function public.resolve_effective_plan_key(uuid) to service_role;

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
    end if;
    plan := public.resolve_effective_plan_key(target_user_id);
  end if;

  if model_key not in ('default', 'sonnet', 'opus', 'fable') then
    model_key := 'default';
  end if;

  allowed :=
    plan = 'lifetime'
    or model_key = 'default'
    or (plan in ('pro', 'max') and model_key in ('sonnet', 'opus'))
    or (plan = 'max' and model_key = 'fable')
    -- 仅兼容 v2 已经产生的 returning 预支订单；v3 新订单按 advance_plan 授权。
    or (
      coalesce(entitlement.advance_model_access, false)
      and exists (
        select 1
        from public.payment_orders as legacy_advance_order
        where legacy_advance_order.user_id = target_user_id
          and legacy_advance_order.status = 'pending_review'
          and legacy_advance_order.advance_tier is not null
          and legacy_advance_order.expires_at > now()
      )
    );

  -- 预支期间 quota_limit 是免费基线 + 10；正式套餐激活后由
  -- manual-payment.js 改成 PLAN_CATALOG 中的完整额度。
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
    -- 月度额度不够这次请求了，看看永久补充包余额能不能补上；补充包不解锁模型。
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
    (failure_reason is null and use_topup);
end;
$$;

revoke all on function public.consume_subscription_usage(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.consume_subscription_usage(uuid, text, integer) to service_role;

commit;

-- 跑完确认：返回类型末尾应包含 used_topup boolean，函数应为 SECURITY DEFINER。
select
  p.proname as function_name,
  p.prosecdef as security_definer,
  pg_get_function_result(p.oid) as returns
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname = 'consume_subscription_usage';
