# 支付宝当面付接入计划（F1 商业闭环）

> R1 · 2026-09-17 · 基线：分支 `cloudflare-migration`，HEAD `ba6b432`。
> 写给执行者（Codex / DeepSeek 等）。**按 §10 分批执行，每批结束停下交给用户确认**，一步一个提交。
> 本计划只授权**代码实现和本地模拟验证**。开通支付宝、写入密钥、数据库线上迁移、部署、真实付款，全部需要用户另行授权（见 §11）。

---

## 0. 一句话目标

在现有「个人收款码 + 人工审核」之外，新增**支付宝当面付**自动收款：用户在网页里选套餐或补充包 → 扫码或拉起支付宝付款 → 支付宝异步通知 → 服务端验签、核对金额 → **复用现有订单状态机和权益发放函数**自动开通。

---

> **2026-09-22 决定已同步，尚未据此修改付款实现**：管理员 ¥0.01 测试商品已同意；删号保留最小交易流水，期限仍待定；升级退款由管理员核对剩余权益，禁止沿用“退款即降免费”的旧方案。详见 `DECISIONS_2026-09-22.md`。

## 1. 已定决策（2026-09-17，用户确认）

| 编号 | 决策 |
|---|---|
| P-1 | 支付渠道用**支付宝当面付**（服务端预下单 `alipay.trade.precreate` 拿付款链接，用户扫码或在手机上直接打开）。个人身份、不上传营业执照，限额单笔 ≤ ¥1000、单日 ≤ ¥5 万；现有最高单价 ¥54.90，不受影响。「支付宝 AI 收」不用于本计划，留给以后「AI 智能体按次调用收费」的场景。 |
| P-2 | 只做**一次性付款**，不做自动续费（周期扣款）。现有 30 天套餐、补充包、升级补差价都是一次性购买，规则不变。 |
| P-3 | **两个付款入口并存**：支付宝自动付款、个人收款码人工审核，用户自己选。 |
| P-4 | **支付宝订单不预支额度**：付款成功立即正式开通；预支只保留在人工流程里。 |
| P-5 | **联调先只做本地模拟**：用本地生成的密钥和模拟网关完成全部自动化验证；真实沙箱或正式环境等用户开通后另行授权。 |
| P-6 | **退款**：默认不退款。用户在「我的」里对某张支付宝订单**提交退款申请并说明原因**；管理员审核通过后，在管理页**一键全额退款**（不做部分退款）。 |
| P-7 | **入口冲突**：同一用户、同一类订单（订阅 / 补充包）同时只能有一张未完成订单。已有**人工订单但还没上传凭证** → 提示用户可以取消它再改用支付宝；人工订单**已提交审核** → 必须等审核结果，不能另开支付宝订单。反过来，已有未完成的支付宝订单时，也要先取消（或等过期）才能走人工流程。 |

---

## 2. 不可违反的约束

1. **只有一套价格、一套账本。** 金额只来自 `shared/billing.ts` 的 `PLAN_CATALOG` / `TOPUP_CATALOG` / `upgradeAmountCents`；权益只通过现有 `apply_payment_entitlement_grant` 写入 Supabase。**不使用**交接代码里的 D1 `orders` / `grants` 表和 `PRODUCTS` 目录。
2. **不改现有规则**：价格、额度、周期（30×24 小时）、升级补差价、「不能降级或重复购买」、补充包可叠加、人工流程的预支与审核，全部保持不变。
3. **支付状态只能通过数据库函数（RPC）改写。** 沿用现有模式：`security definer` 函数 + `payment_operations` 操作幂等记录；Worker 使用 service role 只调用 RPC，不直接写表。
4. **私钥只在 Cloudflare Worker secret 里。** 绝不进前端、不进仓库、不打日志。本地开发密钥放在 `.dev.vars`——**目前 `.gitignore` 里没有它**，第 1 批第一步必须加上（`.dev.vars` 与 `.dev.vars.*`）。
5. **所有支付宝响应和通知都要验签**（见 §5.2），验签失败一律不改状态。
6. **关闭未付款订单用 `alipay.trade.close`，不用 `alipay.trade.cancel`。** `cancel`（撤销）对已付款交易会直接退款，交接代码用错了。
7. 新代码用 TypeScript；新的用户可见文案放进 `src/copy/payment.ts`，服务端返回给用户的提示放进 `shared/copy/payment.ts`（`AGENTS.md` 文案规则）。
8. 支付宝功能由开关 `ALIPAY_ENABLED` 控制，默认关闭；关闭时前端不显示支付宝入口，但**已创建订单的通知、查单、过期处理照常工作**。
9. 不 push、不部署、不做线上迁移、不调用真实支付宝网关，除非用户明确授权。
10. 每个提交前：`npm run verify`、`git diff --check`；测试数只增不减。

---

## 3. 参考材料

