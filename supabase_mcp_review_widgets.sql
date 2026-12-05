-- F12 batch 4. Install manually before enabling the review-widget pilot.
-- Prerequisites: supabase_cloud_backup.sql, supabase_notebooks.sql,
-- supabase_community.sql and supabase_account_deletion.sql.
-- Additive and rerunnable; installation does not grade or rewrite any card.
begin;

-- Only capability hashes and scheduling receipts, never card content or tokens.
create table if not exists public.study_mcp_review_grants (
  user_id uuid not null references auth.users(id) on delete cascade,
  operation_id text not null check (operation_id ~ '^[A-Za-z0-9_-]{16,80}$'),
  client_id text not null check (length(client_id) between 1 and 2048),
  card_id text not null check (card_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$'),
  expected_updated_at timestamptz not null,
  tz text not null,
  choice text not null check (choice in ('know','again')),
  token_hash text not null check (token_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  receipt jsonb check (receipt is null or jsonb_typeof(receipt) = 'object'),
  primary key (user_id,operation_id)
);
create index if not exists study_mcp_review_grants_card_receipt
  on public.study_mcp_review_grants (user_id,card_id) where receipt is not null;
alter table public.study_mcp_review_grants enable row level security;
revoke all on public.study_mcp_review_grants from public,anon,authenticated,service_role;

create or replace function public.prepare_mcp_review(
  p_user_id uuid,p_client_id text,p_operation_id text,p_card_id text,
  p_expected_updated_at timestamptz,p_time_zone text,p_choice text,p_token_hash text
) returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  previous public.study_mcp_review_grants%rowtype;
  card public.study_records%rowtype;
  banned boolean;
  deleting boolean;
  expiry timestamptz;
begin
  if p_user_id is null or p_client_id is null or length(p_client_id) not between 1 and 2048
    or p_operation_id is null or p_operation_id !~ '^[A-Za-z0-9_-]{16,80}$'
    or p_card_id is null or p_card_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$'
    or p_expected_updated_at is null or not isfinite(p_expected_updated_at)
    or p_time_zone is null or not exists(select 1 from pg_catalog.pg_timezone_names where name=p_time_zone)
    or p_choice is null or p_choice not in ('know','again')
    or p_token_hash is null or p_token_hash !~ '^[a-f0-9]{64}$' then
    return jsonb_build_object('reason','invalid_review');
  end if;
  -- Same lock order as begin_account_deletion: identity, then learning rows.
  -- A deleted identity cannot retain a usable capability via an unexpired JWT.
  perform 1 from auth.users where id=p_user_id for share;
  if not found then return jsonb_build_object('reason','account_unavailable'); end if;
  select r.banned,r.deleting into banned,deleting from public.account_restrictions r where r.user_id=p_user_id for share;
  if coalesce(banned,false) or coalesce(deleting,false) then return jsonb_build_object('reason','account_unavailable'); end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text||':mcp-review:'||p_operation_id,0));
  select * into previous from public.study_mcp_review_grants where user_id=p_user_id and operation_id=p_operation_id for update;
  if found then
    if previous.client_id is distinct from p_client_id or previous.card_id is distinct from p_card_id
      or previous.expected_updated_at is distinct from p_expected_updated_at or previous.tz is distinct from p_time_zone
      or previous.choice is distinct from p_choice then return jsonb_build_object('reason','operation_reused'); end if;
    if previous.receipt is not null then return previous.receipt||jsonb_build_object('replayed',true); end if;
  end if;
  select * into card from public.study_records where user_id=p_user_id and record_type='flashcard' and local_id=p_card_id for update;
  if not found or card.deleted_at is not null then return jsonb_build_object('reason','learning_record_not_found'); end if;
  if card.updated_at is distinct from p_expected_updated_at then return jsonb_build_object('reason','learning_version_conflict'); end if;
  expiry := clock_timestamp()+interval '5 minutes';
  -- Retrying lost issuance rotates an unconsumed capability. Completed retries
  -- above retain the original binding/hash and replay without another mutation.
  insert into public.study_mcp_review_grants(user_id,operation_id,client_id,card_id,expected_updated_at,tz,choice,token_hash,expires_at)
    values(p_user_id,p_operation_id,p_client_id,p_card_id,p_expected_updated_at,p_time_zone,p_choice,p_token_hash,expiry)
    on conflict(user_id,operation_id) do update set token_hash=excluded.token_hash,expires_at=excluded.expires_at;
  return jsonb_build_object('status','review_ready','expiresAt',to_char(expiry at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'cardId',p_card_id,'operationId',p_operation_id,'choice',p_choice,'expectedUpdatedAt',p_expected_updated_at,'timeZone',p_time_zone);
end;
$function$;

create or replace function public.grade_mcp_review(
  p_user_id uuid,p_client_id text,p_operation_id text,p_card_id text,
  p_expected_updated_at timestamptz,p_time_zone text,p_choice text,p_token_hash text,p_patch jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  previous public.study_mcp_review_grants%rowtype;
  card public.study_records%rowtype;
  banned boolean;
  deleting boolean;
  stamp timestamptz;
  stamp_text text;
  easiness double precision;
  repetition bigint;
  review_interval bigint;
  review_count bigint;
  result jsonb;
begin
  if p_user_id is null or p_operation_id is null or p_operation_id !~ '^[A-Za-z0-9_-]{16,80}$' then
    return jsonb_build_object('reason','invalid_review');
  end if;
  perform 1 from auth.users where id=p_user_id for share;
  if not found then return jsonb_build_object('reason','account_unavailable'); end if;
  select r.banned,r.deleting into banned,deleting from public.account_restrictions r where r.user_id=p_user_id for share;
  if coalesce(banned,false) or coalesce(deleting,false) then return jsonb_build_object('reason','account_unavailable'); end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text||':mcp-review:'||p_operation_id,0));
  select * into previous from public.study_mcp_review_grants where user_id=p_user_id and operation_id=p_operation_id for update;
  -- Validate the entire capability before revealing even an old receipt.
  if not found or previous.client_id is distinct from p_client_id or previous.card_id is distinct from p_card_id
    or previous.expected_updated_at is distinct from p_expected_updated_at or previous.tz is distinct from p_time_zone
    or previous.choice is distinct from p_choice or previous.token_hash is distinct from p_token_hash then
    return jsonb_build_object('reason','review_grant_invalid');
  end if;
  -- Lost-response recovery survives later edits, tombstones and capability
  -- expiry. It still requires the original capability and an active identity.
  if previous.receipt is not null then return previous.receipt||jsonb_build_object('replayed',true); end if;
  if previous.expires_at < clock_timestamp() then return jsonb_build_object('reason','review_grant_expired'); end if;
  select * into card from public.study_records where user_id=p_user_id and record_type='flashcard' and local_id=p_card_id for update;
  if not found or card.deleted_at is not null then return jsonb_build_object('reason','learning_record_not_found'); end if;
  if card.updated_at is distinct from p_expected_updated_at then return jsonb_build_object('reason','learning_version_conflict'); end if;
  -- Only a scheduling patch computed by the Worker from its locked-read
  -- version is accepted. No ownership, content, mastery claim or timestamp.
  if p_patch is null or jsonb_typeof(p_patch) <> 'object'
    or (select count(*) from jsonb_object_keys(p_patch)) <> 6
    or exists(select 1 from jsonb_object_keys(p_patch) k where k not in ('easiness','repetition','interval','nextReview','status','reviewCount'))
    or jsonb_typeof(p_patch->'easiness') is distinct from 'number'
    or jsonb_typeof(p_patch->'repetition') is distinct from 'number'
    or jsonb_typeof(p_patch->'interval') is distinct from 'number'
    or jsonb_typeof(p_patch->'reviewCount') is distinct from 'number'
    or jsonb_typeof(p_patch->'nextReview') is distinct from 'string'
    or jsonb_typeof(p_patch->'status') is distinct from 'string' then
    return jsonb_build_object('reason','invalid_review');
  end if;
  -- Numeric bounds also reject non-finite scheduling values and fractional
  -- integer fields without allowing casts to round them into valid values.
  if coalesce(card.payload->>'reviewCount','0') !~ '^[0-9]{1,10}$' then
    return jsonb_build_object('reason','invalid_review');
  end if;
  if (p_patch->>'easiness')::numeric not between 1.3 and 100
    or (p_patch->>'repetition')::numeric not between 0 and 1000000000
    or (p_patch->>'interval')::numeric not between 1 and 365000
    or (p_patch->>'reviewCount')::numeric not between 1 and 1000000000
    or trunc((p_patch->>'repetition')::numeric) <> (p_patch->>'repetition')::numeric
    or trunc((p_patch->>'interval')::numeric) <> (p_patch->>'interval')::numeric
    or trunc((p_patch->>'reviewCount')::numeric) <> (p_patch->>'reviewCount')::numeric
    or (p_patch->>'reviewCount')::numeric <> coalesce(card.payload->>'reviewCount','0')::numeric+1
    or p_patch->>'nextReview' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or p_patch->>'status' is distinct from (case when (p_patch->>'interval')::numeric>=60 then 'mastered' else 'active' end) then
    return jsonb_build_object('reason','invalid_review');
  end if;
  easiness := (p_patch->>'easiness')::double precision;
  repetition := (p_patch->>'repetition')::bigint;
  review_interval := (p_patch->>'interval')::bigint;
  review_count := (p_patch->>'reviewCount')::bigint;
  -- Parse the date under an exception boundary. Invalid calendar dates must
  -- return a rejected operation, leaving capability and card untouched.
  begin
    perform (p_patch->>'nextReview')::date;
  exception when invalid_datetime_format or datetime_field_overflow then
    return jsonb_build_object('reason','invalid_review');
  end;
  stamp := greatest(date_trunc('milliseconds',clock_timestamp()),date_trunc('milliseconds',card.updated_at)+interval '2 milliseconds');
  stamp_text := to_char(stamp at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  update public.study_records set payload=card.payload||p_patch||jsonb_build_object('updatedAt',stamp_text),updated_at=stamp
    where user_id=p_user_id and record_type='flashcard' and local_id=p_card_id;
  result := jsonb_build_object('status','review_saved','cardId',p_card_id,'operationId',p_operation_id,'choice',p_choice,
    'updatedAt',stamp_text,'nextReview',p_patch->>'nextReview','interval',review_interval,'repetition',repetition,
    'easiness',easiness,'reviewCount',review_count,'replayed',false);
  update public.study_mcp_review_grants set receipt=result where user_id=p_user_id and operation_id=p_operation_id;
  return result;
end;
$function$;

-- Existing browser synchronization reads before UPSERT. A browser that read
-- before a widget grade can otherwise overwrite that newer grade. Scope this
-- safeguard to cards actually graded by this pilot, preserving flag-off sync.
create or replace function public.protect_mcp_review_version()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
  if old.record_type='flashcard' and exists(select 1 from public.study_mcp_review_grants
    where user_id=old.user_id and card_id=old.local_id and receipt is not null)
    and (new.updated_at<old.updated_at or (new.updated_at=old.updated_at and
      (new.payload is distinct from old.payload or new.deleted_at is distinct from old.deleted_at or new.subject is distinct from old.subject))) then
    return null;
  end if;
  return new;
end;
$function$;
drop trigger if exists study_records_protect_mcp_review_version on public.study_records;
create trigger study_records_protect_mcp_review_version before update on public.study_records
  for each row execute function public.protect_mcp_review_version();

revoke all on function public.prepare_mcp_review(uuid,text,text,text,timestamptz,text,text,text),
  public.grade_mcp_review(uuid,text,text,text,timestamptz,text,text,text,jsonb),public.protect_mcp_review_version()
  from public,anon,authenticated,service_role;
grant execute on function public.prepare_mcp_review(uuid,text,text,text,timestamptz,text,text,text),
  public.grade_mcp_review(uuid,text,text,text,timestamptz,text,text,text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
