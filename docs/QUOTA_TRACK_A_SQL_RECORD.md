# 额度改版轨 A：SQL 实施记录

执行者：Codex；分支：`codex/quota-track-a-sql`；基点：`7cda22bd`。

## 本批实现

- 新增可重复迁移 `supabase_free_sliding_window_v1.sql`，置于 Max 礼、超预扣结算及 Pro 显示名迁移之后。Free 采用逐笔事件记录最近五小时 20 点；Auth 新行默认 20，旧 Free 余额首次迁移时最多转成一笔 20 点事件，重复执行不会再次补额。Free 的旧 30 天周期字段清空，不再续期；有效待审核预支保留临时额度与周期字段。
- `refresh_usage_period`、`consume_subscription_usage`、只读 `max_gift_project_entitlement` 共用 Free 窗口合计；消费和刷新按同一用户的 entitlement 行锁串行。有效礼物/付费周期、旧购买额度、套餐价格/期限、模型门控和补充包只在周期余额归零后启用的规则均保留。
- Free 事件表启用 RLS，只授予 `service_role` 表权限，并通过 `auth.users` 外键级联删除。预扣消费与 token ledger 以事件 ID 和 reservation key 绑定；结算、部分退款、失败释放和超预扣补扣修改原事件，保留原发生时间。跨窗退款不会减掉另一笔当前窗口事件。结算/释放 RPC 在账本触发器更新窗口后重新读取余额，返回值与数据库一致。
- 新 Max 礼和新默认 Max 额度为 3000；旧付费购买显式额度不改。礼物领取条件适配当前五小时内已结算的 20 点 Free 消费，保留付费资格、忙碌阻止、一次领取、暂停/排队/恢复。新的只读投影对缺失账号行、普通 Free 和已到期付费返回 Free 20 窗口，对待审核预支和有效礼物保留原状态。

## 验证

- `node --experimental-strip-types --no-warnings --test test/subscription-billing-v3.test.js test/max-gift-sql.test.ts test/community-database.test.js test/free-sliding-window-sql.test.ts`：25/25 通过。
- 覆盖 20 点临界、21 点拒绝、五小时前事件滑出、加权消费、补充包不跨池、同窗直接退款、过窗账本退款/部分结算/释放/超预扣、迁移重复执行、Max 礼 3000、旧购买额度、有效待审核预支、事件私有权限与账号删除级联。
- `git diff --check`：通过。未运行完整 `npm run verify`、全部测试、总 typecheck、构建或浏览器；未执行线上迁移。

## 差异与风险

- 旧 `refund_subscription_usage` RPC 没有操作 ID，只能选择最近一笔同权重、未绑定 token ledger 的直接消费事件；同权重请求乱序退款时无法证明原笔。token ledger 的生产退款路径用 reservation key 精确匹配。未扩大旧 RPC 协议。
- 旧 Free 周期只有汇总余额，没有逐笔时间；首次迁移把现有余额最多 20 点视为迁移时发生，五小时后自然滑出。有效待审核预支不参与此回填。
- 迁移前产生且仍在预扣/模型执行/待结算状态的 Free token ledger 没有事件 ID。迁移锁住 entitlement 与 ledger 表并检查这类旧记录；若存在，报 `free_inflight_reservations_must_drain`，整份迁移回滚。上线执行前须暂停新请求、等待旧 Free 预扣结算或释放，再执行 SQL；新迁移后的在途记录已有事件关联，重复执行不受影响。

首次执行前预检，结果必须为 `0`：

```sql
select count(*) from public.token_usage_ledger l
where l.status in ('reserved','provider_started','provider_completed')
  and not l.used_topup
  and coalesce(l.quota_plan_key,l.metadata->>'effective_plan_key')='free';
```

定向测试已验证：模拟无事件关联的在途预扣会使迁移失败并回滚；正常关联事件的在途预扣允许重复执行。
- 合并依赖先由用户授权在 Supabase 执行 `supabase_free_sliding_window_v1.sql`，并核对 Free 新行额度 20、`free_usage_events` 权限及新 Max 礼 3000 后再发布。旧 Worker 在迁移后仍可按原 RPC 签名调用；本批未推送、未部署。
- 安卓影响：共用服务端额度在上线后会同时作用于网页和安卓；本批不改登录、存储、安全头或 App 壳。上线前仍需按总计划验证两端额度展示。
