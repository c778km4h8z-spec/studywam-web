-- E11 batch 1. State only; no prompt, answer, or memory-operation payload.
-- Requires supabase_community.sql (account_restrictions).
begin;
create table if not exists public.study_text_receipts (
  user_id uuid not null references auth.users(id) on delete cascade,
  request_key text not null check (request_key ~ '^[0-9a-f]{64}$'),
  execution_token uuid not null default gen_random_uuid(),
  status text not null default 'running' check (status in ('running','completed','failed','needs_reconcile')),
  dispatch_started_at timestamptz,
  billing_status text not null default 'unknown' check (billing_status in ('unknown','settled','released','skipped')),
  heartbeat_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  expires_at timestamptz not null default (now() + interval '24 hours'),
  primary key(user_id, request_key)
);
create index if not exists study_text_receipts_expiry on public.study_text_receipts(expires_at);
create table if not exists public.async_job_dead_letters (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade,
  family text not null check (family in ('study_reply','batch_check','practice_generation','card_generation')),
  job_id uuid not null,
  job_kind text not null default 'generation' check (job_kind in ('generation','replacement')),
  received_at timestamptz not null default now(),
  action text not null check (action in ('terminal','released','reconcile_pending','manual_review','missing')),
  job_status_before text,
  -- Code only, never a provider error body or user content.
  note text check (note is null or note ~ '^[a-z0-9_]{1,80}$')
);
create index if not exists async_job_dead_letters_received on public.async_job_dead_letters(received_at);
alter table public.study_text_receipts enable row level security;
alter table public.async_job_dead_letters enable row level security;
revoke all on public.study_text_receipts, public.async_job_dead_letters from public, anon, authenticated;
grant select, insert, update, delete on public.study_text_receipts, public.async_job_dead_letters to service_role;

-- Caller must generate a fresh token for EACH claim attempt. A lost claim
-- response is not permission to dispatch. Row locks serialize competing claims.
create or replace function public.study_text_receipt_claim(p_user uuid, p_key text, p_token uuid)
returns setof public.study_text_receipts
language plpgsql security definer set search_path='' as $$
declare r public.study_text_receipts%rowtype;
begin
 if p_token is null then raise exception 'execution_token_required'; end if;
 if exists(select 1 from public.account_restrictions where user_id=p_user and banned) then
   raise exception 'account_banned';
 end if;
 delete from public.study_text_receipts where user_id=p_user and expires_at<=now();
 insert into public.study_text_receipts(user_id,request_key,execution_token)
 values(p_user,p_key,p_token) on conflict do nothing;
 select * into r from public.study_text_receipts where user_id=p_user and request_key=p_key for update;
 -- Only a pristine attempt can be retried: dispatch intent is persisted BEFORE
 -- reservation, memory writes, or a provider call, including all-free requests.
 if r.dispatch_started_at is null and (r.status='failed' or
     (r.status='running' and r.heartbeat_at < now()-interval '90 seconds')) then
   update public.study_text_receipts set execution_token=p_token,status='running',
     heartbeat_at=now(),completed_at=null,billing_status='unknown'
   where user_id=p_user and request_key=p_key;
 end if;
 return query select * from public.study_text_receipts where user_id=p_user and request_key=p_key;
end $$;

-- Exactly one successful transition permits the caller to continue. False or
-- an ambiguous RPC response MUST stop; retrying this function never reauthorizes.
create or replace function public.study_text_receipt_begin(p_user uuid,p_key text,p_token uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 update public.study_text_receipts set dispatch_started_at=now(),heartbeat_at=now()
 where user_id=p_user and request_key=p_key and execution_token=p_token
   and status='running' and dispatch_started_at is null and expires_at>now()
   and not exists(select 1 from public.account_restrictions where user_id=p_user and banned);
 return found;
end $$;
create or replace function public.study_text_receipt_heartbeat(p_user uuid,p_key text,p_token uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 update public.study_text_receipts set heartbeat_at=now()
 where user_id=p_user and request_key=p_key and execution_token=p_token
   and status='running' and expires_at>now();
 return found;
end $$;
create or replace function public.study_text_receipt_finish(
 p_user uuid,p_key text,p_token uuid,p_status text,p_billing_status text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_status not in ('completed','failed','needs_reconcile') or p_status is null
   or p_billing_status not in ('unknown','settled','released','skipped') or p_billing_status is null
   or (p_status='completed' and p_billing_status not in ('settled','skipped')) then
   raise exception 'invalid_receipt_outcome';
 end if;
 update public.study_text_receipts set status=p_status,billing_status=p_billing_status,
   completed_at=case when p_status='needs_reconcile' then null else now() end
 where user_id=p_user and request_key=p_key and execution_token=p_token
   and status in ('running','needs_reconcile') and expires_at>now()
   and (dispatch_started_at is not null or (p_status='failed' and p_billing_status='unknown'));
 return found;
end $$;
create or replace function public.expire_study_text_receipts()
returns void language sql security definer set search_path='' as $$
 delete from public.study_text_receipts where expires_at<=now();
 delete from public.async_job_dead_letters where received_at<=now()-interval '90 days';
$$;

-- Extend the existing purge through the restriction transition, preserving its
-- evolving table list. Also covers later migrations replacing that function.
create or replace function public.purge_e11_learning_data()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.banned and new.purged_at is distinct from old.purged_at and new.purged_at is not null then
   delete from public.study_text_receipts where user_id=new.user_id;
   delete from public.async_job_dead_letters where user_id=new.user_id;
 end if;
 return new;
end $$;
drop trigger if exists purge_e11_learning_data on public.account_restrictions;
create trigger purge_e11_learning_data after update of purged_at on public.account_restrictions
 for each row execute function public.purge_e11_learning_data();

revoke all on function public.study_text_receipt_claim(uuid,text,uuid),
 public.study_text_receipt_begin(uuid,text,uuid),public.study_text_receipt_heartbeat(uuid,text,uuid),
 public.study_text_receipt_finish(uuid,text,uuid,text,text),public.expire_study_text_receipts(),
 public.purge_e11_learning_data() from public,anon,authenticated;
grant execute on function public.study_text_receipt_claim(uuid,text,uuid),
 public.study_text_receipt_begin(uuid,text,uuid),public.study_text_receipt_heartbeat(uuid,text,uuid),
 public.study_text_receipt_finish(uuid,text,uuid,text,text),public.expire_study_text_receipts() to service_role;
commit;
