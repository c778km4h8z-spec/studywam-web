-- supabase_token_overbudget_cap_v1.sql（2026-10-23，纯增量，可重复执行）
--
-- 改什么：settle_deepseek_token_usage 在「实际费用 > 预扣」时，不再把整笔预扣退回并拒绝交付
-- （旧行为：status=over_budget、charged=0），而是按真实费用扣，最多扣到同一来源的余额为止，
-- status=settled、回答照常交付。其余分支（重复结算直接返回账本、provider_completed 以账本为准、
-- 正常结算退差额）与线上 2026-10-23 的定义逐字一致。
--
-- 不改：函数签名与返回列、*_if_owner 单一所有者结算包装（#168）、预扣函数、表结构。
-- 历史上已经是 over_budget 的账本行保持原样（重复结算分支直接返回）。
--
-- 依赖：public.max_gift_refund_cycle（supabase_max_gift.sql）。
-- 回滚：重新执行 supabase_max_gift.sql 中 settle_deepseek_token_usage 的定义。

CREATE OR REPLACE FUNCTION public.settle_deepseek_token_usage(p_target_user_id uuid, p_reservation_key text, p_input_tokens integer, p_output_tokens integer, p_reasoning_tokens integer, p_image_tokens integer, p_charged_credits integer, p_provider_usage_available boolean DEFAULT true, p_image_tokens_reported boolean DEFAULT false)
 RETURNS TABLE(ok boolean, status text, reservation_key text, reserved_credits integer, charged_credits integer, released_credits integer, used_topup boolean, quota_used integer, topup_balance integer, used_count integer, model_usage jsonb, reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  ledger public.token_usage_ledger%rowtype;
  entitlement public.usage_entitlements%rowtype;
  current_model_usage jsonb;
  release_amount integer;
  extra_needed integer;
  extra_available integer;
  extra_charged integer;
  final_charged integer;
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

  -- 实际费用超过预扣时（2026-10-23 Albert 决定按成本扣）：回答照常交付，
  -- 按真实费用扣，但最多扣到用户在同一来源（月额度 / 赠送期 / 补充包）的余额为止，
  -- 不再整笔退回。真实计算值仍写入 calculated_credits，capped_at_balance 记录是否被截断。
  if p_charged_credits > ledger.reserved_credits then
    extra_needed := p_charged_credits - ledger.reserved_credits;
    if ledger.used_topup then
      extra_available := greatest(0, coalesce(entitlement.topup_balance, 0));
    elsif ledger.max_gift_period_id is not null
      and ledger.max_gift_period_id is distinct from entitlement.max_gift_period_id then
      select greatest(0, coalesce(gift.quota_limit, 0) - coalesce(gift.quota_used, 0))
      into extra_available
      from public.max_gift_periods as gift
      where gift.id = ledger.max_gift_period_id
        and gift.user_id = p_target_user_id;
      extra_available := coalesce(extra_available, 0);
    elsif entitlement.quota_limit is null then
      extra_available := extra_needed;
    else
      extra_available := greatest(0, entitlement.quota_limit - coalesce(entitlement.quota_used, 0));
    end if;
    extra_charged := least(extra_needed, extra_available);
    final_charged := ledger.reserved_credits + extra_charged;

    if extra_charged > 0 then
      -- 负数“退款”= 追加扣费，走与预扣相同的来源（含赠送期），不重复计 used_count。
      entitlement := public.max_gift_refund_cycle(p_target_user_id,ledger.max_gift_period_id,ledger.used_topup,-extra_charged,0,ledger.model_key);
    end if;

    update public.token_usage_ledger as ledger_update
    set
      status = 'settled',
      -- 生产表有 charge_check（charged <= reserved），追加扣费时把 reserved 提到实扣值，原预扣写进 metadata。
      reserved_credits = final_charged,
      charged_credits = final_charged,
      calculated_credits = p_charged_credits,
      released_credits = 0,
      input_tokens = p_input_tokens,
      output_tokens = p_output_tokens,
      reasoning_tokens = p_reasoning_tokens,
      image_tokens = p_image_tokens,
      provider_usage_available = p_provider_usage_available,
      image_tokens_reported = p_image_tokens_reported,
      settled_at = now(),
      metadata = ledger_update.metadata || jsonb_build_object(
        'exceeded_reservation', true,
        'original_reserved_credits', ledger.reserved_credits,
        'capped_at_balance', final_charged < p_charged_credits
      )
    where ledger_update.reservation_key = ledger.reservation_key;

    return query select
      true,
      'settled',
      ledger.reservation_key,
      ledger.reserved_credits,
      final_charged,
      0,
      ledger.used_topup,
      coalesce(entitlement.quota_used, 0),
      coalesce(entitlement.topup_balance, 0),
      coalesce(entitlement.used_count, 0),
      coalesce(entitlement.model_usage, '{}'::jsonb),
      null::text;
    return;
  end if;

  release_amount := ledger.reserved_credits - p_charged_credits;

  entitlement := public.max_gift_refund_cycle(p_target_user_id,ledger.max_gift_period_id,ledger.used_topup,release_amount,0,ledger.model_key);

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
