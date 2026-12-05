-- StudyWAM cloud-backup database migration
--
-- Run this file manually in the Supabase SQL Editor.
-- It is intentionally safe to run again after a partial run, but it does not
-- delete or rewrite existing study data.
--
-- Images are not stored here. The application must send text/metadata only;
-- the backend will sanitize payloads before writing them.

begin;

create table if not exists public.study_records (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users(id) on delete cascade,
  record_type   text not null check (record_type in ('mistake', 'flashcard', 'history')),
  local_id      text not null,
  subject       text,
  payload       jsonb not null,
  deleted_at    timestamptz,
  updated_at    timestamptz not null default now(),
  created_at    timestamptz not null default now()
);

-- Keep reruns compatible with a table created from an earlier draft of this
-- migration, where the tombstone column did not exist yet.
alter table public.study_records
  add column if not exists deleted_at timestamptz;

create unique index if not exists study_records_user_local
  on public.study_records (user_id, record_type, local_id);

create index if not exists study_records_user_updated
  on public.study_records (user_id, updated_at desc);

comment on table public.study_records is
  'Local-first StudyWAM records replicated as sanitized cloud backups.';

comment on column public.study_records.local_id is
  'Stable identifier from the local browser store; unique per user and record type.';

comment on column public.study_records.payload is
  'Sanitized record JSON. It must not contain image binary data or data URLs.';

comment on column public.study_records.deleted_at is
  'Non-null means the local record was deleted. Tombstones prevent deleted records reappearing on another device.';

comment on column public.study_records.updated_at is
  'Logical record modification time used for conflict resolution; it is not a server receipt time.';

-- This small table lets the status endpoint report a real sync completion time
-- instead of guessing from the newest record timestamp.
create table if not exists public.study_backup_sync_state (
  user_id       uuid primary key references auth.users(id) on delete cascade,
  last_sync_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

comment on table public.study_backup_sync_state is
  'Per-user cloud-backup synchronization status.';

-- Enforce the two storage guardrails in the database as a final safety net:
--   * each user may have at most 5,000 rows of each type;
--   * a serialized JSONB payload may be at most 100 KiB.
-- Tombstones count toward the limit so repeated deletes cannot grow storage
-- without bound. The backend still performs the same validation before write.
create or replace function public.enforce_study_record_limits()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  payload_bytes integer;
  key_exists boolean;
  type_count integer;
begin
  payload_bytes := pg_catalog.octet_length(new.payload::text);

  if payload_bytes > 100 * 1024 then
    raise exception using
      errcode = '22023',
      message = 'study_records payload exceeds 100 KiB';
  end if;

  -- A record identity must remain stable. Conflict resolution updates the
  -- payload/timestamps, never (user_id, record_type, local_id).
  if tg_op = 'UPDATE' then
    if new.user_id is distinct from old.user_id
       or new.record_type is distinct from old.record_type
       or new.local_id is distinct from old.local_id then
      raise exception using
        errcode = '22000',
        message = 'study_records identity columns are immutable';
    end if;

    return new;
  end if;

  -- Serialize the count check for one user/type pair. This prevents two
  -- concurrent first-time inserts from both passing the 5,000-row limit.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      new.user_id::text || ':' || new.record_type,
      0
    )
  );

  select exists (
    select 1
    from public.study_records as existing
    where existing.user_id = new.user_id
      and existing.record_type = new.record_type
      and existing.local_id = new.local_id
  )
  into key_exists;

  -- An upsert for an existing local_id is an update in disguise and must be
  -- allowed even when this user/type is already at the row limit.
  if not key_exists then
    select count(*)
    from public.study_records as existing
    where existing.user_id = new.user_id
      and existing.record_type = new.record_type
    into type_count;

    if type_count >= 5000 then
      raise exception using
        errcode = '23514',
        message = 'study_records per-user record limit reached',
        detail = 'A user may store at most 5,000 records of each type.';
    end if;
  end if;

  return new;
end;
$function$;

drop trigger if exists study_records_enforce_limits on public.study_records;

create trigger study_records_enforce_limits
before insert or update on public.study_records
for each row
execute function public.enforce_study_record_limits();

-- Row-level security remains enabled even though the production sync endpoint
-- uses the server-side Supabase client. These policies also protect any future
-- direct client access to the table.
alter table public.study_records enable row level security;
alter table public.study_backup_sync_state enable row level security;

drop policy if exists study_records_select_own on public.study_records;
create policy study_records_select_own
  on public.study_records
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists study_records_insert_own on public.study_records;
create policy study_records_insert_own
  on public.study_records
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists study_records_update_own on public.study_records;
create policy study_records_update_own
  on public.study_records
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists study_records_delete_own on public.study_records;
create policy study_records_delete_own
  on public.study_records
  for delete
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists study_backup_sync_state_select_own on public.study_backup_sync_state;
create policy study_backup_sync_state_select_own
  on public.study_backup_sync_state
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists study_backup_sync_state_insert_own on public.study_backup_sync_state;
create policy study_backup_sync_state_insert_own
  on public.study_backup_sync_state
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists study_backup_sync_state_update_own on public.study_backup_sync_state;
create policy study_backup_sync_state_update_own
  on public.study_backup_sync_state
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists study_backup_sync_state_delete_own on public.study_backup_sync_state;
create policy study_backup_sync_state_delete_own
  on public.study_backup_sync_state
  for delete
  to authenticated
  using ((select auth.uid()) = user_id);

revoke all on table public.study_records from anon;
-- Browser clients may read their own sanitized backup rows, but all writes must
-- go through the server-side cloud-backup Function.
revoke all on table public.study_records from authenticated;
grant select on table public.study_records to authenticated;
grant select, insert, update, delete on table public.study_records to service_role;

revoke all on table public.study_backup_sync_state from anon;
revoke all on table public.study_backup_sync_state from authenticated;
grant select on table public.study_backup_sync_state to authenticated;
grant select, insert, update, delete on table public.study_backup_sync_state to service_role;

commit;
