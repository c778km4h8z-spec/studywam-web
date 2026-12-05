# 普通学习回答关键路径修复清单

Albert 在维护模式下明确批准本次修复。仅本地改动与模拟验证：不提交、推送、部署、访问生产、读取密钥或运行浏览器、build、verify。不改 SQL、生产开关、价格、预扣算法或提示文案。

## A. 客户端

- 文件：`src/ai/durableStudyReply.ts`、`src/ai/replyRecoveryStorage.ts`、`test/study-durable-reply-client.test.ts` 及搜索到的恢复相关断言。
- 规则：只能由本次准备事务确实新建的记录证明首次提交；既有 pending 可能已经提交但丢失回执，必须先查询。保留原 jobId、原请求、账号 epoch、停止、删除、重试 attempt 围栏。初次请求前至少一次完整 active 检查，减少相邻重复读取；网络返回后仍校验。
- 验收：新记录先 POST；既有记录、重载、未知提交结果先 GET；冲突恢复同一任务；删除/停止/换 attempt 不提交、不采纳迟到结果。
- 验证：`node --experimental-strip-types --test test/study-durable-reply-client.test.ts test/combined-explicit-retry-legacy.test.ts test/combined-explicit-retry-peer.test.ts test/study-send-recovery.test.ts test/session-stop-behavior.test.ts test/history-write-fencing.test.ts`，并通过 `rg test/` 扩充源码引用测试；`npx tsc -p tsconfig.app.json --noEmit`、`npx tsc -p tsconfig.tests.json --noEmit`。

## B. 提交与后台进度

- 文件：`cloudflare/compat/_lib/study-jobs.ts`、`test/study-admission-jobs.test.ts`、`test/study-background-observer.test.ts`，必要时新增 TS 定向测试。
- 规则：普通提交的准入查询与 owned-job 查询并发，准入拒绝优先且不得插入/派发。保留 notebook 的降级恢复例外、唯一冲突路径。后台进度单飞写入，读取模型流不等待数据库；快照记已保存长度，合并更新，最终落盘之前等待所有在途进度；execution_lost 必须在后续 delta 或最终等待抛出，不得成为未处理拒绝。普通存储故障继续 best effort。
- 验收：延迟门闩证明独立查询同时开始；慢进度写不阻塞下一 delta，最多一笔在途，尾部全部写入；失去执行权禁止结果保存与结算。
- 验证：`node --experimental-strip-types --test test/study-admission-jobs.test.ts test/study-background-observer.test.ts test/cf-job-001-execution-fencing.test.ts test/study-background-jobs.test.ts test/study-image-stream.test.ts` 及 `rg` 找到的相关测试；`npx tsc -p tsconfig.cloudflare.json --noEmit`、`npx tsc -p tsconfig.tests.json --noEmit`。

## C. 答案准备与计费顺序

- 文件：既有 provider 边界 `cloudflare/api/ai/study-answer.js`（只调整已有准备步骤的等待顺序，新辅助逻辑/测试使用 TS）、`test/answer-prep-parallel.test.ts`、`test/study-admission-answer.test.ts`、必要时新增 TS 定向测试。
- 规则：确认用户身份和参数后并行读取 memory、notebook、search tools 与旧模式只读准入。保持 notebook 失败关闭，处理提前拒绝，禁止未处理拒绝；完整记忆、notebook 和工具定义必须先加入预扣输入。不得为了并发削弱授权或工具计费。`textReceipt.begin` 的幂等围栏保持有效。
- 计费决定：普通 durable 路径使用 `begin_study_reply_provider` RPC，承担取消锁与执行权检查，不能改成普通行 update。它没有接收 reservation snapshot 的参数；不迁移 SQL 无法与 reservation 行写安全合并。因此保留 reservation → job provider_started → ledger provider_started → provider 全顺序，补充/保留测试并作为后续事项报告。
- 验收：门闩证明 memory/notebook/search 同时开始；输入估算包含完整提示与工具；拒绝/失败不调用模型；计费顺序保持。
- 验证：`node --experimental-strip-types --test test/answer-prep-parallel.test.ts test/study-admission-answer.test.ts test/notebook-study-billing.test.ts test/web-search-integration.test.ts test/learning-memory-injection.test.ts test/text-receipt-integration.test.ts` 及搜索到的相关测试；`npx tsc -p tsconfig.cloudflare.json --noEmit`、`npx tsc -p tsconfig.tests.json --noEmit`。

## 交付

主 agent 审阅关键 diff，按源码引用扩充并执行相关定向测试及 app/tests/cloudflare 类型检查，运行 `git diff --check`。最终在 `docs/PERFORMANCE_PLAN.md` 追加中文实施记录并更新 ROADMAP；报告测试数、风险与按 220–260 ms 跨区往返推算的收益，区分推算与实测。本次不建立提交或 PR。

## 实际验证范围

按以下源码引用搜索选出 72 个现有测试文件，另外加入下列 10 个计费、SQL 围栏、历史保存与 CJK 测试，共 82 个文件；没有运行全部 `test/*`：

```sh
rg -l 'durableStudyReply|replyRecoveryStorage|study-jobs|study-answer|ask-claude|flushProgress|progressDelta|onTokenReservation|onProviderStarted|markTokenProviderStarted|reserveAdmittedStudyAnswer' test/ --glob '*.test.*'
```

补充文件：`test/provider-token-billing.test.js`、`test/token-billing.test.js`、`test/web-tool-billing.test.ts`、`test/study-admission-sql.test.ts`、`test/study-background-jobs-sql.test.ts`、`test/study-text-receipts-database.test.ts`、`test/study-reply-receipts-sql.test.js`、`test/cf-job-001-execution-fencing.test.ts`、`test/history-write-fencing.test.ts`、`test/i18n-cjk-ratchet.test.ts`。

实际命令为逐文件 `node --experimental-strip-types --test --test-isolation=none --test-reporter=tap test/<文件>`，每个文件在独立进程执行，避免不同测试的全局桩互相影响，并取得 Node 24 的逐项计数。Vite 相关测试使用排除环境文件/密钥目录的临时源码副本。汇总 1044 项：1041 通过、3 项因沙箱本地监听 `EPERM` 失败；三个文件及复测限制见 PERFORMANCE_PLAN 实施记录。新增的 7 项边界测试全部通过；最后仅对新增边界涉及的三个文件复跑，38/38 通过。app/tests/cloudflare 三套独立类型检查与 diff 检查通过；未运行完整 verify 或生产 build。
