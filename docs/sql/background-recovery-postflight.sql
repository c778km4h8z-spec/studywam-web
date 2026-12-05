-- Read-only checks AFTER supabase_study_reply_background.sql.
-- Expected migration SHA256:
-- ad441a99bbe2861d5edcb53fd2f8cbf6ee63d707d285fcbbf26db7ed1f5da149
-- Every row named check_name must have ok=true. No question or answer body is
-- selected. rollback_safe must be true BEFORE replacing the durable consumer
-- with an older Worker; these SQL counts cannot prove the external Queue empty.
begin transaction read only;

select 'read_only_transaction' as check_name,
       current_setting('transaction_read_only') = 'on' as ok;

with required(name, expected_type, expected_nullable, expected_default) as (values
  ('request_hash', 'text', true, null::text),
  ('cancel_requested_at', 'timestamp with time zone', true, null::text),
  ('progress_text', 'text', true, null::text),
  ('progress_search', 'jsonb', true, null::text),
  ('progress_revision', 'integer', false, '0'),
  ('thinking_started_at', 'timestamp with time zone', true, null::text),
  ('result_expired_at', 'timestamp with time zone', true, null::text)
)
select 'background_column:' || required.name as check_name,
       coalesce(a.attname is not null
         and format_type(a.atttypid, a.atttypmod) = required.expected_type
         and (not a.attnotnull) = required.expected_nullable
         and pg_get_expr(d.adbin, d.adrelid) is not distinct from required.expected_default, false) as ok,
       format_type(a.atttypid, a.atttypmod) as actual_type,
       not a.attnotnull as actual_nullable, pg_get_expr(d.adbin, d.adrelid) as actual_default
  from required left join pg_catalog.pg_attribute a
    on a.attrelid = to_regclass('public.study_reply_jobs')
   and a.attname = required.name and a.attnum > 0 and not a.attisdropped
  left join pg_catalog.pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum;

with required(signature) as (values
  ('public.cancel_study_reply_job(uuid,uuid,text,jsonb)'),
  ('public.begin_study_reply_provider(uuid,uuid,integer,text,text)')
)
select 'background_rpc:' || signature as check_name,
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
         and pg_get_expr(i.indpred, i.indrelid) like '%needs_reconcile%'
         and pg_get_expr(i.indpred, i.indrelid) not like '%cancel_requested_at%', false) as ok,
       pg_get_indexdef(i.indexrelid) as index_definition
  from (select to_regclass('public.study_reply_one_active_per_mode') as oid) expected
  left join pg_catalog.pg_index i on i.indexrelid = expected.oid;

select 'three_study_modes' as check_name,
       coalesce(c.convalidated
         and pg_get_constraintdef(c.oid) like '%solve%'
         and pg_get_constraintdef(c.oid) like '%explain%'
         and pg_get_constraintdef(c.oid) like '%chat%', false) as ok,
       pg_get_constraintdef(c.oid) as constraint_definition
  from (select to_regclass('public.study_reply_jobs') as oid) expected
  left join pg_catalog.pg_constraint c on c.conrelid = expected.oid and c.conname = 'study_reply_jobs_mode_check';

select 'account_deletion_cascades_jobs' as check_name,
       exists (select 1 from pg_catalog.pg_constraint c
                 join pg_catalog.pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
                where c.conrelid = to_regclass('public.study_reply_jobs') and c.contype = 'f'
                  and a.attname = 'user_id'
                  and c.confrelid = to_regclass('auth.users') and c.confdeltype = 'c') as ok;

select mode, status, billing_status, count(*) as job_count,
       count(*) filter (where request_hash is not null) as durable_count,
       count(*) filter (where cancel_requested_at is not null) as cancelled_count,
       count(*) filter (where result_expired_at is not null) as expired_count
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

-- Diagnostic deployment gate, not a migration failure: a running new version
-- normally has active jobs. Pause new admission via an authorized release,
-- drain/reconcile its Queue and rerun this before an older-consumer rollback.
select count(*) filter (where request_hash is not null
                          and status in ('queued', 'running', 'needs_reconcile')) as durable_active_jobs,
       count(*) filter (where request_hash is not null and billing_status = 'pending') as durable_pending_billing_jobs,
       count(*) filter (where request_hash is not null
                          and (status in ('queued', 'running', 'needs_reconcile') or billing_status = 'pending')) = 0 as rollback_safe
  from public.study_reply_jobs;

rollback;
