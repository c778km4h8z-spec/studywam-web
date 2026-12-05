-- supabase_payment_listen_push_nonce.sql
-- 监听式支付：上报防重放台账。
-- 必须先在线上执行本迁移，再部署依赖它的 Worker 改动（先迁移、后推送）：
-- 新代码每次收到收款上报都会读写这张表，表不存在时上报会返回 500 且不自动开通。
-- 可重复执行；全部语句幂等。
--
-- 背景：上报只验签名与 ±5 分钟时间戳，分尾在订单开通后会复用，
-- 截获的已签名上报可在窗口内被重放到另一张金额相同的新订单。
-- nonce 取上报签名（小写），与匹配到的订单绑定；同一订单的重发照常，换订单即重放。

begin;

create table if not exists public.listener_push_nonces (
  nonce text primary key,
  order_id text,
  created_at timestamptz not null default now()
);

-- 定时任务按 created_at 清理 1 天前的记录。
create index if not exists listener_push_nonces_created_idx
  on public.listener_push_nonces (created_at);

-- 只有 Worker（service_role）读写；开 RLS 且不建 policy = 默认拒绝其他角色。
alter table public.listener_push_nonces enable row level security;
revoke all on public.listener_push_nonces from public, anon, authenticated;
grant select, insert, delete on public.listener_push_nonces to service_role;

commit;
