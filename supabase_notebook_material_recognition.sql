-- F11 batch 7: additive, rerunnable recognition queue. WRITE ONLY; not executed.
-- Prerequisites: supabase_notebook_materials.sql, supabase_provider_token_billing_v2.sql and supabase_study_admission.sql.
-- Existing ledger functions and balances are never redefined or written directly.
begin;

create or replace function public.notebook_material_recognition_valid_pages(p_pages integer[])
returns boolean language sql immutable security invoker set search_path='' as $$
 select coalesce(array_ndims(p_pages)=1 and cardinality(p_pages) between 1 and 300
  and (select count(*)=count(distinct n) and count(*)=count(n) and min(n)>=1 and max(n)<=300 from unnest(p_pages) n),false);
$$;

create table if not exists public.notebook_material_recognition_jobs (
 id uuid primary key,
 user_id uuid not null references auth.users(id) on delete cascade,
 material_id uuid not null references public.notebook_materials(id) on delete cascade,
 selected_pages integer[] not null check(public.notebook_material_recognition_valid_pages(selected_pages)),
 expected_pages_sha256 text not null check(expected_pages_sha256 ~ '^[a-f0-9]{64}$'),
 approval_hash text not null check(approval_hash ~ '^[a-f0-9]{64}$'),
 user_approved_at timestamptz,
 expires_at timestamptz not null,
 estimated_credits integer not null check(estimated_credits between 0 and 2147483647),
 per_page_credits integer not null check(per_page_credits between 0 and 7158278),
 pricing jsonb not null check(jsonb_typeof(pricing)='object'),
 billing_policy jsonb not null check(jsonb_typeof(billing_policy)='object'),
 max_tokens integer not null check(max_tokens between 1 and 16000),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 check(user_approved_at is null or expires_at>user_approved_at),
 check(estimated_credits::bigint=cardinality(selected_pages)::bigint*per_page_credits::bigint)
);
create index if not exists notebook_material_recognition_jobs_material_idx
 on public.notebook_material_recognition_jobs(user_id,material_id,created_at);

create table if not exists public.notebook_material_recognition_pages (
 id uuid primary key,
 user_id uuid not null references auth.users(id) on delete cascade,
 job_id uuid not null references public.notebook_material_recognition_jobs(id) on delete cascade,
 material_id uuid not null references public.notebook_materials(id) on delete cascade,
 page_number integer not null check(page_number between 1 and 300),
 status text not null default 'pending_upload' check(status in ('pending_upload','queued','running','provider_completed','succeeded','failed','unknown','canceled')),
 source_key text,
 source_sha256 text check(source_sha256 ~ '^[a-f0-9]{64}$'),
 source_byte_size bigint check(source_byte_size between 1 and 921600),
 attempt_count integer not null default 0 check(attempt_count>=0),
 call_generation integer not null default 0 check(call_generation>=0),
 reservation_key text,
 token_reservation jsonb,
 provider_started_at timestamptz,
 provider_usage jsonb,
 provider_completed_at timestamptz,
 approved_at timestamptz,
 recognized_text text check(length(recognized_text)<=30000),
 title text check(length(title)<=120),
 finish_reason text,
 provider_request_id text check(length(provider_request_id)<=200),
 failure_kind text,
 billing_skipped boolean not null default false,
 billing_status text not null default 'none' check(billing_status in ('none','reserved','provider_started','provider_completed','settled','released','over_budget','not_required')),
 reserved_credits integer not null default 0 check(reserved_credits>=0),
 charged_credits integer not null default 0 check(charged_credits>=0),
 last_heartbeat_at timestamptz,
 last_dispatched_at timestamptz,
 dispatch_attempt_count integer not null default 0 check(dispatch_attempt_count>=0),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique(job_id,page_number),
 check((source_key is null)=(source_sha256 is null)),
 check((source_key is null)=(source_byte_size is null)),
 check(reservation_key is null or reservation_key='scan:'||id::text||':'||call_generation::text),
 check(provider_started_at is null or reservation_key is not null),
 check(not billing_skipped or (reserved_credits=0 and charged_credits=0 and billing_status='not_required'))
);
-- Only a known terminal failure or cancellation can make way for another group.
-- succeeded and unknown also block replacement: already-paid or uncertain pages cannot be called again.
create unique index if not exists notebook_material_recognition_pages_active_idx
 on public.notebook_material_recognition_pages(user_id,material_id,page_number)
 where approved_at is not null and status not in ('failed','canceled');
create index if not exists notebook_material_recognition_pages_dispatch_idx
 on public.notebook_material_recognition_pages(status,last_dispatched_at,updated_at)
 where status in ('queued','running','provider_completed');
create index if not exists notebook_material_recognition_pages_job_idx
 on public.notebook_material_recognition_pages(user_id,job_id,page_number);

alter table public.notebook_material_recognition_jobs enable row level security;
alter table public.notebook_material_recognition_pages enable row level security;
revoke all on public.notebook_material_recognition_jobs,public.notebook_material_recognition_pages from public,anon,authenticated;
grant select,insert,update,delete on public.notebook_material_recognition_jobs,public.notebook_material_recognition_pages to service_role;

