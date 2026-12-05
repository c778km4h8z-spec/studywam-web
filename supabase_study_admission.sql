-- StudyWAM：回答前的准备合并为一次数据库调用（PERFORMANCE_PLAN 第 2.8c / 2.8d 批）。
-- 新增准入函数，并修正 resolve_effective_plan_key 的过期预支判断；可重复执行。
begin;

-- 2026-09-26 approved parity correction: preserve active advances after base expiry.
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

  base_plan := lower(coalesce(nullif(entitlement.plan_key, ''), 'free'));
  if base_plan not in ('free', 'plus', 'pro', 'max') then
    base_plan := 'free';
  end if;

  -- Expiry downgrades the base plan, but a valid first-payment advance still applies.
  if entitlement.period_ends_at is not null and entitlement.period_ends_at <= now() then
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

-- 判断顺序与原来的 TypeScript 流程一致：账号存在 → 封号 → 产品模式 → 权益行 → 套餐功能。
create or replace function public.study_access_decision(
  p_target_user_id uuid,
  p_feature_plans text[]  -- 允许本模式功能的有效套餐；null 表示该模式不需要功能检查
)
returns table (
  admission text,          -- ok | billing_skipped | account_missing | account_banned | entitlement_missing | feature_locked
  product_mode text,       -- subscriptions | all_free
  ban_reason text,
  effective_plan_key text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text;
  v_mode text;
begin
  if not exists (select 1 from auth.users as u where u.id = p_target_user_id) then
    admission := 'account_missing';
    return next; return;
  end if;

  select r.reason into v_reason
  from public.account_restrictions as r
  where r.user_id = p_target_user_id and r.banned = true;
  if found then
    admission := 'account_banned';
    ban_reason := v_reason;
    return next; return;
  end if;

  -- 与 shared/productMode.ts 一致：只有 {"mode":"all_free"} 视为全免费，其余一律 subscriptions。
  select s.setting_value ->> 'mode' into v_mode
  from public.app_settings as s
  where s.setting_key = 'product_mode';
  product_mode := case when v_mode = 'all_free' then 'all_free' else 'subscriptions' end;

  -- 全免费模式：原流程跳过功能检查和计费（assertStudyModeFeature 与 tokenBillingEnabled）。
  if product_mode = 'all_free' then
    admission := 'billing_skipped';
    return next; return;
  end if;

  -- 原流程：权益行不存在时返回 503 feature_access_unavailable。
  if not exists (select 1 from public.usage_entitlements as e where e.user_id = p_target_user_id) then
    admission := 'entitlement_missing';
    return next; return;
  end if;

  effective_plan_key := public.resolve_effective_plan_key(p_target_user_id);
  if p_feature_plans is not null and not (effective_plan_key = any(p_feature_plans)) then
    admission := 'feature_locked';
    return next; return;
  end if;

  admission := 'ok';
  return next;
end;
$$;

revoke all on function public.study_access_decision(uuid, text[]) from public, anon, authenticated;
grant execute on function public.study_access_decision(uuid, text[]) to service_role;

-- 准入 + 预扣 +（可选）标记开始，在同一个事务里完成。
-- 标记开始失败会抛出异常，整个事务回滚（预扣也撤销），不会留下半截状态。
create or replace function public.admit_study_answer(
  p_target_user_id uuid,
  p_feature_plans text[],
  p_reservation_key text,
  p_requested_model text,
  p_reserved_credits integer,
  p_provider text,
  p_provider_model text,
  p_mark_started boolean
)
returns table (
  admission text,          -- 同上，另加 reservation_rejected
  product_mode text,
  ban_reason text,
  effective_plan_key text,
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
  reason text,
  provider_started boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  d record;
  r record;
  m record;
begin
  select * into d from public.study_access_decision(p_target_user_id, p_feature_plans);
  admission := d.admission;
  product_mode := d.product_mode;
  ban_reason := d.ban_reason;
  effective_plan_key := d.effective_plan_key;
  provider_started := false;
  if d.admission <> 'ok' then
    return next; return;
  end if;

  select * into r from public.reserve_provider_token_usage(
    p_target_user_id, p_reservation_key, p_requested_model,
    p_reserved_credits, p_provider, p_provider_model
  );
  ok := r.ok;
  reservation_key := r.reservation_key;
  reserved_credits := r.reserved_credits;
  used_topup := r.used_topup;
  access_mode := r.access_mode;
  unlocked := r.unlocked;
  plan_key := r.plan_key;
  plan_label := r.plan_label;
  quota_limit := r.quota_limit;
  quota_used := r.quota_used;
  remaining := r.remaining;
  topup_balance := r.topup_balance;
  model_usage := r.model_usage;
  period_ends_at := r.period_ends_at;
  model_allowed := r.model_allowed;
  reason := r.reason;

  if not coalesce(r.ok, false) then
    admission := 'reservation_rejected';
    return next; return;
  end if;

  if p_mark_started then
    select * into m from public.mark_deepseek_provider_started(p_target_user_id, r.reservation_key);
    if not coalesce(m.ok, false) or m.status is distinct from 'provider_started' then
      raise exception 'admit_study_answer: provider start marker failed (%)', coalesce(m.reason, m.status, 'unknown');
    end if;
    provider_started := true;
  end if;

  return next;
end;
$$;

revoke all on function public.admit_study_answer(uuid, text[], text, text, integer, text, text, boolean)
  from public, anon, authenticated;
grant execute on function public.admit_study_answer(uuid, text[], text, text, integer, text, text, boolean)
  to service_role;

commit;
