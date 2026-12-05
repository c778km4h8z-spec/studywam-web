-- 联机第 2 批（docs/MULTIPLAYER_PLAN.md）：房间、成员、邀请码、举报与屏蔽。
-- 可重复执行。只有 Worker（service_role）能读写；浏览器没有任何表权限或 RPC 权限。
-- 保留期限（2026-10-18 用户决定）：Max（含永久与管理员）90 天，其他 7 天，按房间最后一次活动计算；
-- 房间按成员中最长的期限保留，每位成员只在自己的期限内看得到它。
begin;

create table if not exists public.multiplayer_rooms (
  id uuid primary key default gen_random_uuid(),
  host_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 40),
  invite_code text not null unique check (invite_code ~ '^[A-HJ-NP-Z2-9]{6}$'),
  -- 房主的老师（只有名字与人设，不含记忆）。
  teacher jsonb not null check (jsonb_typeof(teacher) = 'object'),
  status text not null default 'open' check (status in ('open', 'closed')),
  retention_days integer not null check (retention_days in (7, 90)),
  created_at timestamptz not null default now(),
  last_activity_at timestamptz not null default now(),
  closed_at timestamptz
);
create index if not exists multiplayer_rooms_host on public.multiplayer_rooms(host_id, status);
create index if not exists multiplayer_rooms_activity on public.multiplayer_rooms(last_activity_at);

create table if not exists public.multiplayer_room_members (
  room_id uuid not null references public.multiplayer_rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('host', 'member')),
  nickname text not null check (char_length(nickname) between 1 and 20),
  -- 带进房间的队友（最多 2 位）：人设、程度与性别，不含记忆和学习状态。
  teammates jsonb not null default '[]'::jsonb check (jsonb_typeof(teammates) = 'array' and jsonb_array_length(teammates) <= 2),
  retention_days integer not null check (retention_days in (7, 90)),
  joined_at timestamptz not null default now(),
  left_at timestamptz,
  removed_at timestamptz,
  primary key (room_id, user_id)
);
create index if not exists multiplayer_room_members_user on public.multiplayer_room_members(user_id, joined_at desc);

create table if not exists public.multiplayer_blocks (
  blocker_id uuid not null references auth.users(id) on delete cascade,
  blocked_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);

