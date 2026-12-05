-- supabase_payment_listen_v1.sql
-- 监听式支付回调（vmq 协议兼容）v1。
-- 执行一次即可；全部语句幂等（if not exists / or replace）。
--
-- 设计约束：不削弱现有人工流程的安全边界。
--   * 状态机 trigger 只为 payment_kind='listen' 放行 created→activated，其余流转原样；
--   * create_payment_order 只追加可选参数 p_channel（默认 null），现有调用不受影响；
--   * 状态流转由 trigger 对所有角色强制约束（service_role 天生 bypass RLS，
--     约束靠 trigger 而非 RLS）；监听写入走 RPC 与新表。

-- 1) payment_orders 新增通道列：'wechat' | 'alipay'，仅 payment_kind='listen' 的订单使用。
alter table public.payment_orders
  add column if not exists channel text;

-- 2) 近似匹配审计列：记录自动开通是精确匹配还是近似匹配（含上报原文）。
alter table public.payment_orders
  add column if not exists listen_match_note text;

-- 3) 监听端心跳台账：App（/appHeart）与 Mac 脚本定期上报。
--    channel='all' 表示整机心跳（vmq 协议的心跳不带通道信息）；
--    具体通道（wechat/alipay）在每次上报到账时顺带刷新。
create table if not exists public.listener_heartbeats (
  channel text primary key,
  last_seen_at timestamptz not null default now()
);

-- 4) 未命中订单的上报日志：到账了但没匹配上任何待支付订单时记一笔，
--    方便管理员人工核对。不存敏感信息，只存金额与通道。
create table if not exists public.listener_push_log (
  id bigserial primary key,
  channel text not null,
  reported_amount_cents integer not null,
  listener_type integer not null,
  matched_order_id text,
  note text,
  created_at timestamptz not null default now()
);
create index if not exists listener_push_log_created_idx
  on public.listener_push_log (created_at desc);

-- 新表允许 service_role 读写（Worker 用 service_role 上报心跳/审计日志）。
grant select, insert, update, delete on public.listener_heartbeats to service_role;
grant select, insert, update, delete on public.listener_push_log to service_role;
grant usage, select on sequence public.listener_push_log_id_seq to service_role;

-- 5) create_payment_order 追加可选参数 p_channel（默认 null）。
--    与 v2 原函数体完全一致，只多写 channel 一列；现有调用方不受影响。
--    注意：必须先删掉 10 参旧签名，否则带默认值的 11 参版本会造成重载歧义。
drop function if exists public.create_payment_order(
  text, text, text, uuid, integer, text, text, text, text, timestamptz
);
create or replace function public.create_payment_order(
  p_operation_id text,
  p_request_digest text,
  p_order_id text,
  p_user_id uuid,
  p_amount_cents integer,
  p_currency text,
  p_plan_key text,
  p_payment_kind text,
  p_topup_key text,
  p_expires_at timestamptz,
  p_channel text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  replay jsonb;
  group_key text;
  existing_order_id text;
  result jsonb;
begin
  replay := public.payment_operation_replay(
    p_operation_id, p_user_id, 'create', p_request_digest
  );
  if replay is not null then
    return replay;
  end if;

  if p_order_id is null or length(trim(p_order_id)) = 0 then
    raise exception 'order_id_required' using errcode = 'P0001';
  end if;
  if p_user_id is null then
    raise exception 'user_id_required' using errcode = 'P0001';
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'invalid_amount' using errcode = 'P0001';
  end if;
  if p_currency is null or length(trim(p_currency)) = 0 then
    raise exception 'currency_required' using errcode = 'P0001';
  end if;
  if p_payment_kind is null or length(trim(p_payment_kind)) = 0 then
    raise exception 'payment_kind_required' using errcode = 'P0001';
  end if;
  if p_expires_at is null or p_expires_at <= now() then
    raise exception 'invalid_expiry' using errcode = 'P0001';
  end if;

  group_key := public.payment_order_group_for_kind(p_payment_kind);
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_user_id::text || ':' || group_key, 0)
  );

  select order_row.order_id
  into existing_order_id
  from public.payment_orders as order_row
  where order_row.user_id = p_user_id
    and order_row.order_group = group_key
    and order_row.status in ('created', 'pending_review', 'approved', 'code_issued')
  order by order_row.created_at desc
  limit 1;

  if existing_order_id is not null then
    raise exception 'pending_order_exists' using errcode = 'P0001';
  end if;

  insert into public.payment_orders (
    order_id,
    user_id,
    status,
    amount_cents,
    currency,
    expires_at,
    plan_key,
    payment_kind,
    topup_key,
    proof_path,
    submitted_at,
    advance_tier,
    advance_baseline,
    advance_quota_used,
    advance_model_unlocked,
    channel
  ) values (
    p_order_id,
    p_user_id,
    'created',
    p_amount_cents,
    p_currency,
    p_expires_at,
    nullif(trim(p_plan_key), ''),
    lower(trim(p_payment_kind)),
    nullif(trim(p_topup_key), ''),
    null,
    null,
    null,
    null,
    null,
    false,
    nullif(trim(coalesce(p_channel, '')), '')
  );

  result := jsonb_build_object(
    'orderId', p_order_id,
    'status', 'created',
    'advanceGranted', false
  );
  perform public.payment_operation_record(
    p_operation_id,
    p_user_id,
    'create',
    p_order_id,
    p_request_digest,
    'created',
    result
  );
  return result;
