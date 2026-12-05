-- StudyWAM: close direct browser writes to cloud-backup tables
--
-- This is a repeatable patch for production projects that already ran an older
-- supabase_cloud_backup.sql. Reads remain available for a user's own rows;
-- INSERT/UPDATE/DELETE are reserved for the server-side service-role Function.

begin;

alter table public.study_records enable row level security;
alter table public.study_backup_sync_state enable row level security;

revoke all on table public.study_records from anon;
revoke all on table public.study_records from authenticated;
grant select on table public.study_records to authenticated;
grant select, insert, update, delete on table public.study_records to service_role;

revoke all on table public.study_backup_sync_state from anon;
revoke all on table public.study_backup_sync_state from authenticated;
grant select on table public.study_backup_sync_state to authenticated;
grant select, insert, update, delete on table public.study_backup_sync_state to service_role;

commit;