create table if not exists public.multiplayer_reports (
  id uuid primary key default gen_random_uuid(),
  room_id uuid references public.multiplayer_rooms(id) on delete set null,
  reporter_id uuid not null references auth.users(id) on delete cascade,
  reported_id uuid references auth.users(id) on delete set null,
  reason text not null check (reason in ('harassment', 'inappropriate', 'spam', 'personal_info', 'other')),
  detail text check (detail is null or char_length(detail) <= 500),
  message_id text check (message_id is null or message_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  status text not null default 'open' check (status in ('open', 'reviewed')),
  created_at timestamptz not null default now()
);
create index if not exists multiplayer_reports_open on public.multiplayer_reports(status, created_at);

alter table public.multiplayer_rooms enable row level security;
alter table public.multiplayer_room_members enable row level security;
alter table public.multiplayer_blocks enable row level security;
alter table public.multiplayer_reports enable row level security;
revoke all on public.multiplayer_rooms, public.multiplayer_room_members, public.multiplayer_blocks, public.multiplayer_reports from public, anon, authenticated;
grant select, insert, update, delete on public.multiplayer_rooms, public.multiplayer_room_members, public.multiplayer_blocks, public.multiplayer_reports to service_role;

-- 一个房间的公开样子：成员只看到昵称、角色与带来的队友，永远不含邮箱。
create or replace function public.multiplayer_room_view(p_room_id uuid, p_user_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', r.id, 'title', r.title, 'status', r.status, 'teacher', r.teacher, 'hostId', r.host_id,
    'createdAt', r.created_at, 'lastActivityAt', r.last_activity_at,
    'inviteCode', case when r.host_id = p_user_id and r.status = 'open' then r.invite_code end,
    'members', coalesce((select jsonb_agg(jsonb_build_object('userId', m.user_id, 'nickname', m.nickname, 'role', m.role,
        -- 别人只看到队友的名字、性别（头像）与性格；完整人设只给服务端组请求用。
        'teammates', coalesce((select jsonb_agg(jsonb_build_object('id', t->>'id', 'name', t->>'name', 'gender', t->>'gender', 'personality', t->>'personality'))
          from jsonb_array_elements(m.teammates) t), '[]'::jsonb))
      order by m.role = 'host' desc, m.joined_at)
      from public.multiplayer_room_members m where m.room_id = r.id and m.left_at is null and m.removed_at is null), '[]'::jsonb))
  from public.multiplayer_rooms r where r.id = p_room_id
$$;

-- 成员是否还能看到这个房间：在房间里，且最后一次活动在自己的保留期限内。
create or replace function public.multiplayer_member_can_see(p_room_id uuid, p_user_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.multiplayer_room_members m join public.multiplayer_rooms r on r.id = m.room_id
    where m.room_id = p_room_id and m.user_id = p_user_id and m.left_at is null and m.removed_at is null
      and r.last_activity_at > now() - make_interval(days => m.retention_days))
$$;

create or replace function public.create_multiplayer_room(p_user_id uuid, p_title text, p_code text, p_teacher jsonb,
  p_nickname text, p_teammates jsonb, p_retention_days integer, p_max_hosted integer) returns jsonb
language plpgsql security definer set search_path = public as $$
declare room_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('multiplayer-host:' || p_user_id::text, 0));
  if (select count(*) from public.multiplayer_rooms where host_id = p_user_id and status = 'open') >= p_max_hosted then
    return jsonb_build_object('ok', false, 'reason', 'too_many_rooms');
  end if;
  begin
    insert into public.multiplayer_rooms(host_id, title, invite_code, teacher, retention_days)
      values (p_user_id, p_title, p_code, p_teacher, p_retention_days) returning id into room_id;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'invite_code_taken');
  end;
  insert into public.multiplayer_room_members(room_id, user_id, role, nickname, teammates, retention_days)
    values (room_id, p_user_id, 'host', p_nickname, p_teammates, p_retention_days);
  return jsonb_build_object('ok', true, 'room', public.multiplayer_room_view(room_id, p_user_id));
end $$;

create or replace function public.join_multiplayer_room(p_user_id uuid, p_code text, p_nickname text, p_teammates jsonb,
  p_retention_days integer, p_max_people integer) returns jsonb
language plpgsql security definer set search_path = public as $$
declare room public.multiplayer_rooms%rowtype;
declare member public.multiplayer_room_members%rowtype;
begin
  select * into room from public.multiplayer_rooms where invite_code = upper(p_code) for update;
  -- 屏蔽了对方（或被房主屏蔽）的人看到的和邀请码不存在一样。
  if not found or room.status <> 'open' or exists (select 1 from public.multiplayer_blocks
      where (blocker_id = room.host_id and blocked_id = p_user_id) or (blocker_id = p_user_id and blocked_id = room.host_id)) then
    return jsonb_build_object('ok', false, 'reason', 'room_not_found');
  end if;
  select * into member from public.multiplayer_room_members where room_id = room.id and user_id = p_user_id;
  if found and member.removed_at is not null then return jsonb_build_object('ok', false, 'reason', 'room_removed'); end if;
  if not found or member.left_at is not null then
    if (select count(*) from public.multiplayer_room_members where room_id = room.id and left_at is null and removed_at is null) >= p_max_people then
      return jsonb_build_object('ok', false, 'reason', 'room_full');
    end if;
  end if;
  insert into public.multiplayer_room_members(room_id, user_id, role, nickname, teammates, retention_days)
    values (room.id, p_user_id, 'member', p_nickname, p_teammates, p_retention_days)
    on conflict (room_id, user_id) do update set nickname = excluded.nickname, teammates = excluded.teammates,
      retention_days = excluded.retention_days, left_at = null,
      joined_at = case when multiplayer_room_members.left_at is null then multiplayer_room_members.joined_at else now() end;
  update public.multiplayer_rooms set last_activity_at = now(),
    retention_days = greatest(retention_days, p_retention_days) where id = room.id;
  return jsonb_build_object('ok', true, 'room', public.multiplayer_room_view(room.id, p_user_id));
