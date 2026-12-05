-- Run this migration in Supabase before merging dependent application code.
-- Free: at most 20 points in the preceding five hours. Run after
-- supabase_max_gift.sql, supabase_token_overbudget_cap_v1.sql and
-- supabase_plan_label_pro_v1.sql. Safe to run again.
begin;

-- A pre-migration Free reservation has no individual event to refund. Stop
-- until it has settled or released; new reservations on rerun already have one.
lock table public.usage_entitlements, public.token_usage_ledger in share row exclusive mode;

alter table public.usage_entitlements
  alter column free_limit set default 20,
  alter column quota_limit set default 20;

create table if not exists public.free_usage_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  occurred_at timestamptz not null default now(),
  credits integer not null check (credits >= 0),
  original_credits integer not null check (original_credits > 0),
  model_key text not null default 'default',
  reservation_key text unique
);
create index if not exists free_usage_events_window_idx
  on public.free_usage_events(user_id, occurred_at desc);
alter table public.free_usage_events enable row level security;
revoke all on public.free_usage_events from public, anon, authenticated;
grant select, insert, update on public.free_usage_events to service_role;

do $$ begin
  if exists(select 1 from public.token_usage_ledger l
    where l.status in ('reserved','provider_started','provider_completed')
      and not l.used_topup
      and coalesce(l.quota_plan_key,l.metadata->>'effective_plan_key')='free'
      and not exists(select 1 from public.free_usage_events f
        where f.user_id=l.user_id and f.reservation_key=l.reservation_key)) then
    raise exception 'free_inflight_reservations_must_drain';
  end if;
end $$;

-- The old Free cycle has no per-request timestamps. Preserve its outstanding
-- balance as one five-hour event when migrating; never reseed it on rerun.
insert into public.free_usage_events(user_id, credits, original_credits)
select e.user_id, least(20, e.quota_used), least(20, e.quota_used)
from public.usage_entitlements e
where not e.unlocked and e.plan_key='free' and e.quota_used>0
  and not exists(select 1 from public.payment_orders o where o.user_id=e.user_id
    and o.status='pending_review' and o.advance_tier is not null and o.expires_at>now())
  and not exists(select 1 from public.free_usage_events f where f.user_id=e.user_id);
update public.usage_entitlements e set free_limit=20, quota_limit=20,
  quota_used=coalesce((select sum(f.credits)::integer from public.free_usage_events f
    where f.user_id=e.user_id and f.occurred_at>now()-interval '5 hours'),0),
  period_started_at=null, period_ends_at=null,
  updated_at=now()
where not e.unlocked and e.plan_key='free' and not exists(select 1 from public.payment_orders o where o.user_id=e.user_id
    and o.status='pending_review' and o.advance_tier is not null and o.expires_at>now());

create or replace function public.free_window_used(p_user uuid)
returns integer language sql stable security definer set search_path='' as $$
  select coalesce(sum(f.credits)::integer,0) from public.free_usage_events f
  where f.user_id=p_user and f.occurred_at>now()-interval '5 hours'
$$;
revoke all on function public.free_window_used(uuid) from public,anon,authenticated;
grant execute on function public.free_window_used(uuid) to service_role;

-- Projection must stay read-only: account pages use it without refreshing rows.
create or replace function public.max_gift_project_entitlement(p_user uuid)
returns public.usage_entitlements language plpgsql security definer set search_path='' as $$
declare e public.usage_entitlements%rowtype; p public.max_gift_periods%rowtype;
begin
  select * into e from public.usage_entitlements where user_id=p_user;
  if not found then
    e.user_id:=p_user; e.plan_key:='free'; e.unlocked:=false;
    e.free_limit:=20; e.quota_limit:=20; e.quota_used:=0;
    e.used_count:=0; e.model_usage:='{}'::jsonb; e.topup_balance:=0;
    e.period_ends_at:=null;
    return e;
  end if;
  if e.unlocked then return e; end if;
  if e.plan_key='free'
    and exists(select 1 from public.payment_orders o where o.user_id=p_user
      and o.status='pending_review' and o.advance_tier is not null and o.expires_at>now()) then
    return e;
  end if;
  if e.max_gift_ends_at is not null then
    select * into p from public.max_gift_periods
      where user_id=p_user and starts_at<=now() and ends_at>now()
      order by starts_at limit 1;
    if found then
      if e.max_gift_period_id is distinct from p.id then
        e.plan_key:=p.plan_key; e.quota_limit:=p.quota_limit;
        e.quota_used:=p.quota_used; e.used_count:=p.used_count;
        e.model_usage:=p.model_usage; e.period_started_at:=p.starts_at;
        e.period_ends_at:=p.ends_at; e.subscription_order_id:=p.order_id;
        e.advance_model_access:=false; e.max_gift_period_id:=p.id;
      end if;
      return e;
    end if;
  end if;
  if e.plan_key='free' or e.period_ends_at is null or e.period_ends_at<=now() then
    e.plan_key:='free'; e.max_gift_period_id:=null;
    e.free_limit:=20; e.quota_limit:=20;
    e.quota_used:=public.free_window_used(p_user);
    e.period_ends_at:=null; e.subscription_order_id:=null;
    e.advance_model_access:=false;
  end if;
  return e;