- 交接代码：`~/Documents/Codex/Claude code/支付宝接入指南/`（`alipay.ts`、`index.ts`、`schema.sql`、`AlipayCheckout.tsx`、`README.md`）。**只作参考，不整体复制。** 可保留的部分见 §12。
- 该目录的审计结论（2026-09-17）：P0 不可直接上线，问题清单与本计划的对应关系见 §12。
- 支付宝开放平台官方文档：实现每个接口前，以当时的官方文档核实参数、返回码与错误码。本计划里写到的错误码处理是设计意图，**以官方文档为准**，不一致时停下回报。

---

## 4. 现有系统（执行者必须先读懂）

| 部分 | 位置 | 要点 |
|---|---|---|
| 订单表 | `supabase_initial_schema.sql` 的 `payment_orders` | 状态：`created` / `pending_review` / `approved` / `code_issued` / `activated` / `rejected` / `expired`；`user_id` 在删号时级联删除 |
| 状态机与 RPC | `supabase_payment_state_machine_v2.sql` | `create_payment_order`、`cancel_payment_order`（→ `rejected`）、`approve_payment_order`、`activate_payment_order`、`expire_payment_order`；`payment_operations`（操作幂等）、`entitlement_grants`（按 `order_id` 只发一次） |
| 权益发放 | 同上 `apply_payment_entitlement_grant` | 以 `order_id` 为唯一键写 `entitlement_grants`，再更新 `usage_entitlements`（套餐或补充包余额）。**支付宝订单直接复用** |
| 收紧规则 | `supabase_payment_state_machine_v2_tighten.sql` | 唯一索引 `payment_orders_one_open_per_group`（每人每类只能有一张未完成订单）；状态流转触发器 `validate_payment_order_transition`——**当前不允许 `created → activated`**，支付宝需要扩展（§6.2）；service role 不能直接改表 |
| 过期与清理 | `supabase_payment_release_closure.sql`、`netlify/functions/payment-maintenance-scheduled.ts` | `payment_orders_expiry_due` 取到期订单后直接过期；Cloudflare `cloudflare/api/jobs/scheduled.ts` 也会调用，但 `wrangler.jsonc` 目前**没有配置 cron** |
| 选价与发放参数 | `netlify/functions/manual-payment.js` 的 `paymentSelection`、`grantPayloadForOrder`、`subscriptionGrantPayload` | 补充包、legacy、新购、升级补差价的金额和发放参数都在这里算。**支付宝必须复用同一份逻辑**（§7.1 先抽出来） |
| 价格目录 | `shared/billing.ts` | Plus 990 / Pro 1990 / Max 4990 分；补充包 890 / 2490 / 5490 分；`upgradeAmountCents`；`addSubscriptionPeriod` |
| Worker 路由 | `cloudflare/api/routes.ts` 的 `API_ROUTES` | 按名称登记，`/api/<name>`；人工付款经 `cloudflare/api/handlers/billing-admin.ts` 适配 |
| 鉴权 | `cloudflare/api/supabase.ts` 的 `requireAuthenticatedUser`；`cloudflare/api/jobs/legacy-runtime.ts` 的 `workerUser` / `workerAdmin` / `workerClient` | 管理员以 `admin_users` 表判断 |
| 前端 | `src/subscription/SubscriptionPage.tsx`、`src/payment/PaymentGate.tsx`、`src/payment/api.ts`、`src/payment/PaymentAdminPage.tsx`、`src/account/MyPage.tsx` | 人工流程的页面与管理页 |
| 权益刷新 | `src/account/EntitlementProvider.tsx` | 付款成功后调用 `refreshEntitlement` |

---

## 5. 目标流程

### 5.1 付款主流程

```
用户在订阅页选「支付宝付款」
  → POST /api/alipay-payment {action:"createOrder", planKey|topupKey, paymentKind, operationId}
      Worker：鉴权 → 开关检查 → 复用选价逻辑算金额
            → RPC create_alipay_payment_order（占用「每类一张」名额，状态 created，15 分钟有效）
            → 支付宝 alipay.trade.precreate（time_expire = 订单到期时间，notify_url）
            → 验证响应签名 → RPC record_alipay_precreate 保存付款链接
      返回 {orderId, qrCode, amountCents, subject, expiresAt}
  → 前端：电脑显示二维码；手机显示「打开支付宝付款」按钮（直接打开付款链接），二维码作备选
  → 用户付款
  → 支付宝 POST /api/alipay-notify（表单）
      Worker：验签 → 核对 app_id / seller_id / 订单 / 金额 / 交易号 → 算发放参数
            → RPC confirm_alipay_payment（发放权益 + created→activated，幂等）
      返回纯文本 success
  → 前端轮询 GET 状态（低频，见 §8.2）看到 activated → 刷新权益 → 显示成功
```

### 5.2 验签要求（全部必须实现）

