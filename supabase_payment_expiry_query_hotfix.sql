-- Restore the service-only expiry query without replacing newer entitlement
-- functions from study_admission or max_gift. No orders are expired here.
begin;

create or replace function public.payment_orders_expiry_due(p_batch_size integer)
returns table (order_id text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_batch_size is null or p_batch_size <= 0 or p_batch_size > 100 then
    raise exception 'invalid_batch_size' using errcode = 'P0001';
  end if;
  return query
    select order_row.order_id
    from public.payment_orders as order_row
    where order_row.status in ('created', 'pending_review', 'approved', 'code_issued')
      and order_row.expires_at <= now()
    order by order_row.expires_at, order_row.order_id
    limit p_batch_size;
end;
$$;

revoke all on function public.payment_orders_expiry_due(integer) from public, anon, authenticated;
grant execute on function public.payment_orders_expiry_due(integer) to service_role;
notify pgrst, 'reload schema';
commit;