end; $$;

create or replace function public.refresh_usage_period(p_target_user_id uuid)
returns public.usage_entitlements language plpgsql security definer set search_path='' as $$
declare e public.usage_entitlements%rowtype; window_used integer;
begin
  insert into public.usage_entitlements(user_id,free_limit,plan_key,quota_limit)
  values(p_target_user_id,20,'free',20) on conflict(user_id) do nothing;
  select * into e from public.usage_entitlements where user_id=p_target_user_id for update;
  if e.max_gift_ends_at is not null then
    e:=public.max_gift_sync_period(p_target_user_id);
  end if;
  if e.unlocked then return e; end if;
  window_used:=public.free_window_used(p_target_user_id);
  if e.plan_key='free' then
    -- Pending paid review can temporarily raise quota_limit. Keep that grant.
    update public.usage_entitlements set free_limit=20,
      quota_limit=case when exists(select 1 from public.payment_orders o where o.user_id=p_target_user_id
          and o.status='pending_review' and o.advance_tier is not null and o.expires_at>now())
        then e.quota_limit else 20 end,
      quota_used=case when exists(select 1 from public.payment_orders o where o.user_id=p_target_user_id
          and o.status='pending_review' and o.advance_tier is not null and o.expires_at>now())
        then e.quota_used else window_used end,
      period_started_at=case when exists(select 1 from public.payment_orders o where o.user_id=p_target_user_id
          and o.status='pending_review' and o.advance_tier is not null and o.expires_at>now())
        then e.period_started_at else null end,
      period_ends_at=case when exists(select 1 from public.payment_orders o where o.user_id=p_target_user_id
          and o.status='pending_review' and o.advance_tier is not null and o.expires_at>now())
        then e.period_ends_at else null end,
      updated_at=now() where user_id=p_target_user_id returning * into e;
    return e;
  end if;
  if e.period_ends_at is null or e.period_ends_at<=now() then
    update public.usage_entitlements set max_gift_period_id=null, unlocked=false,
      plan_key='free',free_limit=20,quota_limit=20,quota_used=window_used,
      used_count=0,model_usage='{}'::jsonb,subscription_order_id=null,
      period_started_at=null,period_ends_at=null,
      advance_model_access=false,updated_at=now()
      where user_id=p_target_user_id returning * into e;
  end if;
  return e;
end; $$;

create or replace function public.consume_subscription_usage(
  target_user_id uuid, requested_model text default 'default', usage_weight integer default 1
)
returns table(ok boolean,access_mode text,unlocked boolean,plan_key text,plan_label text,
  quota_limit integer,quota_used integer,remaining integer,topup_balance integer,
  model_usage jsonb,period_ends_at timestamptz,model_allowed boolean,reason text,used_topup boolean)
language plpgsql security definer set search_path='' as $$
declare e public.usage_entitlements%rowtype; plan text;
  weight integer:=greatest(1,coalesce(usage_weight,1)); plan_limit integer;
  cycle_remaining integer; failure_reason text:=null; use_topup boolean:=false;
  event_id uuid;