-- The existing decision RPC only skips all_free billing; it has no admin exception.
-- F11 adds its explicit admin/developer policy without changing old billing or rights.
create or replace function public.notebook_material_recognition_billing_policy(p_user_id uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare decision record; administrator boolean; skipped boolean;
begin
 select * into decision from public.study_access_decision(p_user_id,array['max','lifetime']::text[]);
 if not found or decision.admission='account_missing' then return jsonb_build_object('ok',false,'reason','missing'); end if;
 if decision.admission='account_banned' or not public.notebook_material_can_write(p_user_id) then return jsonb_build_object('ok',false,'reason','locked'); end if;
 select exists(select 1 from public.admin_users a where a.user_id=p_user_id) into administrator;
 if not administrator and (decision.admission is null or decision.admission not in ('ok','billing_skipped')) then return jsonb_build_object('ok',false,'reason','locked'); end if;
 skipped:=administrator or (decision.admission='billing_skipped' and decision.product_mode='all_free');
 return jsonb_build_object('ok',true,'version',1,'billingSkipped',skipped,'productMode',decision.product_mode,
  'policy',case when administrator then 'admin' when skipped then 'all_free' else 'subscriptions' end);
end; $$;

create or replace function public.create_notebook_material_recognition_estimate(
 p_user_id uuid,p_job_id uuid,p_material_id uuid,p_pages integer[],p_expected_pages_sha256 text,p_approval_hash text,
 p_estimated_credits integer,p_per_page_credits integer,p_pricing jsonb,p_max_tokens integer,p_expires_at timestamptz
)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare m public.notebook_materials%rowtype; j public.notebook_material_recognition_jobs%rowtype; selected integer[]; policy jsonb; quoted_credits integer; quoted_per_page integer;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,611));
 if not public.notebook_material_can_write(p_user_id) then return jsonb_build_object('ok',false,'reason','locked'); end if;
 select * into m from public.notebook_materials n where n.id=p_material_id and n.user_id=p_user_id and n.deleted_at is null for update;
 if not found then return jsonb_build_object('ok',false,'reason','missing'); end if;
 if m.status='deleting' then return jsonb_build_object('ok',false,'reason','conflict'); end if;
 perform public.notebook_material_assert_book(p_user_id,m.notebook_id);
 if p_job_id is null or not public.notebook_material_recognition_valid_pages(p_pages)
   or p_expected_pages_sha256 is null or p_expected_pages_sha256 !~ '^[a-f0-9]{64}$'
   or p_approval_hash is null or p_approval_hash !~ '^[a-f0-9]{64}$'
   or p_per_page_credits is null or p_per_page_credits not between 0 and 7158278
   or p_estimated_credits is null or p_estimated_credits::bigint<>cardinality(p_pages)::bigint*p_per_page_credits::bigint
   or p_max_tokens is null or p_max_tokens not between 1 and 16000
   or p_expires_at is null or p_expires_at<=now() or p_expires_at>now()+interval '30 minutes'
   or jsonb_typeof(p_pricing) is distinct from 'object'
   or p_pricing->>'provider' is null or p_pricing->>'provider' not in ('qwen','deepseek')
   or coalesce(length(p_pricing->>'model'),0) not between 1 and 200
   or jsonb_typeof(p_pricing->'rates') is distinct from 'object'
   or m.kind not in ('pdf','image') or exists(select 1 from unnest(p_pages) n where n>m.page_count) then
  return jsonb_build_object('ok',false,'reason','invalid');
 end if;
 if right(coalesce(m.pages_key,''),64)<>p_expected_pages_sha256 then return jsonb_build_object('ok',false,'reason','conflict'); end if;
 policy:=public.notebook_material_recognition_billing_policy(p_user_id);
 if (policy->>'ok')::boolean is distinct from true then return policy; end if;
 if (policy->>'billingSkipped')::boolean then quoted_per_page:=0; quoted_credits:=0;
 else
  if p_per_page_credits=0 then return jsonb_build_object('ok',false,'reason','billing_policy_changed'); end if;
  quoted_per_page:=p_per_page_credits; quoted_credits:=p_estimated_credits;
 end if;
 select array_agg(n order by n) into selected from unnest(p_pages) n;
 select * into j from public.notebook_material_recognition_jobs n where n.id=p_job_id;
 if found then
  if j.user_id<>p_user_id or j.material_id<>p_material_id or j.selected_pages<>selected or j.expected_pages_sha256<>p_expected_pages_sha256
    or j.approval_hash<>p_approval_hash or j.estimated_credits<>quoted_credits or j.per_page_credits<>quoted_per_page
    or j.pricing<>p_pricing or j.billing_policy<>policy or j.max_tokens<>p_max_tokens or j.expires_at<>p_expires_at then
   return jsonb_build_object('ok',false,'reason','conflict');
  end if;
  return jsonb_build_object('ok',true,'job',to_jsonb(j));
 end if;
 if exists(select 1 from public.notebook_material_recognition_pages n where n.user_id=p_user_id and n.material_id=p_material_id and n.page_number=any(selected)
    and ((n.approved_at is not null and n.status in ('pending_upload','queued','running','provider_completed','succeeded','unknown'))
      or (n.status='failed' and n.billing_status not in ('settled','released','not_required','over_budget')))) then
  return jsonb_build_object('ok',false,'reason','conflict');
 end if;
 insert into public.notebook_material_recognition_jobs(id,user_id,material_id,selected_pages,expected_pages_sha256,approval_hash,expires_at,estimated_credits,per_page_credits,pricing,billing_policy,max_tokens)
 values(p_job_id,p_user_id,p_material_id,selected,p_expected_pages_sha256,p_approval_hash,p_expires_at,quoted_credits,quoted_per_page,p_pricing,policy,p_max_tokens) returning * into j;
 insert into public.notebook_material_recognition_pages(id,user_id,job_id,material_id,page_number)
 select pg_catalog.gen_random_uuid(),p_user_id,p_job_id,p_material_id,n from unnest(selected) n;
 return jsonb_build_object('ok',true,'job',to_jsonb(j));
end; $$;

create or replace function public.approve_notebook_material_recognition(p_user_id uuid,p_job_id uuid,p_approval_hash text,p_consent boolean)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare j public.notebook_material_recognition_jobs%rowtype; m public.notebook_materials%rowtype; items jsonb; policy jsonb;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,611));
 select * into j from public.notebook_material_recognition_jobs n where n.id=p_job_id and n.user_id=p_user_id for update;
 if not found then return jsonb_build_object('ok',false,'reason','missing'); end if;
 if p_consent is distinct from true or p_approval_hash is distinct from j.approval_hash then return jsonb_build_object('ok',false,'reason','invalid'); end if;
 -- Recheck at confirmation, including repeat confirmation, before authorizing source upload.
 policy:=public.notebook_material_recognition_billing_policy(p_user_id);
 if (policy->>'ok')::boolean is distinct from true then return policy; end if;
 if j.per_page_credits=0 and not (policy->>'billingSkipped')::boolean then
  return jsonb_build_object('ok',false,'reason','billing_policy_changed');
 end if;
 -- Existing exact approval is a receipt, not a new write or another billable call.
 if j.user_approved_at is not null then
  select coalesce(jsonb_agg(to_jsonb(n) order by n.page_number),'[]'::jsonb) into items from public.notebook_material_recognition_pages n where n.job_id=j.id and n.user_id=p_user_id;
  return jsonb_build_object('ok',true,'job',to_jsonb(j),'pages',items);
 end if;
 if j.expires_at<=now() then return jsonb_build_object('ok',false,'reason','expired'); end if;
 if not public.notebook_material_can_write(p_user_id) then return jsonb_build_object('ok',false,'reason','locked'); end if;
 select * into m from public.notebook_materials n where n.id=j.material_id and n.user_id=p_user_id and n.deleted_at is null for update;
 if not found then return jsonb_build_object('ok',false,'reason','missing'); end if;
 if m.status='deleting' or right(coalesce(m.pages_key,''),64)<>j.expected_pages_sha256 then return jsonb_build_object('ok',false,'reason','conflict'); end if;
 perform public.notebook_material_assert_book(p_user_id,m.notebook_id);
 if exists(select 1 from public.notebook_material_recognition_pages n where n.user_id=p_user_id and n.material_id=j.material_id and n.page_number=any(j.selected_pages) and n.job_id<>j.id
    and ((n.approved_at is not null and n.status in ('pending_upload','queued','running','provider_completed','succeeded','unknown'))
      or (n.status='failed' and n.billing_status not in ('settled','released','not_required','over_budget')))) then
  return jsonb_build_object('ok',false,'reason','conflict');
 end if;
 update public.notebook_material_recognition_jobs set user_approved_at=now(),updated_at=now() where id=j.id returning * into j;
 update public.notebook_material_recognition_pages set approved_at=j.user_approved_at,updated_at=now() where job_id=j.id and user_id=p_user_id;
 select coalesce(jsonb_agg(to_jsonb(n) order by n.page_number),'[]'::jsonb) into items from public.notebook_material_recognition_pages n where n.job_id=j.id and n.user_id=p_user_id;
 return jsonb_build_object('ok',true,'job',to_jsonb(j),'pages',items);
