-- StudyWAM: PATCH E/F durable batch-check results and billing finalization
--
-- Run after supabase_batch_check_jobs_b1_b5.sql and
-- supabase_provider_token_billing_v2.sql. This migration stores the model's
-- safe result/usage receipt before charging, then finalizes a job through
-- idempotent RPCs. It is safe to run more than once.

begin;

alter table public.batch_check_jobs
  add column if not exists billing_operation_id text,
  add column if not exists provider_usage jsonb,
  add column if not exists parsed_result jsonb,
  add column if not exists result_persisted_at timestamptz,
  add column if not exists billing_status text not null default 'pending',
  add column if not exists billing_result jsonb,
  add column if not exists billing_finalized_at timestamptz;

update public.batch_check_jobs
   set billing_operation_id = id::text
 where billing_operation_id is null;

alter table public.batch_check_jobs
  alter column billing_operation_id set not null;

do $$
begin
  alter table public.batch_check_jobs
    drop constraint if exists batch_check_jobs_billing_status_check;
  alter table public.batch_check_jobs
    add constraint batch_check_jobs_billing_status_check
    check (billing_status in ('pending', 'not_required', 'settled'));
exception
  when duplicate_object then null;
end;
$$;

create unique index if not exists batch_check_jobs_billing_operation_id_idx
  on public.batch_check_jobs (billing_operation_id);

create index if not exists batch_check_jobs_persisted_result_idx
  on public.batch_check_jobs (status, result_persisted_at)
  where parsed_result is not null;

-- Persist receipt data before any billing RPC. Calling this repeatedly for the
-- same operation is safe; the first parsed result is retained so a late retry
-- cannot replace what the provider originally returned.
create or replace function public.persist_batch_check_provider_result(
  p_job_id uuid,
  p_billing_operation_id text,
  p_provider_usage jsonb,
  p_parsed_result jsonb default null
)
returns setof public.batch_check_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  job_row public.batch_check_jobs%rowtype;
begin
  select * into job_row
    from public.batch_check_jobs
   where id = p_job_id
   for update;

  if not found or job_row.billing_operation_id <> p_billing_operation_id then
    return;
  end if;

  update public.batch_check_jobs
     set provider_usage = coalesce(provider_usage, p_provider_usage),
         parsed_result = coalesce(parsed_result, p_parsed_result),
         result_persisted_at = case
           when parsed_result is null and p_parsed_result is not null then now()
           else result_persisted_at
         end,
         provider_completed_at = coalesce(provider_completed_at, now()),
         heartbeat_at = now(),
         last_error_code = null,
         updated_at = now()
   where id = p_job_id;

  return query select * from public.batch_check_jobs where id = p_job_id;
end;
$$;

-- This marker is independent of the ledger's idempotent reservation key. It
-- records that this job's successful billing operation was observed, so a
-- final-state retry never calls settlement merely to update presentation state.
create or replace function public.mark_batch_check_billing_finalized(
  p_job_id uuid,
  p_billing_operation_id text,
  p_billing_status text,
  p_billing_result jsonb default '{}'::jsonb
)
returns setof public.batch_check_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  job_row public.batch_check_jobs%rowtype;
begin
  if p_billing_status not in ('not_required', 'settled') then
    return;
  end if;

  select * into job_row
    from public.batch_check_jobs
   where id = p_job_id
   for update;

  if not found or job_row.billing_operation_id <> p_billing_operation_id then
    return;
  end if;

  if job_row.billing_status = 'pending' then
    update public.batch_check_jobs
       set billing_status = p_billing_status,
           billing_result = coalesce(billing_result, p_billing_result),
           billing_finalized_at = coalesce(billing_finalized_at, now()),
           heartbeat_at = now(),
           updated_at = now()
     where id = p_job_id;
  end if;

  return query select * from public.batch_check_jobs where id = p_job_id;
end;
$$;

-- Finalization can be retried safely from the worker, status polling, or a
-- future reconcile task. If the worker settled the ledger but lost the DB
-- response before writing the marker, use the ledger's settled state to finish
-- the job without charging it a second time.
create or replace function public.finalize_batch_check_job(
  p_job_id uuid,
  p_billing_operation_id text
)
returns setof public.batch_check_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  job_row public.batch_check_jobs%rowtype;
  ledger_status text;
