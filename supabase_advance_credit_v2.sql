-- Study WAM: 付款流程改造 v2 —— 预支按付款历史分档，覆盖全部订单类型
-- Run in Supabase SQL Editor after supabase_advance_credit_runtime.sql.
-- Safe to rerun.
--
-- 这一版把 v1 里"只有全新订阅订单才预支"改成"按这个账号有没有成功付过款分档"：
--   没有 activated 记录 -> 预支 10，只能用默认模型
--   有 >=1 条 activated 记录 -> 预支 30，且解锁全部模型
--     （加权计费已经把损失上限锁定在 30 个加权单位，不管用哪个模型都一样，
--      而且很多老用户升级就是为了用 Sonnet/Opus，预支不给用等于白给）
--   rejected_count > 0 -> 不再预支
-- 升级订单预支时绝不能把 plan_key 降成 free（那样会把用户已经买到的错题本/报告
-- 等功能锁掉，比不预支还糟糕），所以额度改用"在原有基础上叠加"，模型解锁走
-- 下面新增的 advance_model_access 开关，不依赖 plan_key。
--
-- payment_orders 上新增三列，记录这一单预支了多少、按哪一档、有没有解锁模型，
-- 只有这样管理员拒绝/用户自己取消时才能精确地把预支部分退回去（已消耗的不追回，
-- 但没消耗的也不能让用户平白拿走）。

begin;

alter table public.payment_orders
  add column if not exists advance_tier text check (advance_tier in ('new', 'returning'));

alter table public.payment_orders
  add column if not exists advance_baseline integer;

alter table public.payment_orders
  add column if not exists advance_model_unlocked boolean not null default false;

alter table public.usage_entitlements
  add column if not exists advance_model_access boolean not null default false;

-- 老用户预支循环套利的口子：付过一次款以后，理论上可以"下单领30->自己取消->
-- 再下单再领30"无限循环，永远不用真的付钱。这一列记录"自己取消一笔已经领过
-- 预支的订单"发生了几次；manual-payment.js 里的规则是第一次不罚（给一次改主意
-- 的机会，比如选错套餐想换），第二次起就跟被管理员真拒绝一样计入 rejected_count，
-- 永久失去预支资格。
alter table public.usage_entitlements
  add column if not exists self_cancel_advance_count integer not null default 0 check (self_cancel_advance_count >= 0);

commit;

-- consume_subscription_usage 的返回列没有变化，只是 allowed 的判断多加一个
-- "预支解锁了全部模型" 的兜底条件，用 create or replace 就够，不用 drop。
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
    failure_reason;
end;
$$;

revoke all on function public.consume_subscription_usage(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.consume_subscription_usage(uuid, text, integer) to service_role;

-- 建表之后如果发现有账号在没有 usage_entitlements 行的情况下就直接来订阅
-- （从没聊过天、从没触发过 consume_subscription_usage 的 bootstrap insert），
-- manual-payment.js 发预支额度前会自己先 upsert 一行出来，这里不需要额外处理，
-- 只是留一句注释说明这个前提。

select column_name, data_type, column_default
from information_schema.columns
where table_schema = 'public'
  and (
    (table_name = 'usage_entitlements' and column_name in ('advance_model_access', 'self_cancel_advance_count'))
    or (table_name = 'payment_orders' and column_name in ('advance_tier', 'advance_baseline', 'advance_model_unlocked'))
  )
order by table_name, column_name;
