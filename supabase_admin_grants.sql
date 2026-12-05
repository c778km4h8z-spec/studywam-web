-- 管理员直接给单个账号发额度 / 开订阅的 exactly-once 留痕。
-- 可重复执行，不动已有发放记录。需要先执行 supabase_community.sql 和
-- supabase_payment_state_machine_v2.sql。
--
-- admin_grants.id 是稳定业务键；记录、grant ledger 和实际权益 mutation 由
-- apply_admin_entitlement_grant 在一个事务里完成。响应丢失、双击或并发重试
-- 同一个 id，只会重放结果，不会再次加额度或延长周期。

begin;

create table if not exists public.admin_grants (
 id uuid primary key default gen_random_uuid(),
 admin_id uuid not null references auth.users(id),
 user_id uuid not null references auth.users(id) on delete cascade,
 kind text not null check(kind in ('credits','plan')),
 amount integer check(amount is null or amount > 0),
 plan_key text check(plan_key is null or plan_key in ('plus','pro','max')),
 note text not null default '',
 status text not null default 'pending' check(status in ('pending','done')),
 created_at timestamptz not null default now(),
 completed_at timestamptz,
 grant_mode text
);

alter table public.admin_grants
  add column if not exists grant_mode text;

create index if not exists admin_grants_user_idx on public.admin_grants(user_id, created_at desc);
create index if not exists admin_grants_created_idx on public.admin_grants(created_at desc);
alter table public.admin_grants enable row level security;
revoke all on public.admin_grants from public, anon, authenticated;
revoke insert, update, delete on public.admin_grants from service_role;
grant select on public.admin_grants to service_role;

