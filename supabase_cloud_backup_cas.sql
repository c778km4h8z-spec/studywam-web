-- StudyWAM cloud-backup atomic compare-and-set.
-- Run after supabase_cloud_backup.sql and supabase_notebooks.sql.
-- Repeatable, additive, and compatible with the running older Worker. This file
-- must be reviewed and applied separately before enabling the new Worker.
-- No existing record, policy, limit trigger, or P4 conversation hash is changed.
--
-- The Worker alone sanitizes and merges records (mergeNotebookAwarePush). It
-- passes the exact snapshot it read, including unrounded timestamp strings.
-- A conflict returns {"applied":false}; the Worker must reread and recompute.
--
-- The account lock serializes new RPC callers, including absent-row inserts.
-- Row locks and conditional writes also protect this RPC from older ordinary
-- writes arriving before its write. Older Workers can still overwrite records
-- after this transaction commits until those Workers are replaced.

begin;

-- Full/keyset scans use immutable ids, independently of logical edit time.
create index if not exists study_records_user_id_cursor
  on public.study_records (user_id, id);

create or replace function public.study_backup_compare_and_set(
  p_user_id uuid,
  p_record_type text,
  p_local_id text,
  p_expected jsonb,
  p_record jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  current_record public.study_records%rowtype;
  expected_absent boolean := p_expected is null or p_expected = 'null'::jsonb;
  expected_id uuid;
  expected_subject text;
  expected_payload jsonb;
  expected_deleted_at timestamptz;
  expected_updated_at timestamptz;
  expected_created_at timestamptz;
  proposed_subject text;
  proposed_deleted_at timestamptz;
  proposed_updated_at timestamptz;
  proposed_created_at timestamptz;
  affected integer;
begin
  if p_user_id is null
     or p_record_type is null
     or p_record_type not in ('mistake', 'flashcard', 'history', 'notebook')
     or p_local_id is null
     or pg_catalog.btrim(p_local_id) = ''
     or pg_catalog.char_length(p_local_id) > 256 then
    raise exception using errcode = '22023', message = 'invalid study backup identity';
  end if;

  -- Missing snapshot keys must never compare equal to explicit null values.
  -- Identity columns come exclusively from the trusted Worker arguments.
  if p_record is null
     or pg_catalog.jsonb_typeof(p_record) is distinct from 'object'
     or not (p_record ?& array['subject', 'payload', 'deleted_at', 'updated_at', 'created_at'])
     or pg_catalog.jsonb_typeof(p_record->'payload') is distinct from 'object'
     or pg_catalog.jsonb_typeof(p_record->'subject') not in ('string', 'null')
     or pg_catalog.char_length(p_record->>'subject') > 80
     or pg_catalog.jsonb_typeof(p_record->'deleted_at') not in ('string', 'null')
     or pg_catalog.jsonb_typeof(p_record->'updated_at') is distinct from 'string'
     or pg_catalog.jsonb_typeof(p_record->'created_at') is distinct from 'string' then
    raise exception using errcode = '22023', message = 'invalid study backup proposed record';
  end if;

  proposed_subject := p_record->>'subject';
  proposed_deleted_at := (p_record->>'deleted_at')::timestamptz;
  proposed_updated_at := (p_record->>'updated_at')::timestamptz;
  proposed_created_at := (p_record->>'created_at')::timestamptz;
  if not pg_catalog.isfinite(proposed_updated_at)
     or not pg_catalog.isfinite(proposed_created_at)
     or (proposed_deleted_at is not null and not pg_catalog.isfinite(proposed_deleted_at)) then
    raise exception using errcode = '22023', message = 'invalid study backup proposed timestamp';
  end if;

  if not expected_absent then
    if pg_catalog.jsonb_typeof(p_expected) is distinct from 'object'
       or not (p_expected ?& array['id', 'subject', 'payload', 'deleted_at', 'updated_at', 'created_at'])
       or pg_catalog.jsonb_typeof(p_expected->'id') is distinct from 'string'
       or pg_catalog.jsonb_typeof(p_expected->'subject') not in ('string', 'null')
       or pg_catalog.jsonb_typeof(p_expected->'deleted_at') not in ('string', 'null')
       or pg_catalog.jsonb_typeof(p_expected->'updated_at') is distinct from 'string'
       or pg_catalog.jsonb_typeof(p_expected->'created_at') is distinct from 'string' then
      raise exception using errcode = '22023', message = 'invalid study backup expected snapshot';
    end if;
    expected_id := (p_expected->>'id')::uuid;
    expected_subject := p_expected->>'subject';
    expected_payload := p_expected->'payload';
    expected_deleted_at := (p_expected->>'deleted_at')::timestamptz;
    expected_updated_at := (p_expected->>'updated_at')::timestamptz;
    expected_created_at := (p_expected->>'created_at')::timestamptz;
    if not pg_catalog.isfinite(expected_updated_at)
       or not pg_catalog.isfinite(expected_created_at)
       or (expected_deleted_at is not null and not pg_catalog.isfinite(expected_deleted_at)) then
      raise exception using errcode = '22023', message = 'invalid study backup expected timestamp';
    end if;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('study-backup:' || p_user_id::text, 0)
  );
  select record.* into current_record
    from public.study_records as record
    where record.user_id = p_user_id
      and record.record_type = p_record_type
      and record.local_id = p_local_id
    for update;

  if expected_absent then
    if found then
      return pg_catalog.jsonb_build_object('applied', false);
    end if;
    insert into public.study_records (
      user_id, record_type, local_id, subject, payload, deleted_at, updated_at, created_at
    ) values (
      p_user_id, p_record_type, p_local_id, proposed_subject, p_record->'payload',
      proposed_deleted_at, proposed_updated_at, proposed_created_at
    ) on conflict (user_id, record_type, local_id) do nothing;
  else
    if not found
       or current_record.id is distinct from expected_id
       or current_record.subject is distinct from expected_subject
       or current_record.payload is distinct from expected_payload
       or current_record.deleted_at is distinct from expected_deleted_at
       or current_record.updated_at is distinct from expected_updated_at
       or current_record.created_at is distinct from expected_created_at then
      return pg_catalog.jsonb_build_object('applied', false);
    end if;
    update public.study_records as record
      set subject = proposed_subject,
          payload = p_record->'payload',
          deleted_at = proposed_deleted_at,
          updated_at = proposed_updated_at,
          created_at = proposed_created_at
      where record.user_id = p_user_id
        and record.record_type = p_record_type
        and record.local_id = p_local_id
        and record.id = expected_id
        and record.subject is not distinct from expected_subject
        and record.payload is not distinct from expected_payload
        and record.deleted_at is not distinct from expected_deleted_at
        and record.updated_at is not distinct from expected_updated_at
        and record.created_at is not distinct from expected_created_at;
  end if;

  get diagnostics affected = row_count;
  return pg_catalog.jsonb_build_object('applied', affected = 1);