begin
  e:=public.refresh_usage_period(target_user_id);
  select * into e from public.usage_entitlements where user_id=target_user_id for update;
  plan:=case when e.unlocked then 'lifetime' else public.resolve_effective_plan_key(target_user_id) end;
  plan_limit:=coalesce(e.quota_limit,case plan when 'free' then 20 when 'plus' then 200
    when 'pro' then 400 when 'max' then 3000 end);
  cycle_remaining:=greatest(0,coalesce(plan_limit,0)-coalesce(e.quota_used,0));
  if lower(trim(coalesce(requested_model,'default')))<>'default' then
    failure_reason:='model_locked';
  end if;
  if failure_reason is null and plan<>'lifetime' and cycle_remaining<weight then
    if cycle_remaining=0 and coalesce(e.topup_balance,0)>=weight then
      use_topup:=true;
    else failure_reason:='quota_exhausted'; end if;
  end if;
  if failure_reason is null then
    if plan='free' and not use_topup then
      insert into public.free_usage_events(user_id,credits,original_credits)
      values(target_user_id,weight,weight) returning id into event_id;
      -- The reservation inserts its ledger row in this same transaction.
      perform set_config('studywam.free_usage_event_id',event_id::text,true);
    end if;
    update public.usage_entitlements x set
      quota_used=case when use_topup or plan='lifetime' then x.quota_used else x.quota_used+weight end,
      topup_balance=case when use_topup then x.topup_balance-weight else x.topup_balance end,
      used_count=x.used_count+1,
      model_usage=coalesce(x.model_usage,'{}'::jsonb)||jsonb_build_object('default',
        coalesce(nullif(x.model_usage->>'default','')::integer,0)+weight),
      updated_at=now() where x.user_id=target_user_id returning * into e;
  end if;
  return query select failure_reason is null,
    case when plan='lifetime' then 'lifetime' when plan='free' then 'free' else 'subscription' end,
    plan='lifetime',plan,
    case plan when 'free' then '免费' when 'plus' then '旧版 Plus' when 'pro' then '旧版 Pro'
      when 'max' then 'Pro' else '永久权益' end,
    case when plan='lifetime' then null else plan_limit end,
    coalesce(e.quota_used,0),
    case when plan='lifetime' then null else greatest(0,plan_limit-coalesce(e.quota_used,0)) end,
    coalesce(e.topup_balance,0),coalesce(e.model_usage,'{}'::jsonb),e.period_ends_at,
    failure_reason<>'model_locked',failure_reason,failure_reason is null and use_topup;
end; $$;

-- Bind a Free reservation to the event created by its consume call. On ledger
-- settlement/release, change that same event; its original timestamp never moves.
create or replace function public.free_usage_ledger_sync()
returns trigger language plpgsql security definer set search_path='' as $$
declare event_id text; matched uuid;
begin
  if tg_op='INSERT' then
    event_id:=nullif(current_setting('studywam.free_usage_event_id',true),'');
    if event_id is not null and not new.used_topup
      and coalesce(new.metadata->>'effective_plan_key','')='free' then
      update public.free_usage_events set reservation_key=new.reservation_key
      where id=event_id::uuid and user_id=new.user_id and reservation_key is null
        and original_credits=new.reserved_credits returning id into matched;
      if matched is null then raise exception 'free_event_reservation_mismatch'; end if;
    end if;
    perform set_config('studywam.free_usage_event_id','',true);
  end if;
  if new.status in ('settled','released','over_budget') then
    update public.free_usage_events set credits=case when new.status='settled'
      then coalesce(new.charged_credits,0) else 0 end
    where user_id=new.user_id and reservation_key=new.reservation_key;
    if found then
      update public.usage_entitlements set quota_used=public.free_window_used(new.user_id),
        updated_at=now() where user_id=new.user_id and plan_key='free' and not unlocked;
    end if;
  end if;
  return new;
end; $$;
drop trigger if exists free_usage_ledger_sync on public.token_usage_ledger;
create trigger free_usage_ledger_sync after insert or update of status,charged_credits,reserved_credits
  on public.token_usage_ledger for each row execute function public.free_usage_ledger_sync();

-- Token billing calls this helper before updating the ledger; its trigger above
-- restores the exact five-hour sum after the final ledger state is written.
-- Keep all paid/gift and top-up handling identical to the previous definition.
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

-- The legacy direct refund API has no operation key. Only refund an unmatched
-- direct Free event, never a ledger event or an unrelated paid cycle.
create or replace function public.refund_subscription_usage(
 target_user_id uuid,requested_model text default 'default',usage_weight integer default 1,
 refund_to_topup boolean default false
) returns void language plpgsql security definer set search_path='' as $$
declare e public.usage_entitlements%rowtype; event_id uuid;
  weight integer:=greatest(1,coalesce(usage_weight,1));
  v_model_key text:=lower(trim(coalesce(requested_model,'default')));
  current_model_usage jsonb;