| 场景 | 规则 |
|---|---|
| 请求签名 | RSA2（`RSASSA-PKCS1-v1_5` + SHA-256，WebCrypto）。待签名串：除 `sign` 外所有非空参数，按键名排序，`k=v` 用 `&` 连接，**`sign_type` 参与**。时间戳为东八区 `yyyy-MM-dd HH:mm:ss` |
| 网关响应验签 | 对响应 JSON 中 `<method>_response` 对应的**原始文本片段**验签（不能先解析再序列化，否则字节不一致），使用支付宝公钥；验签失败视为调用失败，不改任何状态 |
| 异步通知验签 | 表单参数中剔除 `sign` **和 `sign_type`**，其余非空参数排序拼接后验签；并要求 `sign_type === "RSA2"` |
| 通知业务校验 | `app_id` 等于配置；`seller_id` 等于配置的 `ALIPAY_SELLER_ID`；`out_trade_no` 存在且订单渠道为 `alipay`；`trade_no` 非空；`total_amount`（元，两位小数）换算成分后**等于订单 `amount_cents`**；`trade_status` 只在 `TRADE_SUCCESS` / `TRADE_FINISHED` 时发放 |
| 密钥 | 应用私钥 PKCS#8、支付宝公钥 SPKI；导入结果按密钥内容的 SHA-256 缓存在 isolate 内（不要用字符串后 32 位作缓存键） |
| 网络 | 所有网关调用 10 秒超时（`AbortSignal.timeout`），检查 HTTP 状态；超时视为「结果未知」，不能当作失败去关单或改状态 |

### 5.3 通知的返回规则

| 情况 | 返回 | 说明 |
|---|---|---|
| 验签失败、参数缺失 | `failure` | 记录日志（不含敏感字段） |
| 数据库暂时不可用 | `failure` | 让支付宝重推 |
| 成功发放，或早已发放（幂等） | `success` | |
| 非成功状态（如 `WAIT_BUYER_PAY`、`TRADE_CLOSED`） | `success` | 只记录，不改订单（关单由 §9 处理） |
| 业务异常（金额不符、找不到订单、订单已过期却收到成功） | `success` | 写入异常表 `payment_anomalies` 供管理员处理；重推没有意义 |

响应必须是 `Content-Type: text/plain` 的纯文本，不是 JSON。

---

## 6. 数据库迁移：`supabase_alipay_payment.sql`（新增，可重复执行）

**只增不改**：不改变人工订单的任何行为。先在本地 PGlite 测试中执行（仓库已有先例：`test/conversation-cloud.test.ts`），线上执行需用户授权。

### 6.1 表结构

`payment_orders` 新增列：

| 列 | 类型 | 说明 |
|---|---|---|
| `payment_channel` | `text not null default 'manual'`，检查 `in ('manual','alipay')` | 旧数据自动为 `manual` |
| `alipay_qr_code` | `text` | 预下单返回的付款链接，用于刷新后恢复 |
| `alipay_trade_no` | `text` | 支付宝交易号；部分唯一索引（非空时唯一） |
| `paid_amount_cents` | `integer` | 通知中的实付金额 |
| `paid_at` | `timestamptz` | |
| `alipay_last_query_at` | `timestamptz` | 查单节流用 |
| `refunded_at` | `timestamptz` | |
| `refund_amount_cents` | `integer` | |
| `refund_request_no` | `text` | 退款请求号（幂等），唯一 |

`payment_orders_status_check` 增加状态 **`refunded`**（只用于支付宝订单）。

约束：`payment_channel = 'alipay'` 的订单 `proof_path`、`submitted_at`、所有 `advance_*` 必须为空（P-4）。

新增表：

- **`payment_refund_requests`**：`id uuid pk`、`order_id text references payment_orders on delete cascade`、`user_id uuid`、`reason text`（1–500 字）、`status`（`pending` / `rejected` / `refunded`）、`admin_note text`、`created_at`、`resolved_at`、`resolved_by`。部分唯一索引：同一订单只能有一条 `pending`。
- **`alipay_notify_events`**：`notify_id text pk`（支付宝通知 ID，天然去重）、`order_id`、`trade_status`、`trade_no`、`total_amount_cents`、`verified boolean`、`received_at`。只存核对需要的字段，不存买家账号等个人信息。
- **`payment_anomalies`**：`id`、`order_id`、`kind`（`amount_mismatch` / `unknown_order` / `paid_after_close` / `refund_failed` / `query_mismatch`）、`details jsonb`（不含个人信息）、`status`（`open` / `resolved`）、`created_at`、`resolved_at`、`resolved_by`。

权限：新表对 `public` / `anon` / `authenticated` 全部回收；只通过 RPC 读写（同 tighten 迁移的做法）。

### 6.2 状态流转（扩展 `validate_payment_order_transition`）

人工订单的规则**原样保留**。支付宝订单（`payment_channel = 'alipay'`）只允许：

```
created   → activated   付款成功
created   → rejected    用户取消（已向支付宝确认关单）
created   → expired     过期（已向支付宝确认关单）
activated → refunded    管理员全额退款成功
```

`payment_orders_expiry_due`（人工订单的过期任务）改为**排除**支付宝订单；支付宝订单由 §9 的任务处理。

### 6.3 RPC（全部 `security definer`，沿用 `payment_operation_replay` / `payment_operation_record` 做幂等）