end; $$;

create or replace function public.attach_notebook_material_recognition_source(p_user_id uuid,p_job_id uuid,p_page_number integer,p_source_key text,p_sha256 text,p_byte_size bigint)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare j public.notebook_material_recognition_jobs%rowtype; m public.notebook_materials%rowtype; page public.notebook_material_recognition_pages%rowtype;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,611));
 select * into j from public.notebook_material_recognition_jobs n where n.id=p_job_id and n.user_id=p_user_id;
 if not found then return jsonb_build_object('ok',false,'reason','missing'); end if;
 if j.user_approved_at is null then return jsonb_build_object('ok',false,'reason','approval_required'); end if;
 if not public.notebook_material_can_write(p_user_id) then return jsonb_build_object('ok',false,'reason','locked'); end if;
 select * into m from public.notebook_materials n where n.id=j.material_id and n.user_id=p_user_id and n.deleted_at is null for update;
 if not found then return jsonb_build_object('ok',false,'reason','missing'); end if;
 if m.status='deleting' then return jsonb_build_object('ok',false,'reason','conflict'); end if;
 perform public.notebook_material_assert_book(p_user_id,m.notebook_id);
 select * into page from public.notebook_material_recognition_pages n where n.job_id=j.id and n.user_id=p_user_id and n.material_id=m.id and n.page_number=p_page_number for update;
 if not found then return jsonb_build_object('ok',false,'reason','missing'); end if;
 if p_source_key is null or p_sha256 is null or p_byte_size is null or p_byte_size not between 1 and 921600
   or p_source_key<>p_user_id::text||'/materials/'||m.id::text||'/scan-'||p_page_number::text||'/'||p_sha256
   or not exists(select 1 from public.notebook_material_assets a where a.object_key=p_source_key and a.user_id=p_user_id and a.material_id=m.id and a.part='scan-'||p_page_number::text
    and a.sha256=p_sha256 and a.byte_size=p_byte_size and a.status='ready') then
  return jsonb_build_object('ok',false,'reason','invalid');
 end if;
 if page.source_key is not null then
  if page.source_key<>p_source_key or page.source_sha256<>p_sha256 or page.source_byte_size<>p_byte_size then return jsonb_build_object('ok',false,'reason','conflict'); end if;
  return jsonb_build_object('ok',true,'page',to_jsonb(page));
 end if;
 if page.status<>'pending_upload' then return jsonb_build_object('ok',false,'reason','conflict'); end if;
 update public.notebook_material_recognition_pages set source_key=p_source_key,source_sha256=p_sha256,source_byte_size=p_byte_size,status='queued',updated_at=now() where id=page.id returning * into page;
 return jsonb_build_object('ok',true,'page',to_jsonb(page));
end; $$;

create or replace function public.lease_notebook_material_recognition_dispatch(p_page_id uuid,p_before timestamptz)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare page public.notebook_material_recognition_pages%rowtype;
begin
 select * into page from public.notebook_material_recognition_pages n where n.id=p_page_id for update;
 if not found or page.status not in ('queued','provider_completed') or page.approved_at is null or p_before is null
   or page.updated_at>p_before
   or (page.status='provider_completed' and coalesce(page.last_heartbeat_at,page.updated_at)>least(p_before,now()-interval '15 minutes'))
   or (page.last_dispatched_at is not null and page.last_dispatched_at>least(p_before,now()-interval '30 seconds')) then return null; end if;
 update public.notebook_material_recognition_pages set last_dispatched_at=now(),dispatch_attempt_count=dispatch_attempt_count+1 where id=page.id returning * into page;
 return to_jsonb(page);
end; $$;