end;
$function$;

revoke all on function public.study_backup_compare_and_set(uuid, text, text, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.study_backup_compare_and_set(uuid, text, text, jsonb, jsonb)
  to service_role;

comment on function public.study_backup_compare_and_set(uuid, text, text, jsonb, jsonb) is
  'Service-role-only atomic full-snapshot CAS for sanitized summary backups. No merge or P4 hash changes.';

-- History retention must use the same account lock as CAS writes. Keeping the
-- ranking and tombstone update in one statement avoids pruning an old page of
-- ids after a newer reply was written. Full-snapshot predicates additionally
-- skip a row if a legacy ordinary writer changed it during this statement.
create or replace function public.study_backup_prune_history(
  p_user_id uuid,
  p_deleted_at timestamptz
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  affected integer;
begin
  if p_user_id is null or p_deleted_at is null or not pg_catalog.isfinite(p_deleted_at) then
    raise exception using errcode = '22023', message = 'invalid study backup history prune arguments';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('study-backup:' || p_user_id::text, 0)
  );
  with ranked as (
    select record.id, record.subject, record.payload, record.deleted_at, record.updated_at, record.created_at,
      pg_catalog.row_number() over (order by record.updated_at desc, record.id desc) as position
    from public.study_records as record
    where record.user_id = p_user_id and record.record_type = 'history' and record.deleted_at is null
  )
  update public.study_records as record
    set subject = null, payload = '{}'::jsonb,
        -- Browser comparisons use millisecond Date values and strict >. A
        -- future device clock must not make this server tombstone look older,
        -- or equal after rounding, than the record it deletes.
        deleted_at = greatest(p_deleted_at, pg_catalog.date_trunc('milliseconds', ranked.updated_at) + interval '1 millisecond'),
        updated_at = greatest(p_deleted_at, pg_catalog.date_trunc('milliseconds', ranked.updated_at) + interval '1 millisecond')
    from ranked
    where ranked.position > 30
      and record.user_id = p_user_id
      and record.record_type = 'history'
      and record.id = ranked.id
      and record.subject is not distinct from ranked.subject
      and record.payload is not distinct from ranked.payload
      and record.deleted_at is not distinct from ranked.deleted_at
      and record.updated_at is not distinct from ranked.updated_at
      and record.created_at is not distinct from ranked.created_at;
  get diagnostics affected = row_count;
  return affected;
end;
$function$;

revoke all on function public.study_backup_prune_history(uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.study_backup_prune_history(uuid, timestamptz)
  to service_role;

comment on function public.study_backup_prune_history(uuid, timestamptz) is
  'Service-role-only atomic retention of the 30 newest active summary history records using the backup account lock.';

commit;
