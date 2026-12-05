-- Study WAM: 记录预支发放时的 quota_used，用来区分"手滑点错"和"套利"
-- Run in Supabase SQL Editor after supabase_advance_credit_v2.sql.
-- Safe to rerun.
--
-- 背景：v2 把「下单」和「我已付款」合并成一个动作，而 payment_orders 上有
-- "一个用户只能有一笔 pending_review" 的唯一索引。结果是误点一次「我已付款」
-- 就占住了唯一的名额，而且截图上传是在订单创建之后的步骤，用户既补不上凭证
-- 也退不出来——只能取消。
--
-- 取消这条路本身是通的，但 v2 里"自己取消"第二次起就会计入
-- self_cancel_advance_count，永久失去预支资格。那条规则是为了防"下单领预支 ->
-- 自己取消 -> 再下单"的循环套利，可是套到"手滑点错马上取消"的人身上就是纯误伤。
--
-- 区分这两者的标准很简单：这次预支的额度到底有没有被消耗过。
--   补充包预支：加在 topup_balance 上，余额没往下掉就是没花过，不用记什么。
--   月度额度预支：抬的是 quota_limit 这个上限，真正的消耗记在 quota_used 里，
--                 所以必须记下"发放那一刻的 quota_used"才能对比。
-- 这一列就是干这个用的。老订单没有这个值，一律按"没用过"处理——宁可放过，
-- 也不能因为数据缺失把人的预支资格误伤掉。

alter table public.payment_orders
  add column if not exists advance_quota_used integer;

comment on column public.payment_orders.advance_quota_used is
  '发放预支额度那一刻账号的 quota_used；用户自助取消时用它判断预支额度有没有被消耗过（没消耗则不计入 self_cancel_advance_count）。为空表示该列上线前的老订单，按未消耗处理。';

select column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public'
  and table_name = 'payment_orders'
  and column_name in ('advance_tier', 'advance_baseline', 'advance_quota_used', 'advance_model_unlocked')
order by column_name;
