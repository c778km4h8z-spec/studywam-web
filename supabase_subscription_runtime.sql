-- Study WAM: subscription plans, weighted usage and model access runtime
-- Run in Supabase SQL Editor after supabase_initial_schema.sql.
-- Safe to rerun. It adds columns and updates policy; it does not delete users,
-- orders, payment proofs or existing local study data.

begin;

alter table public.payment_orders
  add column if not exists plan_key text,
  add column if not exists payment_kind text not null default 'legacy';

alter table public.usage_entitlements
  add column if not exists plan_key text not null default 'free',
  add column if not exists quota_limit integer,
  add column if not exists quota_used integer not null default 0,
  add column if not exists model_usage jsonb not null default '{}'::jsonb,
  add column if not exists period_started_at timestamptz,
  add column if not exists period_ends_at timestamptz,
  add column if not exists subscription_order_id text;

-- Existing free accounts keep their account history, but the new free policy is
-- three weighted units. Existing paid lifetime rows remain lifetime rows.
update public.usage_entitlements
set
  free_limit = 3,
  plan_key = case when unlocked then 'lifetime' else 'free' end,
  quota_limit = case when unlocked then null else 3 end,
  quota_used = used_count,
  model_usage = coalesce(model_usage, '{}'::jsonb)
where plan_key = 'free' or plan_key is null;

update public.usage_entitlements
set
  plan_key = 'lifetime',
  quota_limit = null,
  quota_used = greatest(quota_used, used_count),
  model_usage = coalesce(model_usage, '{}'::jsonb)
where unlocked;

alter table public.usage_entitlements
  alter column quota_used set default 0,
  alter column model_usage set default '{}'::jsonb;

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
  next_used integer;
  next_model_usage jsonb;
  failure_reason text := null;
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

  if not allowed then
    failure_reason := 'model_locked';
  elsif plan <> 'lifetime'
    and coalesce(entitlement.quota_limit, case when plan = 'free' then 3 when plan = 'plus' then 100 when plan = 'pro' then 300 when plan = 'max' then 1000 end)
      < coalesce(entitlement.quota_used, 0) + weight then
    failure_reason := 'quota_exhausted';
  end if;

  next_used := coalesce(entitlement.quota_used, 0);
  next_model_usage := coalesce(entitlement.model_usage, '{}'::jsonb);

  if failure_reason is null then
    next_used := next_used + weight;
    next_model_usage := next_model_usage || jsonb_build_object(
      model_key,
      coalesce(nullif(next_model_usage ->> model_key, '')::integer, 0) + weight
    );

    update public.usage_entitlements as current_entitlement
    set
      quota_used = next_used,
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
    case when plan = 'lifetime' then null else coalesce(entitlement.quota_limit, case plan when 'free' then 3 when 'plus' then 100 when 'pro' then 300 when 'max' then 1000 end) end,
    coalesce(entitlement.quota_used, 0),
    case when plan = 'lifetime' then null else greatest(0, coalesce(entitlement.quota_limit, case plan when 'free' then 3 when 'plus' then 100 when 'pro' then 300 when 'max' then 1000 end) - coalesce(entitlement.quota_used, 0)) end,
    coalesce(entitlement.model_usage, '{}'::jsonb),
    entitlement.period_ends_at,
    allowed,
    failure_reason;
end;
$$;

revoke all on function public.consume_subscription_usage(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.consume_subscription_usage(uuid, text, integer) to service_role;

-- Compatibility boundary for any older caller that still sends the original
-- one-argument RPC. New code uses consume_subscription_usage directly.
create or replace function public.consume_account_usage(target_user_id uuid)
returns table (
  ok boolean,
  access_mode text,
  unlocked boolean,
  free_limit integer,
  used_count integer,
  remaining integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  usage_row record;
begin
  select * into usage_row
  from public.consume_subscription_usage(target_user_id, 'default', 1);

  return query select
    usage_row.ok,
    usage_row.access_mode,
    usage_row.unlocked,
    usage_row.quota_limit,
    usage_row.quota_used,
    usage_row.remaining;
end;
$$;

revoke all on function public.consume_account_usage(uuid) from public, anon, authenticated;
grant execute on function public.consume_account_usage(uuid) to service_role;

comment on function public.consume_subscription_usage(uuid, text, integer) is
  'Atomically checks model access and consumes weighted usage for the current plan. Subscription policy stays behind this server boundary.';

commit;

select routine_name, security_type
from information_schema.routines
where routine_schema = 'public'
  and routine_name in ('consume_subscription_usage', 'consume_account_usage')
order by routine_name;
