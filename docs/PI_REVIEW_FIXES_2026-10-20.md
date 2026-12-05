# pi-free 第一轮审查的修复清单（2026-10-20）

> 来源：用户转述的 pi-free 审查结果（14 条核实过的问题：6 中、8 低；完整清单在用户电脑的 `/workspace/pi-review/2026-10-20/VERIFIED.md`）。
> 主 agent 已逐条对照代码核实下面 6 条中等问题（基线 `main bd0d9a8c`）。8 条低等问题等用户贴出清单后补进 §2。
> 规则同 `AGENTS.md`：一项一个分支、一个 PR；只跑点名的测试和 `git diff --check`；不跑 verify；不推 `main`、不合并。

## 1. 中等问题

### R1. 历史摘要的三处计费问题（`cloudflare/api/handlers/context-summary.ts`）

**已核实**：
1. 余额不足时，`reserveTokenUsage` 返回的 `reservation.maxTokens` 可能是 `0`。代码写的是 `reservation?.maxTokens ? Math.min(...) : 800`，`0` 被当成「没有限制」，照样以 800 个 token 调用模型。普通回答（`ai/study-answer.js` 约第 505 行）在 `maxTokens < 1` 时返回 429 `quota_exhausted`。
2. `billing.settle(...)` 的返回值里有 `overBudget`，这里没有检查。普通回答遇到时调用 `throwTokenOverBudget(settlement)`（429 `actual_usage_exceeds_balance`）。
3. 模型返回空摘要时，代码**先结算扣费**，再返回 502，而提示文案 `usageServerCopy.contextSummaryFailed` 写的是「不扣额度」。2026-10-17 的规则是没拿到结果就全额退回。

**做法**：
- 预扣后如果 `reservation.maxTokens < 1`：用 `billing.release(..., "insufficient_balance")` 退回预扣，然后返回 429，原因码 `quota_exhausted`，文案用 `usageServerCopy.notEnoughForInput`（中英两份已有，不新增）。不调用模型。
- 模型调用后先取出摘要并判断是否为空。为空时：调用 `billing.release(..., "empty_ai_response")`（失败吞掉），再返回 502 `empty_ai_response`，**不结算**。
- 不为空时才结算；`settlement.overBudget` 为真时调用 `throwTokenOverBudget(settlement)`（从 `../ai/deepseek-billing.js` 导入；它会退回额度并标记 `usageRefunded`）。
- 不计费的模式（无限模式、全免费）行为不变。

**测试**：`test/context-summary-api.test.ts`。新增三项：maxTokens 为 0 时不调用模型、退回预扣、返回 429；结算超额时返回 429；空摘要退回、不结算、返回 502。原有用例全部保留。另跑 `test/cloudflare-worker.test.js` 中与 context-summary 有关的部分（整份跑）、`npm run typecheck:cloudflare`、`git diff --check`。

### R2. 监听收款建单重试报 500（`cloudflare/api/handlers/listen-payment.ts` 约第 462 行）

**已核实**：
- `requestDigest([operationId, user.id, planKey, channel, amountCents])` 把**随机生成**的金额分尾算进了幂等摘要。
- 客户端用同一个 `operationId` 重试时（例如上次响应丢了），`pickListenAmount` 会选出新的分尾，摘要就和第一次不同。
- `payment_operation_replay` 发现同一操作、不同摘要，抛出 `operation_id_reused`，用户看到 500。

**做法**：
- 摘要去掉 `amountCents`，改为 `requestDigest([operationId, user.id, planKey, channel])`。
- 这样同一操作重放时，SQL 直接返回第一次建好的订单（原来的金额）；撞上唯一约束后换分尾重试也不受影响，因为失败的那次没有写进幂等台账，见现有注释。
- 改注释，说明为什么金额不能进摘要。
- 不需要数据库迁移。旧订单的摘要里带着金额：迁移前已经在途的同一操作重放仍会不一致，只影响上线那一刻正在重试的请求，可以接受，写进 PR 说明。

