-- StudyWAM production hotfix: keep admin grant ledger keys out of payment
-- source metadata.  This is intentionally independent from the Cloudflare /
-- Router rollout and does not alter tables, payment orders, prices, or quotas.
--
-- Run after the payment state-machine function exists.  The function signature
-- is unchanged so existing callers and execute privileges remain compatible.

begin;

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

revoke all on function public.apply_payment_entitlement_grant(
  text,uuid,text,text,integer,timestamptz,timestamptz,boolean,integer
) from public, anon, authenticated;
grant execute on function public.apply_payment_entitlement_grant(
  text,uuid,text,text,integer,timestamptz,timestamptz,boolean,integer
) to service_role;

commit;
