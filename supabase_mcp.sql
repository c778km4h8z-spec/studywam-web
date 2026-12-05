-- Stage B. Explicit review/migration required; no model ledger or new identity system.
begin;
create table if not exists public.study_mcp_codes (
 code_hash text primary key check (code_hash ~ '^[a-f0-9]{64}$'),
 user_id uuid not null references auth.users(id) on delete cascade,
 client_id text not null, redirect_uri text not null, issuer text not null,
 audience text not null, scope text not null, challenge text not null,
 expires_at timestamptz not null, consumed_at timestamptz,
 persistent boolean not null default false
);
create table if not exists public.study_mcp_tokens (
 token_hash text primary key check (token_hash ~ '^[a-f0-9]{64}$'),
 user_id uuid not null references auth.users(id) on delete cascade,
 client_id text not null, issuer text not null, audience text not null,
 scope text not null, expires_at timestamptz not null
);
create table if not exists public.study_mcp_refresh_tokens (
 token_hash text primary key check (token_hash ~ '^[a-f0-9]{64}$'),
 user_id uuid not null references auth.users(id) on delete cascade,
 client_id text not null, issuer text not null, audience text not null,
 scope text not null, expires_at timestamptz,
 persistent boolean not null default false,
 revoked_at timestamptz
);
alter table public.study_mcp_codes add column if not exists persistent boolean not null default false;
create table if not exists public.study_mcp_limits (
 user_id uuid not null references auth.users(id) on delete cascade,
 bucket text not null, window_start timestamptz not null, count integer not null,
 primary key(user_id,bucket)
);
alter table public.study_mcp_codes enable row level security;
alter table public.study_mcp_tokens enable row level security;
alter table public.study_mcp_refresh_tokens enable row level security;
alter table public.study_mcp_limits enable row level security;
revoke all on public.study_mcp_codes, public.study_mcp_tokens, public.study_mcp_refresh_tokens, public.study_mcp_limits from public,anon,authenticated;
grant select,insert,update,delete on public.study_mcp_codes, public.study_mcp_tokens, public.study_mcp_refresh_tokens, public.study_mcp_limits to service_role;

create or replace function public.exchange_study_mcp_code(
 p_code_hash text, p_client_id text, p_redirect_uri text, p_issuer text,
 p_audience text, p_challenge text, p_token_hash text
) returns jsonb language plpgsql security definer set search_path=public as $$
declare c public.study_mcp_codes%rowtype;
begin
 select * into c from public.study_mcp_codes where code_hash=p_code_hash;
 if not found then return jsonb_build_object('ok',false); end if;
 perform pg_advisory_xact_lock(hashtextextended('mcp:' || c.user_id::text,0));
 select * into c from public.study_mcp_codes where code_hash=p_code_hash for update;
 if not found or c.consumed_at is not null or c.expires_at <= clock_timestamp()
   or c.client_id<>p_client_id or c.redirect_uri<>p_redirect_uri or c.issuer<>p_issuer
   or c.audience<>p_audience or c.challenge<>p_challenge then
   return jsonb_build_object('ok',false); end if;
 if exists(select 1 from public.account_restrictions where user_id=c.user_id and banned=true) then
   return jsonb_build_object('ok',false); end if;
 update public.study_mcp_codes set consumed_at=clock_timestamp() where code_hash=p_code_hash;
 insert into public.study_mcp_tokens values(p_token_hash,c.user_id,c.client_id,c.issuer,c.audience,c.scope,clock_timestamp()+interval '1 hour');
 return jsonb_build_object('ok',true,'scope',c.scope);