**测试**：`test/listen-payment-channels.test.ts`、`test/listen-payment-protocol.test.ts`、`test/listen-payment-routing.test.ts`。新增一项：同一 `operationId` 连续两次建单，两次分尾不同，第二次拿到第一次的订单，不报 500（用桩 RPC 模拟 `payment_operation_replay` 按摘要比较）。另跑 `typecheck:cloudflare`、`git diff --check`。

### R3. 次数先扣、后面的查询失败时重试会再扣（`cloudflare/api/handlers/check-usage.ts` 约第 225 行）

**已核实**：
- `consume_subscription_usage` 成功扣掉一次之后，`withAdvanceAwareReason`、`withNotebookStudyAccess` 还要查数据库。
- 这两步任一失败，整个请求返回错误，客户端重试就又扣一次。

**做法**：
- 扣次成功以后，这两步改为「尽量补充」：用 try/catch 包住，失败时记一条不含个人数据的日志（`check_usage_enrichment_failed`），返回只由 `entitlementResult(row, ...)` 算出的基础结果，状态 200。
- `peek` 分支和扣次之前的步骤不变，那里失败不会多扣。

**测试**：`test/account-usage.test.js`。新增一项：扣次成功、补充查询抛错时，仍返回 200 和基础结果，扣次 RPC 只调用一次。另跑 `test/session-request.test.js`、`typecheck:cloudflare`、`git diff --check`。

### R4. 收款上报可以被重放（`listen-payment.ts` 约第 294 行；**需要数据库迁移，用户亲自看**）

**已核实**：
- 上报只检查签名，以及时间戳在前后 5 分钟内。签名是 `md5(type + price + t + key)`。
- 截获一条已签名的上报，在 5 分钟内就能再发一次。第一笔订单开通后，如果新的待支付单恰好拿到同一个金额（分尾会复用），重放就能把它免费开通。
- 前提是先拿到签名链接，所以偏理论风险。

**为什么不能只靠时间判断**：手机时钟允许偏差 5 分钟。任何对真实付款安全的容差，在同一窗口内也会接受重放。所以必须记下用过的上报。

**做法**（迁移由用户授权后在线上执行；**代码 PR 要等迁移执行完才能合并**）：
1. 新迁移 `supabase_payment_listen_push_nonce.sql`，可重复执行：
   - 表 `public.listener_push_nonces(nonce text primary key, order_id text, created_at timestamptz not null default now())`；
   - 开启 RLS 但不加任何策略，只给 `service_role` 增删改查。
2. `handleVmqPush`：签名通过后，`nonce` 取签名本身（小写）。先照旧查出精确匹配的订单（没有就是 `null`），然后插入 `(nonce, order_id)`，主键冲突时什么也不做，再读回这一行：
   - 读回的 `order_id` 和这次匹配到的一致（包括都是 `null`）：照常处理。手机没收到 `success` 时会原样重发，这时开通是幂等的（`alreadyApplied`）。
   - 不一致：说明同一条上报想开通另一张单，按重放处理。不开通，写审计日志 `replayed push ignored`，仍然对手机回 `success`。
   - 插入或读回失败（比如表不存在）：返回 500，不开通，宁可让付款走人工确认。
3. 清理：`cloudflare/api/jobs/scheduled.ts` 加一个任务，删除 1 天前的 nonce，失败只记日志。
4. 注释写明：分尾复用加 5 分钟窗口就是重放面；nonce 和订单绑定，所以手机重发不受影响。

**测试**：`test/listen-payment-protocol.test.ts`（或新建 `test/listen-payment-replay.test.ts`）：
- 同一上报重发，开通一次、两次都回 success；
- 同一上报换了一张同金额的新单，不开通，写重放日志；
- 表不存在时回 500 且不开通；
- 不同签名的两次上报各自处理。

另跑 R2 的三份 listen-payment 测试、`test/scheduled-maintenance.test.ts`、`typecheck:cloudflare`、`git diff --check`。

## 2. 低等问题（来源：`review/pi-free-2026-10-20` 分支的 `docs/review/pi-free-2026-10-20/VERIFIED.md`，提交 `97c7363e`；主 agent 已逐条对照 `main` 核实）

