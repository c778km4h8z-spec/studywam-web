-- StudyWAM: CF-JOB-001 async execution fencing
--
-- Run after the durable study-receipt, batch-check E/F, and token-billing
-- migrations. This patch intentionally changes no table schema. It replaces
-- job lifecycle RPC signatures with attempt_count-aware variants and adds
-- job-owned billing wrappers. Apply it as one transaction in a controlled DB
-- window; it is safe to run repeatedly.

begin;

-- Remove the old signatures so an old worker cannot continue using an
-- id-only lifecycle write after this patch is installed.
drop function if exists public.persist_study_reply_provider_result(uuid, text, text, text, text, jsonb, boolean, text, jsonb);
drop function if exists public.mark_study_reply_billing_finalized(uuid, text, text, jsonb);
drop function if exists public.record_study_reply_finalization_attempt(uuid, text, text, text);
drop function if exists public.finalize_study_reply_job(uuid, text, jsonb, jsonb);
drop function if exists public.lease_study_reply_dispatch(uuid, text, integer);

drop function if exists public.persist_batch_check_provider_result(uuid, text, jsonb, jsonb);
drop function if exists public.mark_batch_check_billing_finalized(uuid, text, text, jsonb);
drop function if exists public.finalize_batch_check_job(uuid, text);
drop function if exists public.lease_batch_check_dispatch(uuid, text, integer);

-- --------------------------------------------------------------------------
-- Study reply lifecycle RPCs
-- --------------------------------------------------------------------------

create or replace function public.persist_study_reply_provider_result(
  p_job_id uuid,
  p_billing_operation_id text,
  p_execution_attempt integer,
  p_provider text,
  p_provider_model text,
  p_provider_request_id text default null,
  p_provider_usage jsonb default null,
  p_provider_usage_present boolean default false,
  p_finish_reason text default null,
  p_parsed_result jsonb default null
)
returns setof public.study_reply_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  job_row public.study_reply_jobs%rowtype;
begin
  if p_execution_attempt is null or p_execution_attempt < 0 then
    return;
  end if;

  select * into job_row
    from public.study_reply_jobs
   where id = p_job_id
     and billing_operation_id = p_billing_operation_id
     and attempt_count = p_execution_attempt
     and status in ('running', 'needs_reconcile')
   for update;

  if not found then
    return;
  end if;

  update public.study_reply_jobs as job_update
     set provider = coalesce(job_update.provider, p_provider),
         provider_model = coalesce(job_update.provider_model, p_provider_model),
         provider_request_id = coalesce(job_update.provider_request_id, p_provider_request_id),
         provider_usage = coalesce(job_update.provider_usage, p_provider_usage),
         provider_usage_present = job_update.provider_usage_present or coalesce(p_provider_usage_present, false),
         finish_reason = coalesce(job_update.finish_reason, p_finish_reason),
         provider_response_received_at = coalesce(job_update.provider_response_received_at, now()),
         provider_completed_at = coalesce(job_update.provider_completed_at, now()),
         parsed_result = coalesce(job_update.parsed_result, p_parsed_result),
         result_persisted_at = case
           when job_update.parsed_result is null and p_parsed_result is not null then now()
           else job_update.result_persisted_at
         end,
         status = case when job_update.status = 'needs_reconcile' and p_parsed_result is not null then 'running' else job_update.status end,
         heartbeat_at = now(),
         last_error_code = null,
         error_reason = null,
         error_message = null,
         finalization_error = null,
         updated_at = now()
   where job_update.id = p_job_id
     and job_update.billing_operation_id = p_billing_operation_id
     and job_update.attempt_count = p_execution_attempt
     and job_update.status in ('running', 'needs_reconcile');

  return query
  select * from public.study_reply_jobs
   where id = p_job_id
     and attempt_count = p_execution_attempt;
end;
$$;

create or replace function public.mark_study_reply_billing_finalized(
  p_job_id uuid,
  p_billing_operation_id text,
  p_execution_attempt integer,
  p_billing_status text,
  p_billing_result jsonb default '{}'::jsonb
)
returns setof public.study_reply_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  job_row public.study_reply_jobs%rowtype;
begin
  if p_execution_attempt is null or p_execution_attempt < 0
    or p_billing_status not in ('not_required', 'settled', 'over_budget') then
    return;
  end if;

  select * into job_row
    from public.study_reply_jobs
   where id = p_job_id
     and billing_operation_id = p_billing_operation_id
     and attempt_count = p_execution_attempt
     and status in ('running', 'needs_reconcile', 'succeeded', 'failed')
   for update;

  if not found then
    return;
  end if;

  if job_row.billing_status = 'pending' then
    update public.study_reply_jobs as job_update
       set billing_status = p_billing_status,
           billing_result = coalesce(job_update.billing_result, p_billing_result),
           billing_finalized_at = coalesce(job_update.billing_finalized_at, now()),
           heartbeat_at = now(),
           updated_at = now()
     where job_update.id = p_job_id
       and job_update.billing_operation_id = p_billing_operation_id
       and job_update.attempt_count = p_execution_attempt
       and job_update.status in ('running', 'needs_reconcile', 'succeeded', 'failed');
  end if;

  return query
  select * from public.study_reply_jobs
   where id = p_job_id
     and attempt_count = p_execution_attempt;
