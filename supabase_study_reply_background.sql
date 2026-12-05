-- StudyWAM: durable text/chat/image replies and cancellation intents.
-- Apply ONLY after study_reply_jobs, durable receipts and CF-JOB-001 fencing.
-- This file is reviewed and tested locally; production execution is separate.
-- Additive schema and new RPC names preserve the currently deployed worker.
begin;

alter table public.study_reply_jobs
  add column if not exists request_hash text,
  add column if not exists cancel_requested_at timestamptz,
  add column if not exists progress_text text,
  add column if not exists progress_search jsonb,
  add column if not exists progress_revision integer not null default 0,
  add column if not exists thinking_started_at timestamptz,
  add column if not exists result_expired_at timestamptz;

alter table public.study_reply_jobs drop constraint if exists study_reply_jobs_mode_check;
alter table public.study_reply_jobs add constraint study_reply_jobs_mode_check
  check (mode in ('solve', 'explain', 'chat'));

-- Keep the physical one-active-executor guard. A running cancellation only
-- suppresses delivery and must not permit Stop loops to multiply providers.
drop index if exists public.study_reply_one_active_per_mode;
create unique index study_reply_one_active_per_mode
  on public.study_reply_jobs(user_id, mode)
  where status in ('queued', 'running', 'needs_reconcile');

-- The same row lock used by claim serializes cancellation with admission and
-- execution. An absent job becomes a small tombstone: a late POST with that ID
-- must observe cancellation instead of starting a new paid request.
create or replace function public.cancel_study_reply_job(
  p_job_id uuid,
  p_user_id uuid,
  p_mode text,
  p_response jsonb
)
returns setof public.study_reply_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  job_row public.study_reply_jobs%rowtype;
begin
  if p_mode not in ('solve', 'explain', 'chat') or p_response is null then return; end if;
  insert into public.study_reply_jobs(id, user_id, mode, status,
    billing_operation_id, billing_status, cancel_requested_at, response,
    error_reason, last_error_code, finished_at)
  values(p_job_id, p_user_id, p_mode, 'failed', p_job_id::text,
    'not_required', now(), p_response, 'study_job_cancelled',
    'study_job_cancelled', now())
  on conflict(id) do nothing;

  select * into job_row from public.study_reply_jobs
    where id = p_job_id and user_id = p_user_id for update;
  if not found then return; end if;

  update public.study_reply_jobs as job_update
    set cancel_requested_at = coalesce(job_update.cancel_requested_at, now()),
        status = case when job_row.status = 'queued' then 'failed' else job_update.status end,
        billing_status = case when job_row.status = 'queued' and job_row.reservation_key is null
          then 'not_required' else job_update.billing_status end,
        request_payload = case when job_row.status = 'queued' then null else job_update.request_payload end,
        response = case when job_row.status = 'queued' then p_response else job_update.response end,
        error_reason = case when job_row.status = 'queued' then 'study_job_cancelled' else job_update.error_reason end,
        last_error_code = case when job_row.status = 'queued' then 'study_job_cancelled' else job_update.last_error_code end,
        finished_at = case when job_row.status = 'queued' then coalesce(job_update.finished_at, now()) else job_update.finished_at end,
        updated_at = now()
    where job_update.id = p_job_id and job_update.user_id = p_user_id;
  return query select * from public.study_reply_jobs where id = p_job_id and user_id = p_user_id;
end;
$$;

-- A cancel arriving before this atomic boundary denies a provider call while
-- retaining the execution epoch so the original reservation can be released.
-- A cancel arriving afterwards suppresses delivery; result persistence and
-- settlement remain fenced and idempotent under the existing RPC contract.
create or replace function public.begin_study_reply_provider(
  p_job_id uuid,
  p_user_id uuid,
  p_execution_attempt integer,
  p_provider text,
  p_provider_model text
)
returns setof public.study_reply_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  job_row public.study_reply_jobs%rowtype;
begin
  select * into job_row from public.study_reply_jobs
    where id = p_job_id and user_id = p_user_id
      and attempt_count = p_execution_attempt and status = 'running'
      and provider_started_at is null for update;
  if not found then return; end if;
  if job_row.cancel_requested_at is not null then
    return query select * from public.study_reply_jobs where id = p_job_id;
    return;
  end if;
  update public.study_reply_jobs
    set provider = p_provider, provider_model = p_provider_model,
        provider_started_at = now(), heartbeat_at = now(), updated_at = now(),
        last_error_code = null, error_reason = null, error_message = null
    where id = p_job_id and attempt_count = p_execution_attempt and status = 'running';
  return query select * from public.study_reply_jobs where id = p_job_id;
end;
$$;

alter table public.study_reply_jobs enable row level security;
revoke all on public.study_reply_jobs from public, anon, authenticated;
grant select, insert, update, delete on public.study_reply_jobs to service_role;
revoke all on function public.cancel_study_reply_job(uuid, uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.begin_study_reply_provider(uuid, uuid, integer, text, text) from public, anon, authenticated;
grant execute on function public.cancel_study_reply_job(uuid, uuid, text, jsonb) to service_role;
grant execute on function public.begin_study_reply_provider(uuid, uuid, integer, text, text) to service_role;

comment on column public.study_reply_jobs.request_hash is
  'Immutable canonical input digest for opt-in durable replies; persists after the request payload is removed.';
comment on column public.study_reply_jobs.cancel_requested_at is
  'Owner-authenticated cancellation intent. Suppresses delivery without inventing a refund or repeating a provider call. Tombstones survive routine cleanup.';
comment on column public.study_reply_jobs.progress_text is
  'Best-effort visible answer prefix for read-only foreground observers. Final parsed_result is the complete authoritative receipt.';
comment on column public.study_reply_jobs.progress_search is
  'Best-effort allowlisted public search status/citation metadata for durable observers; no snippets, queries or provider content.';
comment on column public.study_reply_jobs.result_expired_at is
  'Answer/input body was removed after its seven-day recovery window. A nonterminal parsed_result stub keeps provider replay fenced until original billing resolves.';
commit;