### L1. 监听收款接口的报错不翻译（#7，`cloudflare/worker.ts` 约第 41–43 行）
- `isListenPaymentApiPath` 的请求直接交给 `handleListenPaymentRequest`，没有经过 `localizeResponse`（`cloudflare/api/router.ts` 第 28 行）。结果英文用户看到的是中文报错。
- 做法：这一路的返回值也包一层 `localizeResponse(request, ...)`。vmq 手机端的 push / heart 返回纯文本给手机 App，**不要**动。
- 测试：`test/listen-payment-routing.test.ts`。新增一项：带英文语言头的错误响应是英文。另跑 `test/cloudflare-worker.test.js`。

### L2. 云备份在鉴权前读取不限大小的请求体（#9，`cloudflare/api/handlers/cloud-backup.ts` 约第 88 行）
- 做法：先看 `content-length`，再用有上限的读取（参照 `notebookStudy/settings.ts` 的 `boundedSettingsBody`）。
- 上限取 24 MiB：一次推送最多 200 条，每条最大 100 KiB，再留出余量。超出返回 413，原因码 `batch_too_large`，沿用 `cloudServerCopy.maxPushRecords(MAX_PUSH_RECORDS)` 的文案；如果有更合适的现成文案就用现成的，**不新增文案**。
- 测试：`test/cloud-backup.test.js`。新增一项：超大请求体返回 413，且不调用 `requireUser`。另跑 `test/cloud-sync-reliability.test.ts`。

### L3. 错题图片上传的两处问题（#10、#11，`cloudflare/api/handlers/wrong-book-images.ts`）
- #10：二进制上传时 `content-length` 不是必填，`request.arrayBuffer()` 会先把整个请求体读进内存，之后才检查大小。改成有上限的流式读取，超过 `MAX_WRONG_BOOK_CLOUD_IMAGE_BYTES` 立即中止，返回 413，原因码沿用 `image_too_large`。
- #11：`finalize_wrong_book_image_upload` 的返回值被忽略，只看了 `error`。先读 SQL（`supabase_*wrong_book*` 里的函数定义），弄清楚什么时候返回 `false`。返回 `false` 时不能回 `ok`：
  - 返回 503，原因码 `wrong_book_image_unconfirmed`，文案用现成的；
  - **不删** R2 对象，因为可能有并发的成功请求正在引用它。
  - 理由写进注释。
- 测试：`test/wrong-book-images*.test.ts`（`ls test | grep -i wrong` 找出来，挑和上传有关的跑）。新增两项：超大的流式请求体被中止；finalize 返回 `false` 时回 503、不删对象。

### L4. 过期的预付单仍显示「已有待生效订单」（#12，`cloudflare/api/handlers/check-usage.ts` 约第 106 行；**建在 R3 的分支上**）
- `Boolean(pendingOrder)` 改成 `pendingAdvanceIsActive(pendingOrder, { now })`，从 `shared/effectiveEntitlement.ts` 导入。需要的话把 `now` 传进 `withAdvanceAwareReason`。
- 测试：`test/account-usage.test.js`。新增一项：过期的预付单不显示 `advance_pending_exhausted`。另跑 `test/notebook-study-access.test.ts`。

### L5. 学生按停止后，非流式的工具回合还在跑（#13，`cloudflare/api/handlers/ask-claude.ts` 第 18 行）
- 原生 handler 调 `createAskClaudeHandler` 时没传 `requestSignal`，所以 `study-answer.js` 约第 717 行的非流式工具回合，在客户端断开后不会取消。
- 做法：传入 `requestSignal: request.signal`。先确认 `study-answer.js` 里所有用到 `requestSignal` 的地方，取消时都按现有规则退回或结算额度，不会多扣。还要确认后台任务（`durable` / 队列）不走这个 handler，不会被浏览器断开误杀。在 PR 描述里写清楚核对结果。
- 测试：`test/ask-claude*.test.ts` 或 `test/study-turn-*.test.ts` 里有现成桩的那份。新增一项：请求的 signal 中止后，非流式工具回合停止，并按「未完成」退回额度。

