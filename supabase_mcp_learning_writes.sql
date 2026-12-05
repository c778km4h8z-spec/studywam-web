-- F12 batch 3. Run manually BEFORE publishing the new MCP write tools.
-- Compatible with existing sync; does not rewrite records or grant browser writes.
-- Prerequisites: supabase_cloud_backup.sql and supabase_notebooks.sql.
begin;

-- No student content in receipts. Account deletion cascades to these receipts.
create table if not exists public.study_mcp_learning_writes (
  user_id uuid not null references auth.users(id) on delete cascade,
  operation_id text not null,
  input_hash text not null,
  receipt jsonb not null,
  primary key(user_id,operation_id)
);
alter table public.study_mcp_learning_writes enable row level security;
-- The definer owns this table. Worker callers need only RPC EXECUTE, not direct
-- receipt access (including privileges inherited from schema defaults on rerun).
revoke all on public.study_mcp_learning_writes from public, anon, authenticated, service_role;

create or replace function public.write_mcp_learning_state(
  p_user_id uuid, p_tool text, p_operation_id text, p_input_hash text, p_input jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $function$
declare
  previous public.study_mcp_learning_writes%rowtype;
  current_record public.study_records%rowtype;
  book public.study_records%rowtype;
  allowed text[];
  record_kind text;
  record_id text;
  record_payload jsonb;
  stamp timestamptz;
  stamp_text text;
  study_day date;
  result jsonb;
begin
  if p_user_id is null or p_operation_id is null or p_operation_id !~ '^[A-Za-z0-9_-]{16,80}$'
    or p_input_hash is null or p_input_hash !~ '^[a-f0-9]{64}$'
    or p_input is null or jsonb_typeof(p_input) <> 'object'
    or p_input->>'operationId' is distinct from p_operation_id then
    return jsonb_build_object('reason','invalid_learning_write');
  end if;
  if p_tool = 'save_wrong_question' then
    allowed := array['operationId','notebookId','sectionId','subject','chapter','timeZone','problem'];
  elsif p_tool = 'create_flashcard' then
    allowed := array['operationId','notebookId','sectionId','subject','chapter','timeZone','front','back'];
  elsif p_tool = 'record_stuck_point' then
    allowed := array['operationId','questionId','expectedUpdatedAt','text'];
  else
    return jsonb_build_object('reason','invalid_learning_write');
  end if;
  if exists(select 1 from jsonb_object_keys(p_input) k where not(k = any(allowed))) then
    return jsonb_build_object('reason','invalid_learning_write');
  end if;
  -- Serialize retries, including requests that arrive after the HTTP caller timed out.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text || ':mcp-write:' || p_operation_id,0));
  select * into previous from public.study_mcp_learning_writes where user_id=p_user_id and operation_id=p_operation_id;
  if found then
    if previous.input_hash <> p_input_hash then return jsonb_build_object('reason','operation_reused'); end if;
    return previous.receipt || jsonb_build_object('replayed',true);
  end if;
  stamp := date_trunc('milliseconds',clock_timestamp());
  if p_tool = 'record_stuck_point' then
    if jsonb_typeof(p_input->'text') is distinct from 'string' or length(btrim(p_input->>'text')) not between 1 and 240
      or coalesce(p_input->>'questionId','') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$'
      or coalesce(p_input->>'expectedUpdatedAt','') = '' then
      return jsonb_build_object('reason','invalid_learning_write');
    end if;
    record_kind := 'mistake'; record_id := p_input->>'questionId';
    select * into current_record from public.study_records where user_id=p_user_id and record_type=record_kind and local_id=record_id for update;
    if not found or current_record.deleted_at is not null then return jsonb_build_object('reason','learning_record_not_found'); end if;
    if current_record.payload->'stuckPoint'->>'cleared' = 'true' then return jsonb_build_object('reason','stuck_point_cleared'); end if;
    if current_record.updated_at is distinct from (p_input->>'expectedUpdatedAt')::timestamptz then return jsonb_build_object('reason','learning_version_conflict'); end if;
    stamp := greatest(stamp,date_trunc('milliseconds',current_record.updated_at) + interval '1 millisecond');
    stamp_text := to_char(stamp at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
    -- Student-approved note, not an AI evaluation; preserve every unrelated field.
    record_payload := current_record.payload || jsonb_build_object('updatedAt',stamp_text,'stuckPoint',jsonb_build_object('text',btrim(p_input->>'text'),'source','student','confirmed',true));
    update public.study_records set payload=record_payload,updated_at=stamp where user_id=p_user_id and record_type=record_kind and local_id=record_id;
  else
    if coalesce(p_input->>'notebookId','') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$'
      or coalesce(p_input->>'subject','') not in ('math','physics','chemistry','biology','english','chinese')
      or jsonb_typeof(p_input->'chapter') is distinct from 'string' or length(btrim(p_input->>'chapter')) not between 1 and 200 then
      return jsonb_build_object('reason','invalid_learning_write');
    end if;
    select * into book from public.study_records where user_id=p_user_id and record_type='notebook' and local_id=p_input->>'notebookId' for share;
    if not found or book.deleted_at is not null then return jsonb_build_object('reason','learning_notebook_not_found'); end if;
    if p_input->>'sectionId' is not null and not exists(select 1 from jsonb_array_elements(coalesce(book.payload->'sections','[]'::jsonb)) s where s->>'id'=p_input->>'sectionId') then
      return jsonb_build_object('reason','learning_section_not_found');
    end if;
    study_day := (stamp at time zone coalesce(p_input->>'timeZone','UTC'))::date;
    stamp_text := to_char(stamp at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
    record_kind := case when p_tool='save_wrong_question' then 'mistake' else 'flashcard' end;
    record_id := 'mcp-' || record_kind || '-' || p_operation_id;
    record_payload := jsonb_build_object('id',record_id,'subject',p_input->>'subject','chapter',btrim(p_input->>'chapter'),
      'notebookId',p_input->>'notebookId','sectionId',p_input->>'sectionId','dateAdded',study_day::text,'updatedAt',stamp_text,
      'nextReview',(study_day + case when record_kind='mistake' then 1 else 0 end)::text,
      'easiness',2.5,'repetition',0,'interval',0,'status','active','reviewCount',0);
    -- Initial scheduling is server-owned and matches website creation, never model-written.
    if record_kind='mistake' then
      if jsonb_typeof(p_input->'problem') is distinct from 'string' or length(btrim(p_input->>'problem')) not between 1 and 20000 then return jsonb_build_object('reason','invalid_learning_write'); end if;
      record_payload := record_payload || jsonb_build_object('problem',btrim(p_input->>'problem'),'source','manual','imageIds','[]'::jsonb,'category','');
    else
      if jsonb_typeof(p_input->'front') is distinct from 'string' or length(btrim(p_input->>'front')) not between 1 and 4000
        or jsonb_typeof(p_input->'back') is distinct from 'string' or length(btrim(p_input->>'back')) not between 1 and 8000 then return jsonb_build_object('reason','invalid_learning_write'); end if;
      record_payload := record_payload || jsonb_build_object('front',btrim(p_input->>'front'),'back',btrim(p_input->>'back'));
    end if;
    insert into public.study_records(user_id,record_type,local_id,subject,payload,updated_at,created_at)
      values(p_user_id,record_kind,record_id,p_input->>'subject',record_payload,stamp,stamp) on conflict(user_id,record_type,local_id) do nothing;
    if not found then return jsonb_build_object('reason','learning_record_exists'); end if;
  end if;
  result := jsonb_build_object('status','learning_state_saved','operationId',p_operation_id,'recordType',record_kind,'recordId',record_id,'updatedAt',stamp_text,'replayed',false);
  insert into public.study_mcp_learning_writes values(p_user_id,p_operation_id,p_input_hash,result);
  -- Do not touch last_sync_at: it denotes actual browser backup synchronization.
  return result;
end;
$function$;
revoke all on function public.write_mcp_learning_state(uuid,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.write_mcp_learning_state(uuid,text,text,text,jsonb) to service_role;
-- Delivered only after COMMIT; refresh the REST RPC catalog, not credentials.
notify pgrst, 'reload schema';
commit;
