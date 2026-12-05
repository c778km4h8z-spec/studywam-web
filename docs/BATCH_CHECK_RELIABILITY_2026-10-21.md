# 整页批改可靠性修复清单

基线：main `0f2d83f7`；独立分支 `codex/batch-check-reliability-2026-10-21`。只开 PR，不合并、不部署、不操作线上数据库/配置。

## 调查与决定

- `usage_service_error` 是原生 `deepseek-billing.js` 的计费 RPC/返回状态通用错误；余额不足为独立 `quota_exhausted`，模型超时为 `ai_provider_timeout`。原错误的数据库 code/RPC/账本状态被包装丢失，无法据用户给出的 12 条统计断定线上具体 SQL 根因。
- reserve 和 mark-provider-started 没有重试；record/settle 已有两次无退避尝试。SQL 的 reservation key、行锁和同 key 幂等返回允许安全重放这些 RPC，禁止通过重跑整项任务或新建 key 补偿。
- Cloudflare consumer 注入 `callModel` 时，worker 没在调用参数传 `reasoningEffort`、`retryOnEmpty`，线上因此落回 high 和默认自动重试；兼容入口则固定 high、关闭重试。两条路径必须一致。
- 批改统一 medium，输出预算从 16,000 提至 32,000，提交预扣与后台上限使用同一 TS 常量，仍受可负担预算约束。明确关闭默认空输出/截断重试，避免未预扣的第二次模型成本；截断仍整次失败，绝不展示半截结果。不更改“逐题核对”和 unreadable/certain 规则，不宣称真实准确率未下降。
- 增加仅针对幂等计费操作的有界瞬态错误重试（每次 helper 调用最多 3 次，短退避；现有恢复路径可再进入一轮）；拒绝权限、迁移、约束、空行或非活动账本状态重试。异常保留可安全记录的 RPC 名、数据库 code/status、账本 status/reason，不记录原始错误正文、学生内容、凭据。最终错误仍遵守现有账务恢复和执行权 fencing。
- 可选轮询优化本批不做：优先修失败与计费，避免增加状态查询流量。
- 当前运行环境未配置 DeepSeek key，网络也未放行 DeepSeek API；不进行模型调用。PR 必须明示同题 A/B 准确率和错题漏判率未测，留人工标注样本与 high/medium 对比步骤给审查者。

## 文件与验收

1. 新 TS 幂等 RPC 重试/诊断模块，原生 `cloudflare/api/ai/deepseek-billing.js` 窄协议接线及 batch 日志：证明瞬态错误恢复、同 key 不变、次数/退避受限，非瞬态不重试；保留安全诊断，最终失败不重复调用模型。
2. 新 TS 批改配置常量；`cloudflare/compat/batch-check-submit.js`、`batch-check-worker-background.js`：统一预扣/输出上限；真实 Cloudflare 注入路径和兼容路径都显式 medium + retryOnEmpty:false；验证截断失败、退款/结算/持久化恢复不回归。
3. 新测试使用 TS；现有 JS 测试只做已有协议断言更新，新增测试逻辑放 TS。不搬动业务代码；若有抽取/改名，rg 搜旧引用并补充点名范围。
4. 更新本文件实施记录与 ROADMAP，PR 写调查证据及不能确认线上具体失败原因的边界、模型质量验证缺口。

## 本 PR 验证范围

- 新增 `test/batch-check-reliability.test.ts`（必要时另加 TS RPC 测试）。
- 现有 `test/batch-check.test.js`、`test/batch-check-async.test.js`、`test/free-batch-check-entitlement.test.ts`、`test/provider-token-billing.test.js`、`test/token-billing.test.js`、`test/deepseek-provider-classification.test.js`、`test/compat-adapters.test.ts`；根据 rg 发现的直接引用追加并写记录。
- `npm run typecheck:cloudflare`、`npm run typecheck:tests`、`npm run build`（用户本次明确授权）、`git diff --check`。
- 不跑完整 verify/全部测试/浏览器，不读取线上数据、不改密钥、不部署。

## 实施记录

### 2026-10-21 · 实现待审