| 函数 | 作用 | 关键检查 |
|---|---|---|
| `create_alipay_payment_order(op, digest, order_id, user_id, amount_cents, currency, plan_key, payment_kind, topup_key, expires_at)` | 建单，`payment_channel='alipay'`、`status='created'` | 与 `create_payment_order` 相同的按用户加锁和「每类一张」检查；冲突时返回 `pending_order_exists` 并附带现有订单的 `order_id`、渠道、状态，供前端按 P-7 提示 |
| `record_alipay_precreate(order_id, qr_code)` | 保存付款链接 | 只允许 `created` 的支付宝订单 |
| `confirm_alipay_payment(op, digest, order_id, trade_no, paid_amount_cents, notify_id, grant_*)` | 发放权益并 `created → activated` | 锁订单；渠道必须 `alipay`；已是 `activated` 且交易号相同 → 返回 `alreadyApplied`；金额不符 → 写异常、不发放；订单已 `expired`/`rejected` → 写 `paid_after_close` 异常、不发放；交易号已被别的订单使用 → 拒绝；调用 `apply_payment_entitlement_grant` |
| `close_alipay_payment_order(op, digest, order_id, user_id, reason)` | `created → rejected`（`user_cancel`）或 `→ expired`（`expired`） | 只有 Worker 已向支付宝确认「未付款且已关闭」后才能调用 |
| `touch_alipay_query(order_id)` | 更新 `alipay_last_query_at` | |
| `create_refund_request(op, digest, order_id, user_id, reason)` | 用户提交退款申请 | 订单属于该用户、渠道 `alipay`、状态 `activated`；同单不能有两条 `pending` |
| `reject_refund_request(admin_id, request_id, note)` | 管理员驳回 | 需要管理员 |
| `mark_alipay_refunded(op, digest, admin_id, order_id, request_id, refund_request_no, refund_amount_cents, revoke_entitlement boolean)` | 退款成功后落账：`activated → refunded`，申请改为 `refunded`，按管理员选择收回权益 | 需要管理员；幂等；收回规则见 §6.4 |
| `record_payment_anomaly` / `resolve_payment_anomaly` | 写入 / 关闭异常 | |
| `list_*`（管理员用） | 支付宝订单、退款申请、异常列表 | 需要管理员 |

### 6.4 退款时收回权益（管理员在退款对话框里明确选择「收回」或「保留」）

- **补充包**：`topup_balance` 扣除 `min(本单发放的次数, 当前余额)`，不会扣成负数。
- **套餐（新购）**：只有当 `usage_entitlements.subscription_order_id` 仍是这张订单时才收回：立即结束当前周期（`period_ends_at = now()`），方案回到免费。若之后已有别的订单接管了方案，则只记录、不改动，并在管理页提示。
- 对话框里必须先展示：本单发放了什么、当前余额或方案、本周期已用额度，让管理员确认后再执行。

- **升级订单（2026-09-22 已定 B）**：退款后的原套餐与剩余权益由管理员核对并人工处理；本轮不做自动恢复，也不得直接降为免费。现有收回权益流程需要后续调整，完成前不宣称该政策已实现。

---

## 7. 服务端实现

### 7.1 先抽出共用的选价与发放逻辑（行为不变）

把 `netlify/functions/manual-payment.js` 中的 `currentPlan`、`paymentSelection`、`subscriptionGrantPayload`、`grantPayloadForOrder`，以及订单号生成 `makeOrderId`（格式 `MSC-yymmdd-XXXXXX`，随机数改用 WebCrypto，格式不变）搬到 `shared/payments/orderPricing.ts`（TypeScript），人工流程改为引用它。这是纯搬迁：

- 先补**特性测试**锁住现有行为（补充包、legacy、新购、Plus→Pro/Max、Pro→Max、降级/重复购买报错、永久权益报错、当前周期内升级沿用原周期、过期后新购从下单时间算 30 天）；
- 再搬迁，测试结果不变；
- 用户可见的报错文案原样搬到 `shared/copy/payment.ts`。

### 7.2 新文件