begin
  if v_model_key not in ('default','sonnet','opus','fable') then v_model_key:='default'; end if;
  select * into e from public.usage_entitlements where user_id=target_user_id for update;
  if not found then return; end if;
  if not refund_to_topup then
    select id into event_id from public.free_usage_events
      where user_id=target_user_id and reservation_key is null
        and model_key=v_model_key and original_credits=weight and credits>=weight
      order by occurred_at desc,id desc limit 1 for update;
    -- This legacy RPC has no operation key; it refunds the latest matching
    -- direct event. Token billing uses reservation_key for exact matching.
    if e.plan_key='free' and event_id is null then return; end if;
  end if;
  if event_id is not null then
    update public.free_usage_events set credits=credits-weight where id=event_id;
    if e.plan_key<>'free' then return; end if;
  end if;
  current_model_usage:=coalesce(e.model_usage,'{}'::jsonb);
  update public.usage_entitlements x set
    quota_used=case when refund_to_topup then x.quota_used
      when event_id is not null then public.free_window_used(target_user_id)
      else greatest(0,coalesce(x.quota_used,0)-weight) end,
    topup_balance=case when refund_to_topup then coalesce(x.topup_balance,0)+weight
      else x.topup_balance end,
    used_count=greatest(0,coalesce(x.used_count,0)-1),
    model_usage=current_model_usage||jsonb_build_object(v_model_key,
      greatest(0,coalesce(nullif(current_model_usage->>v_model_key,'')::integer,0)-weight)),
    updated_at=now() where x.user_id=target_user_id;
end; $$;

revoke all on function public.refresh_usage_period(uuid),
  public.consume_subscription_usage(uuid,text,integer),
  public.refund_subscription_usage(uuid,text,integer,boolean),
  public.free_usage_ledger_sync(), public.max_gift_project_entitlement(uuid),
  public.max_gift_refund_cycle(uuid,uuid,boolean,integer,integer,text)
  from public,anon,authenticated;
grant execute on function public.refresh_usage_period(uuid),
  public.consume_subscription_usage(uuid,text,integer),
  public.refund_subscription_usage(uuid,text,integer,boolean),
  public.free_usage_ledger_sync(), public.max_gift_project_entitlement(uuid),
  public.max_gift_refund_cycle(uuid,uuid,boolean,integer,integer,text)
  to service_role;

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
 select coalesce(sum(f.credits),0) into spent from public.free_usage_events f
   join public.token_usage_ledger l on l.reservation_key=f.reservation_key
   where f.user_id=p_user and f.occurred_at>now()-interval '5 hours'
     and l.status='settled' and not l.used_topup;
 eligible:=paid or (e.plan_key='free' and e.quota_limit=20
   and public.free_window_used(p_user)>=20 and spent>=20);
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
 values(p_user,'gift','max',now(),now()+interval '30 days',3000) returning id into gift_id;
 if e.plan_key in ('plus','pro','max') and e.period_ends_at>now() then
   insert into public.max_gift_periods(user_id,source,plan_key,starts_at,ends_at,
     quota_limit,quota_used,used_count,model_usage,order_id)
   values(p_user,'paused',e.plan_key,now()+interval '30 days',e.period_ends_at+interval '30 days',
     e.quota_limit,e.quota_used,e.used_count,e.model_usage,e.subscription_order_id);
 end if;
 update public.usage_entitlements set plan_key='max',quota_limit=3000,quota_used=0,
   used_count=0,model_usage='{}'::jsonb,period_started_at=now(),period_ends_at=now()+interval '30 days',
   max_gift_period_id=gift_id,max_gift_ends_at=now()+interval '30 days',
   max_gift_queue_ends_at=greatest(now()+interval '30 days',case when e.plan_key in ('plus','pro','max') then e.period_ends_at+interval '30 days' else now() end),subscription_order_id=null,advance_model_access=false,updated_at=now()
   where user_id=p_user;
 return public.max_gift_status(p_user);
end; $$;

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

  -- The window can slide between reservation and settlement. Refresh before
  -- deciding how many additional Free credits the same source can bear.
  if entitlement.plan_key='free' and not entitlement.unlocked then
    entitlement := public.refresh_usage_period(p_target_user_id);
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

    select * into entitlement from public.usage_entitlements where user_id=p_target_user_id;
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

  select * into entitlement from public.usage_entitlements where user_id=p_target_user_id;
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

  select * into entitlement from public.usage_entitlements where user_id=p_target_user_id;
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

commit;
