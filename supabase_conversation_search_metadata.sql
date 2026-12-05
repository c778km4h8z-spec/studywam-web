-- P4 search metadata sidecar. Additive and rerunnable; install only after
-- supabase_conversations.sql and supabase_notebook_study.sql are reviewed.
-- WRITE ONLY in this task: production installation/flag changes are separate.
-- Immutable R2 bytes, original CAS, and metadata-free operation IDs are unchanged.
begin;

create table if not exists public.study_conversation_search_metadata (
  user_id uuid not null,
  conversation_id text not null,
  revision bigint not null check (revision > 0),
  metadata jsonb not null check (
    jsonb_typeof(metadata) = 'object' and metadata->'schemaVersion' = '1'::jsonb
    and jsonb_typeof(metadata->'entries') = 'array'
  ),
  primary key (user_id, conversation_id),
  foreign key (user_id, conversation_id)
    references public.study_conversations(user_id, conversation_id) on delete cascade
);
alter table public.study_conversation_search_metadata enable row level security;
revoke all on public.study_conversation_search_metadata from public, anon, authenticated;
grant select, insert, update, delete on public.study_conversation_search_metadata to service_role;

-- jsonb::text adds separator whitespace. Count compact JSON bytes structurally
-- instead so a valid 64 KiB envelope does not fail due to PostgreSQL printing.
-- This private pure helper is not a browser API and never reads stored content.
create or replace function public.conversation_search_metadata_json_bytes(p_value jsonb)
returns bigint language plpgsql immutable security invoker set search_path = '' as $$
declare total bigint := 2;
declare count_items bigint := 0;
declare item record;
begin
  if p_value is null then return 0; end if;
  if jsonb_typeof(p_value) = 'object' then
    for item in select key, value from jsonb_each(p_value) loop
      total := total + octet_length(to_jsonb(item.key)::text) + 1
        + public.conversation_search_metadata_json_bytes(item.value);
      count_items := count_items + 1;
    end loop;
  elsif jsonb_typeof(p_value) = 'array' then
    for item in select value from jsonb_array_elements(p_value) loop
      total := total + public.conversation_search_metadata_json_bytes(item.value);
      count_items := count_items + 1;
    end loop;
  else return octet_length(p_value::text);
  end if;
  return total + greatest(count_items - 1, 0);
end $$;