| 文件 | 内容 |
|---|---|
| `shared/payments/alipaySigning.ts` | 待签名串、RSA2 签名 / 验签、PEM 处理、密钥缓存；参考交接 `alipay.ts`，补上 §5.2 的全部要求。纯函数，可在 Node 测试中运行 |
| `cloudflare/api/payments/alipayGateway.ts` | `precreate`、`query`、`close`、`refund`、`refundQuery`；统一的请求构造、超时、HTTP 检查、响应原文提取与验签；返回结构化结果：`ok` / `business_error(code, subCode)` / `unknown` |
| `cloudflare/api/payments/alipayConfig.ts` | 从环境读取并校验配置；缺任何一项时 `ALIPAY_ENABLED` 视为关闭 |
| `cloudflare/api/handlers/alipay-payment.ts` | 用户动作：`createOrder`、`getOrder`、`getMyOpenOrder`、`cancelOrder`、`requestRefund`、`getMyRefundRequests`；管理员动作：`listOrders`、`queryOrder`（向支付宝核对）、`listRefundRequests`、`rejectRefund`、`refundOrder`、`listAnomalies`、`resolveAnomaly` |
| `cloudflare/api/handlers/alipay-notify.ts` | 通知入口：读取表单、验签、校验、落事件、确认付款，按 §5.3 返回 |
| `cloudflare/api/jobs/alipay-maintenance.ts` | §9 的过期关单与核对任务，由 `cloudflare/api/jobs/scheduled.ts` 调用 |
| `cloudflare/api/types.ts` | 新增环境变量类型：`ALIPAY_ENABLED`、`ALIPAY_APP_ID`、`ALIPAY_SELLER_ID`、`ALIPAY_PRIVATE_KEY`、`ALIPAY_PUBLIC_KEY`、`ALIPAY_GATEWAY`、`ALIPAY_NOTIFY_URL` |
| `cloudflare/api/routes.ts` | 登记 `alipay-payment`（POST）与 `alipay-notify`（POST）。**`alipay-notify` 不走用户鉴权、不按 JSON 解析**，只接受表单；确认现有路由分发不会强制 JSON 或鉴权，必要时为该路由单独处理 |

### 7.3 各动作的规则

**`createOrder`**
- 需要登录；`ALIPAY_ENABLED` 为真；复用 §7.1 的选价（金额只来自服务端）。
- `operationId` 由前端生成并在重试时复用：同一 `operationId` 重放返回同一订单（防重复点击、网络重试、多标签页）。
- 已有未完成订单：
  - 是**未过期的支付宝订单**：直接返回它（带 `qrCode`），不再预下单；
  - 是**人工订单且 `created`**：返回冲突和该订单信息，前端提示「取消它后改用支付宝」；
  - 是**人工订单且已提交审核**（或更后的状态）：返回冲突，前端提示「等待审核结果」。
- 订单号沿用现有格式生成函数（`MSC-…`），有效期 15 分钟；预下单参数使用绝对到期时间 `time_expire`。
- 预下单失败或结果未知：先向支付宝查单确认；确认不存在或已关闭后调用 `close_alipay_payment_order` 释放名额；**结果仍未知时保留订单**，交给 §9 处理，前端提示稍后重试。

**`getOrder`**（前端轮询）
- 只能查自己的订单。
- 数据库已是终态 → 直接返回。
- 仍是 `created`：距上次查单不足 10 秒时只返回数据库状态；否则调用 `alipay.trade.query`（验签）。查到成功 → 走与通知相同的确认逻辑；查到已关闭 → 调用关单 RPC；其他 → 返回 `pending`。
- 返回体只包含前端需要的字段，响应头 `Cache-Control: no-store`。

**`cancelOrder`**
- 只能取消自己的 `created` 支付宝订单。
- 先调用 `alipay.trade.close`：成功，或官方文档表明「交易不存在」（用户从未扫码）→ 调用关单 RPC（`user_cancel`）。
- 关单失败且查单显示已付款 → 按付款成功处理，返回 `activated`。
- 结果未知 → 不改状态，提示稍后再试。

**`requestRefund`**：见 §6.3；文案说明「一般情况下付款后不支持退款，请说明原因，管理员会联系你」。

**`refundOrder`**（管理员）
- 只能对有 `pending` 申请的 `activated` 支付宝订单操作，只做全额退款。
- 退款请求号固定为 `refund-<order_id>`，重复点击或重试使用同一个号（支付宝按请求号幂等）。
- 调用 `alipay.trade.refund`（验签）；结果未知时用 `alipay.trade.fastpay.refund.query` 确认。
- 确认成功后调用 `mark_alipay_refunded`，按管理员选择收回权益；失败则写 `refund_failed` 异常，订单保持 `activated`。

### 7.4 日志

只记录订单号、动作、结果码、耗时。不记录私钥、签名、完整通知内容、买家账号、付款链接。

---

## 8. 前端实现

### 8.1 订阅页（`src/subscription/SubscriptionPage.tsx`）

- 每个可购买项显示两个入口：**「支付宝付款」**（主按钮）和**「扫码转账 · 人工审核」**（次要）。`ALIPAY_ENABLED` 关闭时只显示人工入口（开关状态由服务端在现有权益 / 状态接口中返回，不用前端环境变量）。
- 人工入口的现有行为完全不变。
- 文案全部放在 `src/copy/payment.ts`。

### 8.2 新组件 `src/payment/AlipayCheckout.tsx`（按需加载，不进首屏包）

参考交接的 `AlipayCheckout.tsx`，并补齐：

- **设备判断**：
  - 电脑：显示二维码。二维码在本地生成，不把付款链接发给第三方；若新增二维码依赖，必须按需加载。
  - 手机：主按钮「打开支付宝付款」直接打开付款链接，二维码作为备选（「用另一台设备扫码」）。
  - 手机上的实际跳转效果必须真机验证（§11）。
