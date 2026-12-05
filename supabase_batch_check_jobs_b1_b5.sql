-- StudyWAM: B1-B5 repair migration for existing batch_check_jobs tables
--
-- Run this once in Supabase SQL Editor after supabase_batch_check_jobs.sql.
-- It is idempotent and only changes the server-side job table/RPCs. It does
-- not grant browser access and does not touch token ledger rows.

begin;

alter table public.batch_check_jobs
  add column if not exists last_error_code text,
  add column if not exists attempt_count integer not null default 0,
  add column if not exists heartbeat_at timestamptz,
  add column if not exists provider_started_at timestamptz,
  add column if not exists provider_completed_at timestamptz,
  add column if not exists dispatch_attempt_count integer not null default 0,
  add column if not exists last_dispatched_at timestamptz;

alter table public.batch_check_jobs
  alter column attempt_count set default 0,
  alter column dispatch_attempt_count set default 0;

update public.batch_check_jobs
   set attempt_count = coalesce(attempt_count, 0),
       dispatch_attempt_count = coalesce(dispatch_attempt_count, 0)
 where attempt_count is null
    or dispatch_attempt_count is null;

do $$
begin
  alter table public.batch_check_jobs
    drop constraint if exists batch_check_jobs_status_check;
  alter table public.batch_check_jobs
    add constraint batch_check_jobs_status_check
    check (status in ('queued', 'running', 'succeeded', 'failed', 'needs_reconcile'));
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  alter table public.batch_check_jobs
    add constraint batch_check_jobs_attempt_count_check check (attempt_count >= 0);
exception
  when duplicate_object then null;
end;
$$;

do $$
begin
  alter table public.batch_check_jobs
    add constraint batch_check_jobs_dispatch_attempt_count_check check (dispatch_attempt_count >= 0);
exception
  when duplicate_object then null;
end;
$$;

create index if not exists batch_check_jobs_status_heartbeat_idx
  on public.batch_check_jobs (status, heartbeat_at);

alter table public.batch_check_jobs enable row level security;
revoke all on public.batch_check_jobs from public, anon, authenticated;
grant select, insert, update on table public.batch_check_jobs to service_role;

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
  'Server-only asynchronous batch_check tasks with worker/provider lifecycle markers.';

commit;