### L6. JWT 头里的 alg 不是字符串时报 500（#14，`cloudflare/api/auth/localJwt.ts` 第 40 行）
- `algorithm.startsWith` 遇到非字符串的 `alg` 会抛 TypeError。改成 `typeof alg === "string" ? alg : undefined`，交给 Auth 兜底（`kind: "fallback"`），和头部格式错误的处理一样。
- 测试：`test/local-jwt*.test.ts`（`ls test | grep -i jwt` 找）。新增一项：`alg` 是数字时走 fallback，不抛错。

### L7. 付款签名密钥回退到 Supabase 服务密钥（#8；**需要用户决定，暂不派活**）
- `billing-admin.ts` 第 39–43 行、`payment-proof.ts` 第 33 行、`storage/payment-proof-storage.ts` 第 97 行：`PAYMENT_TOKEN_SECRET` 没设置时，回退到 `SUPABASE_SECRET_KEY` / `SUPABASE_SERVICE_ROLE_KEY`，而文档禁止共用。
- 风险：线上如果从没设置过 `PAYMENT_TOKEN_SECRET`，直接去掉回退会让付款截图链接和领取签名全部失效。
- 要先确认线上有没有这个变量。没有的话，要先在线上设置一个独立的密钥（属于修改生产密钥，需要授权），并接受旧链接失效（或做一段过渡期：新密钥签发，新旧都能验证），然后才能去掉回退。

## 3. 派活顺序

- R1、R2、R3 改的文件互不重叠，并行做，各自一个工作区：R1 用中档模型，R2 用中档模型（涉及付款），R3 用最便宜的模型。
- R4 和 R2 改同一个文件，在 R2 的分支上接着做（中档模型），PR 写「先合 R2；先执行迁移再合并」。
- 低等问题：L1、L2、L6 用最便宜的模型；L3、L5 用中档模型；L4 建在 R3 的分支上（最便宜的模型）。L1 和 R2 / R4 改的不是同一个文件（`worker.ts` 和 `listen-payment.ts`），可以并行。L7 等用户决定。

## 4. 实施记录

（各项完成后写在这里，按 R1 / R2 / R3 / R4 分开写，避免并行冲突：每项只改自己那一小节。）

### R1

2026-10-20，子 agent（中档模型）实现，主 agent 审核。`context-summary.ts`：预扣后 `maxTokens < 1` 时退回预扣，返回 429 `quota_exhausted`，不调用模型；摘要为空时退回预扣、不结算，返回 502；结算超额时调用 `throwTokenOverBudget`。不计费的模式不变。测试：`context-summary-api` 6/6（原有 3 项加新增 3 项），`cloudflare-worker` 9/9；`typecheck:cloudflare`、`git diff --check` 通过。与清单无差异。子 agent 回报说已写实施记录，实际没写，由主 agent 补上。

### R2

- 做了什么：`listen-payment.ts` 建单的幂等摘要改为 `requestDigest([operationId, user.id, planKey, channel])`，去掉 `amountCents`，并在原处注释说明金额是随机分尾、不能进摘要。无数据库迁移。
- 与清单的差异（一处）：重放时 SQL 返回的是第一次的订单号，而原代码用本次新生成的 `orderId` 去读订单，会读不到并退回到"拼出来的"视图（订单号和金额都不对）。所以把读订单改用返回值里的 `orderId`（两行），否则"第二次拿到第一次的订单"不成立。
- 测试：`test/listen-payment-routing.test.ts` 新增 1 项（桩 `fetch` 模拟认证、`create_payment_order` 的按摘要比较重放、订单读取；`Math.random` 固定成两次不同分尾），断言两次都是 200、两次金额分尾不同但摘要相同、第二次返回第一次的订单号与金额。结果：channels 7/7、protocol 5/5、routing 15/15 通过；`tsc -p tsconfig.cloudflare.json` 与 `git diff --check` 无输出。未跑完整 verify。
- 风险：上线那一刻已在途的重试，其台账里存的摘要仍含金额，用新摘要重放仍会报一次 `operation_id_reused`；只影响那一刻的请求，之后的新订单不受影响。

