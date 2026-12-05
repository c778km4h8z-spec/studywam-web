-- Run once before deploying the image-answer client; safe to rerun.
-- Temporary image processing jobs, separate from text-only cloud study backups.
create table if not exists public.study_reply_jobs (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  mode text not null check (mode in ('solve', 'explain')),
  status text not null default 'queued' check (status in ('queued', 'running', 'succeeded', 'failed')),
  request_payload jsonb,
  response jsonb,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  last_dispatched_at timestamptz,
  finished_at timestamptz
);
create unique index if not exists study_reply_one_active_per_mode
  on public.study_reply_jobs(user_id, mode) where status in ('queued', 'running');
alter table public.study_reply_jobs enable row level security;
revoke all on public.study_reply_jobs from public, anon, authenticated;
grant select, insert, update, delete on public.study_reply_jobs to service_role;
comment on table public.study_reply_jobs is 'Private temporary image answer jobs. Browser access only through authenticated Functions. Payload is removed at completion or expiry.';
