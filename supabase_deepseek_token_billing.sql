-- StudyWAM: DeepSeek 按真实 token 结算 credit
--
-- 必须在现有订阅/补充包/预支迁移全部执行完之后运行，尤其是
-- supabase_advance_credit_v3.sql。这个脚本不会删除或改写已有的学习记录、订单
-- 或账号权益；它只增加 token 账本和七条服务端 RPC。
--
-- 流程：reserve -> provider_started -> 调用 DeepSeek -> provider_completed -> settle；
-- 模型调用明确失败且没有 usage 时 release。
-- 所有 RPC 都只授予 service_role，浏览器不能直接伪造 token 或 credit 数。

begin;

create table if not exists public.token_usage_ledger (
  reservation_key text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null default 'deepseek' check (provider = 'deepseek'),
  model_key text not null default 'default',
  reserved_credits integer not null check (reserved_credits > 0),
  charged_credits integer check (charged_credits is null or charged_credits >= 0),
  calculated_credits integer check (calculated_credits is null or calculated_credits >= 0),
  released_credits integer not null default 0 check (released_credits >= 0),
  status text not null default 'reserved'
    check (status in ('reserved', 'provider_started', 'provider_completed', 'settled', 'released', 'over_budget')),
  used_topup boolean not null default false,
  input_tokens integer check (input_tokens is null or input_tokens >= 0),
  output_tokens integer check (output_tokens is null or output_tokens >= 0),
  reasoning_tokens integer check (reasoning_tokens is null or reasoning_tokens >= 0),
  image_tokens integer check (image_tokens is null or image_tokens >= 0),
  provider_usage_available boolean not null default false,
  image_tokens_reported boolean not null default false,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '15 minutes'),
  provider_started_at timestamptz,
  provider_completed_at timestamptz,
  settled_at timestamptz,
  constraint token_usage_ledger_key_check check (length(trim(reservation_key)) between 1 and 128),
  constraint token_usage_ledger_charge_check check (charged_credits is null or charged_credits <= reserved_credits),
  constraint token_usage_ledger_release_check check (released_credits <= reserved_credits)
);

-- 已经执行过 v1 的环境也能直接重跑本脚本升级，不需要删除现有账本。
alter table public.token_usage_ledger
  add column if not exists calculated_credits integer,
  add column if not exists provider_started_at timestamptz,
  add column if not exists provider_completed_at timestamptz;

alter table public.token_usage_ledger
  drop constraint if exists token_usage_ledger_status_check;
alter table public.token_usage_ledger
  add constraint token_usage_ledger_status_check
  check (status in ('reserved', 'provider_started', 'provider_completed', 'settled', 'released', 'over_budget'));

alter table public.token_usage_ledger
  drop constraint if exists token_usage_ledger_calculated_credits_check;
alter table public.token_usage_ledger
  add constraint token_usage_ledger_calculated_credits_check
  check (calculated_credits is null or calculated_credits >= 0);

comment on table public.token_usage_ledger is
  'Server-only DeepSeek token billing ledger. One reservation key can be settled or released once.';

create index if not exists token_usage_ledger_user_created_idx
  on public.token_usage_ledger (user_id, created_at desc);

create index if not exists token_usage_ledger_expired_idx
  on public.token_usage_ledger (user_id, expires_at)
  where status = 'reserved';

alter table public.token_usage_ledger enable row level security;
revoke all on public.token_usage_ledger from public, anon, authenticated;
grant select, insert, update on table public.token_usage_ledger to service_role;