### R3

- 改动：`cloudflare/api/handlers/check-usage.ts` 非 peek 分支，扣次成功后的 `withAdvanceAwareReason` 与 `withNotebookStudyAccess` 包进 try/catch；失败时 `console.warn("check_usage_enrichment_failed", { errorName })`（只记错误名），返回 200 和 `entitlementResult` 算出的基础结果。扣次之前的步骤和 peek 分支未改。
- 测试：`test/account-usage.test.js` 新增 1 项（扣次成功、补充查询抛错 → 200 基础结果、扣次 RPC 只调用一次、日志字段正确）。`test/account-usage.test.js` 7/7 通过，`test/session-request.test.js` 8/8 通过，`npx tsc -p tsconfig.cloudflare.json` 通过，`git diff --check` 通过。未跑 `npm run verify`。
- 与清单的差异：清单指定的测试文件 `test/account-usage.test.js` 导入的是 `cloudflare/compat/check-usage.js`，那里是另一份实现，并未改动。新用例为便于覆盖真正改动的代码，直接导入 `cloudflare/api/handlers/check-usage.ts` 的 `createCheckUsageHandler`，并从 `cloudflare/api/entitlement.ts` 取基础结果做比对。compat 实现的同类分支（`cloudflare/compat/check-usage.js` 约第 322 行起）仍是扣次后直接查询、未做补充降级，本次未动，留待确认是否需要同样修改。

### R4

（待填）

### L1

- 改动：`cloudflare/worker.ts` 的 `isListenPaymentApiPath` 分支改为 `return localizeResponse(request, await handleListenPaymentRequest(request, env));`（并引入 `./api/localize.ts`）。VMQ push / heart 路由未改。
- 测试：`test/listen-payment-routing.test.ts` 新增 1 项（英文请求 404 为 `Not found`，无语言头仍为 `未找到`），该文件共 15 项全部通过；`test/cloudflare-worker.test.js` 9 项全部通过；`npx tsc -p tsconfig.cloudflare.json` 通过；`git diff --check` 无输出。未跑 `npm run verify`。
- 与计划的差异：测试通过 `worker.fetch` 入口走完整分流，而不是直接调 handler；用未知子路径的 404 作为样例（它的文案已登记在 `shared/copy/serverPayment.ts`）。

### L2

- 分支 `claude/pi-l2-backup-body`，模型 Haiku。
- `cloud-backup.ts` 鉴权前改为有上限读取：先看 `content-length`，超过 24 MiB 直接 413；无 `content-length` 时流式计数，超限即 `cancel()` 并 413（原因码 `batch_too_large`，沿用 `maxPushRecords` 文案，未新增文案）。非法 JSON 仍为 400 `invalid_json`。
- 测试：`test/cloud-backup.test.js` 新增「超过 24 MiB 的请求体在鉴权前返回 413，不调用 requireUser」（12/12 通过）；`test/cloud-sync-reliability.test.ts` 25/25 通过；`npx tsc -p tsconfig.cloudflare.json` 通过；`git diff --check` 通过。未跑完整 verify。

### L3

- #10：二进制 PUT 改为按块流式读取（`readBoundedBody`），累计超过 `MAX_WRONG_BOOK_CLOUD_IMAGE_BYTES` 立即取消 reader，回 413 `image_too_large`；原有的 `content-length` 提前检查保留。
- #11：`finalize_wrong_book_image_upload`（`supabase_wrong_book_image_quota.sql`）在找不到 `status='pending'` 且 `reservation_key` 匹配的行时返回 `false`（并发请求已 finalize、预留已被回滚或条目已被删除）。现在 `data !== true` 时回 503，原因码 `wrong_book_image_unconfirmed`，文案复用 `cloudServerCopy.fileStoreUnavailable`（未新增文案）；不删 R2 对象、不回滚预留，理由写在注释里。
- 测试：`test/wrong-book-image-cloud.test.js` 新增 2 项（超大流式请求体被中止；finalize 返回 false 回 503 且不删对象），该文件 17 项、`wrong-book-image-persistence.test.js` 2 项、`wrong-book-image-route-boundary.test.ts` 4 项全部通过；`npx tsc -p tsconfig.cloudflare.json` 通过；未跑完整 verify。

