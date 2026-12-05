-- 退订后云端错题图片的保留期：订阅到期 90 天后清理。
-- 需要先跑过 supabase_initial_schema.sql。可重复执行，不改写现有数据。
--
-- 只负责“挑出该清理的账号”和“记录已清理”。真正删除 Storage 对象只能由
-- Netlify 函数用 service_role 做，SQL 碰不到对象存储。
begin;

alter table public.usage_entitlements
  add column if not exists wrong_book_images_purged_at timestamptz;

-- 注意：returns table 的列名在 plpgsql/SQL 里是同名输出变量，函数体内引用同名
-- 字段必须写全限定（这里用别名 e），否则会是 42702 column reference is ambiguous。
create or replace function public.wrong_book_image_retention_due(
  p_cutoff timestamptz,
  p_limit integer default 20
)
returns table(user_id uuid)
language sql
security definer
set search_path = ''
as $$
  select e.user_id
  from public.usage_entitlements e
  where e.unlocked = false
    and e.period_ends_at is not null
    and e.period_ends_at < p_cutoff
    -- 上次清理发生在这段订阅到期之前，说明这一轮到期后还没清理过。
    -- 用户续订会把 period_ends_at 推到将来，自然退出这个集合；再次到期时
    -- 这个条件会重新成立，不需要额外的重置动作。
    and (e.wrong_book_images_purged_at is null
         or e.wrong_book_images_purged_at < e.period_ends_at)
  order by e.period_ends_at
  limit greatest(1, least(200, coalesce(p_limit, 20)));
$$;

create or replace function public.mark_wrong_book_images_purged(p_user uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.usage_entitlements e
  set wrong_book_images_purged_at = now()
  where e.user_id = p_user;
$$;

revoke all on function public.wrong_book_image_retention_due(timestamptz, integer),
  public.mark_wrong_book_images_purged(uuid) from public, anon, authenticated;
grant execute on function public.wrong_book_image_retention_due(timestamptz, integer),
  public.mark_wrong_book_images_purged(uuid) to service_role;

commit;
