-- Additive provider-start boundary for durable text replies. A failed nested
-- ledger call raises, so PostgreSQL rolls back the reservation and job start.
create or replace function public.start_study_reply_provider_with_reservation(
  p_job_id uuid,
  p_user_id uuid,
  p_execution_attempt integer,
  p_provider text,
  p_provider_model text,
  p_reservation_key text,
  p_reserved_credits integer,
  p_request_payload jsonb
)
returns table (job jsonb, ledger jsonb)
language plpgsql
security definer
set search_path = ''
as $$
declare
  reserved_job public.study_reply_jobs%rowtype;
  started_job public.study_reply_jobs%rowtype;
  ledger_row record;
begin
  update public.study_reply_jobs as j
    set reservation_key = p_reservation_key,
        reserved_credits = p_reserved_credits,
        provider = p_provider,
        provider_model = p_provider_model,
        request_payload = p_request_payload,
        updated_at = now()
    where j.id = p_job_id and j.user_id = p_user_id
      and j.attempt_count = p_execution_attempt and j.status = 'running'
      and j.provider_started_at is null
    returning j.* into reserved_job;
  if not found then return; end if;

  select * into started_job from public.begin_study_reply_provider(
    p_job_id, p_user_id, p_execution_attempt, p_provider, p_provider_model
  );
  if not found then return; end if;
  if started_job.cancel_requested_at is not null then
    return query select to_jsonb(started_job), null::jsonb;
    return;
  end if;

  select * into ledger_row from public.mark_deepseek_provider_started(
    p_user_id, p_reservation_key
  );
  if not found or ledger_row.ok is distinct from true or ledger_row.status is distinct from 'provider_started' then
    raise exception 'study_provider_ledger_rejected' using errcode = 'P0001',
      detail = coalesce(to_jsonb(ledger_row)::text, '{}');
  end if;
  return query select to_jsonb(started_job), to_jsonb(ledger_row);
end;
$$;

revoke all on function public.start_study_reply_provider_with_reservation(uuid, uuid, integer, text, text, text, integer, jsonb)
  from public, anon, authenticated;
grant execute on function public.start_study_reply_provider_with_reservation(uuid, uuid, integer, text, text, text, integer, jsonb)
  to service_role;