end;
$$;

create or replace function public.record_study_reply_finalization_attempt(
  p_job_id uuid,
  p_billing_operation_id text,
  p_execution_attempt integer,
  p_error_code text,
  p_error_message text
)
returns setof public.study_reply_jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_execution_attempt is null or p_execution_attempt < 0 then
    return;
  end if;

  update public.study_reply_jobs as job_update
     set finalization_attempt_count = coalesce(job_update.finalization_attempt_count, 0) + 1,
         finalization_last_attempt_at = now(),
         finalization_error = left(coalesce(p_error_code, '') || ': ' || coalesce(p_error_message, ''), 1000),
         updated_at = now()
   where job_update.id = p_job_id
     and job_update.billing_operation_id = p_billing_operation_id
     and job_update.attempt_count = p_execution_attempt
     and job_update.status in ('running', 'needs_reconcile', 'succeeded', 'failed');

  return query
  select * from public.study_reply_jobs
   where id = p_job_id
     and attempt_count = p_execution_attempt
     and status in ('running', 'needs_reconcile', 'succeeded', 'failed');
end;
$$;

create or replace function public.finalize_study_reply_job(
  p_job_id uuid,
  p_billing_operation_id text,
  p_execution_attempt integer,
  p_response jsonb default null,
  p_failure_response jsonb default null
)
returns setof public.study_reply_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  job_row public.study_reply_jobs%rowtype;
  ledger_status text;
begin
  if p_execution_attempt is null or p_execution_attempt < 0 then
    return;
  end if;

  select * into job_row
    from public.study_reply_jobs
   where id = p_job_id
     and billing_operation_id = p_billing_operation_id
     and attempt_count = p_execution_attempt
     and status in ('running', 'needs_reconcile', 'succeeded', 'failed')
   for update;

  if not found then
    return;
  end if;

  if job_row.parsed_result is null then
    return query select * from public.study_reply_jobs
      where id = p_job_id and attempt_count = p_execution_attempt;
    return;
  end if;

  if job_row.billing_status = 'pending' and job_row.reservation_key is not null then
    select status into ledger_status
      from public.token_usage_ledger
     where reservation_key = job_row.reservation_key;

    if ledger_status = 'settled' then
      update public.study_reply_jobs as job_update
         set billing_status = 'settled',
             billing_result = coalesce(job_update.billing_result, '{}'::jsonb),
             billing_finalized_at = coalesce(job_update.billing_finalized_at, now()),
             updated_at = now()
       where job_update.id = p_job_id
         and job_update.billing_operation_id = p_billing_operation_id
         and job_update.attempt_count = p_execution_attempt
         and job_update.status in ('running', 'needs_reconcile', 'succeeded', 'failed');
      select * into job_row from public.study_reply_jobs
       where id = p_job_id and attempt_count = p_execution_attempt;
    elsif ledger_status = 'over_budget' then
      update public.study_reply_jobs as job_update
         set billing_status = 'over_budget',
             billing_result = coalesce(job_update.billing_result, '{}'::jsonb),
             billing_finalized_at = coalesce(job_update.billing_finalized_at, now()),
             updated_at = now()
       where job_update.id = p_job_id
         and job_update.billing_operation_id = p_billing_operation_id
         and job_update.attempt_count = p_execution_attempt
         and job_update.status in ('running', 'needs_reconcile', 'succeeded', 'failed');
      select * into job_row from public.study_reply_jobs
       where id = p_job_id and attempt_count = p_execution_attempt;
    end if;
  elsif job_row.billing_status = 'pending' and job_row.reservation_key is null then
    update public.study_reply_jobs as job_update
       set billing_status = 'not_required',
           billing_result = coalesce(job_update.billing_result, '{}'::jsonb),
           billing_finalized_at = coalesce(job_update.billing_finalized_at, now()),
           updated_at = now()
     where job_update.id = p_job_id
       and job_update.billing_operation_id = p_billing_operation_id
       and job_update.attempt_count = p_execution_attempt
       and job_update.status in ('running', 'needs_reconcile', 'succeeded', 'failed');
    select * into job_row from public.study_reply_jobs
     where id = p_job_id and attempt_count = p_execution_attempt;
  end if;

  if job_row.billing_status = 'over_budget' then
    if p_failure_response is not null and job_row.status in ('running', 'needs_reconcile') then
      update public.study_reply_jobs as job_update
         set status = 'failed',
             response = coalesce(job_update.response, p_failure_response),
             request_payload = null,
             error_reason = 'actual_usage_exceeds_balance',
             error_message = '余额不足，请补充额度后重试',
             last_error_code = 'actual_usage_exceeds_balance',
             heartbeat_at = now(),
             finished_at = coalesce(job_update.finished_at, now()),
             updated_at = now()
       where job_update.id = p_job_id
         and job_update.billing_operation_id = p_billing_operation_id
         and job_update.attempt_count = p_execution_attempt
         and job_update.status in ('running', 'needs_reconcile');
    end if;
    return query select * from public.study_reply_jobs
      where id = p_job_id and attempt_count = p_execution_attempt;
    return;
  end if;

  if job_row.billing_status in ('not_required', 'settled')
     and job_row.status in ('running', 'needs_reconcile') then
    update public.study_reply_jobs as job_update
       set status = 'succeeded',
           response = coalesce(job_update.response, p_response),
           request_payload = null,
           error_reason = null,
           error_message = null,
           last_error_code = null,
           finalization_error = null,
           heartbeat_at = now(),
           finished_at = coalesce(job_update.finished_at, now()),
           updated_at = now()
     where job_update.id = p_job_id
       and job_update.billing_operation_id = p_billing_operation_id
       and job_update.attempt_count = p_execution_attempt
       and job_update.status in ('running', 'needs_reconcile');
  end if;

  return query select * from public.study_reply_jobs
    where id = p_job_id and attempt_count = p_execution_attempt;