- **轮询节奏**：前 30 秒每 3 秒一次，之后每 10 秒一次，到期后停止。页面从后台回到前台时立即查一次。同一订单只允许一个在途请求。
- **状态**：
  - `pending`：显示金额、商品、倒计时；
  - `activated`：调用 `refreshEntitlement`，显示成功；
  - `expired` / `rejected`：提示重新下单；
  - 网络错误：显示可重试，不清空订单；
  - 服务端返回未知状态：停止轮询，提示去「我的」查看订单。
- **刷新 / 关闭后恢复**：进入订阅页时调用 `getMyOpenOrder`，有未过期的支付宝订单就恢复到付款界面。
- **取消**：调用服务端 `cancelOrder`，不再只是停止轮询。
- **冲突提示**：按 P-7 显示；人工订单为 `created` 时提供「取消这张人工订单」按钮（调用现有 `cancelOrder` 动作）。
- 接口返回做运行时校验（字段存在、类型正确、金额与所选商品一致），不合法时按「未知状态」处理。

### 8.3 「我的」（`src/account/MyPage.tsx`）

- 订单记录里显示付款渠道。
- 对 `activated` 的支付宝订单显示「申请退款」：弹出说明框（原因必填，≤500 字），提交后显示申请状态（审核中 / 已驳回 / 已退款）。

### 8.4 管理页（`src/payment/PaymentAdminPage.tsx`）

- 新增「支付宝订单」列表：状态、金额、交易号、付款时间，可点「向支付宝核对」。
- 新增「退款申请」：查看原因、驳回（可填备注）、退款（对话框展示 §6.4 的信息，并选择收回或保留权益，二次确认）。
- 新增「异常」：列表与标记已处理。

---

## 9. 定时任务（Cloudflare scheduled）

`cloudflare/api/jobs/alipay-maintenance.ts`，每 5 分钟运行一次，每批最多 50 单：

1. **到期关单**：找出已过 `expires_at` 的 `created` 支付宝订单 → 查单：
   - 已付款 → 按付款成功处理；
   - 未付款 → `alipay.trade.close`，确认后调用关单 RPC（`expired`）；
   - 结果未知 → 保留，下一轮再试；超过 24 小时仍未知 → 写异常。
2. **兜底核对**：对创建 5 分钟以上、仍为 `created` 的订单查单一次（每单间隔至少 1 分钟），防止通知丢失。
3. **退款核对**：对 `refund_failed` 异常重新查询退款结果。

**依赖**：`wrangler.jsonc` 需要新增 cron 触发器（属于部署配置变更，需用户授权），并与路线图 D4（Netlify 退役）协调。人工订单的过期仍由现有任务处理，支付宝订单已从中排除（§6.2）。

---

## 10. 分批执行与验收

每批结束停下，交给用户：改动清单、测试结果、未完成项。

### 第 1 批：共用逻辑与签名（不改产品行为）

- 在 `.gitignore` 加入 `.dev.vars` 与 `.dev.vars.*`（单独一个提交）。
- §7.1 抽出选价与发放逻辑 + 特性测试。
- `shared/payments/alipaySigning.ts` + 单元测试：用 WebCrypto 在测试里生成密钥对；覆盖请求待签名串（含 `sign_type`）、通知待签名串（剔除 `sign`、`sign_type`）、空值过滤、排序、中文与特殊字符、PEM 头尾、错误签名、`sign_type` 不是 RSA2、响应原文片段验签、时间戳为东八区。
- **验收**：人工流程所有现有测试不变；新测试通过。

### 第 2 批：数据库迁移与 RPC

- `supabase_alipay_payment.sql`（§6）。
- PGlite 测试按顺序执行现有支付相关迁移，再执行新迁移，覆盖：
  - 人工订单的流转与原来完全一致；
  - 支付宝订单只能走 §6.2 的流转；
  - 「每类一张」对两个渠道同时生效；
  - 重复确认只发放一次；两个并发确认只有一个发放；
  - 金额不符不发放并写异常；交易号不能被两张订单使用；
  - 已关闭订单收到成功只写异常；
  - 退款申请唯一；退款收回：补充包不扣成负数，套餐只在仍由本单接管时结束；
  - 非管理员不能调用管理函数；`anon` / `authenticated` 不能直接读写新表。
- **验收**：迁移可重复执行两次不报错；以上测试通过。

### 第 3 批：Worker 路由与模拟网关

- §7.2–§7.4 的全部服务端代码，`ALIPAY_ENABLED` 默认关闭。
- 测试用**模拟支付宝网关**（在测试里拦截 `fetch`，用测试密钥签名响应和通知），覆盖：
  - 下单成功、重复点击、多标签页、网络重试；
  - 各种入口冲突（P-7）；
  - 通知：成功、重复、乱序、伪造签名、`sign_type` 错误、`app_id` 错误、`seller_id` 错误、金额篡改、未知订单、非成功状态；
  - 查单与通知同时到达；查单节流；网关超时；响应验签失败；
  - 取消：未扫码、关单时已付款、结果未知；
  - 退款：成功、重复点击、结果未知后查询确认、失败写异常；
  - 未登录、访问他人订单、非管理员调用管理动作。