end $$;
revoke all on function public.exchange_study_mcp_code(text,text,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.exchange_study_mcp_code(text,text,text,text,text,text,text) to service_role;

create or replace function public.limit_study_mcp(p_user_id uuid,p_bucket text,p_limit integer)
returns boolean language plpgsql security definer set search_path=public as $$
declare n integer;
begin
 if p_limit not between 1 and 120 or p_bucket not in ('authorize','tools') then raise exception 'invalid_limit'; end if;
 insert into public.study_mcp_limits values(p_user_id,p_bucket,date_trunc('minute',clock_timestamp()),1)
 on conflict(user_id,bucket) do update set
 count=case when study_mcp_limits.window_start=excluded.window_start then study_mcp_limits.count+1 else 1 end,
 window_start=excluded.window_start returning count into n;
 return n<=p_limit;
end $$;
revoke all on function public.limit_study_mcp(uuid,text,integer) from public,anon,authenticated;
grant execute on function public.limit_study_mcp(uuid,text,integer) to service_role;
create or replace function public.revoke_study_mcp(p_user_id uuid)
returns boolean language plpgsql security definer set search_path=public as $$
begin
 perform pg_advisory_xact_lock(hashtextextended('mcp:' || p_user_id::text,0));
 delete from public.study_mcp_codes where user_id=p_user_id;
 delete from public.study_mcp_tokens where user_id=p_user_id;
 return true;
end $$;
revoke all on function public.revoke_study_mcp(uuid) from public,anon,authenticated;
grant execute on function public.revoke_study_mcp(uuid) to service_role;
commit;

-- OAuth access tokens remain short-lived. Refresh tokens are hashed, revocable,
-- and finite by default; only the server-side persistent allowlist receives a
-- refresh token without an expiry. No bearer access token is ever perpetual.
begin;
create or replace function public.exchange_study_mcp_code_v2(
 p_code_hash text, p_client_id text, p_redirect_uri text, p_issuer text,
 p_audience text, p_challenge text, p_token_hash text, p_refresh_token_hash text
) returns jsonb language plpgsql security definer set search_path=public as $$
declare c public.study_mcp_codes%rowtype;
begin
 select * into c from public.study_mcp_codes where code_hash=p_code_hash;
 if not found then return jsonb_build_object('ok',false); end if;
 perform pg_advisory_xact_lock(hashtextextended('mcp:' || c.user_id::text,0));
 select * into c from public.study_mcp_codes where code_hash=p_code_hash for update;
 if not found or c.consumed_at is not null or c.expires_at <= clock_timestamp()
   or c.client_id<>p_client_id or c.redirect_uri<>p_redirect_uri or c.issuer<>p_issuer
   or c.audience<>p_audience or c.challenge<>p_challenge then
   return jsonb_build_object('ok',false); end if;
 if exists(select 1 from public.account_restrictions where user_id=c.user_id and banned=true) then
   return jsonb_build_object('ok',false); end if;
 update public.study_mcp_codes set consumed_at=clock_timestamp() where code_hash=p_code_hash;
 insert into public.study_mcp_tokens(token_hash,user_id,client_id,issuer,audience,scope,expires_at)
   values(p_token_hash,c.user_id,c.client_id,c.issuer,c.audience,c.scope,clock_timestamp()+interval '1 hour');
 insert into public.study_mcp_refresh_tokens(token_hash,user_id,client_id,issuer,audience,scope,expires_at,persistent)
   values(p_refresh_token_hash,c.user_id,c.client_id,c.issuer,c.audience,c.scope,
     case when c.persistent then null else clock_timestamp()+interval '30 days' end,c.persistent);
 return jsonb_build_object('ok',true,'scope',c.scope,'persistent',c.persistent);
end $$;
revoke all on function public.exchange_study_mcp_code_v2(text,text,text,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.exchange_study_mcp_code_v2(text,text,text,text,text,text,text,text) to service_role;

create or replace function public.refresh_study_mcp_token(
 p_refresh_token_hash text, p_client_id text, p_issuer text, p_audience text,
 p_scope text, p_token_hash text
) returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.study_mcp_refresh_tokens%rowtype;
effective_scope text;
begin
 select * into r from public.study_mcp_refresh_tokens where token_hash=p_refresh_token_hash for update;
 if not found or r.revoked_at is not null
   or (r.expires_at is not null and r.expires_at <= clock_timestamp())
   or r.client_id<>p_client_id or r.issuer<>p_issuer or r.audience<>p_audience then
   return jsonb_build_object('ok',false); end if;
 if exists(select 1 from public.account_restrictions where user_id=r.user_id and banned=true) then
   return jsonb_build_object('ok',false); end if;
 effective_scope := case when nullif(trim(p_scope),'') is null then r.scope else trim(p_scope) end;
 if exists(select 1 from unnest(string_to_array(effective_scope,' ')) scope where scope = '' or position((' ' || scope || ' ') in (' ' || r.scope || ' ')) = 0) then
   return jsonb_build_object('ok',false); end if;
 insert into public.study_mcp_tokens(token_hash,user_id,client_id,issuer,audience,scope,expires_at)
   values(p_token_hash,r.user_id,r.client_id,r.issuer,r.audience,effective_scope,clock_timestamp()+interval '1 hour');
 return jsonb_build_object('ok',true,'scope',effective_scope,'persistent',r.persistent);
end $$;
revoke all on function public.refresh_study_mcp_token(text,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.refresh_study_mcp_token(text,text,text,text,text,text) to service_role;

create or replace function public.revoke_study_mcp(p_user_id uuid)
returns boolean language plpgsql security definer set search_path=public as $$
begin
 perform pg_advisory_xact_lock(hashtextextended('mcp:' || p_user_id::text,0));
 delete from public.study_mcp_codes where user_id=p_user_id;
 delete from public.study_mcp_tokens where user_id=p_user_id;
 delete from public.study_mcp_refresh_tokens where user_id=p_user_id;
 return true;
end $$;
revoke all on function public.revoke_study_mcp(uuid) from public,anon,authenticated;
grant execute on function public.revoke_study_mcp(uuid) to service_role;
commit;
