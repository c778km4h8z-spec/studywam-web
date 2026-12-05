-- F11 batch 1. Compatible with existing clients; review and run explicitly.
-- No bucket creation or model calls. Apply after supabase_conversations.sql.
begin;

create table if not exists public.notebook_study_settings (
  user_id uuid not null references auth.users(id) on delete cascade,
  notebook_id text not null check (notebook_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$'),
  brief text not null default '' check (char_length(brief) <= 500),
  updated_at timestamptz not null default now(),
  primary key (user_id, notebook_id)
);

-- Keep placement outside immutable P4 bytes so old writers retain hash receipts.
create table if not exists public.notebook_study_conversation_placement (
  user_id uuid not null,
  conversation_id text not null,
  notebook_id text check (notebook_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$'),
  study_mode text check (study_mode in ('preview', 'learn', 'review', 'practice', 'ask')),
  revision bigint not null check (revision > 0),
  primary key (user_id, conversation_id),
  foreign key (user_id, conversation_id) references public.study_conversations(user_id, conversation_id) on delete cascade
);

alter table public.notebook_study_settings enable row level security;
alter table public.notebook_study_conversation_placement enable row level security;
revoke all on public.notebook_study_settings, public.notebook_study_conversation_placement from public, anon, authenticated;
grant select, insert, update, delete on public.notebook_study_settings, public.notebook_study_conversation_placement to service_role;

create or replace function public.put_notebook_study_settings(
  p_user_id uuid, p_notebook_id text, p_brief text, p_updated_at timestamptz
) returns jsonb language plpgsql security invoker set search_path = '' as $$
begin
  if p_notebook_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$' or p_notebook_id is null
    or p_brief is null or char_length(p_brief) > 500 or p_updated_at is null then
    raise exception 'invalid_notebook_study_settings';
  end if;
  -- Serialize against the notebook row, including a concurrent tombstone write.
  perform 1 from public.study_records where user_id = p_user_id
    and record_type = 'notebook' and local_id = p_notebook_id and deleted_at is null for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'notebook_not_found'); end if;
  insert into public.notebook_study_settings(user_id, notebook_id, brief, updated_at)
    values(p_user_id, p_notebook_id, p_brief, p_updated_at)
    on conflict(user_id, notebook_id) do update set brief = excluded.brief, updated_at = excluded.updated_at
      where excluded.updated_at > notebook_study_settings.updated_at;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.cleanup_notebook_study_settings(p_user_id uuid, p_notebook_ids text[])
returns integer language plpgsql security invoker set search_path = '' as $$
declare book_id text;
declare removed integer := 0;
declare affected integer;
begin
  -- Recheck each current tombstone under its row lock; a newer restored book and
  -- its new instructions must survive a delayed cleanup from another device.
  for book_id in select distinct unnest(p_notebook_ids) order by 1 loop
    perform 1 from public.study_records where user_id = p_user_id and record_type = 'notebook'
      and local_id = book_id and deleted_at is not null for update;
    if found then
      delete from public.notebook_study_settings where user_id = p_user_id and notebook_id = book_id;
      get diagnostics affected = row_count;
      removed := removed + affected;
    end if;
  end loop;
  return removed;
end $$;

create or replace function public.commit_notebook_study_conversation(
  p_user_id uuid, p_conversation_id text, p_expected_revision bigint,
  p_operation_id text, p_content_hash text, p_object_key text, p_image_mode text,
  p_placement jsonb
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare receipt jsonb;
declare current_placement public.notebook_study_conversation_placement%rowtype;
declare next_notebook text;
declare next_mode text;
begin
  if p_placement is null or jsonb_typeof(p_placement) <> 'object' or p_placement = '{}'::jsonb
    or exists (select 1 from jsonb_object_keys(p_placement) as k where k not in ('notebookId', 'studyMode'))
    or (p_placement ? 'notebookId' and jsonb_typeof(p_placement->'notebookId') not in ('string', 'null'))
    or (p_placement ? 'studyMode' and jsonb_typeof(p_placement->'studyMode') not in ('string', 'null')) then
    raise exception 'invalid_notebook_study_placement';
  end if;
  -- The existing CAS function holds its account/conversation advisory lock until
  -- this wrapper's transaction ends. Bytes, operation identity and receipt match.
  receipt := public.commit_study_conversation(p_user_id, p_conversation_id, p_expected_revision,
    p_operation_id, p_content_hash, p_object_key, p_image_mode);
  if not coalesce((receipt->>'ok')::boolean, false) then return receipt; end if;
  if coalesce((receipt->>'replayed')::boolean, false) then return receipt; end if;
  -- An older successful replay must never alter a newer conversation's placement.
  if not exists (select 1 from public.study_conversations where user_id = p_user_id
    and conversation_id = p_conversation_id and revision = (receipt->>'revision')::bigint
    and content_hash = p_content_hash) then return receipt; end if;
  select * into current_placement from public.notebook_study_conversation_placement
    where user_id = p_user_id and conversation_id = p_conversation_id;
  next_notebook := case when p_placement ? 'notebookId' then p_placement->>'notebookId' else current_placement.notebook_id end;
  next_mode := case when p_placement ? 'studyMode' then p_placement->>'studyMode'
    when p_placement ? 'notebookId' and next_notebook is distinct from current_placement.notebook_id then null
    else current_placement.study_mode end;
  if next_notebook is not null then
    if next_notebook !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$' then raise exception 'invalid_notebook_id'; end if;
    if next_notebook is distinct from current_placement.notebook_id then
      perform 1 from public.study_records where user_id = p_user_id and record_type = 'notebook'
        and local_id = next_notebook and deleted_at is null for update;
      if not found then raise exception 'notebook_not_found'; end if;
    end if;
  elsif next_mode is not null then raise exception 'invalid_notebook_study_placement'; end if;
  insert into public.notebook_study_conversation_placement(user_id, conversation_id, notebook_id, study_mode, revision)
    values(p_user_id, p_conversation_id, next_notebook, next_mode, (receipt->>'revision')::bigint)
    on conflict(user_id, conversation_id) do update set notebook_id = excluded.notebook_id,
      study_mode = excluded.study_mode, revision = excluded.revision;
  return receipt;
end $$;

revoke all on function public.put_notebook_study_settings(uuid,text,text,timestamptz) from public, anon, authenticated;
revoke all on function public.cleanup_notebook_study_settings(uuid,text[]) from public, anon, authenticated;
revoke all on function public.commit_notebook_study_conversation(uuid,text,bigint,text,text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.put_notebook_study_settings(uuid,text,text,timestamptz) to service_role;
grant execute on function public.cleanup_notebook_study_settings(uuid,text[]) to service_role;
grant execute on function public.commit_notebook_study_conversation(uuid,text,bigint,text,text,text,text,jsonb) to service_role;
commit;