- 新增 `cloudflare/api/ai/idempotentTokenBillingRpc.ts`。reserve、mark-provider-started、record-usage、settle 及执行权 fencing 变体现在每次 helper 调用最多发 3 次 RPC（首调加最多 2 次重试），只对 SQLSTATE 08 类、选定的事务/连接 SQLSTATE、PGRST000–003、以及无永久数据库 code 的暂时 HTTP 状态重试，退避为 200/600ms。权限（42501）、约束（23 类）、缺少对象/函数、schema-cache 迁移错误（PGRST202/204/205）和账本返回的业务行都不重试。相同调用重放同一 reservation key 与参数对象。
- 原生计费模块现在把 RPC 名、数据库 code、数据库 HTTP 状态放入固定文案的包装异常；RPC 返回的业务行不合法时保留账本 status/reason。批改事件日志只写经过 allowlist 的 `billingRpc`、`dbCode`、`dbHttpStatus`、`ledgerStatus`、`ledgerReason`，不写错误正文。传入的 HTTP 状态也会从 Supabase 结果顶层读取。早期实现时未查生产；同晚审查者已用只读聚合补查，结论见下方「生产排查补记」。历史包装异常仍丢掉了 SQLSTATE，故簇 A 无法还原到具体 code。
- SQL 幂等依据已复核且本 PR 不改迁移：reserve 先用 reservation key 获取事务 advisory lock，再按同 key 查询现有 ledger；mark、record、settle 都按 ledger 行 `FOR UPDATE` 串行。mark 对已 `provider_started` 的同 key 返回当前状态；record 对已 `provider_completed`/终结账本返回现状且不覆盖首次 usage；settle 对终结状态直接返回账本结果，`provider_completed` 结算也采用账本已经记录的 usage。批改账务失败后的既有恢复路径可能再用同 key 再走一次 helper，因此单次 worker 执行在这条保留的恢复分支里最多出现两轮、每轮最多 3 次 RPC；这不会重新调用模型，也不会另建 reservation。
- 新增共享批改配置：提交预扣和 worker 请求的 DeepSeek 输出上限共用 32,000，默认推理强度 medium，并由 worker 与 Cloudflare consumer 注入路径显式传 `retryOnEmpty: false`。Qwen 上限保留原规则。输出截断仍整项失败并沿原有账务处理退款/恢复；没有增加截断重试或更改判题提示规则。32,000 是预算上限，不保证模型不会截断；余额驱动的可负担预算仍可能下调，超额 usage 仍走原保护。
- 新增 TypeScript 测试覆盖同 key 重试次数与退避、PGRST 和顶层 HTTP 状态分类、权限/约束/迁移不重试、业务账本行不重试、安全异常和日志字段，以及 worker 注入原生 DeepSeek 调用时实际请求 JSON 的 medium/32K 参数。模拟 `finish_reason: length` 时断言只发一个模型请求、整项失败。现有 JavaScript 测试仅更新批改预扣上限、provider 选项和 RPC 次数断言。
- 实现当时未调用 DeepSeek、未改生产配置或部署。同晚审查者已补跑 A/B 并只读查询生产错误聚合，见下方两节；仍不合并、不部署。
- 定向验证：点名 12 个测试文件共 160/160 通过；新增 TypeScript 测试复跑 5/5 通过。`npm run typecheck:cloudflare` 通过；`typecheck:tests` 首轮仅报新测试中的 JS 默认参数与 mock 工厂签名类型问题，修正后复跑通过。父 agent 执行的 `npm run build` 退出码 0（有既有大 chunk 提示）。`git diff --check` 通过；父审核关键 diff，提交后 `git merge-tree --write-tree HEAD origin/main` 无冲突。早期新增测试曾因缺省 `dbCode` 的 null/undefined 断言不匹配失败，修正后上述验证通过。未运行完整 `verify`、全部测试或浏览器。

最终定向测试命令（160/160）：

```sh
node --experimental-strip-types --test test/batch-check-reliability.test.ts test/batch-check.test.js test/batch-check-async.test.js test/free-batch-check-entitlement.test.ts test/provider-token-billing.test.js test/token-billing.test.js test/deepseek-provider-classification.test.js test/compat-adapters.test.ts test/ask-claude.test.js test/cf-job-001-execution-fencing.test.ts test/web-tool-billing.test.ts test/cloudflare-queue.test.ts
```

## 生产排查补记（2026-10-21 晚，审查者用 service_role 只读聚合）

只查了 `batch_check_jobs` 的状态/错误码/时间戳/provider_usage 有无，以及 `token_usage_ledger` 的 status/credits/release_reason；**未读取** `request_payload` / `result` / `parsed_result` 或任何学生内容。

全表约 95 行：`succeeded` 42、`failed` 48、`running` 5。`error_reason=usage_service_error` 正好 **12** 条，全部落在 2026-09-12～09-19 的计费迁移/切流窗口；**09-19 之后没有新的 usage_service_error**。同期还有 2 条 `database_migration_required`（同窗口）。近期失败以 `ai_output_truncated`、`actual_usage_exceeds_balance`、历史 `network_error`/`ai_output_invalid` 为主，和本 PR 的 medium+32K / 计费重试目标一致。

### 12 条 usage_service_error 的两簇根因

**簇 A · 4 条（2026-09-12，job 约 1 分钟内失败）**

