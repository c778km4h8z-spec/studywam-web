-- StudyWAM: explicit service_role table permissions
--
-- Run this after the other Supabase migrations, especially
-- supabase_deepseek_token_billing.sql. It is safe to run repeatedly and does
-- not change rows, policies, or browser-facing permissions. This standalone
-- repair migration is for projects that already ran the original scripts
-- before the explicit service_role grants were added.

begin;

-- Account, order, and entitlement tables used by Netlify Functions. Payment
-- order state changes go through the protected state-machine RPCs; keep only
-- the read grant here so rerunning this repair script cannot reopen direct
-- payment-table writes after the tightening migration.
grant select on table public.profiles to service_role;
grant select on table public.admin_users to service_role;
grant select on table public.payment_orders to service_role;
grant select, insert, update on table public.usage_entitlements to service_role;

-- Private product-mode configuration used by the admin endpoint.
grant select, insert, update on table public.app_settings to service_role;

-- Cloud backup tables are read and written by the server-side backup endpoint.
grant select, insert, update, delete on table public.study_records to service_role;
grant select, insert, update, delete on table public.study_backup_sync_state to service_role;

-- The token ledger is server-only and is used by the reserve/provider-started/settle/release
-- billing path. Browser roles remain denied by its migration's RLS grants.
grant select, insert, update on table public.token_usage_ledger to service_role;

commit;

select table_name, privilege_type
from information_schema.role_table_grants
where grantee = 'service_role'
  and table_schema = 'public'
  and table_name in (
    'profiles',
    'admin_users',
    'payment_orders',
    'usage_entitlements',
    'app_settings',
    'study_records',
    'study_backup_sync_state',
    'token_usage_ledger'
  )
order by table_name, privilege_type;
