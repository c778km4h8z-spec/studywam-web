-- P4: immutable R2 documents; only server-confirmed object pointers live here.
-- Run explicitly after review. No retention/downgrade deletion is introduced.
begin;
create table if not exists public.study_conversations (
  user_id uuid not null references auth.users(id) on delete cascade,
  conversation_id text not null,
  revision bigint not null check (revision > 0),
  content_hash text not null,
  object_key text not null,
  image_mode text not null check (image_mode in ('text','full')),
  updated_at timestamptz not null default now(),
  primary key (user_id, conversation_id)
);
create index if not exists study_conversations_recent on public.study_conversations(user_id, updated_at desc, conversation_id);
create table if not exists public.study_conversation_receipts (
  user_id uuid not null references auth.users(id) on delete cascade,
  conversation_id text not null,
  operation_id text not null,
  content_hash text not null,
  revision bigint not null,
  primary key(user_id, conversation_id, operation_id)
);
alter table public.study_conversations enable row level security;
alter table public.study_conversation_receipts enable row level security;
revoke all on public.study_conversations, public.study_conversation_receipts from public, anon, authenticated;
grant select, insert, update on public.study_conversations, public.study_conversation_receipts to service_role;

create or replace function public.commit_study_conversation(
  p_user_id uuid, p_conversation_id text, p_expected_revision bigint,
  p_operation_id text, p_content_hash text, p_object_key text, p_image_mode text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare current_row public.study_conversations%rowtype;
declare receipt public.study_conversation_receipts%rowtype;
declare next_revision bigint;
begin
  if p_expected_revision < 0 or p_content_hash !~ '^[a-f0-9]{64}$'
    or p_operation_id !~ '^[a-f0-9]{64}$'
    or p_image_mode not in ('text','full')
    or p_object_key <> p_user_id::text || '/documents/' || p_content_hash || '.json'
    then raise exception 'invalid_conversation_commit'; end if;
  -- Serializes first insert as well as updates. Hash collisions only serialize extra work.
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text || ':' || p_conversation_id, 0));
  select * into receipt from public.study_conversation_receipts
    where user_id=p_user_id and conversation_id=p_conversation_id and operation_id=p_operation_id;
  if found then
    if receipt.content_hash <> p_content_hash then raise exception 'operation_reused'; end if;
    return jsonb_build_object('ok',true,'revision',receipt.revision,'contentHash',receipt.content_hash,'replayed',true);
  end if;
  select * into current_row from public.study_conversations where user_id=p_user_id and conversation_id=p_conversation_id;
  if coalesce(current_row.revision,0) <> p_expected_revision then
    return jsonb_build_object('ok',false,'reason','conversation_conflict','revision',coalesce(current_row.revision,0));
  end if;
  -- The Worker validates preservation of existing asset references before this CAS.
  next_revision := p_expected_revision + 1;
  insert into public.study_conversations values(p_user_id,p_conversation_id,next_revision,p_content_hash,p_object_key,p_image_mode,clock_timestamp())
    on conflict(user_id,conversation_id) do update set revision=excluded.revision,content_hash=excluded.content_hash,
      object_key=excluded.object_key,image_mode=excluded.image_mode,updated_at=excluded.updated_at;
  insert into public.study_conversation_receipts values(p_user_id,p_conversation_id,p_operation_id,p_content_hash,next_revision);
  return jsonb_build_object('ok',true,'revision',next_revision,'contentHash',p_content_hash);
end $$;
revoke all on function public.commit_study_conversation(uuid,text,bigint,text,text,text,text) from public, anon, authenticated;
grant execute on function public.commit_study_conversation(uuid,text,bigint,text,text,text,text) to service_role;
commit;