- job 上已有 `provider_usage`、`provider_completed_at`、`result_persisted_at`（模型跑完且收据已落在 job 行）。
- 对应 ledger：`status=released`，`provider_usage_available=false`，`provider_completed_at` 为空，tokens 全空；很久以后（2026-10-20）才被标 `release_reason=stale_provider_started_test_account`。
- 含义：**模型成功 → persist 成功 → record/settle 账本 RPC 失败**，任务被标 `usage_service_error`，billing_status 留在 `pending`。本 PR 对幂等 record/settle 的瞬态重试 + 诊断字段，正是针对这一簇；当时包装异常丢掉了 db code/RPC 名，历史行无法再还原具体 SQLSTATE。

**簇 B · 8 条（创建 于 09-15～09-19，几乎都在 2026-09-19T13:00Z 同一分钟 finished）**

- job 在创建后数小时到数天都没被真正跑完；ledger 早在约 15 分钟 TTL 后就 `release_reason=expired`（`provider_started_at` 在 ledger 上为空）。
- 09-19 13:00 左右这 8 条才被 claim：`started_at`/`provider_started_at` 紧挨着 finished，数秒内失败，无 `provider_completed`、无 job 侧 usage。
- 含义：**派发/认领严重滞后 → 预扣过期释放 → 过期后才 mark/settle → 账本已非 active → 仍被包装成 usage_service_error**。瞬态重试**救不了**业务态 `reservation_not_active` / 已 `released`；需要的是更及时的 dispatch、过期后重新 reserve，或把该类账本原因映射成更明确的错误码（本 PR 未改派发，只补了诊断字段方便以后区分）。

### 对合并的含义

- 计费 RPC 重试对簇 A 有直接帮助；簇 B 要靠派发/预扣生命周期，不能只靠重试。
- 诊断字段上线后，新的 usage_service_error 应能带上 `billingRpc`/`dbCode`/`ledgerStatus`，不再靠猜。
- 截断类失败与本调查独立，靠 medium + 32K 预算解决；见下方 A/B。

## 同题 high vs medium 准确率 A/B（2026-10-21 晚已跑）

环境已有 DeepSeek key。样本：`/workspace/answer-check-test/samples/page1.jpg`…`page5.jpg`（44 题，人工/校正 GT 错题 17，含 `gt_overrides.json`）。提示词：生产数学 `batch_check`；模型：`deepseek-flash`；`max_tokens=32000`；`response_format=json_object`。结果目录：`/workspace/answer-check-test/runs/pr155-ab/`。

| effort | 完成 | 准确率 | 错题→判对 | 对题→判错 | unreadable | 耗时 mean/max s | completion tokens mean/max |
|---|---|---|---|---|---|---|---|
| medium（本 PR） | 5/5 | 44/44 (100%) | 0/17 (0%) | 0/27 | 0/44 | 9.7 / 11.8 | 1629 / 2046 |
| high（对照） | 5/5 | 44/44 (100%) | 0/17 (0%) | 0/27 | 0/44 | 12.2 / 18.62 | 2263 / 3496 |

过线标准「错题被判成对 ≤5%」：medium 与 high 均满足。medium 未观察到质量下降，且更快、更省 token。**样本是干净合成卷，不是手机实拍；实拍仍需 Albert 考完后补测。今晚不合并、不部署，等 Albert 醒了再定。**

## 实施记录（2026-10-22）：verify 唯一失败

`#155` 已 squash 进 main（`8e2afe0d`）。Workers Builds 的 verify 只失败一项：`test/study-reply-jobs.test.js` 的「pending billing operation 重放使用相同 reservation key，结算失败后仍能恢复」。断言期望第一次 worker 返回 `finalization_pending`，实际是 `succeeded`。

原因：该用例用 `{ message: "temporary billing outage" }` 模拟结算失败，并让前两次 RPC 失败、第三次成功。`idempotentTokenBillingRpc.ts` 把无数据库 code、文案匹配 `temporar` 的错误当成瞬态传输错误，同一次 helper 调用最多 3 次（退避 200/600ms）。第一次 worker 因此在第三次结算成功，任务直接完成。这是清单里「瞬态错误有界重试、业务行和永久错误不重试」的预期行为，不是把永久失败重试成成功。权限、约束、迁移和账本业务行的分类没有改。

修正只动该用例：前 3 次结算保持同一瞬态错误，断言第一次 worker 仍是 `finalization_pending` 且 `billing_status` 仍为 `pending`；第四次（下一次重放）成功，四次 `p_reservation_key` 都是原来的 key，且不再调用模型。生产重试分类未改。

定向验证：`test/study-reply-jobs.test.js` 34/34（原失败用例约 805ms，与 200/600ms 退避一致）、`test/batch-check-reliability.test.ts` 5/5、`test/ask-claude.test.js` 48/48。`npm run typecheck:cloudflare`、`npm run typecheck:tests` 与 `git diff --check` 通过。未跑完整 `npm run verify`、构建或浏览器。
