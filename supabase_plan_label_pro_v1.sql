-- plan_label 显示名对齐（2026-10-23）：内部 plan_key 不变，只改返回给前端的兜底显示名。
-- max -> 'Pro'（当前在售付费档）；旧的 plus / pro -> '旧版 Plus' / '旧版 Pro'。
-- 函数体取自生产当前定义，仅改 plan_label 的 case 分支；可重复执行。

CREATE OR REPLACE FUNCTION public.consume_subscription_usage(target_user_id uuid, requested_model text DEFAULT 'default'::text, usage_weight integer DEFAULT 1)
 RETURNS TABLE(ok boolean, access_mode text, unlocked boolean, plan_key text, plan_label text, quota_limit integer, quota_used integer, remaining integer, topup_balance integer, model_usage jsonb, period_ends_at timestamp with time zone, model_allowed boolean, reason text, used_topup boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    case plan when 'free' then '免费' when 'plus' then '旧版 Plus' when 'pro' then '旧版 Pro'
      when 'max' then 'Pro' else '永久权益' end,
    case when plan='lifetime' then null else plan_limit end,
    coalesce(entitlement.quota_used, 0),
    case when plan='lifetime' then null else greatest(0, plan_limit-coalesce(entitlement.quota_used,0)) end,
    coalesce(entitlement.topup_balance,0), coalesce(entitlement.model_usage,'{}'::jsonb),
    entitlement.period_ends_at, failure_reason <> 'model_locked', failure_reason,
    failure_reason is null and use_topup;
end;
$function$;

CREATE OR REPLACE FUNCTION public.reserve_deepseek_token_usage(p_target_user_id uuid, p_reservation_key text, p_requested_model text DEFAULT 'default'::text, p_reserved_credits integer DEFAULT 1)
 RETURNS TABLE(ok boolean, reservation_key text, reserved_credits integer, used_topup boolean, access_mode text, unlocked boolean, plan_key text, plan_label text, quota_limit integer, quota_used integer, remaining integer, topup_balance integer, model_usage jsonb, period_ends_at timestamp with time zone, model_allowed boolean, reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      or coalesce(entitlement.advance_model_access, false);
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
      case effective_plan when 'free' then '免费' when 'plus' then '旧版 Plus' when 'pro' then '旧版 Pro' when 'max' then 'Pro' else '永久权益' end,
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
$function$;

revoke all on function public.consume_subscription_usage(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.consume_subscription_usage(uuid, text, integer) to service_role;
revoke all on function public.reserve_deepseek_token_usage(uuid, text, text, integer) from public, anon, authenticated;
grant execute on function public.reserve_deepseek_token_usage(uuid, text, text, integer) to service_role;
