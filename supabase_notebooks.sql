-- Run after supabase_cloud_backup.sql. Local verification only until authorized.
-- Expand the type constraint without rewriting any existing records or policies.
begin;
alter table public.study_records drop constraint if exists study_records_record_type_check;
alter table public.study_records add constraint study_records_record_type_check
  check (record_type in ('mistake', 'flashcard', 'history', 'notebook'));
commit;
