# Review #21–#24 维护修复

2026-10-22，基于 `fix/review-21-24` / `e1795d45`。维护模式：只做 pi-free 审查核实过的四项最小修复（Codex 实施）。不新增功能、不重构，无配置/密钥/迁移变更，未部署。

## 核实与实施清单

### #21 对话搜索元数据操作摘要

- 已核实：`conversations.ts` 在校验 operationId 前覆盖客户端 searchMetadata；旧 source list 被规范化后摘要改变。
- 文件：`cloudflare/api/handlers/conversations.ts`、新增/扩展相关 TypeScript 测试。
- 行为：严格校验客户端原始 metadata 的摘要，再保存规范化结果；继续拒绝非法 metadata、消息版本和篡改摘要。
- 验收：带非空 sources 的旧 payload 成功且存储不含来源；篡改 operationId 返回 400。

### #22 错题图片 finalize 失败

- 已核实：R2 已覆盖后，finalize 错误路径删除对象并回滚，可能恢复 ready 的旧行但图片已丢失。
- 文件：`cloudflare/api/handlers/wrong-book-images.ts`、新增 TypeScript 回归测试。
- 决定：预留 RPC 返回值不含 previous_byte_size；沿用 finalize=false 的策略，finalize 错误同样保留对象和预留，避免删除被 ready 行引用的对象，也保留新字节数以便幂等重试。无需改 SQL 或迁移。
- 验收：替换 ready 图片后 finalize 失败不会删除 R2/回滚，图片仍可读；同一上传重试成功；首次上传失败同样保留待确认状态。

### #23 监听支付失败审计

- 已核实：logPush 未检查 insert 返回的 error；验签后的心跳、查询、nonce、激活失败直接走 500，没有审计行。
- 文件：`cloudflare/api/handlers/listen-payment.ts`、`test/listen-payment-replay.test.ts` 或新增 TypeScript 测试。
- 行为：检查 insert 的返回 error，日志保留安全 code/message，禁止签名、密钥、请求 URL、个人信息；验签通过后的错误 best-effort 写现有 note 列，保留可用的匹配订单信息。无效签名不写到达记录；审计失败不改变支付主流程结果。
- 验收：心跳、nonce、激活错误（含 order_expired/invalid_order_state）均尝试审计；普通 PostgREST error 可诊断；日志失败被观测且不掩盖原错误或成功结果。

### #24 监听订单取消冲突

- 已核实：cancel_payment_order 的 invalid_order_state 原样抛出导致 500；客户端取消失败后留在付款页。
- 文件：`cloudflare/api/handlers/listen-payment.ts`、`src/payment/ListenPaySection.tsx`、必要时 `shared/copy/serverPayment.ts`，以及相关 TypeScript 测试。
- 行为：cancel RPC 的 invalid_order_state/order_expired 映射 409 与既有 JSON code 形式；客户端遇 409 刷新订单，已开通走成功回调，已到期/取消回到可恢复状态；其他失败保留重试提示。新文案必须双语集中在 copy 模块。
- 验收：两种 RPC 冲突返回 409，普通数据库错误仍 500；客户端冲突后真实刷新并按终态处理，刷新失败不清除有效订单。

## 本批测试范围

- #21/#22：`test/conversation-cloud.test.ts`、`test/combined-p4-search.test.ts`、`test/wrong-book-image-cloud.test.js`（既有回归）、新增相关 `.test.ts`；确认源文本引用后加点名测试。类型检查：`npx tsc -p tsconfig.cloudflare.json --noEmit`、`npx tsc -p tsconfig.tests.json --noEmit`。
- #23/#24：`test/listen-payment-replay.test.ts`、`test/listen-payment-routing.test.ts`、`test/listen-payment-protocol.test.ts`、`test/listen-payment-channels.test.ts`、必要的新增 `.test.ts`。类型检查另加 `npx tsc -p tsconfig.app.json --noEmit`。
- 本批统一跑 `test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts` 和 `git diff --check`。不移动/重命名 helper；若实际需要则先 rg 所有测试旧名/路径引用并纳入范围。
- 子 agent 只在各自独立工作区修改分配文件；不提交、不推送、不嵌套派活；主 agent 审核后将 diff 应用到原分支。

