-- StudyWAM one-time Max gift. Run after subscription_billing_v3,
-- admin_grants + admin_grant_payment_source_hotfix and study_admission.
-- No existing account is granted a gift by this migration. Service-only RPCs.
begin;
alter table public.payment_orders add column if not exists max_gift_queued boolean not null default false;
create table if not exists public.max_gift_claims (
  user_id uuid primary key references auth.users(id) on delete cascade,
  claimed_at timestamptz not null default now(),
  ends_at timestamptz not null,
  check (ends_at > claimed_at)
);
create table if not exists public.max_gift_periods (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.max_gift_claims(user_id) on delete cascade,
  source text not null check (source in ('gift','paused','purchase')),
  plan_key text not null check (plan_key in ('plus','pro','max')),
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at),
  quota_limit integer not null check (quota_limit > 0),
  quota_used integer not null default 0 check (quota_used >= 0),
  used_count integer not null default 0 check (used_count >= 0),
  model_usage jsonb not null default '{}'::jsonb,
  order_id text,
  unique(user_id, starts_at)
);
create unique index if not exists max_gift_period_order on public.max_gift_periods(order_id) where source='purchase';
create index if not exists max_gift_period_window on public.max_gift_periods(user_id, ends_at);
alter table public.max_gift_claims enable row level security;
alter table public.max_gift_periods enable row level security;
revoke all on public.max_gift_claims, public.max_gift_periods from public,anon,authenticated;
grant select on public.max_gift_claims, public.max_gift_periods to service_role;
alter table public.usage_entitlements add column if not exists max_gift_period_id uuid, add column if not exists max_gift_ends_at timestamptz, add column if not exists max_gift_queue_ends_at timestamptz;
alter table public.token_usage_ledger add column if not exists max_gift_period_id uuid,
  add column if not exists quota_period_started_at timestamptz,
  add column if not exists quota_plan_key text;

-- Reads use the same projection as lazy SQL refresh, without changing balances.
create or replace function public.max_gift_project_entitlement(p_user uuid)
returns public.usage_entitlements language plpgsql security definer set search_path='' as $$
declare e public.usage_entitlements%rowtype; p public.max_gift_periods%rowtype;
begin
  select * into e from public.usage_entitlements where user_id=p_user;
  if not found or e.unlocked or e.max_gift_ends_at is null then return e; end if;
  select * into p from public.max_gift_periods where user_id=p_user
    and starts_at<=now() and ends_at>now() order by starts_at limit 1;
  if found and e.max_gift_period_id is distinct from p.id then
    e.plan_key:=p.plan_key; e.quota_limit:=p.quota_limit; e.quota_used:=p.quota_used;
    e.used_count:=p.used_count; e.model_usage:=p.model_usage;
    e.period_started_at:=p.starts_at; e.period_ends_at:=p.ends_at;
    e.subscription_order_id:=p.order_id; e.advance_model_access:=false;
    e.max_gift_period_id:=p.id;
  end if;
  return e;
end; $$;

create or replace function public.max_gift_sync_period(p_user uuid)
returns public.usage_entitlements language plpgsql security definer set search_path='' as $$
declare e public.usage_entitlements%rowtype; projected public.usage_entitlements%rowtype;
begin
  select * into e from public.usage_entitlements where user_id=p_user for update;
  if not found or e.unlocked or e.max_gift_ends_at is null then return e; end if;
  projected:=public.max_gift_project_entitlement(p_user);
  if e.max_gift_period_id is not null and e.period_ends_at<=now() then
    update public.max_gift_periods set quota_used=e.quota_used,used_count=e.used_count,
      model_usage=e.model_usage where id=e.max_gift_period_id and user_id=p_user;
  end if;
  if projected.max_gift_period_id is distinct from e.max_gift_period_id then
    update public.usage_entitlements set plan_key=projected.plan_key,
      quota_limit=projected.quota_limit,quota_used=projected.quota_used,
      used_count=projected.used_count,model_usage=projected.model_usage,
      period_started_at=projected.period_started_at,period_ends_at=projected.period_ends_at,
      subscription_order_id=projected.subscription_order_id,advance_model_access=false,
      max_gift_period_id=projected.max_gift_period_id,updated_at=now()
      where user_id=p_user returning * into e;
  end if;
  return e;
end; $$;

