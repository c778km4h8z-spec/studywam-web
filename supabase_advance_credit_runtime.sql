-- Study WAM: 付款流程改造——提交订单即预支额度
-- Run in Supabase SQL Editor after supabase_topup_runtime.sql.
-- Safe to rerun.
--
-- 设计说明（跟 PRODUCT-IMPROVEMENT-ROADMAP 的"付款流程改造"对齐）：
-- payment_orders.status 已经有一套更细的状态机
--   created / pending_review / approved / code_issued / activated / rejected / expired
-- 现在跑的付款审核后台（?payment-admin=1）就是靠这几个状态运作的，这次改造
-- 不新建一个平行的 pending/active/rejected 状态列，而是直接复用现有状态：
--   "pending" -> pending_review（用户点了"我已付款"，等管理员核对）
--   "active"  -> activated（管理员核对通过）
--   "rejected"-> rejected（已经存在，不用改）
-- 这样现有后台完全不用动，只是从"用户等它"变成"管理员事后对账"。
--
-- 预支额度只在 usage_entitlements 里加两列：
--   advance_granted_at：这个账号有没有领过预支额度，按账号记一次，不按订单记，
--     即使订单被拒绝或用户自己取消重新下单，也不会再发第二次。
--   rejected_count：被拒绝过几次；大于 0 的账号以后不再享受"点一下就能用"，
--     必须等审核通过才能用。
-- 预支期间 plan_key 继续保持 'free' 不变，只把 quota_limit 从 3 抬到 10——
-- PLAN_CATALOG 里 free 方案本来就只能用默认模型，天然满足"预支只能用默认模型"
-- 的要求，不需要额外的模型权限代码。consume_subscription_usage 也不用改，
-- 它已经是 coalesce(entitlement.quota_limit, 按方案默认值) 在算，会自动认到
-- 这个 10。

begin;

alter table public.usage_entitlements
  add column if not exists advance_granted_at timestamptz;

alter table public.usage_entitlements
  add column if not exists rejected_count integer not null default 0 check (rejected_count >= 0);

commit;

-- 建"同一用户只能有一笔待核对订单"的部分唯一索引，放在事务外面单独执行——
-- 如果这条报错说索引冲突，说明数据库里已经有同一个用户名下两笔以上
-- pending_review 订单（多半是之前测试留下的），先用下面这条查询看看是谁，
-- 手动把多余的旧订单状态改成 rejected 或 expired，再重新执行这一段。
select user_id, count(*) as pending_orders
from public.payment_orders
where status = 'pending_review'
group by user_id
having count(*) > 1;

create unique index if not exists payment_orders_one_pending_per_user
on public.payment_orders (user_id)
where status = 'pending_review';

select column_name, data_type, column_default
from information_schema.columns
where table_schema = 'public'
  and table_name = 'usage_entitlements'
  and column_name in ('advance_granted_at', 'rejected_count')
order by column_name;