end;
$$;

-- Claiming a stale provider-started job changes the epoch even though it does
-- not authorize another provider call. The bump fences the old executor while
-- preserving needs_reconcile and the unknown dispatch state.
create or replace function public.claim_study_reply_job(
  p_job_id uuid,
  p_stale_before timestamptz
)
returns setof public.study_reply_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  job_row public.study_reply_jobs%rowtype;
  ledger_status text;
begin
  select * into job_row
    from public.study_reply_jobs
   where id = p_job_id
   for update;

  if not found or job_row.status in ('succeeded', 'failed') then
    return;
  end if;

  if job_row.parsed_result is not null then
    if job_row.billing_status = 'pending' and job_row.reservation_key is not null then
      select status into ledger_status
        from public.token_usage_ledger
       where reservation_key = job_row.reservation_key;
      if ledger_status = 'settled' then
        update public.study_reply_jobs as job_update
           set billing_status = 'settled',
               billing_finalized_at = coalesce(job_update.billing_finalized_at, now()),
               updated_at = now()
         where job_update.id = p_job_id
           and job_update.attempt_count = job_row.attempt_count
           and job_update.status in ('queued', 'running', 'needs_reconcile');
        select * into job_row from public.study_reply_jobs where id = p_job_id;
      elsif ledger_status = 'over_budget' then
        update public.study_reply_jobs as job_update
           set billing_status = 'over_budget',
               billing_finalized_at = coalesce(job_update.billing_finalized_at, now()),
               updated_at = now()
         where job_update.id = p_job_id
           and job_update.attempt_count = job_row.attempt_count
           and job_update.status in ('queued', 'running', 'needs_reconcile');
        select * into job_row from public.study_reply_jobs where id = p_job_id;
      end if;
    end if;

    if job_row.status in ('queued', 'running', 'needs_reconcile') then
      update public.study_reply_jobs as job_update
         set status = 'running',
             started_at = coalesce(job_update.started_at, now()),
             heartbeat_at = now(),
             attempt_count = coalesce(job_update.attempt_count, 0) + 1,
             last_error_code = null,
             error_reason = null,
             error_message = null,
             finished_at = null,
             finalization_error = null,
             updated_at = now()
       where job_update.id = p_job_id
         and job_update.attempt_count = job_row.attempt_count
         and job_update.status in ('queued', 'running', 'needs_reconcile');
    end if;

    return query select * from public.study_reply_jobs where id = p_job_id;
    return;
  end if;

  if job_row.status = 'queued' then
    update public.study_reply_jobs as job_update
       set status = 'running',
           started_at = coalesce(job_update.started_at, now()),
           heartbeat_at = now(),
           attempt_count = coalesce(job_update.attempt_count, 0) + 1,
           last_error_code = null,
           error_reason = null,
           error_message = null,
           updated_at = now()
     where job_update.id = p_job_id
       and job_update.attempt_count = job_row.attempt_count
       and job_update.status = 'queued';
  elsif job_row.status = 'running'
    and coalesce(job_row.heartbeat_at, job_row.started_at, job_row.updated_at) < p_stale_before then
    if job_row.provider_started_at is not null then
      update public.study_reply_jobs as job_update
         set status = 'needs_reconcile',
             error_reason = 'provider_result_unknown',
             error_message = '模型请求已经开始，但任务结果尚未确认，需要恢复账务后再继续。',
             last_error_code = 'provider_result_unknown',
             finished_at = null,
             heartbeat_at = now(),
             attempt_count = coalesce(job_update.attempt_count, 0) + 1,
             updated_at = now()
       where job_update.id = p_job_id
         and job_update.attempt_count = job_row.attempt_count
         and job_update.status = 'running';
      return;
    end if;

    update public.study_reply_jobs as job_update
       set status = 'running',
           heartbeat_at = now(),
           attempt_count = coalesce(job_update.attempt_count, 0) + 1,
           last_error_code = null,
           error_reason = null,
           error_message = null,
           updated_at = now()
     where job_update.id = p_job_id
       and job_update.attempt_count = job_row.attempt_count
       and job_update.status = 'running';
  else
    return;
  end if;

  return query select * from public.study_reply_jobs where id = p_job_id;