create or replace function public.claim_notebook_material_recognition_page(p_page_id uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare page public.notebook_material_recognition_pages%rowtype;
begin
 select * into page from public.notebook_material_recognition_pages n where n.id=p_page_id for update;
 if not found or page.approved_at is null then return null; end if;
 if page.status='running' then
  if coalesce(page.last_heartbeat_at,page.updated_at)>now()-interval '15 minutes' then return null; end if;
  if page.provider_started_at is not null then
   update public.notebook_material_recognition_pages set status=case when provider_completed_at is null then 'unknown' else 'provider_completed' end,
    failure_kind=case when provider_completed_at is null then 'provider_outcome_unknown' else failure_kind end,updated_at=now() where id=page.id;
   return null;
  end if;
 elsif page.status='provider_completed' then
  -- A bounded R2 publication can take five minutes. Its receipt lease must outlive it.
  if coalesce(page.last_heartbeat_at,page.updated_at)>now()-interval '15 minutes' then return null; end if;
 elsif page.status<>'queued' then return null;
 end if;
 -- Recovery of a saved receipt changes only its processing lease. It never authorizes a call.
 update public.notebook_material_recognition_pages set status=case when provider_completed_at is null then 'running' else 'provider_completed' end,
  attempt_count=attempt_count+1,last_heartbeat_at=now(),updated_at=now() where id=page.id returning * into page;
 return to_jsonb(page);
end; $$;

create or replace function public.reserve_notebook_material_recognition_usage(p_page_id uuid,p_execution_attempt integer,p_pricing jsonb,p_estimate jsonb,p_max_tokens integer)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare page public.notebook_material_recognition_pages%rowtype; j public.notebook_material_recognition_jobs%rowtype;
 m public.notebook_materials%rowtype; reserved record; released record; credits integer; cache jsonb; target uuid; policy jsonb;
begin
 select n.user_id into target from public.notebook_material_recognition_pages n where n.id=p_page_id;
 if not found then return jsonb_build_object('ok',false,'reason','execution_lost'); end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(target::text,611));
 select * into page from public.notebook_material_recognition_pages n where n.id=p_page_id and n.attempt_count=p_execution_attempt and n.status='running' for update;
 if not found then return jsonb_build_object('ok',false,'reason','execution_lost'); end if;
 select * into j from public.notebook_material_recognition_jobs n where n.id=page.job_id and n.user_id=page.user_id and n.material_id=page.material_id;
 if not found or j.user_approved_at is null or page.approved_at is null then return jsonb_build_object('ok',false,'reason','approval_required'); end if;
 if page.provider_started_at is not null then return jsonb_build_object('ok',false,'reason','provider_already_started'); end if;
 if not public.notebook_material_can_write(page.user_id) then return jsonb_build_object('ok',false,'reason','locked'); end if;
 select * into m from public.notebook_materials n where n.id=page.material_id and n.user_id=page.user_id and n.deleted_at is null;
 if not found or m.status='deleting' then return jsonb_build_object('ok',false,'reason','missing'); end if;
 perform public.notebook_material_assert_book(page.user_id,m.notebook_id);
 if p_pricing is distinct from j.pricing or p_max_tokens is distinct from j.max_tokens or jsonb_typeof(p_estimate) is distinct from 'object'
  or coalesce(p_estimate->>'reservedCredits','') !~ '^(0|[1-9][0-9]{0,6})$' then return jsonb_build_object('ok',false,'reason','invalid'); end if;
 credits:=(p_estimate->>'reservedCredits')::integer;
 policy:=public.notebook_material_recognition_billing_policy(page.user_id);
 if (policy->>'ok')::boolean is distinct from true then return policy; end if;
 if not (policy->>'billingSkipped')::boolean and (j.per_page_credits=0 or page.billing_skipped) then
  -- A zero quote or cached zero execution can never become a new debit.
  update public.notebook_material_recognition_pages set status='failed',billing_status='not_required',failure_kind='billing_policy_changed',
   last_heartbeat_at=now(),updated_at=now() where id=page.id returning * into page;
  return jsonb_build_object('ok',false,'reason','billing_policy_changed','page',to_jsonb(page));
 end if;
 if not (policy->>'billingSkipped')::boolean and credits<>j.per_page_credits then return jsonb_build_object('ok',false,'reason','estimate_changed'); end if;
 if (policy->>'billingSkipped')::boolean then
  if page.token_reservation is not null and not page.billing_skipped then
   select * into released from public.release_deepseek_token_usage(page.user_id,page.reservation_key,'billing_skipped_before_provider');
   if released.ok is distinct from true or released.status<>'released' then return jsonb_build_object('ok',false,'reason','reservation_not_active'); end if;
  end if;
  cache:=jsonb_build_object('reservationKey','scan:'||page.id::text||':'||page.call_generation::text,'reservedCredits',0,'usedTopup',false,
   'pricing',p_pricing,'estimate',p_estimate,'maxTokens',p_max_tokens,'usageRow',null,'status','billing_skipped','billingSkipped',true,'billingPolicy',policy);
  update public.notebook_material_recognition_pages set reservation_key=cache->>'reservationKey',token_reservation=cache,billing_skipped=true,
   billing_status='not_required',reserved_credits=0,charged_credits=0,last_heartbeat_at=now(),updated_at=now() where id=page.id returning * into page;
  return jsonb_build_object('ok',true,'page',to_jsonb(page));
 end if;
 if page.token_reservation is not null then return jsonb_build_object('ok',true,'page',to_jsonb(page)); end if;
 select * into reserved from public.reserve_provider_token_usage(page.user_id,'scan:'||page.id::text||':'||page.call_generation::text,'default',credits,p_pricing->>'provider',p_pricing->>'model');
 if reserved.ok is distinct from true then
  update public.notebook_material_recognition_pages set status='failed',billing_status='not_required',
   failure_kind=left(coalesce(reserved.reason,'reservation_failed'),100),last_heartbeat_at=now(),updated_at=now() where id=page.id returning * into page;
  return jsonb_build_object('ok',false,'reason',coalesce(reserved.reason,'reservation_failed'),'page',to_jsonb(page),'usageRow',to_jsonb(reserved));
 end if;
 cache:=jsonb_build_object('reservationKey',reserved.reservation_key,'reservedCredits',reserved.reserved_credits,'usedTopup',reserved.used_topup,
  'pricing',p_pricing,'estimate',p_estimate,'maxTokens',p_max_tokens,'usageRow',to_jsonb(reserved),'status','reserved','billingSkipped',false,'billingPolicy',policy);
 update public.notebook_material_recognition_pages set reservation_key=reserved.reservation_key,token_reservation=cache,billing_skipped=false,billing_status='reserved',reserved_credits=reserved.reserved_credits,
  last_heartbeat_at=now(),updated_at=now() where id=page.id returning * into page;
 return jsonb_build_object('ok',true,'page',to_jsonb(page));
end; $$;

create or replace function public.authorize_notebook_material_recognition_provider(p_page_id uuid,p_execution_attempt integer)
returns boolean language plpgsql security invoker set search_path='' as $$
declare page public.notebook_material_recognition_pages%rowtype; j public.notebook_material_recognition_jobs%rowtype;
 m public.notebook_materials%rowtype; marked record; released record; target uuid; policy jsonb; cache jsonb;