### L4

2026-10-20，子 agent（便宜模型）实现，主 agent 复核，PR #144。`check-usage.ts` 的 `withAdvanceAwareReason` 改用 `pendingAdvanceIsActive(pendingOrder, { now })` 判断预付单是否生效，过期的预付单不再返回 `advance_pending_exhausted`；`now` 从两个调用点传入。测试：`account-usage` 新增一项，覆盖过期和未过期两种情况，8/8；`notebook-study-access` 7/7；`typecheck:cloudflare` 通过。新测试放回改动前的代码上会失败。与清单无差异。当时分支上的清单是旧版，所以记录合并后由主 agent 补写。

### L5

- 已做：`ask-claude.ts` 调 `createAskClaudeHandler` 时传入 `requestSignal: request.signal`。
- 核对 `study-answer.js` 里 `requestSignal` 的全部用处：第 193 行（参数）、426 行（搜索工具加载，本来就用 `requestSignal || event.signal`）、726 与 729 行（流式与非流式工具回合的 `collectStudyStream` 和 provider 的 signal）；573 行的流式分支用的是 `event.signal`，本来就会取消。缺口只在 729 行的非流式工具回合。
- 取消后的额度：`collectStudyStream` 抛 `stream_aborted`（499），走现有的 catch。没有 provider 用量就按 `stream_aborted` 释放预扣；已有用量则按实际用量结算，不会多扣，也不会留下卡住的预扣。
- 后台任务不受影响：队列 consumer、`async-jobs`、`roundService` 都用自己的 `createAskClaudeHandler`，不经过 `handleAskClaudeRequest`；任务路径的 `requestSignal` 是任务自己的 `event.signal`（`study-jobs.ts` 第 1304 行），浏览器断开取消不了它。
- 测试：`test/study-admission-answer.test.ts` 新增一项（工具回合中 signal 中止，返回 499，调用一次 provider，释放而不结算，并检查 handler 源码传了 `request.signal`）。原生请求 handler 目前无法注入搜索工具桩，所以转发这一步只做了源码断言。

### L6

- 已改 `cloudflare/api/auth/localJwt.ts`：`alg` 非字符串时视为 `undefined`，走 `kind: "fallback"`（`why: "symmetric"`），不再抛 TypeError。
- 测试：`test/local-jwt.test.ts` 新增「非字符串 alg」用例（`alg: 5` 走 fallback、不抛错）。`node --experimental-strip-types --test test/local-jwt.test.ts` 25/25 通过；`npx tsc -p tsconfig.cloudflare.json --noEmit` 通过。
- 与清单的差异：无。

### L7

- 用户决定「直接报错」：三处（`billing-admin.ts`、`payment-proof.ts`、`storage/payment-proof-storage.ts`）去掉对 `SUPABASE_SECRET_KEY` / `SUPABASE_SERVICE_ROLE_KEY` 的回退，只读 `PAYMENT_TOKEN_SECRET`。
- 缺失时记一行不含密钥的日志（`payment_token_secret_missing`），返回 503。存储层只在签发 R2 付款截图链接时检查；billing-admin 在兼容层读取密钥时（早于鉴权）抛出 503。
- 测试：`test/cloudflare-billing-admin.test.ts` 新增 2 项，`test/r2-storage.test.ts` 新增 2 项（缺失 → 503 且日志不含 Supabase 密钥；设置后签发与验证正常）。`test/manual-payment.test.js`、`test/payment-gate-interactions.test.ts` 未改动，本批通过。
- 未改 `cloudflare/compat/manual-payment.js`。风险：线上若从未设置 `PAYMENT_TOKEN_SECRET`，上线后付款凭证和领取链接会全部 503，必须先确认线上变量存在。