create or replace function public.apply_admin_entitlement_grant(
  p_grant_id uuid,
  p_admin_id uuid,
  p_user_id uuid,
  p_kind text,
  p_amount integer,
  p_plan_key text,
  p_note text,
  p_grant_mode text,
  p_quota_limit integer,
  p_period_started_at timestamptz,
  p_period_ends_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  existing public.admin_grants%rowtype;
  existing_ledger public.entitlement_grants%rowtype;
  ledger_key text := 'admin-grant:' || p_grant_id::text;
  ledger_kind text;
  applied boolean := false;
  current_topup integer := 0;
  result_mode text;
begin
  if p_grant_id is null or p_admin_id is null or p_user_id is null then
    raise exception 'admin_grant_identity_required' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.admin_users where user_id = p_admin_id) then
    raise exception 'admin_required' using errcode = 'P0001';
  end if;
  if p_kind not in ('credits', 'plan') then
    raise exception 'invalid_admin_grant_kind' using errcode = 'P0001';
  end if;
  if p_kind = 'credits' and (p_amount is null or p_amount <= 0) then
    raise exception 'invalid_admin_grant_amount' using errcode = 'P0001';
  end if;
  if p_kind = 'plan' and (
    nullif(trim(coalesce(p_plan_key, '')), '') is null
    or p_quota_limit is null
    or p_quota_limit <= 0
    or p_period_started_at is null
    or p_period_ends_at is null
    or p_period_ends_at <= p_period_started_at
    or p_grant_mode not in ('upgrade', 'renew', 'downgrade')
  ) then
    raise exception 'invalid_admin_plan_grant' using errcode = 'P0001';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('admin-grant:' || p_grant_id::text, 0)
  );

  select grant_row.*
  into existing
  from public.admin_grants as grant_row
  where grant_row.id = p_grant_id
  for update;

  if found then
    if existing.admin_id is distinct from p_admin_id
       or existing.user_id is distinct from p_user_id
       or existing.kind is distinct from p_kind
       or existing.amount is distinct from (case when p_kind = 'credits' then p_amount else null end)
       or existing.plan_key is distinct from (case when p_kind = 'plan' then p_plan_key else null end)
       or existing.note is distinct from left(coalesce(p_note, ''), 500) then
      raise exception 'admin_grant_id_reused' using errcode = 'P0001';
    end if;
    result_mode := coalesce(existing.grant_mode, p_grant_mode);
    if existing.status = 'done' then
      select ledger_row.*
      into existing_ledger
      from public.entitlement_grants as ledger_row
      where ledger_row.order_id = ledger_key;
      if not found or (
        existing_ledger.user_id is distinct from p_user_id
        or existing_ledger.kind is distinct from (case when p_kind = 'credits' then 'admin_credits' else 'admin_plan' end)
        or existing_ledger.plan_key is distinct from (case when p_kind = 'plan' then p_plan_key else null end)
        or existing_ledger.amount is distinct from (case when p_kind = 'credits' then p_amount else null end)
      ) then
        raise exception 'admin_grant_ledger_conflict' using errcode = 'P0001';
      end if;
      select coalesce(topup_balance, 0)
      into current_topup
      from public.usage_entitlements
      where user_id = p_user_id;
      return jsonb_build_object(
        'grantId', p_grant_id,
        'applied', false,
        'replayed', true,
        'mode', result_mode,
        'topupBalance', coalesce(current_topup, 0)
      );
    end if;
  else
    result_mode := p_grant_mode;
    insert into public.admin_grants (
      id, admin_id, user_id, kind, amount, plan_key, note, status, grant_mode
    ) values (
      p_grant_id,
      p_admin_id,
      p_user_id,
      p_kind,
      case when p_kind = 'credits' then p_amount else null end,
      case when p_kind = 'plan' then p_plan_key else null end,
      left(coalesce(p_note, ''), 500),
      'pending',
      p_grant_mode
    );
  end if;

  ledger_kind := case when p_kind = 'credits' then 'admin_credits' else 'admin_plan' end;
  select ledger_row.*
  into existing_ledger
  from public.entitlement_grants as ledger_row
  where ledger_row.order_id = ledger_key;
  if found and (
    existing_ledger.user_id is distinct from p_user_id
    or existing_ledger.kind is distinct from ledger_kind
    or existing_ledger.plan_key is distinct from (case when p_kind = 'plan' then p_plan_key else null end)
    or existing_ledger.amount is distinct from (case when p_kind = 'credits' then p_amount else null end)
  ) then
    raise exception 'admin_grant_ledger_conflict' using errcode = 'P0001';
  end if;

  applied := public.apply_payment_entitlement_grant(
    ledger_key,
    p_user_id,
    ledger_kind,
    case when p_kind = 'plan' then p_plan_key else null end,
    case when p_kind = 'plan' then p_quota_limit else null end,
    case when p_kind = 'plan' then p_period_started_at else null end,
    case when p_kind = 'plan' then p_period_ends_at else null end,
    false,
    case when p_kind = 'credits' then p_amount else null end
  );

  if applied and p_kind = 'plan' and p_grant_mode = 'renew' then
    update public.usage_entitlements
    set
      plan_key = p_plan_key,
      unlocked = false,
      quota_limit = p_quota_limit,
      quota_used = 0,
      used_count = 0,
      model_usage = '{}'::jsonb,
      period_started_at = p_period_started_at,
      period_ends_at = p_period_ends_at,
      advance_model_access = false,
      updated_at = now()
    where user_id = p_user_id;
  elsif applied and p_kind = 'plan' and p_grant_mode = 'downgrade' then
    update public.usage_entitlements
    set quota_used = least(coalesce(quota_used, 0), p_quota_limit), updated_at = now()
    where user_id = p_user_id;
  end if;

  update public.admin_grants
  set status = 'done', completed_at = coalesce(completed_at, now()), grant_mode = result_mode
  where id = p_grant_id;

  select coalesce(topup_balance, 0)
  into current_topup
  from public.usage_entitlements
  where user_id = p_user_id;

  return jsonb_build_object(
    'grantId', p_grant_id,
    'applied', applied,
    'replayed', not applied,
    'mode', result_mode,
    'topupBalance', coalesce(current_topup, 0)
  );
end;
$$;

revoke all on function public.apply_admin_entitlement_grant(
  uuid,uuid,uuid,text,integer,text,text,text,integer,timestamptz,timestamptz
) from public, anon, authenticated;
grant execute on function public.apply_admin_entitlement_grant(
  uuid,uuid,uuid,text,integer,text,text,text,integer,timestamptz,timestamptz
) to service_role;

commit;
