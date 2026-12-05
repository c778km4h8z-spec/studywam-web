-- StudyWAM private application settings
--
-- Run this migration before enabling the admin product-mode switch. It is
-- safe to run more than once and does not modify existing user, entitlement,
-- payment, or study-record data.

begin;

create table if not exists public.app_settings (
  setting_key    text primary key,
  setting_value  jsonb not null default '{}'::jsonb,
  updated_at     timestamptz not null default now(),
  updated_by     uuid references auth.users(id) on delete set null,
  constraint app_settings_value_object_check
    check (jsonb_typeof(setting_value) = 'object')
);

comment on table public.app_settings is
  'Private server-managed configuration for StudyWAM runtime feature flags.';

comment on column public.app_settings.setting_key is
  'Stable setting identifier such as product_mode.';

comment on column public.app_settings.setting_value is
  'Validated JSON object read and written only by trusted server functions.';

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists app_settings_set_updated_at on public.app_settings;
create trigger app_settings_set_updated_at
before update on public.app_settings
for each row execute function public.set_updated_at();

insert into public.app_settings (setting_key, setting_value)
values ('product_mode', '{"mode":"subscriptions"}'::jsonb)
on conflict (setting_key) do nothing;

alter table public.app_settings enable row level security;

-- No browser policy is created: this table must never be read or changed
-- directly with anon/authenticated credentials. Netlify Functions authenticate
-- the caller and use the server-side service role for database access.
revoke all on table public.app_settings from anon, authenticated;
grant select, insert, update on table public.app_settings to service_role;

commit;

select setting_key, setting_value, updated_at, updated_by
from public.app_settings
order by setting_key;