## 实施记录

2026-10-22：四项均在 `e1795d45` 上重现代码路径并完成最小修复，未跳过。

- #21：保留客户端原始 metadata 供 operationId 校验，另存规范化后的 metadata；旧来源列表可被接受并丢弃，篡改摘要及消息版本仍 400。
- #22：finalize 错误不再删除 R2 或回滚预留；保留新字节数，图片 GET 可读，同一请求重试可完成确认。预留 RPC 不返回 previous_byte_size，因此对首次上传也采用相同保留策略，无 SQL 变更。
- #23：审计 insert 检查返回 error；支付上报验签后的心跳、查单、nonce、激活失败在现有 note 字段记录阶段、安全错误码、已知业务错误及可用的匹配订单。控制台保留安全 code/message，任意自由文本脱敏；日志失败不改变支付结果。独立 `/appHeart` 不属于支付到达，不新增到达行。
- #24：取消 RPC 的 invalid_order_state/order_expired 映射 409，复用已有 `paymentServerCopy.cannotCancel` 中英文文案；客户端刷新后对 activated 触发成功，对 expired/cancelled/rejected 回选择页，其余状态及网络失败保留订单。

主 agent 已审核最终 diff 与真实调用路径，并在原分支合并改动后验证；用临时索引生成树并执行 `git merge-tree`，可干净合入本地 main（不创建 commit，不改变原索引）。全部新增测试为 TypeScript，未移动或重命名 helper，没有配置、密钥、迁移或生产变更。编排方随后在本分支跑了完整 `npm run verify`（结果见 PR 描述），并开 PR；未部署。

2026-10-27：与当前 main 合并。代码冲突只有路线图；对话接口由 git 自动合并，搜索摘要仍按客户端原文校验后再保存规范化结果。main 之后给会话加了删除标记、给权益加了投影查询，两处测试桩补上对应空结果，断言未改。合并后点名文件 106/106，Cloudflare 与 tests 类型检查及 diff 检查通过。未跑完整 verify，未部署。

### 最终验证

Node `v24.21.0`，使用 `node --experimental-strip-types --test` 一次执行下列点名文件，共 **104/104** 通过（含子测试，无跳过）：

| 测试文件 | 通过数 |
| --- | ---: |
| `test/conversation-cloud.test.ts` | 16 |
| `test/combined-p4-search.test.ts` | 12 |
| `test/wrong-book-image-cloud.test.js`（既有文件，未修改） | 17 |
| `test/wrong-book-image-finalize.test.ts` | 2 |
| `test/r2-storage.test.ts` | 9 |
| `test/listen-payment-replay.test.ts` | 9 |
| `test/listen-payment-routing.test.ts` | 16 |
| `test/listen-payment-protocol.test.ts` | 5 |
| `test/listen-payment-channels.test.ts` | 7 |
| `test/listen-payment-cancel.test.ts` | 1 |
| `test/listen-payment-cancel-ui.test.ts`（DOM 单测，无浏览器） | 2 |
| `test/i18n-copy.test.ts` | 5 |
| `test/i18n-cjk-ratchet.test.ts` | 3 |

`npx --no-install tsc -p tsconfig.app.json --noEmit`、`tsconfig.cloudflare.json`、`tsconfig.tests.json` 三套独立检查，以及 `git diff --check` 均通过。

### 风险与限制

- finalize 数据库失败仍返回既有通用 500；R2 对象和 pending 预留会保留并计入配额，直到重试确认或显式删除。不会恢复被覆盖的旧字节，也不会把该对象删丢。
- 失败审计为 best-effort；数据库连审计表也不可写时仍可能没有行，但控制台会记录安全诊断。
- 未连接生产或使用浏览器；真实手机取消与到账竞态未做端到端验收。