begin
 select n.user_id into target from public.notebook_material_recognition_pages n where n.id=p_page_id;
 if not found then return false; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(target::text,611));
 select * into page from public.notebook_material_recognition_pages n where n.id=p_page_id and n.attempt_count=p_execution_attempt and n.status='running' for update;
 if not found or page.provider_started_at is not null or page.provider_completed_at is not null or page.token_reservation is null
  or page.billing_status not in ('reserved','not_required') or (page.billing_status='not_required' and not page.billing_skipped)
  or page.approved_at is null or page.reservation_key is distinct from 'scan:'||page.id::text||':'||page.call_generation::text then return false; end if;
 if not public.notebook_material_can_write(page.user_id) then return false; end if;
 select * into m from public.notebook_materials n where n.id=page.material_id and n.user_id=page.user_id and n.deleted_at is null;
 if not found or m.status='deleting' then return false; end if;
 perform public.notebook_material_assert_book(page.user_id,m.notebook_id);
 select * into j from public.notebook_material_recognition_jobs n where n.id=page.job_id and n.user_id=page.user_id and n.material_id=page.material_id;
 if not found or j.user_approved_at is null then return false; end if;
 policy:=public.notebook_material_recognition_billing_policy(page.user_id);
 if (policy->>'ok')::boolean is distinct from true then return false; end if;
 if not (policy->>'billingSkipped')::boolean and (j.per_page_credits=0 or page.billing_skipped) then
  update public.notebook_material_recognition_pages set status='failed',billing_status='not_required',failure_kind='billing_policy_changed',
   last_heartbeat_at=now(),updated_at=now() where id=page.id;
  return false;
 end if;
 cache:=page.token_reservation;
 if (policy->>'billingSkipped')::boolean then
  if not page.billing_skipped then
   select * into released from public.release_deepseek_token_usage(page.user_id,page.reservation_key,'billing_skipped_before_provider');
   if released.ok is distinct from true or released.status<>'released' then return false; end if;
  end if;
  cache:=cache||jsonb_build_object('reservedCredits',0,'usedTopup',false,'usageRow',null,'status','billing_skipped','billingSkipped',true,'billingPolicy',policy);
 else
  select * into marked from public.mark_deepseek_provider_started(page.user_id,page.reservation_key);
  if marked.ok is distinct from true or marked.status<>'provider_started' then
   if marked.status in ('released','settled','over_budget') then
    update public.notebook_material_recognition_pages set status='failed',failure_kind='reservation_not_active',billing_status=marked.status,
     token_reservation=token_reservation||jsonb_build_object('status',marked.status),updated_at=now() where id=page.id;
   end if;
   return false;
  end if;
  cache:=cache||jsonb_build_object('status','provider_started','billingSkipped',false,'billingPolicy',policy);
 end if;
 -- Both free and paid provider permissions share this persisted one-time boundary.
 update public.notebook_material_recognition_pages set provider_started_at=now(),billing_skipped=(policy->>'billingSkipped')::boolean,
  billing_status=case when (policy->>'billingSkipped')::boolean then 'not_required' else 'provider_started' end,
  reserved_credits=case when (policy->>'billingSkipped')::boolean then 0 else reserved_credits end,
  charged_credits=case when (policy->>'billingSkipped')::boolean then 0 else charged_credits end,token_reservation=cache,last_heartbeat_at=now(),updated_at=now() where id=page.id;
 return true;
end; $$;

create or replace function public.persist_notebook_material_recognition_result(
 p_page_id uuid,p_execution_attempt integer,p_text text,p_title text,p_provider_usage jsonb,p_finish_reason text,p_provider_request_id text,p_failure_kind text
)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare page public.notebook_material_recognition_pages%rowtype;
begin
 select * into page from public.notebook_material_recognition_pages n where n.id=p_page_id and n.attempt_count=p_execution_attempt
  and n.status in ('running','unknown','provider_completed') for update;
 if not found or page.provider_started_at is null then return null; end if;
 if page.provider_completed_at is not null then return to_jsonb(page); end if;
 if length(p_text)>30000 or length(p_title)>120 or length(p_provider_request_id)>200 or length(p_finish_reason)>100 or length(p_failure_kind)>100
  or (p_provider_usage is not null and jsonb_typeof(p_provider_usage)<>'object')
  or (p_text is null and coalesce(length(p_failure_kind),0)=0) or (p_text is not null and length(trim(p_text))=0) then return null; end if;
 update public.notebook_material_recognition_pages set status='provider_completed',recognized_text=case when p_failure_kind is not null then null else p_text end,title=p_title,provider_usage=p_provider_usage,
  provider_completed_at=now(),finish_reason=p_finish_reason,provider_request_id=p_provider_request_id,failure_kind=p_failure_kind,
  last_heartbeat_at=now(),updated_at=now() where id=page.id returning * into page;
 return to_jsonb(page);
end; $$;

create or replace function public.record_notebook_material_recognition_usage_if_owner(
 p_job_id uuid,p_execution_attempt integer,p_target_user_id uuid,p_reservation_key text,
 p_input_tokens integer,p_output_tokens integer,p_reasoning_tokens integer,p_image_tokens integer,p_calculated_credits integer,
 p_provider_usage_available boolean default true,p_image_tokens_reported boolean default false
)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare page public.notebook_material_recognition_pages%rowtype; billed record;
begin
 select * into page from public.notebook_material_recognition_pages n where n.id=p_job_id and n.user_id=p_target_user_id and n.attempt_count=p_execution_attempt
  and n.reservation_key=p_reservation_key and n.reservation_key='scan:'||n.id::text||':'||n.call_generation::text and n.status='provider_completed' for update;
 if not found or page.provider_started_at is null or page.provider_completed_at is null or page.billing_skipped then return null; end if;
 select * into billed from public.record_deepseek_provider_usage(p_target_user_id,p_reservation_key,p_input_tokens,p_output_tokens,p_reasoning_tokens,p_image_tokens,
  p_calculated_credits,p_provider_usage_available,p_image_tokens_reported);
 if billed.ok and billed.status in ('provider_completed','settled','over_budget') then
  update public.notebook_material_recognition_pages set billing_status=billed.status,
   token_reservation=token_reservation||jsonb_build_object('status',billed.status),last_heartbeat_at=now(),updated_at=now() where id=page.id;
 end if;
 return to_jsonb(billed);
end; $$;

create or replace function public.settle_notebook_material_recognition_usage_if_owner(
 p_job_id uuid,p_execution_attempt integer,p_target_user_id uuid,p_reservation_key text,
 p_input_tokens integer,p_output_tokens integer,p_reasoning_tokens integer,p_image_tokens integer,p_charged_credits integer,
 p_provider_usage_available boolean default true,p_image_tokens_reported boolean default false
)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare page public.notebook_material_recognition_pages%rowtype; billed record;
begin
 select * into page from public.notebook_material_recognition_pages n where n.id=p_job_id and n.user_id=p_target_user_id and n.attempt_count=p_execution_attempt
  and n.reservation_key=p_reservation_key and n.reservation_key='scan:'||n.id::text||':'||n.call_generation::text and n.status='provider_completed' for update;
 if not found or page.provider_started_at is null or page.provider_completed_at is null or page.billing_skipped or page.billing_status not in ('provider_completed','settled','over_budget') then return null; end if;
 select * into billed from public.settle_deepseek_token_usage(p_target_user_id,p_reservation_key,p_input_tokens,p_output_tokens,p_reasoning_tokens,p_image_tokens,
  p_charged_credits,p_provider_usage_available,p_image_tokens_reported);
 -- Original settle may report over_budget with ok=false. Preserve its actual ledger state.
 if billed.status in ('settled','over_budget') then
  update public.notebook_material_recognition_pages set billing_status=billed.status,charged_credits=coalesce(billed.charged_credits,0),
   failure_kind=case when billed.status='over_budget' then coalesce(failure_kind,'actual_charge_exceeds_reservation') else failure_kind end,
   token_reservation=token_reservation||jsonb_build_object('status',billed.status),last_heartbeat_at=now(),updated_at=now() where id=page.id;
 end if;
 return to_jsonb(billed);