begin
  select * into job_row
    from public.batch_check_jobs
   where id = p_job_id
   for update;

  if not found or job_row.billing_operation_id <> p_billing_operation_id then
    return;
  end if;

  if job_row.parsed_result is null then
    return;
  end if;

  if job_row.billing_status = 'pending' and job_row.reservation_key is not null then
    select status into ledger_status
      from public.token_usage_ledger
     where reservation_key = job_row.reservation_key;
    if ledger_status = 'settled' then
      update public.batch_check_jobs
         set billing_status = 'settled',
             billing_result = coalesce(billing_result, '{}'::jsonb),
             billing_finalized_at = coalesce(billing_finalized_at, now()),
             updated_at = now()
       where id = p_job_id;
      select * into job_row from public.batch_check_jobs where id = p_job_id;
    end if;
  end if;

  if job_row.billing_status not in ('not_required', 'settled') then
    return;
  end if;

  if job_row.status <> 'succeeded' then
    update public.batch_check_jobs
       set status = 'succeeded',
           result = parsed_result || coalesce(billing_result, '{}'::jsonb),
           error_reason = null,
           error_message = null,
           last_error_code = null,
           heartbeat_at = now(),
           finished_at = coalesce(finished_at, now()),
           updated_at = now()
     where id = p_job_id;
  end if;

  return query select * from public.batch_check_jobs where id = p_job_id;
end;
$$;

-- Persisted results are recoverable; do not turn them into an opaque
-- needs_reconcile state merely because the worker heartbeat went stale.
create or replace function public.claim_batch_check_job(
  p_job_id uuid,
  p_stale_before timestamptz
)
returns setof public.batch_check_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  job_row public.batch_check_jobs%rowtype;
  ledger_status text;
begin
  select * into job_row
    from public.batch_check_jobs
   where id = p_job_id
   for update;
  if not found then return; end if;

  if job_row.parsed_result is not null then
    if job_row.billing_status = 'pending' and job_row.reservation_key is not null then
      select status into ledger_status from public.token_usage_ledger
       where reservation_key = job_row.reservation_key;
      if ledger_status = 'settled' then
        update public.batch_check_jobs
           set billing_status = 'settled',
               billing_result = coalesce(billing_result, '{}'::jsonb),
               billing_finalized_at = coalesce(billing_finalized_at, now()),
               updated_at = now()
         where id = p_job_id;
        select * into job_row from public.batch_check_jobs where id = p_job_id;
      end if;
    end if;
    if job_row.billing_status in ('not_required', 'settled') then
      update public.batch_check_jobs
         set status = 'succeeded',
             result = parsed_result || coalesce(billing_result, '{}'::jsonb),
             error_reason = null,
             error_message = null,
             last_error_code = null,
             finished_at = coalesce(finished_at, now()),
             updated_at = now()
       where id = p_job_id;
      select * into job_row from public.batch_check_jobs where id = p_job_id;
    end if;
    -- A parsed result on an active/recovery state is a recoverable worker
    -- handoff. Return the row so the background worker can settle the existing
    -- reservation; it must never call the provider again for this job. Do not
    -- resurrect a failed over-budget job whose ledger was already released.
    if job_row.status in ('queued', 'running', 'needs_reconcile') then
      return query select * from public.batch_check_jobs where id = p_job_id;
    end if;
    return;
  end if;

  if job_row.status = 'queued' then
    update public.batch_check_jobs
       set status = 'running', started_at = coalesce(started_at, now()),
           heartbeat_at = now(), attempt_count = coalesce(attempt_count, 0) + 1,
           last_error_code = null, updated_at = now()
     where id = p_job_id;
  elsif job_row.status = 'running'
    and coalesce(job_row.heartbeat_at, job_row.started_at, job_row.updated_at) < p_stale_before then
    if job_row.provider_started_at is not null then
      update public.batch_check_jobs
         set status = 'needs_reconcile', error_reason = 'provider_result_unknown',
             error_message = '模型请求已经开始，但任务结果尚未确认，需要恢复账务后再继续。',
             last_error_code = 'provider_result_unknown', finished_at = now(), updated_at = now()
       where id = p_job_id;
      return;
    end if;
    update public.batch_check_jobs
       set heartbeat_at = now(), attempt_count = coalesce(attempt_count, 0) + 1,
           last_error_code = null, error_reason = null, error_message = null, updated_at = now()
     where id = p_job_id;
  else
    return;
  end if;
  return query select * from public.batch_check_jobs where id = p_job_id;
end;
$$;

revoke all on function public.persist_batch_check_provider_result(uuid, text, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.mark_batch_check_billing_finalized(uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.finalize_batch_check_job(uuid, text) from public, anon, authenticated;
grant execute on function public.persist_batch_check_provider_result(uuid, text, jsonb, jsonb) to service_role;
grant execute on function public.mark_batch_check_billing_finalized(uuid, text, text, jsonb) to service_role;
grant execute on function public.finalize_batch_check_job(uuid, text) to service_role;
grant execute on function public.claim_batch_check_job(uuid, timestamptz) to service_role;

comment on column public.batch_check_jobs.provider_usage is
  'Safe numeric provider usage receipt persisted before token settlement.';
comment on column public.batch_check_jobs.billing_operation_id is
  'Unique idempotency marker for the job-level billing/finalization lifecycle.';

commit;
