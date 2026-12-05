-- StudyWAM: asynchronous batch_check jobs
--
-- Run this after supabase_deepseek_token_billing.sql. The table is server-only:
-- browser clients never receive direct table permissions, and the Netlify
-- functions always scope status reads by the authenticated user_id.

begin;

create table if not exists public.batch_check_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  -- Free/local-unlimited product modes do not create a token ledger row, so
  -- this is nullable for those jobs. Paid DeepSeek jobs always set it.
  reservation_key text references public.token_usage_ledger(reservation_key),
  status text not null default 'queued'
    check (status in ('queued', 'running', 'succeeded', 'failed', 'needs_reconcile')),
  request_payload jsonb not null,
  result jsonb,
  error_reason text,
  error_message text,
  last_error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  heartbeat_at timestamptz,
  provider_started_at timestamptz,
  provider_completed_at timestamptz,
  dispatch_attempt_count integer not null default 0 check (dispatch_attempt_count >= 0),
  last_dispatched_at timestamptz
);

create index if not exists batch_check_jobs_user_created_idx
  on public.batch_check_jobs (user_id, created_at desc);

create index if not exists batch_check_jobs_status_heartbeat_idx
  on public.batch_check_jobs (status, heartbeat_at);

alter table public.batch_check_jobs enable row level security;
revoke all on public.batch_check_jobs from public, anon, authenticated;
grant select, insert, update on table public.batch_check_jobs to service_role;

-- The row lock makes the worker claim idempotent. A fresh queued job, or a
-- stale running job that never reached the provider, can be claimed exactly
-- once. A stale job that did reach the provider is moved to needs_reconcile;
-- it is never sent to the provider a second time blindly.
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
begin
  select *
    into job_row
    from public.batch_check_jobs
   where id = p_job_id
   for update;

  if not found then
    return;
  end if;

  if job_row.status = 'queued' then
    update public.batch_check_jobs
       set status = 'running',
           started_at = coalesce(started_at, now()),
           heartbeat_at = now(),
           attempt_count = coalesce(attempt_count, 0) + 1,
           last_error_code = null,
           updated_at = now()
     where id = p_job_id;
  elsif job_row.status = 'running'
    and coalesce(job_row.heartbeat_at, job_row.started_at, job_row.updated_at) < p_stale_before then
    if job_row.provider_started_at is not null then
      update public.batch_check_jobs
         set status = 'needs_reconcile',
             error_reason = 'provider_result_unknown',
             error_message = '模型请求已经开始，但任务结果尚未确认，需要恢复账务后再继续。',
             last_error_code = 'provider_result_unknown',
             finished_at = now(),
             updated_at = now()
       where id = p_job_id;
      return;
    end if;

    update public.batch_check_jobs
       set status = 'running',
           heartbeat_at = now(),
           attempt_count = coalesce(attempt_count, 0) + 1,
           last_error_code = null,
           error_reason = null,
           error_message = null,
           updated_at = now()
     where id = p_job_id;
  else
    -- Another worker owns this job, or it is already terminal.
    return;
  end if;

  select *
    into job_row
    from public.batch_check_jobs
   where id = p_job_id;
  return next job_row;
end;
$$;

revoke all on function public.claim_batch_check_job(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.claim_batch_check_job(uuid, timestamptz) to service_role;

-- Status polling uses this short lease to safely re-dispatch an uncertain
-- submit or a stale worker. The worker claim above remains the final guard
-- against duplicate provider calls.
create or replace function public.lease_batch_check_dispatch(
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
  job_row public.batch_check_jobs%rowtype;
begin
  if p_expected_status not in ('queued', 'running') then
    return;
  end if;

  select *
    into job_row
    from public.batch_check_jobs
   where id = p_job_id
     and status = p_expected_status
   for update;

  if not found then
    return;
  end if;

  if job_row.last_dispatched_at is not null
    and job_row.last_dispatched_at > now() - make_interval(secs => greatest(coalesce(p_min_interval_seconds, 0), 0)) then
    return;
  end if;

  update public.batch_check_jobs
     set dispatch_attempt_count = coalesce(dispatch_attempt_count, 0) + 1,
         last_dispatched_at = now(),
         updated_at = now()
   where id = p_job_id;

  return query
  select p_job_id,
         coalesce(dispatch_attempt_count, 0),
         last_dispatched_at
    from public.batch_check_jobs
   where id = p_job_id;
end;
$$;

revoke all on function public.lease_batch_check_dispatch(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.lease_batch_check_dispatch(uuid, text, integer) to service_role;

comment on table public.batch_check_jobs is
  'Server-only asynchronous batch_check tasks. request_payload may contain compressed base64 study images.';

commit;