end; $$;

create or replace function public.release_notebook_material_recognition_usage_if_owner(
 p_job_id uuid,p_execution_attempt integer,p_target_user_id uuid,p_reservation_key text,p_release_reason text default 'provider_error'
)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare page public.notebook_material_recognition_pages%rowtype; billed record;
begin
 select * into page from public.notebook_material_recognition_pages n where n.id=p_job_id and n.user_id=p_target_user_id and n.attempt_count=p_execution_attempt
  and n.reservation_key=p_reservation_key and n.reservation_key='scan:'||n.id::text||':'||n.call_generation::text and n.status in ('pending_upload','queued','running','failed') for update;
 -- Unknown requests are never released: provider_started is a durable cost boundary.
 if not found or page.provider_started_at is not null or page.provider_completed_at is not null or page.billing_skipped then return null; end if;
 select * into billed from public.release_deepseek_token_usage(p_target_user_id,p_reservation_key,p_release_reason);
 if billed.ok and billed.status='released' then
  update public.notebook_material_recognition_pages set billing_status='released',failure_kind=coalesce(failure_kind,p_release_reason),
   token_reservation=token_reservation||jsonb_build_object('status','released'),last_heartbeat_at=now(),updated_at=now() where id=page.id;
 end if;
 return to_jsonb(billed);
end; $$;

