-- StudyWAM: durable provider receipts for slow image study replies
--
-- Run after supabase_study_reply_jobs.sql and the token billing migrations
-- (supabase_deepseek_token_billing.sql plus
-- supabase_provider_token_billing_v2.sql). This is safe to run repeatedly.
-- It upgrades the existing table in place; it does not change prices, model
-- weights, browser permissions, or the synchronous text-only path.

begin;

alter table public.study_reply_jobs
  add column if not exists updated_at timestamptz,
  add column if not exists reservation_key text,
  add column if not exists reserved_credits integer,
  add column if not exists billing_operation_id text,
  add column if not exists provider text,
  add column if not exists provider_model text,
  add column if not exists provider_request_id text,
  add column if not exists provider_response_received_at timestamptz,
  add column if not exists provider_usage jsonb,
  add column if not exists provider_usage_present boolean not null default false,
  add column if not exists finish_reason text,
  add column if not exists parsed_result jsonb,
  add column if not exists result_persisted_at timestamptz,
  add column if not exists billing_status text not null default 'pending',
  add column if not exists billing_result jsonb,
  add column if not exists billing_finalized_at timestamptz,
  add column if not exists last_error_code text,
  add column if not exists error_reason text,
  add column if not exists error_message text,
  add column if not exists attempt_count integer not null default 0,
  add column if not exists heartbeat_at timestamptz,
  add column if not exists provider_started_at timestamptz,
  add column if not exists provider_completed_at timestamptz,
  add column if not exists dispatch_attempt_count integer not null default 0,
  add column if not exists finalization_attempt_count integer not null default 0,
  add column if not exists finalization_last_attempt_at timestamptz,
  add column if not exists finalization_error text;

-- Existing rows predate updated_at and the per-job operation id. Backfill them
-- before making the idempotency marker mandatory.
update public.study_reply_jobs
   set updated_at = coalesce(updated_at, finished_at, started_at, created_at, now()),
       billing_operation_id = coalesce(billing_operation_id, id::text),
       attempt_count = coalesce(attempt_count, 0),
       dispatch_attempt_count = coalesce(dispatch_attempt_count, 0),
       finalization_attempt_count = coalesce(finalization_attempt_count, 0),
       provider_usage_present = coalesce(provider_usage_present, provider_usage is not null),
       billing_status = coalesce(billing_status, 'pending')
 where updated_at is null
    or billing_operation_id is null
    or attempt_count is null
    or dispatch_attempt_count is null
    or finalization_attempt_count is null
    or provider_usage_present is null
    or billing_status is null;

alter table public.study_reply_jobs
  alter column updated_at set default now(),
  alter column updated_at set not null,
  alter column billing_operation_id set not null,
  alter column attempt_count set default 0,
  alter column dispatch_attempt_count set default 0,
  alter column finalization_attempt_count set default 0,
  alter column provider_usage_present set default false,
  alter column provider_usage_present set not null,
  alter column billing_status set default 'pending',
  alter column billing_status set not null;

do $$
begin
  alter table public.study_reply_jobs
    drop constraint if exists study_reply_jobs_status_check;
  alter table public.study_reply_jobs
    add constraint study_reply_jobs_status_check
    check (status in ('queued', 'running', 'succeeded', 'failed', 'needs_reconcile'));
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  alter table public.study_reply_jobs
    add constraint study_reply_jobs_billing_status_check
    check (billing_status in ('pending', 'not_required', 'settled', 'over_budget'));
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  alter table public.study_reply_jobs
    add constraint study_reply_jobs_attempt_count_check
    check (attempt_count >= 0);
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  alter table public.study_reply_jobs
    add constraint study_reply_jobs_dispatch_attempt_count_check
    check (dispatch_attempt_count >= 0);
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  alter table public.study_reply_jobs
    add constraint study_reply_jobs_finalization_attempt_count_check
    check (finalization_attempt_count >= 0);
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  alter table public.study_reply_jobs
    add constraint study_reply_jobs_reservation_key_fkey
    foreign key (reservation_key)
    references public.token_usage_ledger(reservation_key);
exception
  when duplicate_object then null;
end;
$$;

