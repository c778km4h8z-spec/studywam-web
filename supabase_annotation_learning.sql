-- D1-5：在 supabase_community.sql（current_account_active）之后、启用批改开关之前执行。
-- 可重复执行；只新增独立表、索引和该表权限，不修改任何已有表、列或数据。
-- 浏览器只读自己的行；写入仅经 Worker 的 service_role，旧客户端不能覆盖新状态。
begin;

create table if not exists public.annotation_learning_marks (
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id text not null check (char_length(session_id) between 1 and 200),
  student_message_id text not null check (char_length(student_message_id) between 1 and 200),
  student_revision text not null check (char_length(student_revision) between 1 and 200),
  reply_message_id text not null check (char_length(reply_message_id) between 1 and 200),
  mark_id integer not null check (mark_id between 1 and 4),
  effect text not null check (effect in ('stuck', 'progress')),
  kind text not null check (kind in ('cross', 'tick', 'circle', 'underline', 'wavy', 'caret')),
  verdict text not null check (verdict in ('wrong', 'missing', 'right')),
  state text not null default 'active' check (state in ('active', 'fixed', 'retracted')),
  resolution_reply_id text check (resolution_reply_id is null or char_length(resolution_reply_id) between 1 and 200),
  subject text not null check (char_length(subject) between 1 and 40),
  quote text not null check (char_length(quote) between 1 and 60),
  note text not null check (char_length(note) <= 240),
  quote_start integer not null check (quote_start >= 0),
  quote_end integer not null check (quote_end > quote_start),
  next_review_at timestamptz,
  review_count integer not null default 0 check (review_count >= 0),
  interval integer not null default 0 check (interval >= 0),
  easiness double precision not null default 2.5 check (easiness >= 1.3 and easiness <= 100),
  repetition integer not null default 0 check (repetition >= 0),
  last_review_at timestamptz,
  last_review_id text check (last_review_id is null or char_length(last_review_id) between 1 and 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, session_id, student_message_id, student_revision, reply_message_id, mark_id),
  check ((state = 'active' and resolution_reply_id is null) or (state <> 'active' and resolution_reply_id is not null)),
  check (state <> 'fixed' or effect = 'stuck'),
  check ((effect = 'progress' and verdict = 'right') or (effect = 'stuck' and verdict in ('wrong', 'missing')))
);

create index if not exists annotation_learning_user_review on public.annotation_learning_marks (user_id, next_review_at);
create index if not exists annotation_learning_user_session on public.annotation_learning_marks (user_id, session_id);
alter table public.annotation_learning_marks enable row level security;
revoke all on public.annotation_learning_marks from public, anon, authenticated;
grant select on public.annotation_learning_marks to authenticated;
grant all on public.annotation_learning_marks to service_role;
drop policy if exists annotation_learning_read_own on public.annotation_learning_marks;
create policy annotation_learning_read_own on public.annotation_learning_marks
  for select to authenticated using (user_id = (select auth.uid()));

do $$ begin
  if to_regprocedure('public.current_account_active()') is not null then
    execute 'drop policy if exists account_must_be_active on public.annotation_learning_marks';
    execute 'create policy account_must_be_active on public.annotation_learning_marks as restrictive for all to authenticated using ((select public.current_account_active())) with check ((select public.current_account_active()))';
  end if;
end $$;
commit;