end;
$$;

-- 6) 状态机放行：监听单到账即开通，允许 created→activated。
--    仅 payment_kind='listen'，人工流程的流转约束原样保留。
create or replace function public.validate_payment_order_transition()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status is distinct from old.status then
    if lower(coalesce(new.payment_kind, '')) = 'listen'
       and old.status = 'created' and new.status = 'activated' then
      return new;
    end if;
    if not (
      (old.status = 'created' and new.status in ('pending_review', 'rejected', 'expired'))
      or (old.status = 'pending_review' and new.status in ('activated', 'approved', 'rejected', 'expired'))
      or (old.status = 'approved' and new.status in ('code_issued', 'approved', 'expired'))
      or (old.status = 'code_issued' and new.status in ('activated', 'approved', 'expired'))
    ) then
      raise exception 'invalid_payment_order_transition:%->%', old.status, new.status
        using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;

-- 7) 监听订单原子开通：验单→调唯一开通函数→落 activated，一次完成。
--    幂等：订单已是 activated 直接返回 alreadyApplied；
--    entitlement_grants 以 order_id 为主键，重复调 apply 也不会重复发放。
create or replace function public.activate_listen_payment_order(
  p_order_id text,
  p_kind text,
  p_plan_key text,
  p_quota_limit integer,
  p_period_started_at timestamptz,
  p_period_ends_at timestamptz,
  p_unlocked boolean,
  p_match_note text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  order_row public.payment_orders%rowtype;
  result jsonb;
begin
  select * into order_row
  from public.payment_orders
  where order_id = p_order_id
  for update;

  if order_row.order_id is null then
    raise exception 'order_not_found' using errcode = 'P0001';
  end if;

  if order_row.status = 'activated' then
    return jsonb_build_object(
      'orderId', p_order_id,
      'status', 'activated',
      'alreadyApplied', true
    );
  end if;

  if order_row.status <> 'created'
     or lower(coalesce(order_row.payment_kind,'')) <> 'listen' then
    raise exception 'invalid_order_state' using errcode = 'P0001';
  end if;

  if order_row.expires_at is not null and order_row.expires_at <= now() then
    raise exception 'order_expired' using errcode = 'P0001';
  end if;

  perform public.apply_payment_entitlement_grant(
    p_order_id,
    order_row.user_id,
    p_kind,
    p_plan_key,
    p_quota_limit,
    p_period_started_at,
    p_period_ends_at,
    coalesce(p_unlocked, false),
    null
  );

  update public.payment_orders
  set status = 'activated',
      activated_at = now(),
      updated_at = now(),
      listen_match_note = p_match_note
  where order_id = p_order_id;

  result := jsonb_build_object(
    'orderId', p_order_id,
    'status', 'activated',
    'alreadyApplied', false
  );
  return result;
end;
$$;

-- 8) 金额唯一：防并发建单撞出相同 (channel, amount_cents)。
--    部分索引只约束待支付的监听单；订单过期/取消后 status 变更即释放占用。
--    NULL channel 互不冲突（Postgres 唯一索引视 NULL 为互异）。
CREATE UNIQUE INDEX IF NOT EXISTS payment_orders_listen_amount_uniq
  ON public.payment_orders (channel, amount_cents)
  WHERE payment_kind = 'listen' AND status = 'created';

-- 9) 权限收口（生产已执行，这里补进脚本保持一致；可重复执行）。
--    两个 SECURITY DEFINER 函数只允许 Worker（service_role）调用；
--    监听两张表开 RLS 且不给 anon/authenticated 任何权限（不建 policy = 默认拒绝）。
revoke all on function public.create_payment_order(
  text, text, text, uuid, integer, text, text, text, text, timestamptz, text
) from public, anon, authenticated;
grant execute on function public.create_payment_order(
  text, text, text, uuid, integer, text, text, text, text, timestamptz, text
) to service_role;

revoke all on function public.activate_listen_payment_order(
  text, text, text, integer, timestamptz, timestamptz, boolean, text
) from public, anon, authenticated;
grant execute on function public.activate_listen_payment_order(
  text, text, text, integer, timestamptz, timestamptz, boolean, text
) to service_role;

alter table public.listener_heartbeats enable row level security;
alter table public.listener_push_log enable row level security;
revoke all on public.listener_heartbeats from anon, authenticated;
revoke all on public.listener_push_log from anon, authenticated;
revoke all on sequence public.listener_push_log_id_seq from anon, authenticated;
