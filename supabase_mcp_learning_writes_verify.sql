-- READ ONLY. Run AFTER the write migration. Every row must be true.
-- No RPC is invoked, no test record is created, no student data is selected.
with objects as (
  select to_regclass('public.study_mcp_learning_writes') as receipt_table,
    to_regprocedure('public.write_mcp_learning_state(uuid,text,text,text,jsonb)') as rpc
), roles(name) as (values ('anon'),('authenticated'),('service_role')),
checks as (
  select 'receipt table exists' as check_name, receipt_table is not null as passed from objects
  union all select 'RPC exists', rpc is not null from objects
  union all select 'receipt RLS enabled, no force', exists (
    select 1 from pg_catalog.pg_class c, objects o
    where c.oid = o.receipt_table and c.relrowsecurity and not c.relforcerowsecurity
  )
  union all select 'no receipt browser policies', receipt_table is not null and not exists (
    select 1 from pg_catalog.pg_policy where polrelid = receipt_table
  ) from objects
  union all select 'receipt account deletion cascades', exists (
    select 1 from pg_catalog.pg_constraint c, objects o
    where c.conrelid = o.receipt_table and c.contype = 'f' and c.confdeltype = 'c'
      and c.confrelid = to_regclass('auth.users')
      and pg_catalog.pg_get_constraintdef(c.oid) like 'FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE%'
  )
  union all select 'receipt identity primary key', exists (
    select 1 from pg_catalog.pg_constraint c, objects o
    where c.conrelid = o.receipt_table and c.contype = 'p'
      and pg_catalog.pg_get_constraintdef(c.oid) = 'PRIMARY KEY (user_id, operation_id)'
  )
  union all select 'RPC definer and empty search_path', exists (
    select 1 from pg_catalog.pg_proc p, objects o where p.oid = o.rpc and p.prosecdef
      and p.proconfig && array['search_path=""','search_path=']
  )
  union all select 'RPC owner is trusted and can access receipts', exists (
    select 1 from pg_catalog.pg_proc p join pg_catalog.pg_roles r on r.oid = p.proowner, objects o
    where p.oid = o.rpc and r.rolname not in ('anon','authenticated','service_role')
      and has_table_privilege(r.oid,o.receipt_table,'SELECT')
      and has_table_privilege(r.oid,o.receipt_table,'INSERT')
  )
  union all select 'PUBLIC cannot execute RPC', rpc is not null and not exists (
    select 1 from pg_catalog.pg_proc p,
      lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
    where p.oid = rpc and acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
  ) from objects
  union all select roles.name || ' receipt table and columns denied',
    case when receipt_table is not null and to_regrole(roles.name) is not null then
      not has_table_privilege(roles.name,receipt_table,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      and not has_any_column_privilege(roles.name,receipt_table,'SELECT,INSERT,UPDATE,REFERENCES')
    else false end from objects cross join roles
  union all select roles.name || ' RPC execute as expected',
    case when rpc is not null and to_regrole(roles.name) is not null then
      has_function_privilege(roles.name,rpc,'EXECUTE') = (roles.name = 'service_role')
    else false end from objects cross join roles
)
select check_name, passed from checks order by check_name;