-- 只释放尚未开始调用供应商的超时 reservation。provider_started 代表 DeepSeek
-- 可能已经产生成本，绝不能因为 15 分钟超时而自动退款。
-- 这个函数只由 reserve RPC 通过同一事务调用，不对浏览器开放。
create or replace function public.release_expired_deepseek_reservations(
  target_user_id uuid
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  expired_ledger record;
  entitlement public.usage_entitlements%rowtype;
  current_model_usage jsonb;
  released_count integer := 0;
begin
  for expired_ledger in
    select *
    from public.token_usage_ledger
    where user_id = target_user_id
      and status = 'reserved'
      and expires_at <= now()
    order by expires_at
    for update
  loop
    select entitlement_row.*
    into entitlement
    from public.usage_entitlements as entitlement_row
    where entitlement_row.user_id = target_user_id
    for update;

    if found then
      current_model_usage := coalesce(entitlement.model_usage, '{}'::jsonb);

      update public.usage_entitlements as current_entitlement
      set
        quota_used = case
          when expired_ledger.used_topup then current_entitlement.quota_used
          else greatest(0, coalesce(current_entitlement.quota_used, 0) - expired_ledger.reserved_credits)
        end,
        topup_balance = case
          when expired_ledger.used_topup then coalesce(current_entitlement.topup_balance, 0) + expired_ledger.reserved_credits
          else current_entitlement.topup_balance
        end,
        used_count = greatest(0, coalesce(current_entitlement.used_count, 0) - 1),
        model_usage = current_model_usage || jsonb_build_object(
          expired_ledger.model_key,
          greatest(0, coalesce(nullif(current_model_usage ->> expired_ledger.model_key, '')::integer, 0) - expired_ledger.reserved_credits)
        ),
        updated_at = now()
      where current_entitlement.user_id = target_user_id;
    end if;

    update public.token_usage_ledger as expired_ledger_update
    set
      status = 'released',
      released_credits = expired_ledger_update.reserved_credits,
      charged_credits = 0,
      settled_at = now(),
      metadata = expired_ledger_update.metadata || jsonb_build_object('release_reason', 'expired')
    where expired_ledger_update.reservation_key = expired_ledger.reservation_key;

    released_count := released_count + 1;
  end loop;

  return released_count;
end;
$$;

revoke all on function public.release_expired_deepseek_reservations(uuid) from public, anon, authenticated;
grant execute on function public.release_expired_deepseek_reservations(uuid) to service_role;

-- 预扣本次可能消耗的最大 credit。真正的模型权限仍由现有的
-- consume_subscription_usage 负责；这里复用它，确保套餐、预支订单和补充包规则
-- 不会出现第二套分叉实现。
create or replace function public.reserve_deepseek_token_usage(
  p_target_user_id uuid,
  p_reservation_key text,
  p_requested_model text default 'default',
  p_reserved_credits integer default 1
)
returns table (
  ok boolean,
  reservation_key text,
  reserved_credits integer,
  used_topup boolean,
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
  usage_row record;
  existing_ledger public.token_usage_ledger%rowtype;
  entitlement public.usage_entitlements%rowtype;
  effective_plan text;
  reserved_effective_plan text;
  effective_model_allowed boolean;
  actual_reserved_credits integer := p_reserved_credits;
begin
  if p_reservation_key is null or length(trim(p_reservation_key)) not between 1 and 128 then
    raise exception 'reservation_key must be between 1 and 128 characters';
  end if;
  if p_reserved_credits is null or p_reserved_credits <= 0 then
    raise exception 'reserved_credits must be a positive integer';
  end if;

  -- 同一个 reservation key 的重试必须串行，否则两个并发请求都可能先扣额度，
  -- 然后才在唯一键上发生冲突。
  perform pg_advisory_xact_lock(hashtextextended(trim(p_reservation_key), 0));

  -- 冗余 safety net：上次 function 执行被平台中止时，下一次请求可以自动回收。
  perform public.release_expired_deepseek_reservations(p_target_user_id);

  -- 上一轮如果已经拿到真实 usage、只差余额结算就被中断了，这里顺带补上，
  -- 跟上面的过期预扣回收合并成同一次数据库调用，客户端不用再为 reconcile
  -- 单独发一次网络往返（每次请求都要多等一轮网络延迟）。
  perform public.reconcile_pending_deepseek_usage(p_target_user_id, 10);

  select ledger_row.*
  into existing_ledger
  from public.token_usage_ledger as ledger_row
  where ledger_row.reservation_key = trim(p_reservation_key)
    and ledger_row.user_id = p_target_user_id;

  if found then
    select entitlement_row.*
    into entitlement
    from public.usage_entitlements as entitlement_row
    where entitlement_row.user_id = p_target_user_id;

    -- A retry with the same reservation key must still observe the current
    -- effective entitlement.  The old branch returned model_allowed=true
    -- unconditionally, so a pending Max reservation could remain usable after
    -- its order was rejected or cancelled.  The reservation itself stays
    -- idempotent; only the access decision is re-evaluated here.
    effective_plan := public.resolve_effective_plan_key(p_target_user_id);
    reserved_effective_plan := lower(nullif(existing_ledger.metadata ->> 'effective_plan_key', ''));
    effective_model_allowed :=
      lower(trim(coalesce(existing_ledger.model_key, 'default'))) = 'default'
      or (
        coalesce(entitlement.advance_model_access, false)
        and exists (
          select 1
          from public.payment_orders as legacy_advance_order
          where legacy_advance_order.user_id = p_target_user_id
            and legacy_advance_order.status = 'pending_review'
            and legacy_advance_order.advance_tier is not null
            and legacy_advance_order.expires_at > now()
        )
      );
    -- A non-default model was admitted by consume_subscription_usage when the
    -- reservation was created. Keep that decision on an idempotent retry only
    -- while the same effective plan is still active. This reuses the existing
    -- plan resolver and avoids copying a plan/model catalog into this ledger.
    if not effective_model_allowed and reserved_effective_plan is not null then
      effective_model_allowed := reserved_effective_plan = effective_plan;
    end if;

    return query select
      existing_ledger.status in ('reserved', 'provider_started', 'provider_completed')
        and effective_model_allowed,
      existing_ledger.reservation_key,
      existing_ledger.reserved_credits,
      existing_ledger.used_topup,
      case when effective_plan = 'lifetime' then 'lifetime' when effective_plan = 'free' then 'free' else 'subscription' end,
      effective_plan = 'lifetime',
      effective_plan,
      case effective_plan when 'free' then '免费' when 'plus' then 'Plus' when 'pro' then 'Pro' when 'max' then 'Max' else '永久权益' end,
      entitlement.quota_limit,
      entitlement.quota_used,
      case when entitlement.quota_limit is null then null else greatest(0, entitlement.quota_limit - entitlement.quota_used) end,
      coalesce(entitlement.topup_balance, 0),
      coalesce(entitlement.model_usage, '{}'::jsonb),
      entitlement.period_ends_at,
      effective_model_allowed,
      case
        when not effective_model_allowed then 'model_locked'
        when existing_ledger.status in ('reserved', 'provider_started', 'provider_completed') then null
        else 'reservation_reused'
      end;
    return;
  end if;

  select *
  into usage_row
  from public.consume_subscription_usage(
    p_target_user_id,
    p_requested_model,
    p_reserved_credits
  );

  -- 请求的完整 384K 上限超过余额时，不直接拒绝；在同一事务里把预扣额缩到
  -- 当前月额度或补充包中单一来源可提供的最大值。服务端随后按实际预扣额下调
  -- max_tokens，保证请求仍可发送但不会主动越过用户余额。
  if not usage_row.ok and usage_row.reason = 'quota_exhausted' then
    actual_reserved_credits := least(
      p_reserved_credits,
      greatest(coalesce(usage_row.remaining, 0), coalesce(usage_row.topup_balance, 0))
    );
    if actual_reserved_credits > 0 then
      select *
      into usage_row
      from public.consume_subscription_usage(
        p_target_user_id,
        p_requested_model,
        actual_reserved_credits
      );
    end if;
  end if;

  if not usage_row.ok then
    return query select
      false,
      trim(p_reservation_key),
      0,
      false,
      usage_row.access_mode,
      usage_row.unlocked,
      usage_row.plan_key,
      usage_row.plan_label,
      usage_row.quota_limit,
      usage_row.quota_used,
      usage_row.remaining,
      usage_row.topup_balance,
      usage_row.model_usage,
      usage_row.period_ends_at,
      usage_row.model_allowed,
      usage_row.reason;
    return;
  end if;

  insert into public.token_usage_ledger (
    reservation_key,
    user_id,
    provider,
    model_key,
    reserved_credits,
    used_topup,
    metadata
  ) values (
    trim(p_reservation_key),
    p_target_user_id,
    'deepseek',
    lower(trim(coalesce(p_requested_model, 'default'))),
    actual_reserved_credits,
    coalesce(usage_row.used_topup, false),
    jsonb_build_object('effective_plan_key', usage_row.plan_key)
  );

  return query select
    true,
    trim(p_reservation_key),
    actual_reserved_credits,
    coalesce(usage_row.used_topup, false),
    usage_row.access_mode,
    usage_row.unlocked,
    usage_row.plan_key,
    usage_row.plan_label,
    usage_row.quota_limit,
    usage_row.quota_used,
    usage_row.remaining,
    usage_row.topup_balance,
    usage_row.model_usage,
    usage_row.period_ends_at,
    usage_row.model_allowed,
    null;
end;
$$;

revoke all on function public.reserve_deepseek_token_usage(uuid, text, text, integer) from public, anon, authenticated;
grant execute on function public.reserve_deepseek_token_usage(uuid, text, text, integer) to service_role;

-- 在真正调用 DeepSeek 前持久化安全边界。只要供应商请求已经开始，这条记录就不再
-- 属于可自动过期退款的 reservation；明确的供应商失败仍可调用 release 主动退款。
create or replace function public.mark_deepseek_provider_started(
  p_target_user_id uuid,
  p_reservation_key text
)
returns table (
  ok boolean,
  status text,
  reservation_key text,
  reason text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  ledger public.token_usage_ledger%rowtype;
begin
  select ledger_row.*
  into ledger
  from public.token_usage_ledger as ledger_row
  where ledger_row.reservation_key = trim(p_reservation_key)
    and ledger_row.user_id = p_target_user_id
  for update;

  if not found then
    return query select false, 'missing', trim(p_reservation_key), 'reservation_not_found';
    return;
  end if;

  if ledger.status = 'reserved' then
    update public.token_usage_ledger as ledger_update
    set
      status = 'provider_started',
      provider_started_at = now()
    where ledger_update.reservation_key = ledger.reservation_key;
    return query select true, 'provider_started', ledger.reservation_key, null::text;
    return;
  end if;

  return query select
    ledger.status = 'provider_started',
    ledger.status,
    ledger.reservation_key,
    case when ledger.status = 'provider_started' then null else 'reservation_not_active' end;
end;
$$;

revoke all on function public.mark_deepseek_provider_started(uuid, text) from public, anon, authenticated;
grant execute on function public.mark_deepseek_provider_started(uuid, text) to service_role;

-- DeepSeek 已经返回后，先把真实 token 与应计 credit 持久化，再修改用户余额。
-- 因此即使随后的结算 RPC 或网络响应失败，账本仍有完整证据，可用同一个
-- reservation key 幂等重试，而不会被 15 分钟过期清理误退款。
create or replace function public.record_deepseek_provider_usage(
  p_target_user_id uuid,
  p_reservation_key text,
  p_input_tokens integer,
  p_output_tokens integer,
  p_reasoning_tokens integer,
  p_image_tokens integer,
  p_calculated_credits integer,
  p_provider_usage_available boolean default true,
  p_image_tokens_reported boolean default false
)
returns table (
  ok boolean,
  status text,
  reservation_key text,
  reason text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  ledger public.token_usage_ledger%rowtype;
begin
  if p_input_tokens is null or p_input_tokens < 0
    or p_output_tokens is null or p_output_tokens < 0
    or p_reasoning_tokens is null or p_reasoning_tokens < 0
    or p_image_tokens is null or p_image_tokens < 0
    or p_calculated_credits is null or p_calculated_credits < 0 then
    raise exception 'token usage values must be non-negative integers';
  end if;

  select ledger_row.*
  into ledger
  from public.token_usage_ledger as ledger_row
  where ledger_row.reservation_key = trim(p_reservation_key)
    and ledger_row.user_id = p_target_user_id
  for update;

  if not found then
    return query select false, 'missing', trim(p_reservation_key), 'reservation_not_found';
    return;
  end if;

  if ledger.status = 'provider_started' then
    update public.token_usage_ledger as ledger_update
    set
      status = 'provider_completed',
      calculated_credits = p_calculated_credits,
      input_tokens = p_input_tokens,
      output_tokens = p_output_tokens,
      reasoning_tokens = p_reasoning_tokens,
      image_tokens = p_image_tokens,
      provider_usage_available = p_provider_usage_available,
      image_tokens_reported = p_image_tokens_reported,
      provider_completed_at = now()
    where ledger_update.reservation_key = ledger.reservation_key;
    return query select true, 'provider_completed', ledger.reservation_key, null::text;
    return;
  end if;

  -- 已记录或已结算时只返回现状，不覆盖第一次供应商返回的真实 usage。
  return query select
    ledger.status in ('provider_completed', 'settled', 'over_budget'),
    ledger.status,
    ledger.reservation_key,
    case
      when ledger.status in ('provider_completed', 'settled', 'over_budget') then null
      else 'provider_not_started'
    end;
end;
$$;

revoke all on function public.record_deepseek_provider_usage(uuid, text, integer, integer, integer, integer, integer, boolean, boolean) from public, anon, authenticated;
grant execute on function public.record_deepseek_provider_usage(uuid, text, integer, integer, integer, integer, integer, boolean, boolean) to service_role;

-- 结算真实 token 对应的 credit，并将预扣与实际扣除之间的差额退回原账户来源。
create or replace function public.settle_deepseek_token_usage(
  p_target_user_id uuid,
  p_reservation_key text,
  p_input_tokens integer,
  p_output_tokens integer,
  p_reasoning_tokens integer,
  p_image_tokens integer,
  p_charged_credits integer,
  p_provider_usage_available boolean default true,
  p_image_tokens_reported boolean default false
)
returns table (
  ok boolean,
  status text,
  reservation_key text,
  reserved_credits integer,
  charged_credits integer,
  released_credits integer,
  used_topup boolean,
  quota_used integer,
  topup_balance integer,
  used_count integer,
  model_usage jsonb,
  reason text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  ledger public.token_usage_ledger%rowtype;
  entitlement public.usage_entitlements%rowtype;
  current_model_usage jsonb;
  release_amount integer;
begin
  if p_input_tokens is null or p_input_tokens < 0
    or p_output_tokens is null or p_output_tokens < 0
    or p_reasoning_tokens is null or p_reasoning_tokens < 0
    or p_image_tokens is null or p_image_tokens < 0
    or p_charged_credits is null or p_charged_credits < 0 then
    raise exception 'token usage values must be non-negative integers';
  end if;

  select ledger_row.*
  into ledger
  from public.token_usage_ledger as ledger_row
  where ledger_row.reservation_key = trim(p_reservation_key)
    and ledger_row.user_id = p_target_user_id
  for update;

  if not found then
    return query select false, 'missing', trim(p_reservation_key), 0, 0, 0, false, 0, 0, 0, '{}'::jsonb, 'reservation_not_found';
    return;
  end if;

  -- 结算可重复调用：第一次已经完成时直接返回账本结果，不再次退/扣额度。
  if ledger.status not in ('reserved', 'provider_started', 'provider_completed') then
    select entitlement_row.*
    into entitlement
    from public.usage_entitlements as entitlement_row
    where entitlement_row.user_id = p_target_user_id;
    return query select
      ledger.status = 'settled',
      ledger.status,
      ledger.reservation_key,
      ledger.reserved_credits,
      coalesce(ledger.charged_credits, 0),
      ledger.released_credits,
      ledger.used_topup,
      coalesce(entitlement.quota_used, 0),
      coalesce(entitlement.topup_balance, 0),
      coalesce(entitlement.used_count, 0),
      coalesce(entitlement.model_usage, '{}'::jsonb),
      case when ledger.status = 'over_budget' then 'actual_charge_exceeds_reservation' else null end;
    return;
  end if;

  -- provider_completed 是真实 usage 已持久化的恢复点。结算必须采用账本中的
  -- 第一次记录，不能让重试调用者用不同参数覆盖实际费用。
  if ledger.status = 'provider_completed' then
    p_input_tokens := coalesce(ledger.input_tokens, 0);
    p_output_tokens := coalesce(ledger.output_tokens, 0);
    p_reasoning_tokens := coalesce(ledger.reasoning_tokens, 0);
    p_image_tokens := coalesce(ledger.image_tokens, 0);
    p_charged_credits := coalesce(ledger.calculated_credits, ledger.reserved_credits);
    p_provider_usage_available := ledger.provider_usage_available;
    p_image_tokens_reported := ledger.image_tokens_reported;
  end if;

  select entitlement_row.*
  into entitlement
  from public.usage_entitlements as entitlement_row
    where entitlement_row.user_id = p_target_user_id
  for update;

  if not found then
    return query select false, ledger.status, ledger.reservation_key, ledger.reserved_credits, p_charged_credits, 0, ledger.used_topup, 0, 0, 0, '{}'::jsonb, 'entitlement_not_found';
    return;
  end if;

  current_model_usage := coalesce(entitlement.model_usage, '{}'::jsonb);

  -- 动态输出预算已经尽量把请求限制在预扣范围内；如果供应商实际 usage 因
  -- token 估算差异或重试仍超过预扣，回答不交付，并把本次预扣全额退回。
  -- 真实 token 和计算所得 credit 仍保存在账本中，便于核账且不会被过期任务二次退款。
  if p_charged_credits > ledger.reserved_credits then
    update public.usage_entitlements as current_entitlement
    set
      quota_used = case
        when ledger.used_topup then current_entitlement.quota_used
        else greatest(0, coalesce(current_entitlement.quota_used, 0) - ledger.reserved_credits)
      end,
      topup_balance = case
        when ledger.used_topup then coalesce(current_entitlement.topup_balance, 0) + ledger.reserved_credits
        else current_entitlement.topup_balance
      end,
      used_count = greatest(0, coalesce(current_entitlement.used_count, 0) - 1),
      model_usage = current_model_usage || jsonb_build_object(
        ledger.model_key,
        greatest(0, coalesce(nullif(current_model_usage ->> ledger.model_key, '')::integer, 0) - ledger.reserved_credits)
      ),
      updated_at = now()
    where current_entitlement.user_id = p_target_user_id
    returning current_entitlement.* into entitlement;

    update public.token_usage_ledger as ledger_update
    set
      status = 'over_budget',
      charged_credits = 0,
      calculated_credits = p_charged_credits,
      released_credits = ledger_update.reserved_credits,
      input_tokens = p_input_tokens,
      output_tokens = p_output_tokens,
      reasoning_tokens = p_reasoning_tokens,
      image_tokens = p_image_tokens,
      provider_usage_available = p_provider_usage_available,
      image_tokens_reported = p_image_tokens_reported,
      settled_at = now(),
      metadata = ledger_update.metadata || jsonb_build_object('failure_reason', 'actual_charge_exceeds_reservation')
    where ledger_update.reservation_key = ledger.reservation_key;

    return query select
      false,
      'over_budget',
      ledger.reservation_key,
      ledger.reserved_credits,
      0,
      ledger.reserved_credits,
      ledger.used_topup,
      coalesce(entitlement.quota_used, 0),
      coalesce(entitlement.topup_balance, 0),
      coalesce(entitlement.used_count, 0),
      coalesce(entitlement.model_usage, '{}'::jsonb),
      'actual_charge_exceeds_reservation';
    return;
  end if;

  release_amount := ledger.reserved_credits - p_charged_credits;

  update public.usage_entitlements as current_entitlement
  set
    quota_used = case
      when ledger.used_topup then current_entitlement.quota_used
      else greatest(0, coalesce(current_entitlement.quota_used, 0) - release_amount)
    end,
    topup_balance = case
      when ledger.used_topup then coalesce(current_entitlement.topup_balance, 0) + release_amount
      else current_entitlement.topup_balance
    end,
    model_usage = current_model_usage || jsonb_build_object(
      ledger.model_key,
      greatest(0, coalesce(nullif(current_model_usage ->> ledger.model_key, '')::integer, 0) - release_amount)
    ),
    updated_at = now()
  where current_entitlement.user_id = p_target_user_id
  returning current_entitlement.* into entitlement;

  update public.token_usage_ledger
  set
    status = 'settled',
    charged_credits = p_charged_credits,
    calculated_credits = p_charged_credits,
    released_credits = release_amount,
    input_tokens = p_input_tokens,
    output_tokens = p_output_tokens,
    reasoning_tokens = p_reasoning_tokens,
    image_tokens = p_image_tokens,
    provider_usage_available = p_provider_usage_available,
    image_tokens_reported = p_image_tokens_reported,
    settled_at = now()
  where token_usage_ledger.reservation_key = ledger.reservation_key;

  return query select
    true,
    'settled',
    ledger.reservation_key,
    ledger.reserved_credits,
    p_charged_credits,
    release_amount,
    ledger.used_topup,
    coalesce(entitlement.quota_used, 0),
    coalesce(entitlement.topup_balance, 0),
    coalesce(entitlement.used_count, 0),
    coalesce(entitlement.model_usage, '{}'::jsonb),
    null;
end;
$$;

revoke all on function public.settle_deepseek_token_usage(uuid, text, integer, integer, integer, integer, integer, boolean, boolean) from public, anon, authenticated;
grant execute on function public.settle_deepseek_token_usage(uuid, text, integer, integer, integer, integer, integer, boolean, boolean) to service_role;

-- 自动恢复上一次已经记录真实 usage、但余额结算因短暂故障未完成的请求。
-- Netlify 会在下一次收费请求预扣前调用；每次限制条数，避免旧异常记录拖慢请求。
create or replace function public.reconcile_pending_deepseek_usage(
  p_target_user_id uuid,
  p_limit integer default 10
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  pending_ledger public.token_usage_ledger%rowtype;
  settlement record;
  reconciled_count integer := 0;
begin
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'limit must be between 1 and 100';
  end if;

  for pending_ledger in
    select ledger_row.*
    from public.token_usage_ledger as ledger_row
    where ledger_row.user_id = p_target_user_id
      and ledger_row.status = 'provider_completed'
    order by ledger_row.provider_completed_at, ledger_row.created_at
    limit p_limit
    for update skip locked
  loop
    select *
    into settlement
    from public.settle_deepseek_token_usage(
      p_target_user_id,
      pending_ledger.reservation_key,
      coalesce(pending_ledger.input_tokens, 0),
      coalesce(pending_ledger.output_tokens, 0),
      coalesce(pending_ledger.reasoning_tokens, 0),
      coalesce(pending_ledger.image_tokens, 0),
      coalesce(pending_ledger.calculated_credits, pending_ledger.reserved_credits),
      pending_ledger.provider_usage_available,
      pending_ledger.image_tokens_reported
    );

    if settlement.status in ('settled', 'over_budget') then
      reconciled_count := reconciled_count + 1;
    end if;
  end loop;

  return reconciled_count;
end;
$$;

revoke all on function public.reconcile_pending_deepseek_usage(uuid, integer) from public, anon, authenticated;
grant execute on function public.reconcile_pending_deepseek_usage(uuid, integer) to service_role;

-- 模型调用明确失败且没有任何 provider usage 时释放整笔预扣。
-- provider_completed 已有真实成本，绝不能通过本函数退款。
create or replace function public.release_deepseek_token_usage(
  p_target_user_id uuid,
  p_reservation_key text,
  p_release_reason text default 'provider_error'
)
returns table (
  ok boolean,
  status text,
  reservation_key text,
  released_credits integer,
  used_topup boolean,
  quota_used integer,
  topup_balance integer,
  used_count integer,
  model_usage jsonb,
  reason text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  ledger public.token_usage_ledger%rowtype;
  entitlement public.usage_entitlements%rowtype;
  current_model_usage jsonb;
begin
  select ledger_row.*
  into ledger
  from public.token_usage_ledger as ledger_row
  where ledger_row.reservation_key = trim(p_reservation_key)
    and ledger_row.user_id = p_target_user_id
  for update;

  if not found then
    return query select false, 'missing', trim(p_reservation_key), 0, false, 0, 0, 0, '{}'::jsonb, 'reservation_not_found';
    return;
  end if;

  if ledger.status not in ('reserved', 'provider_started') then
    select entitlement_row.*
    into entitlement
    from public.usage_entitlements as entitlement_row
    where entitlement_row.user_id = p_target_user_id;
    return query select
      true,
      ledger.status,
      ledger.reservation_key,
      ledger.released_credits,
      ledger.used_topup,
      coalesce(entitlement.quota_used, 0),
      coalesce(entitlement.topup_balance, 0),
      coalesce(entitlement.used_count, 0),
      coalesce(entitlement.model_usage, '{}'::jsonb),
      null;
    return;
  end if;

  select entitlement_row.*
  into entitlement
  from public.usage_entitlements as entitlement_row
    where entitlement_row.user_id = p_target_user_id
  for update;

  if not found then
    return query select false, ledger.status, ledger.reservation_key, 0, ledger.used_topup, 0, 0, 0, '{}'::jsonb, 'entitlement_not_found';
    return;
  end if;

  current_model_usage := coalesce(entitlement.model_usage, '{}'::jsonb);

  update public.usage_entitlements as current_entitlement
  set
    quota_used = case
      when ledger.used_topup then current_entitlement.quota_used
      else greatest(0, coalesce(current_entitlement.quota_used, 0) - ledger.reserved_credits)
    end,
    topup_balance = case
      when ledger.used_topup then coalesce(current_entitlement.topup_balance, 0) + ledger.reserved_credits
      else current_entitlement.topup_balance
    end,
    used_count = greatest(0, coalesce(current_entitlement.used_count, 0) - 1),
    model_usage = current_model_usage || jsonb_build_object(
      ledger.model_key,
      greatest(0, coalesce(nullif(current_model_usage ->> ledger.model_key, '')::integer, 0) - ledger.reserved_credits)
    ),
    updated_at = now()
  where current_entitlement.user_id = p_target_user_id
  returning current_entitlement.* into entitlement;

  update public.token_usage_ledger as ledger_update
  set
    status = 'released',
    charged_credits = 0,
    released_credits = ledger_update.reserved_credits,
    settled_at = now(),
    metadata = ledger_update.metadata || jsonb_build_object('release_reason', coalesce(nullif(trim(p_release_reason), ''), 'provider_error'))
  where ledger_update.reservation_key = ledger.reservation_key;

  return query select
    true,
    'released',
    ledger.reservation_key,
    ledger.reserved_credits,
    ledger.used_topup,
    coalesce(entitlement.quota_used, 0),
    coalesce(entitlement.topup_balance, 0),
    coalesce(entitlement.used_count, 0),
    coalesce(entitlement.model_usage, '{}'::jsonb),
    null;
end;
$$;

revoke all on function public.release_deepseek_token_usage(uuid, text, text) from public, anon, authenticated;
grant execute on function public.release_deepseek_token_usage(uuid, text, text) to service_role;

commit;

select
  p.proname as function_name,
  p.prosecdef as security_definer,
  pg_get_function_result(p.oid) as returns
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'mark_deepseek_provider_started',
    'reconcile_pending_deepseek_usage',
    'record_deepseek_provider_usage',
    'reserve_deepseek_token_usage',
    'settle_deepseek_token_usage',
    'release_deepseek_token_usage'
  )
order by p.proname;