create or replace function public.commit_study_conversation_search_metadata(
  p_user_id uuid, p_conversation_id text, p_expected_revision bigint,
  p_operation_id text, p_content_hash text, p_object_key text, p_image_mode text,
  p_placement jsonb default null, p_search_metadata jsonb default null,
  p_message_versions jsonb default '{}'
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare receipt jsonb;
declare entry jsonb;
declare source jsonb;
declare merged_entries jsonb;
declare merged_metadata jsonb;
declare old_metadata jsonb;
begin
  -- Only the authenticated Worker computes this map from the exact frozen wire
  -- messages. Message IDs have no new length restriction in the complete map.
  if p_message_versions is null or jsonb_typeof(p_message_versions) <> 'object'
    or octet_length(p_message_versions::text) > 8388608
    or exists(select 1 from jsonb_each(p_message_versions) v
      where v.key = '' or jsonb_typeof(v.value) <> 'string' or v.value #>> '{}' !~ '^[a-f0-9]{64}$') then
    raise exception 'invalid_conversation_message_versions';
  end if;
  if p_search_metadata is not null then
    if p_message_versions = '{}'::jsonb or jsonb_typeof(p_search_metadata) <> 'object'
      or p_search_metadata->'schemaVersion' is distinct from '1'::jsonb
      or jsonb_typeof(p_search_metadata->'entries') is distinct from 'array'
      or exists(select 1 from jsonb_object_keys(p_search_metadata) k where k not in ('schemaVersion','entries'))
      or octet_length(p_search_metadata::text) > 131072 then
      raise exception 'invalid_conversation_search_metadata';
    end if;
    if jsonb_array_length(p_search_metadata->'entries') > 1000 then
      raise exception 'invalid_conversation_search_metadata';
    end if;
    for entry in select value from jsonb_array_elements(p_search_metadata->'entries') loop
      if jsonb_typeof(entry) <> 'object'
        or exists(select 1 from jsonb_object_keys(entry) k where k not in ('messageId','role','messageHash','webSearch','searchSources','searchStatus'))
        or jsonb_typeof(entry->'messageId') is distinct from 'string'
        or char_length(entry->>'messageId') not between 1 and 256
        or jsonb_typeof(entry->'role') is distinct from 'string' or entry->>'role' not in ('user','assistant')
        or jsonb_typeof(entry->'messageHash') is distinct from 'string'
        or entry->>'messageHash' !~ '^[a-f0-9]{64}$'
        or p_message_versions->>(entry->>'messageId') is distinct from entry->>'messageHash' then
        raise exception 'invalid_conversation_search_metadata';
      end if;
      if entry->>'role' = 'user' then
        if entry->'webSearch' is distinct from 'true'::jsonb or entry ? 'searchSources' or entry ? 'searchStatus' then
          raise exception 'invalid_conversation_search_metadata';
        end if;
      else
        if entry ? 'webSearch' or not (entry ? 'searchSources' or entry ? 'searchStatus')
          or (entry ? 'searchStatus' and (jsonb_typeof(entry->'searchStatus') <> 'string'
            or entry->>'searchStatus' not in ('unavailable','limit_reached','no_results'))) then
          raise exception 'invalid_conversation_search_metadata';
        end if;
        if entry ? 'searchSources' then
          if jsonb_typeof(entry->'searchSources') <> 'array' then raise exception 'invalid_conversation_search_metadata'; end if;
          if jsonb_array_length(entry->'searchSources') > 10 then raise exception 'invalid_conversation_search_metadata'; end if;
          for source in select value from jsonb_array_elements(entry->'searchSources') loop
            if jsonb_typeof(source) <> 'object'
              or exists(select 1 from jsonb_object_keys(source) k where k not in ('title','url','site','publishedAt'))
              or jsonb_typeof(source->'title') is distinct from 'string' or char_length(source->>'title') not between 1 and 200
              or jsonb_typeof(source->'url') is distinct from 'string' or char_length(source->>'url') not between 1 and 2048
              or source->>'url' !~ '^https://'
              or jsonb_typeof(source->'site') is distinct from 'string' or char_length(source->>'site') not between 1 and 253
              or (source ? 'publishedAt' and jsonb_typeof(source->'publishedAt') <> 'string') then
              raise exception 'invalid_conversation_search_metadata';
            end if;
          end loop;
        end if;
      end if;
    end loop;
    if exists(select 1 from jsonb_array_elements(p_search_metadata->'entries') e
      group by e->>'messageId' having count(*) > 1)
      or public.conversation_search_metadata_json_bytes(p_search_metadata) > 65536 then
      raise exception 'invalid_conversation_search_metadata';
    end if;
  end if;

  -- Reuse the original transaction-scoped account/conversation CAS lock. The
  -- placement wrapper also uses that lock; any later metadata error rolls back
  -- the body pointer, operation receipt and placement in this same statement.
  if p_placement is not null then
    receipt := public.commit_notebook_study_conversation(p_user_id,p_conversation_id,p_expected_revision,
      p_operation_id,p_content_hash,p_object_key,p_image_mode,p_placement);
  else
    receipt := public.commit_study_conversation(p_user_id,p_conversation_id,p_expected_revision,
      p_operation_id,p_content_hash,p_object_key,p_image_mode);
  end if;
  if not coalesce((receipt->>'ok')::boolean,false) or coalesce((receipt->>'replayed')::boolean,false) then return receipt; end if;
  if not exists(select 1 from public.study_conversations where user_id=p_user_id and conversation_id=p_conversation_id
    and revision=(receipt->>'revision')::bigint and content_hash=p_content_hash) then return receipt; end if;
  select metadata into old_metadata from public.study_conversation_search_metadata
    where user_id=p_user_id and conversation_id=p_conversation_id;
  select coalesce(jsonb_agg(value order by value->>'messageId'),'[]'::jsonb) into merged_entries from (
    select e.value from jsonb_array_elements(coalesce(old_metadata->'entries','[]'::jsonb)) e
      where p_message_versions->>(e.value->>'messageId') = e.value->>'messageHash'
        and not exists(select 1 from jsonb_array_elements(coalesce(p_search_metadata->'entries','[]'::jsonb)) n
          where n.value->>'messageId'=e.value->>'messageId')
    union all select value from jsonb_array_elements(coalesce(p_search_metadata->'entries','[]'::jsonb))
  ) combined;
  merged_metadata := jsonb_build_object('schemaVersion',1,'entries',merged_entries);
  if jsonb_array_length(merged_entries) > 1000 or public.conversation_search_metadata_json_bytes(merged_metadata) > 65536 then
    raise exception 'conversation_search_metadata_too_large';
  end if;
  -- No empty sidecar is created for an original metadata-free operation. If an
  -- old sidecar exists, an empty filtered result explicitly stops stale reuse.
  if old_metadata is not null or p_search_metadata is not null then
    insert into public.study_conversation_search_metadata(user_id,conversation_id,revision,metadata)
      values(p_user_id,p_conversation_id,(receipt->>'revision')::bigint,merged_metadata)
      on conflict(user_id,conversation_id) do update set revision=excluded.revision,metadata=excluded.metadata;
  end if;
  return receipt;
end $$;

revoke all on function public.conversation_search_metadata_json_bytes(jsonb),
  public.commit_study_conversation_search_metadata(uuid,text,bigint,text,text,text,text,jsonb,jsonb,jsonb)
  from public, anon, authenticated;
grant execute on function public.conversation_search_metadata_json_bytes(jsonb),
  public.commit_study_conversation_search_metadata(uuid,text,bigint,text,text,text,text,jsonb,jsonb,jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