create or replace function public.max_gift_tag_reservation()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  select max_gift_period_id,period_started_at,plan_key
    into new.max_gift_period_id,new.quota_period_started_at,new.quota_plan_key
    from public.usage_entitlements where user_id=new.user_id;
  new.quota_plan_key:=public.resolve_effective_plan_key(new.user_id);
  return new;
end; $$;
drop trigger if exists max_gift_tag_reservation on public.token_usage_ledger;
create trigger max_gift_tag_reservation before insert on public.token_usage_ledger
  for each row execute function public.max_gift_tag_reservation();

-- The caller already holds the ledger lock. Always lock the entitlement before
-- reading the current cycle. Top-up refunds remain account-wide.
create or replace function public.max_gift_refund_cycle(
 p_user uuid,p_period uuid,p_topup boolean,p_credits integer,p_count integer,p_model text
) returns public.usage_entitlements language plpgsql security definer set search_path='' as $$
declare e public.usage_entitlements%rowtype;
begin
 select * into e from public.usage_entitlements where user_id=p_user for update;
 if p_period is not null and p_period is distinct from e.max_gift_period_id then
   update public.max_gift_periods set
     quota_used=case when p_topup then quota_used else greatest(0,quota_used-p_credits) end,
     used_count=greatest(0,used_count-p_count),
     model_usage=model_usage||jsonb_build_object(p_model,greatest(0,coalesce(nullif(model_usage->>p_model,'')::integer,0)-p_credits))
     where id=p_period and user_id=p_user;
   if not found then raise exception 'gift_refund_period_missing'; end if;
   if p_topup then update public.usage_entitlements set topup_balance=topup_balance+p_credits
     where user_id=p_user returning * into e; end if;
 else
   update public.usage_entitlements set
     quota_used=case when p_topup then quota_used else greatest(0,quota_used-p_credits) end,
     topup_balance=case when p_topup then topup_balance+p_credits else topup_balance end,
     used_count=greatest(0,used_count-p_count),
     model_usage=model_usage||jsonb_build_object(p_model,greatest(0,coalesce(nullif(model_usage->>p_model,'')::integer,0)-p_credits)),updated_at=now()
     where user_id=p_user returning * into e;
 end if;
 return e;
end; $$;

