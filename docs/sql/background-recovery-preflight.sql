-- Read-only checks BEFORE supabase_study_reply_background.sql.
-- Run with a trusted database operator connection. No model calls or writes.
-- Every row named check_name must have ok=true before applying the migration.
-- Other result sets are metadata/counts for the operator; no question bodies,
-- answers, image bytes, user IDs, credentials, or reservation keys are read out.
begin transaction read only;

select 'read_only_transaction' as check_name,
       current_setting('transaction_read_only') = 'on' as ok;

select 'prerequisite_tables' as check_name,
       to_regclass('public.study_reply_jobs') is not null
       and to_regclass('public.token_usage_ledger') is not null
       and to_regclass('auth.users') is not null as ok;

with required(name) as (values
  ('id'), ('user_id'), ('mode'), ('status'), ('request_payload'), ('response'),
  ('attempt_count'), ('billing_operation_id'), ('billing_status'),
  ('reservation_key'), ('reserved_credits'), ('provider'), ('provider_model'),
  ('provider_started_at'), ('provider_completed_at'), ('provider_usage'),
  ('parsed_result'), ('result_persisted_at'), ('heartbeat_at'), ('created_at'),
  ('updated_at'), ('finished_at')
)
select 'receipt_and_fencing_columns' as check_name,
       count(a.attname) = count(*) as ok,
       array_agg(required.name order by required.name) filter (where a.attname is null) as missing_columns
  from required
  left join pg_catalog.pg_attribute a
    on a.attrelid = to_regclass('public.study_reply_jobs')
   and a.attname = required.name and a.attnum > 0 and not a.attisdropped;

with required(signature) as (values
  ('public.claim_study_reply_job(uuid,timestamptz)'),
  ('public.persist_study_reply_provider_result(uuid,text,integer,text,text,text,jsonb,boolean,text,jsonb)'),
  ('public.mark_study_reply_billing_finalized(uuid,text,integer,text,jsonb)'),
  ('public.finalize_study_reply_job(uuid,text,integer,jsonb,jsonb)'),
  ('public.lease_study_reply_dispatch(uuid,text,integer,integer)'),
  ('public.release_study_reply_token_usage_if_owner(uuid,integer,uuid,text,text)')
)
select 'fenced_rpc:' || signature as check_name,
       p.oid is not null and p.prosecdef
       and exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) c
                    where c in ('search_path=', 'search_path=""'))
       and has_function_privilege('service_role', p.oid, 'EXECUTE')
       and not has_function_privilege('anon', p.oid, 'EXECUTE')
       and not has_function_privilege('authenticated', p.oid, 'EXECUTE') as ok
  from required left join pg_catalog.pg_proc p on p.oid = to_regprocedure(signature);

select 'private_job_table' as check_name,
       c.relrowsecurity
       and has_table_privilege('service_role', c.oid, 'SELECT')
       and has_table_privilege('service_role', c.oid, 'INSERT')
       and has_table_privilege('service_role', c.oid, 'UPDATE')
       and has_table_privilege('service_role', c.oid, 'DELETE')
       and not has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE')
       and not has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE')
       and not has_any_column_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE')
       and not has_any_column_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE') as ok
  from pg_catalog.pg_class c where c.oid = to_regclass('public.study_reply_jobs');

select 'physical_one_active_per_mode' as check_name,
       coalesce(i.indisunique and i.indisvalid and i.indisready
         and pg_get_indexdef(i.indexrelid) like '%(user_id, mode)%'
         and pg_get_expr(i.indpred, i.indrelid) like '%queued%'
         and pg_get_expr(i.indpred, i.indrelid) like '%running%'
         and pg_get_expr(i.indpred, i.indrelid) like '%needs_reconcile%', false) as ok,
       pg_get_indexdef(i.indexrelid) as index_definition
  from (select to_regclass('public.study_reply_one_active_per_mode') as oid) expected
  left join pg_catalog.pg_index i on i.indexrelid = expected.oid;

select conname, convalidated, pg_get_constraintdef(oid) as constraint_definition
  from pg_catalog.pg_constraint
 where conrelid = to_regclass('public.study_reply_jobs')
   and conname in ('study_reply_jobs_mode_check', 'study_reply_jobs_status_check');

select mode, status, billing_status, count(*) as job_count,
       count(*) filter (where provider_started_at is not null) as provider_started_count,
       count(*) filter (where result_persisted_at is not null) as receipt_count
  from public.study_reply_jobs group by mode, status, billing_status
 order by mode, status, billing_status;

with owned_groups as (
  select user_id, mode, count(*) as active_count from public.study_reply_jobs
   where status in ('queued', 'running', 'needs_reconcile') group by user_id, mode
)
select 'no_duplicate_active_owner_mode_groups' as check_name,
       count(*) filter (where active_count > 1) = 0 as ok,
       count(*) as active_owner_mode_groups, coalesce(max(active_count), 0) as max_active_per_group
  from owned_groups;

rollback;