- **验收**：全部测试通过；开关关闭时新路由对用户动作返回「未开放」，通知仍能处理已有订单。

### 第 4 批：前端

- §8 全部内容，文案按规则集中管理。
- 组件测试：两个入口、开关关闭时的显示、冲突提示、轮询节奏、恢复订单、取消、各状态、接口数据不合法。
- 浏览器验收（本地模拟网关）：电脑 1280 与手机 390 宽度，日间与夜间；付款成功后权益刷新；刷新页面后恢复；无横向滚动。
- 确认 `AlipayCheckout` 不在首屏包里（用 `APP_SPLIT_PLAN.md` 附录 A 的方法测量）。

### 第 5 批：定时任务、管理页、退款

- §9 定时任务（代码与测试；cron 配置写好但不部署）。
- §8.3、§8.4 的「我的」与管理页。
- 测试：到期关单的三种结果、兜底核对、退款全流程（申请 → 驳回 / 退款 → 收回或保留）。
- **验收**：本地全流程模拟通过，交给用户确认后进入第 6 批。

### 第 6 批：真实环境（每一步都需用户授权）

见 §11。

---

## 11. 上线前需要用户完成或授权的事

**支付宝侧（用户手动完成，不是代码任务）**

1. 在 `b.alipay.com` 开通「当面付」，营业执照留空。以签约页显示的费率与结算周期为准（公开资料显示新商户前期为次日结算）。
2. 审核通过后，在 `open.alipay.com` 的「我的应用」使用系统自动创建的应用，**不要新建**。
3. 接口加签方式选**公钥模式**；用官方工具生成密钥时选 **PKCS8** 格式；上传应用公钥后，复制页面显示的**支付宝公钥**（不要和应用公钥搞混）。
4. 应用需完成上线审核才能调用正式接口。
5. 记下 `app_id` 和收款账号的 `seller_id`（2088 开头）。

**需要用户授权的操作**

| 步骤 | 内容 |
|---|---|
| 写入密钥 | 用 `wrangler secret put` 写入 `ALIPAY_PRIVATE_KEY`、`ALIPAY_PUBLIC_KEY`（私钥只由用户本人操作或明确授权后操作） |
| 数据库迁移 | 在线上 Supabase 执行 `supabase_alipay_payment.sql` |
| 部署 | 按路线图 D1：先 push `cloudflare-migration`，再部署，记录提交号与 Worker 版本；设置 `ALIPAY_APP_ID`、`ALIPAY_SELLER_ID`、`ALIPAY_NOTIFY_URL`（`https://studywam.com/api/alipay-notify`）、cron 触发器 |
| 小额实测 | **已同意增加**仅管理员可购买的 ¥0.01 测试商品，服务端校验管理员身份；真实验收后关闭。具体权益数量沿支付实现确定，真实付款尚未获本轮执行授权 |
| 开放给用户 | 实测通过后把 `ALIPAY_ENABLED` 设为 `1` |

**真实环境验收清单**

- 电脑扫码付款 → 自动开通；手机浏览器点「打开支付宝付款」能否拉起支付宝并完成付款（iPhone Safari、安卓常见浏览器、微信内置浏览器分别记录；不能拉起时确认备选方案可用）。
- 付款后立即关闭页面，再次打开能看到已开通。
- 通知延迟时，轮询和定时任务能兜底。
- 取消与过期后二维码失效。
- 管理页全额退款成功，权益按选择收回。
- 两个入口并存时的冲突提示正确。

**回滚**：把 `ALIPAY_ENABLED` 设为 `0` 即可隐藏入口；已创建订单的通知、查单、过期、退款继续工作；人工流程不受影响。数据库迁移只增不改，无需回滚。

---

## 12. 交接代码与审计问题的处理