drop index if exists public.study_reply_one_active_per_mode;
create unique index if not exists study_reply_one_active_per_mode
  on public.study_reply_jobs(user_id, mode)
  where status in ('queued', 'running', 'needs_reconcile');

create unique index if not exists study_reply_jobs_billing_operation_id_idx
  on public.study_reply_jobs (billing_operation_id);

create index if not exists study_reply_jobs_status_heartbeat_idx
  on public.study_reply_jobs (status, heartbeat_at);

create index if not exists study_reply_jobs_persisted_result_idx
  on public.study_reply_jobs (status, result_persisted_at)
  where parsed_result is not null;

alter table public.study_reply_jobs enable row level security;
revoke all on public.study_reply_jobs from public, anon, authenticated;
grant select, insert, update, delete on table public.study_reply_jobs to service_role;

-- The provider result is the durable handoff between the network call and
-- billing/finalization. It is deliberately a coalescing operation: a late
-- retry cannot replace the first answer or usage receipt for this operation.
create or replace function public.persist_study_reply_provider_result(
  p_job_id uuid,
  p_billing_operation_id text,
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
  select * into job_row
    from public.study_reply_jobs
   where id = p_job_id
   for update;

  if not found or job_row.billing_operation_id <> p_billing_operation_id then
    return;
  end if;

  update public.study_reply_jobs
     set provider = coalesce(provider, p_provider),
         provider_model = coalesce(provider_model, p_provider_model),
         provider_request_id = coalesce(provider_request_id, p_provider_request_id),
         provider_usage = coalesce(provider_usage, p_provider_usage),
         provider_usage_present = provider_usage_present or coalesce(p_provider_usage_present, false),
         finish_reason = coalesce(finish_reason, p_finish_reason),
         provider_response_received_at = coalesce(provider_response_received_at, now()),
         provider_completed_at = coalesce(provider_completed_at, now()),
         parsed_result = coalesce(parsed_result, p_parsed_result),
         result_persisted_at = case
           when parsed_result is null and p_parsed_result is not null then now()
           else result_persisted_at
         end,
         status = case when status = 'needs_reconcile' and p_parsed_result is not null then 'running' else status end,
         heartbeat_at = now(),
         last_error_code = null,
         error_reason = null,
         error_message = null,
         finalization_error = null,
         updated_at = now()
   where id = p_job_id;

  return query select * from public.study_reply_jobs where id = p_job_id;
end;
$$;

-- Record the result of the idempotent billing operation independently from
-- the final answer write. If the marker write is replayed, the first marker
-- and result remain authoritative.
create or replace function public.mark_study_reply_billing_finalized(
  p_job_id uuid,
  p_billing_operation_id text,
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
  if p_billing_status not in ('not_required', 'settled', 'over_budget') then
    return;
  end if;

  select * into job_row
    from public.study_reply_jobs
   where id = p_job_id
   for update;

  if not found or job_row.billing_operation_id <> p_billing_operation_id then
    return;
  end if;

  if job_row.billing_status = 'pending' then
    update public.study_reply_jobs
       set billing_status = p_billing_status,
           billing_result = coalesce(billing_result, p_billing_result),
           billing_finalized_at = coalesce(billing_finalized_at, now()),
           heartbeat_at = now(),
           updated_at = now()
     where id = p_job_id;
  end if;

  return query select * from public.study_reply_jobs where id = p_job_id;
end;
$$;

-- Keep a small durable audit trail for finalization failures. This is separate
-- from provider receipt persistence so status polling can show that the
-- answer is present but only its final state is pending.
create or replace function public.record_study_reply_finalization_attempt(
  p_job_id uuid,
  p_billing_operation_id text,
  p_error_code text,
  p_error_message text
)
returns setof public.study_reply_jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.study_reply_jobs
     set finalization_attempt_count = coalesce(finalization_attempt_count, 0) + 1,
         finalization_last_attempt_at = now(),
         finalization_error = left(coalesce(p_error_code, '') || ': ' || coalesce(p_error_message, ''), 1000),
         updated_at = now()
   where id = p_job_id
     and billing_operation_id = p_billing_operation_id;

  return query select * from public.study_reply_jobs where id = p_job_id;
end;
$$;

-- Finish a persisted provider result. The worker, status polling, and a later
-- recovery invocation can all call this function; the row lock and existing
-- billing marker make replay safe. A paid job is only completed after the
-- token ledger says settled (or over_budget, in which case the answer is not
-- delivered and the existing refund semantics remain visible).
create or replace function public.finalize_study_reply_job(
  p_job_id uuid,
  p_billing_operation_id text,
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
  select * into job_row
    from public.study_reply_jobs
   where id = p_job_id
   for update;

  if not found or job_row.billing_operation_id <> p_billing_operation_id then
    return;
  end if;

  if job_row.parsed_result is null then
    return query select * from public.study_reply_jobs where id = p_job_id;
    return;
  end if;

  if job_row.billing_status = 'pending' and job_row.reservation_key is not null then
    select status into ledger_status
      from public.token_usage_ledger
     where reservation_key = job_row.reservation_key;

    if ledger_status = 'settled' then
      update public.study_reply_jobs
         set billing_status = 'settled',
             billing_result = coalesce(billing_result, '{}'::jsonb),
             billing_finalized_at = coalesce(billing_finalized_at, now()),
             updated_at = now()
       where id = p_job_id;
      select * into job_row from public.study_reply_jobs where id = p_job_id;
    elsif ledger_status = 'over_budget' then
      update public.study_reply_jobs
         set billing_status = 'over_budget',
             billing_result = coalesce(billing_result, '{}'::jsonb),
             billing_finalized_at = coalesce(billing_finalized_at, now()),
             updated_at = now()
       where id = p_job_id;
      select * into job_row from public.study_reply_jobs where id = p_job_id;
    end if;
  elsif job_row.billing_status = 'pending' and job_row.reservation_key is null then
    update public.study_reply_jobs
       set billing_status = 'not_required',
           billing_result = coalesce(billing_result, '{}'::jsonb),
           billing_finalized_at = coalesce(billing_finalized_at, now()),
           updated_at = now()
     where id = p_job_id;
    select * into job_row from public.study_reply_jobs where id = p_job_id;
  end if;

  if job_row.billing_status = 'over_budget' then
    if p_failure_response is not null and job_row.status <> 'failed' then
      update public.study_reply_jobs
         set status = 'failed',
             response = coalesce(response, p_failure_response),
             request_payload = null,
             error_reason = 'actual_usage_exceeds_balance',
             error_message = '余额不足，请补充额度后重试',
             last_error_code = 'actual_usage_exceeds_balance',
             heartbeat_at = now(),
             finished_at = coalesce(finished_at, now()),
             updated_at = now()
       where id = p_job_id;
    end if;
    return query select * from public.study_reply_jobs where id = p_job_id;
    return;
  end if;

  if job_row.billing_status in ('not_required', 'settled')
     and job_row.status <> 'failed' then
    update public.study_reply_jobs
       set status = 'succeeded',
           response = coalesce(response, p_response),
           request_payload = null,
           error_reason = null,
           error_message = null,
           last_error_code = null,
           finalization_error = null,
           heartbeat_at = now(),
           finished_at = coalesce(finished_at, now()),
           updated_at = now()
     where id = p_job_id;
  end if;

  return query select * from public.study_reply_jobs where id = p_job_id;
end;
$$;

-- The claim RPC is the final duplicate-provider guard. A persisted result is
-- always a recovery claim, including a stale job; a stale job without a
-- result is only retryable when it never reached the provider boundary.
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
        update public.study_reply_jobs
           set billing_status = 'settled',
               billing_finalized_at = coalesce(billing_finalized_at, now()),
               updated_at = now()
         where id = p_job_id;
        select * into job_row from public.study_reply_jobs where id = p_job_id;
      elsif ledger_status = 'over_budget' then
        update public.study_reply_jobs
           set billing_status = 'over_budget',
               billing_finalized_at = coalesce(billing_finalized_at, now()),
               updated_at = now()
         where id = p_job_id;
        select * into job_row from public.study_reply_jobs where id = p_job_id;
      end if;
    end if;

    if job_row.status in ('queued', 'running', 'needs_reconcile') then
      update public.study_reply_jobs
         set status = 'running',
             started_at = coalesce(started_at, now()),
             heartbeat_at = now(),
             attempt_count = coalesce(attempt_count, 0) + 1,
             last_error_code = null,
             error_reason = null,
             error_message = null,
             finalization_error = null,
             updated_at = now()
       where id = p_job_id;
    end if;

    return query select * from public.study_reply_jobs where id = p_job_id;
    return;
  end if;

  if job_row.status = 'queued' then
    update public.study_reply_jobs
       set status = 'running',
           started_at = coalesce(started_at, now()),
           heartbeat_at = now(),
           attempt_count = coalesce(attempt_count, 0) + 1,
           last_error_code = null,
           error_reason = null,
           error_message = null,
           updated_at = now()
     where id = p_job_id;
  elsif job_row.status = 'running'
    and coalesce(job_row.heartbeat_at, job_row.started_at, job_row.updated_at) < p_stale_before then
    if job_row.provider_started_at is not null then
      update public.study_reply_jobs
         set status = 'needs_reconcile',
             error_reason = 'provider_result_unknown',
             error_message = '模型请求已经开始，但任务结果尚未确认，需要恢复账务后再继续。',
             last_error_code = 'provider_result_unknown',
             finished_at = null,
             updated_at = now()
       where id = p_job_id;
      return;
    end if;

    update public.study_reply_jobs
       set status = 'running',
           heartbeat_at = now(),
           attempt_count = coalesce(attempt_count, 0) + 1,
           last_error_code = null,
           error_reason = null,
           error_message = null,
           updated_at = now()
     where id = p_job_id;
  else
    -- needs_reconcile without a durable result must never call the provider
    -- again. A later manual/support reconciliation can inspect its ledger.
    return;
  end if;

  return query select * from public.study_reply_jobs where id = p_job_id;
end;
$$;

-- Status polling can wake either an unacknowledged queued dispatch, a stale
-- running worker, or a recovery job that already has a durable result. The
-- lease does not itself call a provider and is safe under concurrent polling.
create or replace function public.lease_study_reply_dispatch(
  p_job_id uuid,
  p_expected_status text,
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
  if p_expected_status not in ('queued', 'running', 'needs_reconcile') then
    return;
  end if;

  select * into job_row
    from public.study_reply_jobs
   where id = p_job_id
     and status = p_expected_status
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

  update public.study_reply_jobs
     set dispatch_attempt_count = coalesce(dispatch_attempt_count, 0) + 1,
         last_dispatched_at = now(),
         updated_at = now()
   where id = p_job_id;

  return query
  select p_job_id,
         coalesce(dispatch_attempt_count, 0),
         last_dispatched_at
    from public.study_reply_jobs
   where id = p_job_id;
end;
$$;

revoke all on function public.persist_study_reply_provider_result(uuid, text, text, text, text, jsonb, boolean, text, jsonb) from public, anon, authenticated;
revoke all on function public.mark_study_reply_billing_finalized(uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.record_study_reply_finalization_attempt(uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.finalize_study_reply_job(uuid, text, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.claim_study_reply_job(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.lease_study_reply_dispatch(uuid, text, integer) from public, anon, authenticated;

grant execute on function public.persist_study_reply_provider_result(uuid, text, text, text, text, jsonb, boolean, text, jsonb) to service_role;
grant execute on function public.mark_study_reply_billing_finalized(uuid, text, text, jsonb) to service_role;
grant execute on function public.record_study_reply_finalization_attempt(uuid, text, text, text) to service_role;
grant execute on function public.finalize_study_reply_job(uuid, text, jsonb, jsonb) to service_role;
grant execute on function public.claim_study_reply_job(uuid, timestamptz) to service_role;
grant execute on function public.lease_study_reply_dispatch(uuid, text, integer) to service_role;

comment on table public.study_reply_jobs is
  'Server-only slow image study reply jobs with durable provider receipts and idempotent billing finalization.';
comment on column public.study_reply_jobs.parsed_result is
  'Durable provider answer receipt. A non-null value prevents a later worker from calling the provider again.';
comment on column public.study_reply_jobs.billing_operation_id is
  'Stable idempotency marker shared by provider billing and finalization replays.';
comment on column public.study_reply_jobs.finalization_error is
  'Last durable finalization error; it does not invalidate an already persisted provider result.';

commit;