create or replace function public.finalize_notebook_material_recognition_page(p_page_id uuid,p_execution_attempt integer,p_published_pages_sha256 text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare page public.notebook_material_recognition_pages%rowtype; m public.notebook_materials%rowtype;
begin
 select * into page from public.notebook_material_recognition_pages n where n.id=p_page_id and n.attempt_count=p_execution_attempt
  and n.status in ('running','provider_completed','failed','succeeded') for update;
 if not found then return null; end if;
 if page.status in ('failed','succeeded') then return to_jsonb(page); end if;
 if page.billing_status='over_budget' or (page.recognized_text is null and page.failure_kind is not null and page.billing_status in ('settled','released','not_required')) then
  update public.notebook_material_recognition_pages set status='failed',recognized_text=null,provider_usage=null,updated_at=now(),last_heartbeat_at=now() where id=page.id returning * into page;
  return to_jsonb(page);
 end if;
 if (page.billing_status not in ('settled','not_required') or (page.billing_status='not_required' and not page.billing_skipped)) or page.recognized_text is null or page.failure_kind is not null or page.provider_completed_at is null
  or p_published_pages_sha256 is null or p_published_pages_sha256 !~ '^[a-f0-9]{64}$' then return null; end if;
 select * into m from public.notebook_materials n where n.id=page.material_id and n.user_id=page.user_id and n.deleted_at is null;
 if not found or m.status='deleting' or right(coalesce(m.pages_key,''),64)<>p_published_pages_sha256 then return null; end if;
 -- The complete page now lives in verified R2 JSON. Keep only job/billing metadata.
 update public.notebook_material_recognition_pages set status='succeeded',recognized_text=null,provider_usage=null,updated_at=now(),last_heartbeat_at=now() where id=page.id returning * into page;
 return to_jsonb(page);
end; $$;

create or replace function public.defer_notebook_material_recognition_page(p_page_id uuid,p_execution_attempt integer,p_failure_kind text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare page public.notebook_material_recognition_pages%rowtype;
begin
 select * into page from public.notebook_material_recognition_pages n where n.id=p_page_id and n.attempt_count=p_execution_attempt
  and n.status in ('running','provider_completed','unknown') for update;
 if not found then return null; end if;
 -- A student's later ready text wins. This paid known conflict is terminal;
 -- it is never an unknown provider call or an invitation to bill another retry.
 if page.provider_completed_at is not null and (page.billing_status='settled' or page.billing_status='not_required' and page.billing_skipped) and p_failure_kind='recognition_page_changed' then
  update public.notebook_material_recognition_pages set status='failed',failure_kind=p_failure_kind,
   recognized_text=null,provider_usage=null,last_heartbeat_at=now(),updated_at=now() where id=page.id returning * into page;
  return to_jsonb(page);
 end if;
 update public.notebook_material_recognition_pages set
  status=case when provider_completed_at is not null then 'provider_completed' when provider_started_at is not null then 'unknown'
   when billing_status in ('settled','released','over_budget','not_required') then 'failed'
   when token_reservation is null and p_failure_kind in ('source_missing','source_invalid','provider_config_missing','notebook_study_locked','locked','missing','reservation_not_active') then 'failed' else 'queued' end,
  billing_status=case when provider_started_at is null and token_reservation is null
   and p_failure_kind in ('source_missing','source_invalid','provider_config_missing','notebook_study_locked','locked','missing','reservation_not_active') then 'not_required' else billing_status end,
  failure_kind=case when provider_completed_at is not null then failure_kind else left(coalesce(p_failure_kind,'deferred'),100) end,
  -- This execution has ended. Release only receipt processing; provider permission never resets.
  last_heartbeat_at=case when provider_completed_at is not null then now()-interval '15 minutes 1 second' else now() end,
  updated_at=now() where id=page.id returning * into page;
 return to_jsonb(page);
end; $$;

create or replace function public.notebook_material_recognition_recovery_due(p_before timestamptz,p_limit integer default 30)
returns setof public.notebook_material_recognition_pages language plpgsql security invoker set search_path='' as $$
declare page public.notebook_material_recognition_pages%rowtype;
begin
 if p_before is null then return; end if;
 for page in select n.* from public.notebook_material_recognition_pages n where n.status='running'
   and coalesce(n.last_heartbeat_at,n.updated_at)<least(p_before,now()-interval '15 minutes')
   order by n.updated_at limit greatest(1,least(100,coalesce(p_limit,30))) for update skip locked loop
  update public.notebook_material_recognition_pages set
   status=case when provider_completed_at is not null then 'provider_completed' when provider_started_at is not null then 'unknown' else 'queued' end,
   failure_kind=case when provider_started_at is not null and provider_completed_at is null then 'provider_outcome_unknown' else failure_kind end,
   updated_at=now() where id=page.id;
 end loop;
 -- A stale provider call is deliberately absent from this dispatch result.
 return query select n.* from public.notebook_material_recognition_pages n where n.status in ('queued','provider_completed') and n.approved_at is not null
  and (n.status='queued' or coalesce(n.last_heartbeat_at,n.updated_at)<=least(p_before,now()-interval '15 minutes'))
  and (n.last_dispatched_at is null or n.last_dispatched_at<least(p_before,now()-interval '30 seconds'))
  order by n.updated_at limit greatest(1,least(100,coalesce(p_limit,30)));
end; $$;

-- Narrow receipt publisher: downgraded users may finish a previously paid receipt.
-- This grants neither new recognition, a general material edit nor any new provider call.
create or replace function public.reserve_notebook_material_recognition_pages_asset(
 p_page_id uuid,p_execution_attempt integer,p_object_key text,p_sha256 text,p_byte_size bigint,p_expected_pages_sha256 text
)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare page public.notebook_material_recognition_pages%rowtype; m public.notebook_materials%rowtype;
 asset public.notebook_material_assets%rowtype; target uuid; used_bytes bigint;
begin
 select n.user_id into target from public.notebook_material_recognition_pages n where n.id=p_page_id;
 if not found then return jsonb_build_object('ok',false,'reason','execution_lost'); end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(target::text,611));
 select * into page from public.notebook_material_recognition_pages n where n.id=p_page_id and n.user_id=target and n.attempt_count=p_execution_attempt and n.status='provider_completed' for update;
 if not found or page.approved_at is null or page.provider_completed_at is null or page.recognized_text is null or page.failure_kind is not null or page.billing_status not in ('settled','not_required') or (page.billing_status='not_required' and not page.billing_skipped) then
  return jsonb_build_object('ok',false,'reason','execution_lost');
 end if;
 if exists(select 1 from public.account_restrictions r where r.user_id=target and (r.banned or r.deleting)) then return jsonb_build_object('ok',false,'reason','locked'); end if;
 select * into m from public.notebook_materials n where n.id=page.material_id and n.user_id=target and n.deleted_at is null for update;
 if not found then return jsonb_build_object('ok',false,'reason','missing'); end if;
 if m.status='deleting' or m.original_key is null then return jsonb_build_object('ok',false,'reason','conflict'); end if;
 perform public.notebook_material_assert_book(target,m.notebook_id);
 if p_sha256 is null or p_sha256 !~ '^[a-f0-9]{64}$' or p_byte_size is null or p_byte_size not between 1 and 9437184
  or p_object_key is null or p_object_key<>target::text||'/materials/'||m.id::text||'/pages/'||p_sha256 then return jsonb_build_object('ok',false,'reason','invalid'); end if;
 if right(coalesce(m.pages_key,''),64)<>coalesce(p_expected_pages_sha256,'') and m.pages_key is distinct from p_object_key then return jsonb_build_object('ok',false,'reason','conflict'); end if;
 select * into asset from public.notebook_material_assets a where a.object_key=p_object_key and a.user_id=target and a.material_id=m.id for update;
 if found then
  if asset.part<>'pages' or asset.sha256<>p_sha256 or asset.byte_size<>p_byte_size then return jsonb_build_object('ok',false,'reason','invalid'); end if;
  if asset.status='deleting' then return jsonb_build_object('ok',false,'reason','conflict'); end if;
  update public.notebook_material_assets set updated_at=now() where object_key=p_object_key;
  update public.notebook_materials set updated_at=now() where id=m.id;
  update public.notebook_material_recognition_pages set last_heartbeat_at=now(),updated_at=now() where id=page.id;
  return jsonb_build_object('ok',true,'status',asset.status);
 end if;
 if exists(select 1 from public.notebook_material_assets a where a.material_id=m.id and a.part='pages' and a.status='pending') then return jsonb_build_object('ok',false,'reason','conflict'); end if;
 select coalesce(sum(a.byte_size),0) into used_bytes from public.notebook_material_assets a where a.user_id=target;
 if used_bytes+p_byte_size>2147483648 then return jsonb_build_object('ok',false,'reason','quota'); end if;
 insert into public.notebook_material_assets(user_id,material_id,part,object_key,sha256,byte_size) values(target,m.id,'pages',p_object_key,p_sha256,p_byte_size);
 update public.notebook_materials set updated_at=now() where id=m.id;
 update public.notebook_material_recognition_pages set last_heartbeat_at=now(),updated_at=now() where id=page.id;
 return jsonb_build_object('ok',true,'status','pending');
end; $$;

create or replace function public.finalize_notebook_material_recognition_pages_asset(
 p_page_id uuid,p_execution_attempt integer,p_object_key text,p_status text,p_outline jsonb,p_text_tokens integer,p_expected_pages_sha256 text
)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare page public.notebook_material_recognition_pages%rowtype; m public.notebook_materials%rowtype;
 asset public.notebook_material_assets%rowtype; target uuid; old_key text;
begin
 select n.user_id into target from public.notebook_material_recognition_pages n where n.id=p_page_id;
 if not found then return jsonb_build_object('ok',false,'reason','execution_lost'); end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(target::text,611));
 select * into page from public.notebook_material_recognition_pages n where n.id=p_page_id and n.user_id=target and n.attempt_count=p_execution_attempt and n.status='provider_completed' for update;
 if not found or page.approved_at is null or page.provider_completed_at is null or page.recognized_text is null or page.failure_kind is not null or page.billing_status not in ('settled','not_required') or (page.billing_status='not_required' and not page.billing_skipped) then
  return jsonb_build_object('ok',false,'reason','execution_lost');
 end if;
 if exists(select 1 from public.account_restrictions r where r.user_id=target and (r.banned or r.deleting)) then return jsonb_build_object('ok',false,'reason','locked'); end if;
 select * into m from public.notebook_materials n where n.id=page.material_id and n.user_id=target and n.deleted_at is null for update;
 if not found then return jsonb_build_object('ok',false,'reason','missing'); end if;
 if m.status='deleting' or m.original_key is null then return jsonb_build_object('ok',false,'reason','conflict'); end if;
 perform public.notebook_material_assert_book(target,m.notebook_id);
 select * into asset from public.notebook_material_assets a where a.object_key=p_object_key and a.user_id=target and a.material_id=m.id and a.part='pages' for update;
 if not found then return jsonb_build_object('ok',false,'reason','missing'); end if;
 if asset.status='deleting' then return jsonb_build_object('ok',false,'reason','conflict'); end if;
 if asset.byte_size not between 1 and 9437184 or p_object_key<>target::text||'/materials/'||m.id::text||'/pages/'||asset.sha256 then return jsonb_build_object('ok',false,'reason','invalid'); end if;
 if right(coalesce(m.pages_key,''),64)<>coalesce(p_expected_pages_sha256,'') and m.pages_key is distinct from p_object_key then return jsonb_build_object('ok',false,'reason','conflict'); end if;
 if p_status is null or p_status not in ('uploaded','ready') or jsonb_typeof(p_outline) is distinct from 'array' or p_text_tokens is null or p_text_tokens<0 then return jsonb_build_object('ok',false,'reason','invalid'); end if;
 old_key:=m.pages_key;
 update public.notebook_materials set pages_key=p_object_key,status=p_status,outline=p_outline,text_tokens=p_text_tokens,updated_at=now() where id=m.id returning * into m;
 update public.notebook_material_assets set status='ready',updated_at=now() where object_key=p_object_key;
 update public.notebook_material_recognition_pages set last_heartbeat_at=now(),updated_at=now() where id=page.id;
 return jsonb_build_object('ok',true,'material',to_jsonb(m),'obsoleteKey',case when old_key<>p_object_key then old_key else null end);