| 交接代码 / 审计问题 | 本计划的处理 |
|---|---|
| WebCrypto RSA2、通知验签基本写法、`sign_type` 规则不对称、东八区时间戳、纯文本 `success`、金额只在服务端 | **保留思路**，移到 `shared/payments/alipaySigning.ts` 并补测试 |
| P0-1 `resolveUserId` 是占位 | 用现有 `requireAuthenticatedUser`（§4） |
| P0-2 `wrangler.toml` 与目录不一致 | 不使用独立 Worker，接入现有 `studywam-candidate` |
| P0-3 D1 权益账本与 StudyWAM 无关 | 不用 D1；复用 `payment_orders` 与 `apply_payment_entitlement_grant`（§6） |
| P1-1 网关响应未验签 | §5.2 响应原文验签 |
| P1-2 通知校验不完整、`status <> 'PAID'` | §5.2 业务校验 + §6.2 明确流转 |
| P1-3 下单无幂等 | `operationId` 幂等 + 「每类一张」+ 返回现有订单（§7.3） |
| P1-4 每 2 秒查单 | 查单节流 + 前端退避（§7.3、§8.2） |
| P1-5 无过期 / 取消 / 清理 | 取消调用关单、定时任务到期关单（§7.3、§9） |
| P1-6 无退款 / 对账 | 退款申请与管理员退款、异常表、定时核对（§6、§7.3、§9） |
| `alipay.trade.cancel` 用于取消 | 改用 `alipay.trade.close`（§2 第 6 条） |
| P2-2 商品与价格不匹配 | 只用现有目录（§2 第 1 条） |
| P2-3 前端未校验响应、`ERROR` 不停止轮询 | §8.2 |
| P2-4 刷新后丢失订单 | `getMyOpenOrder` 恢复（§8.2） |
| P2-5 CORS 与缓存 | 同源部署不需要 CORS；支付接口一律 `no-store` |
| P2-6 无限流 | 下单受「每类一张」与幂等限制，查单有节流；另在第 3 批评估是否需要按用户的简单频率限制 |
| 无 `.gitignore` 保护密钥 | 仓库 `.gitignore` 目前也没有 `.dev.vars`，第 1 批补上 |

---

## 13. 以后再定（不阻塞第 1–5 批）

1. **删号时的付款记录**：`payment_orders` 目前随账号删除级联删除。已决定保留必要订单号、交易号、金额、时间，限制管理员访问；不保留学习内容与个人资料。交易标识可关联付款记录，不称为完全匿名。具体保存期限仍需上线前决定，代码尚未调整。
2. **管理员测试商品**：见 §11。
3. **升级订单退款后回到原方案**：见 §6.4 末尾。
4. **「AI 收」**：以后 StudyWAM 作为技能被 AI 智能体调用并按次收费时再评估（路线图 C5 相关）。

## 套餐调整：只卖免费 + Max（2026-10-17 用户决定）

- 只剩两档：免费（不变）和 **Max ¥49.9 / 30 天**（权益、额度 1000、收款码都不变）。用户一度提出把 Max 改名为 Pro，随后决定保留 Max 这个名字。
- Plus（¥9.9）和 Pro（¥19.9）停止购买：
  - 服务端：`shared/billing.ts` 新增 `SELLABLE_PLAN_KEYS = ["max"]` / `planOnSale`；人工付款（`manual-payment.js`）和监听付款（`listen-payment.ts`）新建订单只接受 Max，否则返回 409 `plan_retired`。
  - 已建好的 Plus / Pro 订单照常核对开通；已开通的用户到期前照常使用，可补差价升级到 Max（Plus→Max ¥40，Pro→Max ¥30）。
  - 购买页只显示「免费 / Max」，两档平分宽度（标签、电脑版网格和手机左右滑动都按实际档数排）。仍在 Plus / Pro 周期内的用户额外看到自己的套餐卡和一句停售说明。
- 面向用户的文案：「需要 Plus 或更高」「Pro 或 Max」「Pro / Max」统一改成「需要 Max」；「学习记忆 / 联网搜索从 Plus 开始」改成「需要 Max」。管理员页面文案未改。帮助页「套餐有什么区别」重写；登录页介绍改为四条：苏格拉底式问答、队友、记得你、书架与讲题检查。
- 测试：`manual-payment` 改为验证 Plus / Pro 新单被拒、Plus 升级到 Pro 被拒、新单 Max ¥49.9、Plus→Max 补差价 ¥40；`max-gift-api`、`memory-page`、`support-surface-render` 同步更新。

## 免费账号的队友（2026-10-17 用户决定：方案 1）

- 免费账号：最多 1 位队友，可以和这位队友、老师一对一聊；队友群聊、多位队友、「让他们接着讨论」需要付费。
- 付费判断（`src/teammates/teammateAccess.ts`）：Max，以及仍在周期内的 Plus / Pro、永久权益、开发者、本地开发、全站免费模式都不受限；权益还没加载完时不锁，由服务端兜底。
- 免费账号已经建好的多位队友和群不删：队友仍可一对一聊；群只能看，输入框换成「队友群聊需要 Max」和「查看套餐」。添加队友、新建群聊入口改为去订阅页。一对一聊天里队友只能去问老师，不会再私下去问另一位队友。
- 服务端（`study-answer.js`）：队友回合若是群聊（`peerTurn`，或 participants 里老师以外有两位及以上队友，见 `shared/teammates.ts` 的 `teammateGroupTurn`），且账号是免费、非开发者、非全站免费模式，就在扣额度之前返回 403 `teammate_groups_locked`；查询权益失败时放行，不挡付费用户。
- 购买页：免费卡片加「AI 老师和一位队友 · 单独聊」「✕ 队友群聊」，Max 卡片写「多位队友和群聊」；帮助页同步。
- 测试：新增 `test/teammate-free-plan.test.ts`（4 项：群聊判定、与客户端实际负载一致、付费判定、服务端 403 且不进入计费、一对一不检查）；相关测试与全局扫描 733 项通过；未跑完整 verify。
