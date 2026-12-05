-- READ ONLY. Run in the intended project's SQL Editor BEFORE the write migration.
-- Every row must be true. Catalog metadata only: no student content or credentials.
with expected_columns(name, type_oid) as (
  values ('user_id', 'uuid'::regtype), ('record_type', 'text'::regtype),
    ('local_id', 'text'::regtype), ('subject', 'text'::regtype),
    ('payload', 'jsonb'::regtype), ('deleted_at', 'timestamptz'::regtype),
    ('updated_at', 'timestamptz'::regtype), ('created_at', 'timestamptz'::regtype)
), checks as (
  select 'study_records.' || name as check_name, exists (
    select 1 from pg_catalog.pg_attribute
    where attrelid = to_regclass('public.study_records') and attname = name
      and atttypid = type_oid and not attisdropped
  ) as passed from expected_columns
  union all select 'auth.users exists', to_regclass('auth.users') is not null
  union all select 'study_backup_sync_state exists', to_regclass('public.study_backup_sync_state') is not null
  union all select 'required database roles exist', (
    select count(*) = 3 from pg_catalog.pg_roles where rolname in ('anon','authenticated','service_role')
  )
  union all select 'study_records unique identity index', exists (
    select 1 from pg_catalog.pg_index i
    where i.indrelid = to_regclass('public.study_records') and i.indisunique and i.indisvalid
      and i.indpred is null and i.indexprs is null and i.indnkeyatts = 3
      and (select array_agg(a.attname::text order by a.attname)
        from unnest(i.indkey) with ordinality k(n, pos)
        join pg_catalog.pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.n
        where k.pos <= i.indnkeyatts) = array['local_id','record_type','user_id']
  )
  union all select 'notebook type migration installed', exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = to_regclass('public.study_records') and contype = 'c' and convalidated
      and conname = 'study_records_record_type_check'
      and position('notebook' in pg_catalog.pg_get_constraintdef(oid)) > 0
  )
  union all select 'existing record limits trigger enabled', exists (
    select 1 from pg_catalog.pg_trigger where tgrelid = to_regclass('public.study_records')
      and tgname = 'study_records_enforce_limits' and tgenabled in ('O','A')
  )
)
select check_name, passed from checks order by check_name;