create or replace function public.max_gift_status(p_user uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare e public.usage_entitlements%rowtype; c public.max_gift_claims%rowtype;
 paid boolean; spent bigint; eligible boolean; busy boolean;
begin
 e:=public.max_gift_project_entitlement(p_user);
 select * into c from public.max_gift_claims where user_id=p_user;
 if found then
   return jsonb_build_object('status',case when c.ends_at>now() then 'active' else 'claimed' end,
    'endsAt',c.ends_at,'queued',coalesce((select jsonb_agg(jsonb_build_object(
       'planKey',plan_key,'startsAt',starts_at,'endsAt',ends_at,'source',source) order by starts_at)
       from public.max_gift_periods where user_id=p_user and source<>'gift' and ends_at>now()),'[]'::jsonb));
 end if;
 if e.unlocked or exists(select 1 from public.admin_users where user_id=p_user) then
   return jsonb_build_object('status','unavailable'); end if;
 paid:=e.plan_key in ('plus','pro','max') and e.period_ends_at>now()
   and exists(select 1 from public.payment_orders o where o.user_id=p_user
     and o.order_id=e.subscription_order_id and o.status='activated' and o.amount_cents>0);
 select coalesce(sum(charged_credits),0) into spent from public.token_usage_ledger
   where user_id=p_user and status='settled' and not used_topup
     and coalesce(quota_plan_key,metadata->>'effective_plan_key')='free'
     and created_at>=e.period_started_at and created_at<e.period_ends_at;
 eligible:=paid or (e.plan_key='free' and e.period_ends_at>now()
   and e.quota_limit>=30 and spent>=e.quota_limit);
 -- Claims wait for existing billing/advance operations to finish, never erase them.
 busy:=exists(select 1 from public.token_usage_ledger where user_id=p_user
   and status in ('reserved','provider_started','provider_completed'))
   or exists(select 1 from public.payment_orders where user_id=p_user
     and status in ('created','pending_review','approved','code_issued'));
 return jsonb_build_object('status',case when not coalesce(eligible,false) then 'ineligible'
   when busy then 'busy' else 'eligible' end,'queued','[]'::jsonb);
end; $$;

create or replace function public.claim_max_gift(p_user uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare e public.usage_entitlements%rowtype; s jsonb; gift_id uuid;
begin
 perform public.release_expired_deepseek_reservations(p_user);
 e:=public.refresh_usage_period(p_user);
 if exists(select 1 from public.account_restrictions where user_id=p_user and banned) then
   raise exception 'gift_account_restricted'; end if;
 s:=public.max_gift_status(p_user);
 if s->>'status' in ('active','claimed') then return s; end if;
 if s->>'status'<>'eligible' then return s; end if;
 insert into public.max_gift_claims(user_id,ends_at) values(p_user,now()+interval '30 days');
 insert into public.max_gift_periods(user_id,source,plan_key,starts_at,ends_at,quota_limit)
 values(p_user,'gift','max',now(),now()+interval '30 days',1000) returning id into gift_id;
 if e.plan_key in ('plus','pro','max') and e.period_ends_at>now() then
   insert into public.max_gift_periods(user_id,source,plan_key,starts_at,ends_at,
     quota_limit,quota_used,used_count,model_usage,order_id)
   values(p_user,'paused',e.plan_key,now()+interval '30 days',e.period_ends_at+interval '30 days',
     e.quota_limit,e.quota_used,e.used_count,e.model_usage,e.subscription_order_id);
 end if;
 update public.usage_entitlements set plan_key='max',quota_limit=1000,quota_used=0,
   used_count=0,model_usage='{}'::jsonb,period_started_at=now(),period_ends_at=now()+interval '30 days',
   max_gift_period_id=gift_id,max_gift_ends_at=now()+interval '30 days',
   max_gift_queue_ends_at=greatest(now()+interval '30 days',case when e.plan_key in ('plus','pro','max') then e.period_ends_at+interval '30 days' else now() end),subscription_order_id=null,advance_model_access=false,updated_at=now()
   where user_id=p_user;
 return public.max_gift_status(p_user);
end; $$;

create or replace function public.refresh_usage_period(p_target_user_id uuid)
returns public.usage_entitlements
language plpgsql
security definer
set search_path = ''
as $$
declare
  entitlement public.usage_entitlements%rowtype;
begin
  insert into public.usage_entitlements (
    user_id, free_limit, plan_key, quota_limit, quota_used,
    used_count, model_usage, period_started_at, period_ends_at
  ) values (
    p_target_user_id, 30, 'free', 30, 0,
    0, '{}'::jsonb, now(), now() + interval '30 days'
  )
  on conflict (user_id) do nothing;

  select row_value.* into entitlement
  from public.usage_entitlements as row_value
  where row_value.user_id = p_target_user_id
  for update;

  if entitlement.max_gift_ends_at is not null then
    entitlement := public.max_gift_sync_period(p_target_user_id);
  end if;

  if entitlement.unlocked then
    return entitlement;
  end if;

  if coalesce(entitlement.plan_key, 'free') = 'free' then
    if entitlement.period_started_at is null or entitlement.period_ends_at is null then
      update public.usage_entitlements
      set free_limit = 30, quota_limit = 30,
          period_started_at = now(), period_ends_at = now() + interval '30 days',
          updated_at = now()
      where user_id = p_target_user_id
      returning * into entitlement;
    elsif entitlement.period_ends_at <= now() then
      update public.usage_entitlements
      set free_limit = 30, quota_limit = 30, quota_used = 0, used_count = 0,
          model_usage = '{}'::jsonb,
          period_started_at = now(), period_ends_at = now() + interval '30 days',
          updated_at = now()
      where user_id = p_target_user_id
      returning * into entitlement;
    end if;
    return entitlement;
  end if;

  -- Paid plans do not silently renew. When their fixed 30-day term expires,
  -- the same row becomes a fresh Free 30-day entitlement.
  if entitlement.period_ends_at is null or entitlement.period_ends_at <= now() then
    update public.usage_entitlements
    set max_gift_period_id = null, unlocked = false, plan_key = 'free', free_limit = 30, quota_limit = 30,
        quota_used = 0, used_count = 0, model_usage = '{}'::jsonb,
        period_started_at = now(), period_ends_at = now() + interval '30 days',
        subscription_order_id = null, advance_model_access = false,
        updated_at = now()
    where user_id = p_target_user_id
    returning * into entitlement;
  end if;

  return entitlement;
end;
$$;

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
  from public.max_gift_project_entitlement(target_user_id) as entitlement_row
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

      entitlement := public.max_gift_refund_cycle(target_user_id,expired_ledger.max_gift_period_id,expired_ledger.used_topup,expired_ledger.reserved_credits,1,expired_ledger.model_key);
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
    entitlement := public.max_gift_refund_cycle(p_target_user_id,ledger.max_gift_period_id,ledger.used_topup,ledger.reserved_credits,1,ledger.model_key);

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

  entitlement := public.max_gift_refund_cycle(p_target_user_id,ledger.max_gift_period_id,ledger.used_topup,ledger.reserved_credits,1,ledger.model_key);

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
create or replace function public.apply_payment_entitlement_grant(
  p_order_id text,
  p_user_id uuid,
  p_kind text,
  p_plan_key text,
  p_quota_limit integer,
  p_period_started_at timestamptz,
  p_period_ends_at timestamptz,
  p_unlocked boolean,
  p_topup_amount integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  inserted_order_id text;
  current_entitlement public.usage_entitlements%rowtype;
  queue_start timestamptz;
begin
  if p_kind is null or length(trim(p_kind)) = 0 then
    raise exception 'grant_kind_required' using errcode = 'P0001';
  end if;

  insert into public.entitlement_grants (order_id, user_id, kind, plan_key, amount)
  values (
    p_order_id,
    p_user_id,
    p_kind,
    nullif(trim(p_plan_key), ''),
    p_topup_amount
  )
  on conflict (order_id) do nothing
  returning order_id into inserted_order_id;

  if inserted_order_id is null then
    return false;
  end if;

  insert into public.usage_entitlements (user_id)
  values (p_user_id)
  on conflict (user_id) do nothing;

  select entitlement_row.*
  into current_entitlement
  from public.usage_entitlements as entitlement_row
  where entitlement_row.user_id = p_user_id
  for update;

  current_entitlement := public.max_gift_sync_period(p_user_id);
  if p_topup_amount is null and (exists(select 1 from public.max_gift_claims
       where user_id=p_user_id and ends_at>now()) or exists(select 1 from public.payment_orders
       where order_id=p_order_id and user_id=p_user_id and max_gift_queued)) then
    if p_kind<>'plan' or coalesce(p_unlocked,false) then raise exception 'gift_plan_adjustment_pending'; end if;
    if not exists(select 1 from public.payment_orders where order_id=p_order_id
       and user_id=p_user_id and payment_kind='new') then raise exception 'gift_full_subscription_required'; end if;
    select max(ends_at) into queue_start from public.max_gift_periods where user_id=p_user_id;
    insert into public.max_gift_periods(user_id,source,plan_key,starts_at,ends_at,quota_limit,order_id)
    values(p_user_id,'purchase',p_plan_key,greatest(queue_start,now()),greatest(queue_start,now())+interval '30 days',p_quota_limit,p_order_id);
    update public.usage_entitlements set max_gift_queue_ends_at=greatest(queue_start,now())+interval '30 days' where user_id=p_user_id;
    perform public.max_gift_sync_period(p_user_id);
    return true;
  end if;
  if p_topup_amount is null and current_entitlement.max_gift_period_id is not null
      and current_entitlement.period_ends_at>now() then
    raise exception 'gift_plan_adjustment_pending';
  end if;
  if p_topup_amount is not null then
    if p_topup_amount <= 0 then
      raise exception 'invalid_grant_amount' using errcode = 'P0001';
    end if;
    update public.usage_entitlements
    set
      topup_balance = coalesce(topup_balance, 0) + p_topup_amount,
      advance_model_access = false,
      updated_at = now()
    where user_id = p_user_id;
  else
    update public.usage_entitlements
    set
      max_gift_period_id = null,
      unlocked = coalesce(p_unlocked, false),
      plan_key = nullif(trim(p_plan_key), ''),
      quota_limit = p_quota_limit,
      quota_used = case
        when current_entitlement.period_ends_at is not null
             and current_entitlement.period_ends_at > now()
          then coalesce(current_entitlement.quota_used, 0)
        when current_entitlement.advance_granted_at is not null
          then coalesce(current_entitlement.quota_used, 0)
        else 0
      end,
      used_count = case
        when current_entitlement.period_ends_at is not null
             and current_entitlement.period_ends_at > now()
          then coalesce(current_entitlement.used_count, 0)
        when current_entitlement.advance_granted_at is not null
          then coalesce(current_entitlement.used_count, 0)
        else 0
      end,
      model_usage = case
        when current_entitlement.period_ends_at is not null
             and current_entitlement.period_ends_at > now()
          then coalesce(current_entitlement.model_usage, '{}'::jsonb)
        when current_entitlement.advance_granted_at is not null
          then coalesce(current_entitlement.model_usage, '{}'::jsonb)
        else '{}'::jsonb
      end,
      period_started_at = p_period_started_at,
      period_ends_at = p_period_ends_at,
      -- p_order_id is also the exactly-once ledger key.  An admin grant uses
      -- admin-grant:<grantId> here, so it must not be treated as a payment
      -- order source.  The current subscription source is payment-specific;
      -- an admin plan grant has no payment order behind it.
      subscription_order_id = case
        when p_kind = 'admin_plan' then null
        when coalesce(p_unlocked, false) then current_entitlement.subscription_order_id
        else p_order_id
      end,
      activated_at = now(),
      -- activation_order_id is historical payment-source metadata.  Preserve
      -- an existing valid payment activation when an admin grant changes the
      -- entitlement; a fresh/free entitlement remains NULL.  Real payment
      -- callers still write their real payment_orders.order_id.
      activation_order_id = case
        when p_kind = 'admin_plan' then current_entitlement.activation_order_id
        else p_order_id
      end,
      advance_model_access = false,
      updated_at = now()
    where user_id = p_user_id;
  end if;
  return true;
end;
$$;
create or replace function public.finalize_payment_submission(
  p_operation_id text,
  p_request_digest text,
  p_order_id text,
  p_user_id uuid,
  p_advance_tier text default null,
  p_advance_quota integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  replay jsonb;
  order_row public.payment_orders%rowtype;
  entitlement public.usage_entitlements%rowtype;
  canonical_path text;
  advance_granted boolean := false;
  baseline integer;
  quota_used_at_grant integer;
  result jsonb;
begin
  replay := public.payment_operation_replay(
    p_operation_id, p_user_id, 'finalize', p_request_digest
  );
  if replay is not null then
    return replay;
  end if;

  select order_row_value.*
  into order_row
  from public.payment_orders as order_row_value
  where order_row_value.order_id = p_order_id
  for update;
  if not found then
    raise exception 'order_not_found' using errcode = 'P0001';
  end if;
  if order_row.user_id is distinct from p_user_id then
    raise exception 'order_access_denied' using errcode = 'P0001';
  end if;
  if order_row.status = 'pending_review' then
    result := jsonb_build_object(
      'orderId', p_order_id,
      'status', 'pending_review',
      'advanceGranted', order_row.advance_tier is not null,
      'alreadyApplied', true
    );
    return result;
  end if;
  if order_row.status <> 'created' then
    raise exception 'invalid_order_state' using errcode = 'P0001';
  end if;
  if order_row.expires_at <= now() then
    raise exception 'order_expired' using errcode = 'P0001';
  end if;

  canonical_path := p_user_id::text || '/' || p_order_id;
  if order_row.proof_path is null then
    raise exception 'missing_proof' using errcode = 'P0001';
  end if;
  if order_row.proof_path <> canonical_path then
    raise exception 'invalid_proof_path' using errcode = 'P0001';
  end if;
  if order_row.proof_deleted_at is not null then
    raise exception 'proof_deleted' using errcode = 'P0001';
  end if;

  insert into public.usage_entitlements (user_id)
  values (p_user_id)
  on conflict (user_id) do nothing;

  select entitlement_row.*
  into entitlement
  from public.usage_entitlements as entitlement_row
  where entitlement_row.user_id = p_user_id
  for update;

  -- The RPC only applies an advance when the trusted caller supplies a
  -- positive catalog-derived amount for a non-top-up order.  It does not know
  -- which product owns that amount.  The account-level once-only guards are
  -- enforced here, inside the same transaction as the status transition.
  if nullif(trim(coalesce(p_advance_tier, '')), '') is not null
     and p_advance_quota is not null
     and p_advance_quota > 0
     and not exists(select 1 from public.max_gift_claims where user_id=p_user_id)
     and lower(coalesce(order_row.payment_kind, '')) <> 'topup'
     and nullif(trim(coalesce(order_row.plan_key, '')), '') is not null
     and entitlement.advance_granted_at is null
     and coalesce(entitlement.rejected_count, 0) = 0
     and not exists (
       select 1
       from public.payment_orders as activated_order
       where activated_order.user_id = p_user_id
         and activated_order.status = 'activated'
     ) then
    baseline := greatest(0, coalesce(entitlement.quota_limit, entitlement.free_limit, 0));
    quota_used_at_grant := greatest(0, coalesce(entitlement.quota_used, entitlement.used_count, 0));
    update public.usage_entitlements
    set
      quota_limit = baseline + p_advance_quota,
      advance_granted_at = now(),
      advance_model_access = false,
      updated_at = now()
    where user_id = p_user_id;
    advance_granted := true;
  end if;

  update public.payment_orders
  set
    status = 'pending_review',
    submitted_at = now(),
    advance_tier = case when advance_granted then nullif(trim(p_advance_tier), '') else null end,
    advance_baseline = case when advance_granted then baseline else null end,
    advance_quota_used = case when advance_granted then quota_used_at_grant else null end,
    advance_model_unlocked = false
  where order_id = p_order_id;

  result := jsonb_build_object(
    'orderId', p_order_id,
    'status', 'pending_review',
    'advanceGranted', advance_granted,
    'advanceTier', case when advance_granted then nullif(trim(p_advance_tier), '') else null end
  );
  perform public.payment_operation_record(
    p_operation_id,
    p_user_id,
    'finalize',
    p_order_id,
    p_request_digest,
    'pending_review',
    result
  );
  return result;
end;
$$;


create or replace function public.max_gift_tag_order()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  -- Serialize with claim. Claim checks outstanding orders under the same row lock.
  perform 1 from public.usage_entitlements where user_id=new.user_id for update;
  if new.payment_kind='new' and exists(select 1 from public.usage_entitlements
    where user_id=new.user_id and max_gift_queue_ends_at>now()) then new.max_gift_queued:=true; end if;
  return new;
end; $$;
drop trigger if exists max_gift_tag_order on public.payment_orders;
create trigger max_gift_tag_order before insert on public.payment_orders
 for each row execute function public.max_gift_tag_order();

revoke all on function public.max_gift_project_entitlement(uuid) from public,anon,authenticated;
grant execute on function public.max_gift_project_entitlement(uuid) to service_role;

revoke all on function public.max_gift_sync_period(uuid) from public,anon,authenticated;
grant execute on function public.max_gift_sync_period(uuid) to service_role;

revoke all on function public.max_gift_tag_reservation() from public,anon,authenticated;
grant execute on function public.max_gift_tag_reservation() to service_role;

revoke all on function public.max_gift_refund_cycle(uuid,uuid,boolean,integer,integer,text) from public,anon,authenticated;
grant execute on function public.max_gift_refund_cycle(uuid,uuid,boolean,integer,integer,text) to service_role;

revoke all on function public.max_gift_status(uuid) from public,anon,authenticated;
grant execute on function public.max_gift_status(uuid) to service_role;

revoke all on function public.claim_max_gift(uuid) from public,anon,authenticated;
grant execute on function public.claim_max_gift(uuid) to service_role;

revoke all on function public.max_gift_tag_order() from public,anon,authenticated;
grant execute on function public.max_gift_tag_order() to service_role;

create or replace function public.wrong_book_image_retention_due(
  p_cutoff timestamptz,
  p_limit integer default 20
)
returns table(user_id uuid)
language sql
security definer
set search_path = ''
as $$
  select e.user_id
  from public.usage_entitlements e
  where e.unlocked = false
    and e.period_ends_at is not null
    and e.period_ends_at < p_cutoff
    and not exists(select 1 from public.max_gift_periods p where p.user_id=e.user_id
      and p.plan_key in ('pro','max') and p.ends_at>=p_cutoff)
    -- 上次清理发生在这段订阅到期之前，说明这一轮到期后还没清理过。
    -- 用户续订会把 period_ends_at 推到将来，自然退出这个集合；再次到期时
    -- 这个条件会重新成立，不需要额外的重置动作。
    and (e.wrong_book_images_purged_at is null
         or e.wrong_book_images_purged_at < e.period_ends_at)
  order by e.period_ends_at
  limit greatest(1, least(200, coalesce(p_limit, 20)));
$$;
commit;