end;
$$;

create or replace function public.lease_study_reply_dispatch(
  p_job_id uuid,
  p_expected_status text,
  p_expected_attempt integer,
  p_min_interval_seconds integer default 10
)
returns table (
  job_id uuid,
  dispatch_attempt_count integer,
  dispatched_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  job_row public.study_reply_jobs%rowtype;
begin
  if p_expected_status not in ('queued', 'running', 'needs_reconcile')
    or p_expected_attempt is null or p_expected_attempt < 0 then
    return;
  end if;

  select * into job_row
    from public.study_reply_jobs
   where id = p_job_id
     and status = p_expected_status
     and attempt_count = p_expected_attempt
   for update;

  if not found then
    return;
  end if;

  if p_expected_status = 'needs_reconcile' and job_row.parsed_result is null then
    return;
  end if;

  if job_row.last_dispatched_at is not null
    and job_row.last_dispatched_at > now() - make_interval(secs => greatest(coalesce(p_min_interval_seconds, 0), 0)) then
    return;
  end if;

  update public.study_reply_jobs as job_update
     set dispatch_attempt_count = coalesce(job_update.dispatch_attempt_count, 0) + 1,
         last_dispatched_at = now(),
         updated_at = now()
   where job_update.id = p_job_id
     and job_update.status = p_expected_status
     and job_update.attempt_count = p_expected_attempt;

  return query
  select p_job_id,
         coalesce(job_update.dispatch_attempt_count, 0),
         job_update.last_dispatched_at
    from public.study_reply_jobs as job_update
   where job_update.id = p_job_id
     and job_update.attempt_count = p_expected_attempt;
end;
$$;

-- --------------------------------------------------------------------------
-- Batch-check lifecycle RPCs
-- --------------------------------------------------------------------------

create or replace function public.persist_batch_check_provider_result(
  p_job_id uuid,
  p_billing_operation_id text,
  p_execution_attempt integer,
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
  if p_execution_attempt is null or p_execution_attempt < 0 then
    return;
  end if;

  select * into job_row
    from public.batch_check_jobs
   where id = p_job_id
     and billing_operation_id = p_billing_operation_id
     and attempt_count = p_execution_attempt
     and status in ('running', 'needs_reconcile')
   for update;

  if not found then
    return;
  end if;

  update public.batch_check_jobs as job_update
     set provider_usage = coalesce(job_update.provider_usage, p_provider_usage),
         parsed_result = coalesce(job_update.parsed_result, p_parsed_result),
         result_persisted_at = case
           when job_update.parsed_result is null and p_parsed_result is not null then now()
           else job_update.result_persisted_at
         end,
         provider_completed_at = coalesce(job_update.provider_completed_at, now()),
         heartbeat_at = now(),
         last_error_code = null,
         updated_at = now()
   where job_update.id = p_job_id
     and job_update.billing_operation_id = p_billing_operation_id
     and job_update.attempt_count = p_execution_attempt
     and job_update.status in ('running', 'needs_reconcile');

  return query
  select * from public.batch_check_jobs
   where id = p_job_id
     and attempt_count = p_execution_attempt;
end;
$$;

create or replace function public.mark_batch_check_billing_finalized(
  p_job_id uuid,
  p_billing_operation_id text,
  p_execution_attempt integer,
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
  if p_execution_attempt is null or p_execution_attempt < 0
    or p_billing_status not in ('not_required', 'settled') then
    return;
  end if;

  select * into job_row
    from public.batch_check_jobs
   where id = p_job_id
     and billing_operation_id = p_billing_operation_id
     and attempt_count = p_execution_attempt
     and status in ('running', 'needs_reconcile', 'succeeded', 'failed')
   for update;

  if not found then
    return;
  end if;

  if job_row.billing_status = 'pending' then
    update public.batch_check_jobs as job_update
       set billing_status = p_billing_status,
           billing_result = coalesce(job_update.billing_result, p_billing_result),
           billing_finalized_at = coalesce(job_update.billing_finalized_at, now()),
           heartbeat_at = now(),
           updated_at = now()
     where job_update.id = p_job_id
       and job_update.billing_operation_id = p_billing_operation_id
       and job_update.attempt_count = p_execution_attempt
       and job_update.status in ('running', 'needs_reconcile', 'succeeded', 'failed');
  end if;

  return query
  select * from public.batch_check_jobs
   where id = p_job_id
     and attempt_count = p_execution_attempt;
end;
$$;

create or replace function public.finalize_batch_check_job(
  p_job_id uuid,
  p_billing_operation_id text,
  p_execution_attempt integer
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
  if p_execution_attempt is null or p_execution_attempt < 0 then
    return;
  end if;

  select * into job_row
    from public.batch_check_jobs
   where id = p_job_id
     and billing_operation_id = p_billing_operation_id
     and attempt_count = p_execution_attempt
     and status in ('running', 'needs_reconcile', 'succeeded', 'failed')
   for update;

  if not found or job_row.parsed_result is null then
    return;
  end if;

  if job_row.billing_status = 'pending' and job_row.reservation_key is not null then
    select status into ledger_status
      from public.token_usage_ledger
     where reservation_key = job_row.reservation_key;
    if ledger_status = 'settled' then
      update public.batch_check_jobs as job_update
         set billing_status = 'settled',
             billing_result = coalesce(job_update.billing_result, '{}'::jsonb),
             billing_finalized_at = coalesce(job_update.billing_finalized_at, now()),
             updated_at = now()
       where job_update.id = p_job_id
         and job_update.billing_operation_id = p_billing_operation_id
         and job_update.attempt_count = p_execution_attempt
         and job_update.status in ('running', 'needs_reconcile', 'succeeded', 'failed');
      select * into job_row from public.batch_check_jobs
       where id = p_job_id and attempt_count = p_execution_attempt;
    end if;
  elsif job_row.billing_status = 'pending' and job_row.reservation_key is null then
    update public.batch_check_jobs as job_update
       set billing_status = 'not_required',
           billing_result = coalesce(job_update.billing_result, '{}'::jsonb),
           billing_finalized_at = coalesce(job_update.billing_finalized_at, now()),
           updated_at = now()
     where job_update.id = p_job_id
       and job_update.billing_operation_id = p_billing_operation_id
       and job_update.attempt_count = p_execution_attempt
       and job_update.status in ('running', 'needs_reconcile', 'succeeded', 'failed');
    select * into job_row from public.batch_check_jobs
     where id = p_job_id and attempt_count = p_execution_attempt;
  end if;

  if job_row.billing_status not in ('not_required', 'settled') then
    return;
  end if;

  if job_row.status in ('running', 'needs_reconcile') then
    update public.batch_check_jobs as job_update
       set status = 'succeeded',
           result = job_update.parsed_result || coalesce(job_update.billing_result, '{}'::jsonb),
           error_reason = null,
           error_message = null,
           last_error_code = null,
           heartbeat_at = now(),
           finished_at = coalesce(job_update.finished_at, now()),
           updated_at = now()
     where job_update.id = p_job_id
       and job_update.billing_operation_id = p_billing_operation_id
       and job_update.attempt_count = p_execution_attempt
       and job_update.status in ('running', 'needs_reconcile');
  end if;

  return query select * from public.batch_check_jobs
    where id = p_job_id and attempt_count = p_execution_attempt;
end;
$$;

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

  if not found or job_row.status in ('succeeded', 'failed') then
    return;
  end if;

  if job_row.parsed_result is not null then
    if job_row.billing_status = 'pending' and job_row.reservation_key is not null then
      select status into ledger_status
        from public.token_usage_ledger
       where reservation_key = job_row.reservation_key;
      if ledger_status = 'settled' then
        update public.batch_check_jobs as job_update
           set billing_status = 'settled',
               billing_result = coalesce(job_update.billing_result, '{}'::jsonb),
               billing_finalized_at = coalesce(job_update.billing_finalized_at, now()),
               updated_at = now()
         where job_update.id = p_job_id
           and job_update.attempt_count = job_row.attempt_count
           and job_update.status in ('queued', 'running', 'needs_reconcile');
        select * into job_row from public.batch_check_jobs where id = p_job_id;
      end if;
    end if;

    if job_row.billing_status in ('not_required', 'settled') then
      update public.batch_check_jobs as job_update
         set status = 'succeeded',
             result = job_update.parsed_result || coalesce(job_update.billing_result, '{}'::jsonb),
             error_reason = null,
             error_message = null,
             last_error_code = null,
             finished_at = coalesce(job_update.finished_at, now()),
             updated_at = now()
       where job_update.id = p_job_id
         and job_update.attempt_count = job_row.attempt_count
         and job_update.status in ('queued', 'running', 'needs_reconcile');
      select * into job_row from public.batch_check_jobs where id = p_job_id;
    end if;

    if job_row.status in ('queued', 'running', 'needs_reconcile') then
      update public.batch_check_jobs as job_update
         set status = 'running',
             started_at = coalesce(job_update.started_at, now()),
             heartbeat_at = now(),
             attempt_count = coalesce(job_update.attempt_count, 0) + 1,
             last_error_code = null,
             error_reason = null,
             error_message = null,
             finished_at = null,
             updated_at = now()
       where job_update.id = p_job_id
         and job_update.attempt_count = job_row.attempt_count
         and job_update.status in ('queued', 'running', 'needs_reconcile');
    end if;

    return query select * from public.batch_check_jobs where id = p_job_id;
    return;
  end if;

  if job_row.status = 'queued' then
    update public.batch_check_jobs as job_update
       set status = 'running',
           started_at = coalesce(job_update.started_at, now()),
           heartbeat_at = now(),
           attempt_count = coalesce(job_update.attempt_count, 0) + 1,
           last_error_code = null,
           error_reason = null,
           error_message = null,
           updated_at = now()
     where job_update.id = p_job_id
       and job_update.attempt_count = job_row.attempt_count
       and job_update.status = 'queued';
  elsif job_row.status = 'running'
    and coalesce(job_row.heartbeat_at, job_row.started_at, job_row.updated_at) < p_stale_before then
    if job_row.provider_started_at is not null then
      update public.batch_check_jobs as job_update
         set status = 'needs_reconcile',
             error_reason = 'provider_result_unknown',
             error_message = '模型请求已经开始，但任务结果尚未确认，需要恢复账务后再继续。',
             last_error_code = 'provider_result_unknown',
             finished_at = now(),
             heartbeat_at = now(),
             attempt_count = coalesce(job_update.attempt_count, 0) + 1,
             updated_at = now()
       where job_update.id = p_job_id
         and job_update.attempt_count = job_row.attempt_count
         and job_update.status = 'running';
      return;
    end if;

    update public.batch_check_jobs as job_update
       set heartbeat_at = now(),
           attempt_count = coalesce(job_update.attempt_count, 0) + 1,
           last_error_code = null,
           error_reason = null,
           error_message = null,
           updated_at = now()
     where job_update.id = p_job_id
       and job_update.attempt_count = job_row.attempt_count
       and job_update.status = 'running';
  else
    return;
  end if;

  return query select * from public.batch_check_jobs where id = p_job_id;
end;
$$;

create or replace function public.lease_batch_check_dispatch(
  p_job_id uuid,
  p_expected_status text,
  p_expected_attempt integer,
  p_min_interval_seconds integer default 10
)
returns table (
  job_id uuid,
  dispatch_attempt_count integer,
  dispatched_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  job_row public.batch_check_jobs%rowtype;
begin
  if p_expected_status not in ('queued', 'running', 'needs_reconcile')
    or p_expected_attempt is null or p_expected_attempt < 0 then
    return;
  end if;

  select * into job_row
    from public.batch_check_jobs
   where id = p_job_id
     and status = p_expected_status
     and attempt_count = p_expected_attempt
   for update;

  if not found then
    return;
  end if;

  if p_expected_status = 'needs_reconcile' and job_row.parsed_result is null then
    return;
  end if;

  if job_row.last_dispatched_at is not null
    and job_row.last_dispatched_at > now() - make_interval(secs => greatest(coalesce(p_min_interval_seconds, 0), 0)) then
    return;
  end if;

  update public.batch_check_jobs as job_update
     set dispatch_attempt_count = coalesce(job_update.dispatch_attempt_count, 0) + 1,
         last_dispatched_at = now(),
         updated_at = now()
   where job_update.id = p_job_id
     and job_update.status = p_expected_status
     and job_update.attempt_count = p_expected_attempt;

  return query
  select p_job_id,
         coalesce(job_update.dispatch_attempt_count, 0),
         job_update.last_dispatched_at
    from public.batch_check_jobs as job_update
   where job_update.id = p_job_id
     and job_update.attempt_count = p_expected_attempt;
end;
$$;

-- --------------------------------------------------------------------------
-- Job-owned billing wrappers
-- --------------------------------------------------------------------------
-- The job row lock is held while the generic token ledger RPC runs. A reclaim
-- therefore cannot advance attempt_count between the ownership check and the
-- ledger mutation. A stale caller receives zero rows and the TypeScript worker
-- converts that result into execution_lost without a billing fallback.

create or replace function public.record_study_reply_provider_usage_if_owner(
  p_job_id uuid,
  p_execution_attempt integer,
  p_target_user_id uuid,
  p_reservation_key text,
  p_input_tokens integer,
  p_output_tokens integer,
  p_reasoning_tokens integer,
  p_image_tokens integer,
  p_calculated_credits integer,
  p_provider_usage_available boolean default true,
  p_image_tokens_reported boolean default false
)
returns table (ok boolean, status text, reservation_key text, reason text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  job_row public.study_reply_jobs%rowtype;
begin
  select * into job_row from public.study_reply_jobs as current_job
   where current_job.id = p_job_id
     and current_job.user_id = p_target_user_id
     and current_job.attempt_count = p_execution_attempt
     and current_job.status in ('running', 'needs_reconcile') for update;
  if not found then return; end if;
  return query select * from public.record_deepseek_provider_usage(
    p_target_user_id, p_reservation_key, p_input_tokens, p_output_tokens,
    p_reasoning_tokens, p_image_tokens, p_calculated_credits,
    p_provider_usage_available, p_image_tokens_reported
  );
end;
$$;

create or replace function public.settle_study_reply_token_usage_if_owner(
  p_job_id uuid,
  p_execution_attempt integer,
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
  ok boolean, status text, reservation_key text, reserved_credits integer,
  charged_credits integer, released_credits integer, used_topup boolean,
  quota_used integer, topup_balance integer, used_count integer,
  model_usage jsonb, reason text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  job_row public.study_reply_jobs%rowtype;
begin
  select * into job_row from public.study_reply_jobs as current_job
   where current_job.id = p_job_id
     and current_job.user_id = p_target_user_id
     and current_job.attempt_count = p_execution_attempt
     and current_job.status in ('running', 'needs_reconcile') for update;
  if not found then return; end if;
  return query select * from public.settle_deepseek_token_usage(
    p_target_user_id, p_reservation_key, p_input_tokens, p_output_tokens,
    p_reasoning_tokens, p_image_tokens, p_charged_credits,
    p_provider_usage_available, p_image_tokens_reported
  );
end;
$$;

create or replace function public.release_study_reply_token_usage_if_owner(
  p_job_id uuid,
  p_execution_attempt integer,
  p_target_user_id uuid,
  p_reservation_key text,
  p_release_reason text default 'provider_error'
)
returns table (
  ok boolean, status text, reservation_key text, released_credits integer,
  used_topup boolean, quota_used integer, topup_balance integer,
  used_count integer, model_usage jsonb, reason text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  job_row public.study_reply_jobs%rowtype;
begin
  select * into job_row from public.study_reply_jobs as current_job
   where current_job.id = p_job_id
     and current_job.user_id = p_target_user_id
     and current_job.attempt_count = p_execution_attempt
     and current_job.status in ('running', 'needs_reconcile') for update;
  if not found then return; end if;
  return query select * from public.release_deepseek_token_usage(
    p_target_user_id, p_reservation_key, p_release_reason
  );
end;
$$;

create or replace function public.record_batch_check_provider_usage_if_owner(
  p_job_id uuid,
  p_execution_attempt integer,
  p_target_user_id uuid,
  p_reservation_key text,
  p_input_tokens integer,
  p_output_tokens integer,
  p_reasoning_tokens integer,
  p_image_tokens integer,
  p_calculated_credits integer,
  p_provider_usage_available boolean default true,
  p_image_tokens_reported boolean default false
)
returns table (ok boolean, status text, reservation_key text, reason text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  job_row public.batch_check_jobs%rowtype;
begin
  select * into job_row from public.batch_check_jobs as current_job
   where current_job.id = p_job_id
     and current_job.user_id = p_target_user_id
     and current_job.attempt_count = p_execution_attempt
     and current_job.status in ('running', 'needs_reconcile') for update;
  if not found then return; end if;
  return query select * from public.record_deepseek_provider_usage(
    p_target_user_id, p_reservation_key, p_input_tokens, p_output_tokens,
    p_reasoning_tokens, p_image_tokens, p_calculated_credits,
    p_provider_usage_available, p_image_tokens_reported
  );
end;
$$;

create or replace function public.settle_batch_check_token_usage_if_owner(
  p_job_id uuid,
  p_execution_attempt integer,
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
  ok boolean, status text, reservation_key text, reserved_credits integer,
  charged_credits integer, released_credits integer, used_topup boolean,
  quota_used integer, topup_balance integer, used_count integer,
  model_usage jsonb, reason text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  job_row public.batch_check_jobs%rowtype;
begin
  select * into job_row from public.batch_check_jobs as current_job
   where current_job.id = p_job_id
     and current_job.user_id = p_target_user_id
     and current_job.attempt_count = p_execution_attempt
     and current_job.status in ('running', 'needs_reconcile') for update;
  if not found then return; end if;
  return query select * from public.settle_deepseek_token_usage(
    p_target_user_id, p_reservation_key, p_input_tokens, p_output_tokens,
    p_reasoning_tokens, p_image_tokens, p_charged_credits,
    p_provider_usage_available, p_image_tokens_reported
  );
end;
$$;

create or replace function public.release_batch_check_token_usage_if_owner(
  p_job_id uuid,
  p_execution_attempt integer,
  p_target_user_id uuid,
  p_reservation_key text,
  p_release_reason text default 'provider_error'
)
returns table (
  ok boolean, status text, reservation_key text, released_credits integer,
  used_topup boolean, quota_used integer, topup_balance integer,
  used_count integer, model_usage jsonb, reason text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  job_row public.batch_check_jobs%rowtype;
begin
  select * into job_row from public.batch_check_jobs as current_job
   where current_job.id = p_job_id
     and current_job.user_id = p_target_user_id
     and current_job.attempt_count = p_execution_attempt
     and current_job.status in ('running', 'needs_reconcile') for update;
  if not found then return; end if;
  return query select * from public.release_deepseek_token_usage(
    p_target_user_id, p_reservation_key, p_release_reason
  );
end;
$$;

-- New signatures are server-only. The old signatures were dropped above so a
-- mismatched invocation fails closed instead of doing an id-only write.
revoke all on function public.persist_study_reply_provider_result(uuid, text, integer, text, text, text, jsonb, boolean, text, jsonb) from public, anon, authenticated;
revoke all on function public.mark_study_reply_billing_finalized(uuid, text, integer, text, jsonb) from public, anon, authenticated;
revoke all on function public.record_study_reply_finalization_attempt(uuid, text, integer, text, text) from public, anon, authenticated;
revoke all on function public.finalize_study_reply_job(uuid, text, integer, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.lease_study_reply_dispatch(uuid, text, integer, integer) from public, anon, authenticated;
revoke all on function public.claim_study_reply_job(uuid, timestamptz) from public, anon, authenticated;

revoke all on function public.persist_batch_check_provider_result(uuid, text, integer, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.mark_batch_check_billing_finalized(uuid, text, integer, text, jsonb) from public, anon, authenticated;
revoke all on function public.finalize_batch_check_job(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.lease_batch_check_dispatch(uuid, text, integer, integer) from public, anon, authenticated;
revoke all on function public.claim_batch_check_job(uuid, timestamptz) from public, anon, authenticated;

revoke all on function public.record_study_reply_provider_usage_if_owner(uuid, integer, uuid, text, integer, integer, integer, integer, integer, boolean, boolean) from public, anon, authenticated;
revoke all on function public.settle_study_reply_token_usage_if_owner(uuid, integer, uuid, text, integer, integer, integer, integer, integer, boolean, boolean) from public, anon, authenticated;
revoke all on function public.release_study_reply_token_usage_if_owner(uuid, integer, uuid, text, text) from public, anon, authenticated;
revoke all on function public.record_batch_check_provider_usage_if_owner(uuid, integer, uuid, text, integer, integer, integer, integer, integer, boolean, boolean) from public, anon, authenticated;
revoke all on function public.settle_batch_check_token_usage_if_owner(uuid, integer, uuid, text, integer, integer, integer, integer, integer, boolean, boolean) from public, anon, authenticated;
revoke all on function public.release_batch_check_token_usage_if_owner(uuid, integer, uuid, text, text) from public, anon, authenticated;

grant execute on function public.persist_study_reply_provider_result(uuid, text, integer, text, text, text, jsonb, boolean, text, jsonb) to service_role;
grant execute on function public.mark_study_reply_billing_finalized(uuid, text, integer, text, jsonb) to service_role;
grant execute on function public.record_study_reply_finalization_attempt(uuid, text, integer, text, text) to service_role;
grant execute on function public.finalize_study_reply_job(uuid, text, integer, jsonb, jsonb) to service_role;
grant execute on function public.lease_study_reply_dispatch(uuid, text, integer, integer) to service_role;
grant execute on function public.claim_study_reply_job(uuid, timestamptz) to service_role;

grant execute on function public.persist_batch_check_provider_result(uuid, text, integer, jsonb, jsonb) to service_role;
grant execute on function public.mark_batch_check_billing_finalized(uuid, text, integer, text, jsonb) to service_role;
grant execute on function public.finalize_batch_check_job(uuid, text, integer) to service_role;
grant execute on function public.lease_batch_check_dispatch(uuid, text, integer, integer) to service_role;
grant execute on function public.claim_batch_check_job(uuid, timestamptz) to service_role;

grant execute on function public.record_study_reply_provider_usage_if_owner(uuid, integer, uuid, text, integer, integer, integer, integer, integer, boolean, boolean) to service_role;
grant execute on function public.settle_study_reply_token_usage_if_owner(uuid, integer, uuid, text, integer, integer, integer, integer, integer, boolean, boolean) to service_role;
grant execute on function public.release_study_reply_token_usage_if_owner(uuid, integer, uuid, text, text) to service_role;
grant execute on function public.record_batch_check_provider_usage_if_owner(uuid, integer, uuid, text, integer, integer, integer, integer, integer, boolean, boolean) to service_role;
grant execute on function public.settle_batch_check_token_usage_if_owner(uuid, integer, uuid, text, integer, integer, integer, integer, integer, boolean, boolean) to service_role;
grant execute on function public.release_batch_check_token_usage_if_owner(uuid, integer, uuid, text, text) to service_role;

comment on function public.persist_study_reply_provider_result(uuid, text, integer, text, text, text, jsonb, boolean, text, jsonb) is
  'CF-JOB-001 fenced study provider receipt: id, billing operation, attempt_count, and active status must match.';
comment on function public.persist_batch_check_provider_result(uuid, text, integer, jsonb, jsonb) is
  'CF-JOB-001 fenced batch provider receipt: id, billing operation, attempt_count, and active status must match.';

commit;