end $$;

create or replace function public.get_multiplayer_room(p_user_id uuid, p_room_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.multiplayer_member_can_see(p_room_id, p_user_id) then return jsonb_build_object('ok', false, 'reason', 'room_not_found'); end if;
  return jsonb_build_object('ok', true, 'room', public.multiplayer_room_view(p_room_id, p_user_id));
end $$;

create or replace function public.list_multiplayer_rooms(p_user_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('ok', true, 'rooms', coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'status', r.status,
      'role', m.role, 'lastActivityAt', r.last_activity_at,
      'people', (select count(*) from public.multiplayer_room_members o where o.room_id = r.id and o.left_at is null and o.removed_at is null))
    order by r.last_activity_at desc), '[]'::jsonb))
  from public.multiplayer_room_members m join public.multiplayer_rooms r on r.id = m.room_id
  where m.user_id = p_user_id and m.left_at is null and m.removed_at is null
    and r.last_activity_at > now() - make_interval(days => m.retention_days)
$$;

-- 房主离开等于关闭房间；其他人离开后可以凭邀请码再回来。
create or replace function public.leave_multiplayer_room(p_user_id uuid, p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare room public.multiplayer_rooms%rowtype;
begin
  select * into room from public.multiplayer_rooms where id = p_room_id for update;
  if not found or not exists (select 1 from public.multiplayer_room_members where room_id = p_room_id and user_id = p_user_id
      and left_at is null and removed_at is null) then
    return jsonb_build_object('ok', false, 'reason', 'room_not_found');
  end if;
  if room.host_id = p_user_id then
    update public.multiplayer_rooms set status = 'closed', closed_at = coalesce(closed_at, now()) where id = p_room_id;
  end if;
  update public.multiplayer_room_members set left_at = now() where room_id = p_room_id and user_id = p_user_id;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.remove_multiplayer_member(p_user_id uuid, p_room_id uuid, p_member_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.multiplayer_rooms where id = p_room_id and host_id = p_user_id) then
    return jsonb_build_object('ok', false, 'reason', 'not_room_host');
  end if;
  if p_member_id = p_user_id then return jsonb_build_object('ok', false, 'reason', 'invalid_member'); end if;
  update public.multiplayer_room_members set removed_at = now() where room_id = p_room_id and user_id = p_member_id and removed_at is null;
  if not found then return jsonb_build_object('ok', false, 'reason', 'member_not_found'); end if;
  return jsonb_build_object('ok', true, 'room', public.multiplayer_room_view(p_room_id, p_user_id));
end $$;

create or replace function public.rotate_multiplayer_invite(p_user_id uuid, p_room_id uuid, p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  begin
    update public.multiplayer_rooms set invite_code = p_code where id = p_room_id and host_id = p_user_id and status = 'open';
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'invite_code_taken');
  end;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_room_host'); end if;
  return jsonb_build_object('ok', true, 'room', public.multiplayer_room_view(p_room_id, p_user_id));
end $$;

create or replace function public.close_multiplayer_room(p_user_id uuid, p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  update public.multiplayer_rooms set status = 'closed', closed_at = coalesce(closed_at, now()) where id = p_room_id and host_id = p_user_id;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_room_host'); end if;
  return jsonb_build_object('ok', true, 'room', public.multiplayer_room_view(p_room_id, p_user_id));
end $$;

-- 只能举报同一房间里的人（或者房间本身，p_reported_id 为空）。
create or replace function public.report_multiplayer_member(p_user_id uuid, p_room_id uuid, p_reported_id uuid, p_reason text,
  p_detail text, p_message_id text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.multiplayer_room_members where room_id = p_room_id and user_id = p_user_id)
    or p_reported_id = p_user_id
    or (p_reported_id is not null and not exists (select 1 from public.multiplayer_room_members where room_id = p_room_id and user_id = p_reported_id)) then
    return jsonb_build_object('ok', false, 'reason', 'room_not_found');
  end if;
  if (select count(*) from public.multiplayer_reports where reporter_id = p_user_id and created_at > now() - interval '1 day') >= 20 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_reports');
  end if;
  insert into public.multiplayer_reports(room_id, reporter_id, reported_id, reason, detail, message_id)
    values (p_room_id, p_user_id, p_reported_id, p_reason, nullif(p_detail, ''), p_message_id);
  return jsonb_build_object('ok', true);
end $$;

-- 屏蔽只能针对一起待过同一房间的人；屏蔽后对方进不了你开的房间，你也进不了对方开的房间。
create or replace function public.set_multiplayer_block(p_user_id uuid, p_other_id uuid, p_blocked boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if p_other_id = p_user_id then return jsonb_build_object('ok', false, 'reason', 'invalid_member'); end if;
  if not p_blocked then
    delete from public.multiplayer_blocks where blocker_id = p_user_id and blocked_id = p_other_id;
    return jsonb_build_object('ok', true);
  end if;
  if not exists (select 1 from public.multiplayer_room_members a join public.multiplayer_room_members b on a.room_id = b.room_id
      where a.user_id = p_user_id and b.user_id = p_other_id) then
    return jsonb_build_object('ok', false, 'reason', 'member_not_found');
  end if;
  insert into public.multiplayer_blocks(blocker_id, blocked_id) values (p_user_id, p_other_id) on conflict do nothing;
  return jsonb_build_object('ok', true);
end $$;

-- 过了保留期限的房间整个删除（成员随之删除）；返回删掉的房间 id，Worker 据此删除房间内容。
create or replace function public.expire_multiplayer_rooms(p_limit integer default 200) returns jsonb
language sql security definer set search_path = public as $$
  with expired as (
    delete from public.multiplayer_rooms where id in (select id from public.multiplayer_rooms
      where last_activity_at < now() - make_interval(days => retention_days) order by last_activity_at limit p_limit)
    returning id)
  select jsonb_build_object('ok', true, 'roomIds', coalesce(jsonb_agg(id), '[]'::jsonb)) from expired
$$;

revoke all on function public.multiplayer_room_view(uuid, uuid), public.multiplayer_member_can_see(uuid, uuid),
  public.create_multiplayer_room(uuid, text, text, jsonb, text, jsonb, integer, integer),
  public.join_multiplayer_room(uuid, text, text, jsonb, integer, integer), public.get_multiplayer_room(uuid, uuid),
  public.list_multiplayer_rooms(uuid), public.leave_multiplayer_room(uuid, uuid), public.remove_multiplayer_member(uuid, uuid, uuid),
  public.rotate_multiplayer_invite(uuid, uuid, text), public.close_multiplayer_room(uuid, uuid),
  public.report_multiplayer_member(uuid, uuid, uuid, text, text, text), public.set_multiplayer_block(uuid, uuid, boolean),
  public.expire_multiplayer_rooms(integer) from public, anon, authenticated;
grant execute on function public.multiplayer_room_view(uuid, uuid), public.multiplayer_member_can_see(uuid, uuid),
  public.create_multiplayer_room(uuid, text, text, jsonb, text, jsonb, integer, integer),
  public.join_multiplayer_room(uuid, text, text, jsonb, integer, integer), public.get_multiplayer_room(uuid, uuid),
  public.list_multiplayer_rooms(uuid), public.leave_multiplayer_room(uuid, uuid), public.remove_multiplayer_member(uuid, uuid, uuid),
  public.rotate_multiplayer_invite(uuid, uuid, text), public.close_multiplayer_room(uuid, uuid),
  public.report_multiplayer_member(uuid, uuid, uuid, text, text, text), public.set_multiplayer_block(uuid, uuid, boolean),
  public.expire_multiplayer_rooms(integer) to service_role;

commit;