end; $$;

-- A newer paid receipt may replace an abandoned pending pages payload after its
-- bounded upload has certainly ended. Only claim here; keep its counted tombstone
-- for the ordinary 24-hour late-write resweep before any metadata is removed.
create or replace function public.claim_notebook_material_recognition_orphan_pages_asset(p_page_id uuid,p_execution_attempt integer)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare page public.notebook_material_recognition_pages%rowtype; m public.notebook_materials%rowtype;
 asset public.notebook_material_assets%rowtype; target uuid;
begin
 select n.user_id into target from public.notebook_material_recognition_pages n where n.id=p_page_id;
 if not found then return jsonb_build_object('ok',false,'reason','execution_lost'); end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(target::text,611));
 select * into page from public.notebook_material_recognition_pages n where n.id=p_page_id and n.user_id=target and n.attempt_count=p_execution_attempt and n.status='provider_completed' for update;
 if not found or page.approved_at is null or page.provider_completed_at is null or page.recognized_text is null or page.failure_kind is not null or page.billing_status not in ('settled','not_required') or (page.billing_status='not_required' and not page.billing_skipped) then
  return jsonb_build_object('ok',false,'reason','execution_lost');
 end if;
 if exists(select 1 from public.account_restrictions r where r.user_id=target and (r.banned or r.deleting)) then return jsonb_build_object('ok',false,'reason','locked'); end if;
 select * into m from public.notebook_materials n where n.id=page.material_id and n.user_id=target and n.deleted_at is null for update;
 if not found then return jsonb_build_object('ok',false,'reason','missing'); end if;
 if m.status='deleting' or m.original_key is null then return jsonb_build_object('ok',false,'reason','conflict'); end if;
 perform public.notebook_material_assert_book(target,m.notebook_id);
 select * into asset from public.notebook_material_assets a where a.user_id=target and a.material_id=m.id and a.part='pages' and a.status='pending'
  and a.updated_at<=now()-interval '15 minutes' and a.object_key is distinct from m.pages_key and a.object_key is distinct from m.original_key
  and a.object_key=target::text||'/materials/'||m.id::text||'/pages/'||a.sha256
  order by a.updated_at,a.object_key limit 1 for update;
 if not found then return jsonb_build_object('ok',true,'objectKey',null); end if;
 update public.notebook_material_assets set status='deleting',updated_at=now() where object_key=asset.object_key;
 update public.notebook_material_recognition_pages set last_heartbeat_at=now(),updated_at=now() where id=page.id;
 return jsonb_build_object('ok',true,'objectKey',asset.object_key);
end; $$;

revoke all on function
 public.notebook_material_recognition_valid_pages(integer[]),
 public.notebook_material_recognition_billing_policy(uuid),
 public.create_notebook_material_recognition_estimate(uuid,uuid,uuid,integer[],text,text,integer,integer,jsonb,integer,timestamptz),
 public.approve_notebook_material_recognition(uuid,uuid,text,boolean),
 public.attach_notebook_material_recognition_source(uuid,uuid,integer,text,text,bigint),
 public.lease_notebook_material_recognition_dispatch(uuid,timestamptz),
 public.claim_notebook_material_recognition_page(uuid),
 public.reserve_notebook_material_recognition_usage(uuid,integer,jsonb,jsonb,integer),
 public.authorize_notebook_material_recognition_provider(uuid,integer),
 public.persist_notebook_material_recognition_result(uuid,integer,text,text,jsonb,text,text,text),
 public.record_notebook_material_recognition_usage_if_owner(uuid,integer,uuid,text,integer,integer,integer,integer,integer,boolean,boolean),
 public.settle_notebook_material_recognition_usage_if_owner(uuid,integer,uuid,text,integer,integer,integer,integer,integer,boolean,boolean),
 public.release_notebook_material_recognition_usage_if_owner(uuid,integer,uuid,text,text),
 public.finalize_notebook_material_recognition_page(uuid,integer,text),
 public.defer_notebook_material_recognition_page(uuid,integer,text),
 public.notebook_material_recognition_recovery_due(timestamptz,integer),
 public.reserve_notebook_material_recognition_pages_asset(uuid,integer,text,text,bigint,text),
 public.finalize_notebook_material_recognition_pages_asset(uuid,integer,text,text,jsonb,integer,text),
 public.claim_notebook_material_recognition_orphan_pages_asset(uuid,integer)
 from public,anon,authenticated;
grant execute on function
 public.notebook_material_recognition_valid_pages(integer[]),
 public.notebook_material_recognition_billing_policy(uuid),
 public.create_notebook_material_recognition_estimate(uuid,uuid,uuid,integer[],text,text,integer,integer,jsonb,integer,timestamptz),
 public.approve_notebook_material_recognition(uuid,uuid,text,boolean),
 public.attach_notebook_material_recognition_source(uuid,uuid,integer,text,text,bigint),
 public.lease_notebook_material_recognition_dispatch(uuid,timestamptz),
 public.claim_notebook_material_recognition_page(uuid),
 public.reserve_notebook_material_recognition_usage(uuid,integer,jsonb,jsonb,integer),
 public.authorize_notebook_material_recognition_provider(uuid,integer),
 public.persist_notebook_material_recognition_result(uuid,integer,text,text,jsonb,text,text,text),
 public.record_notebook_material_recognition_usage_if_owner(uuid,integer,uuid,text,integer,integer,integer,integer,integer,boolean,boolean),
 public.settle_notebook_material_recognition_usage_if_owner(uuid,integer,uuid,text,integer,integer,integer,integer,integer,boolean,boolean),
 public.release_notebook_material_recognition_usage_if_owner(uuid,integer,uuid,text,text),
 public.finalize_notebook_material_recognition_page(uuid,integer,text),
 public.defer_notebook_material_recognition_page(uuid,integer,text),
 public.notebook_material_recognition_recovery_due(timestamptz,integer),
 public.reserve_notebook_material_recognition_pages_asset(uuid,integer,text,text,bigint,text),
 public.finalize_notebook_material_recognition_pages_asset(uuid,integer,text,text,jsonb,integer,text),
 public.claim_notebook_material_recognition_orphan_pages_asset(uuid,integer)
 to service_role;
commit;
