# E11 纯文字请求幂等 + 队列死信处理 计划

> R1 · 2026-09-19 · 基线：分支 `cloudflare-migration`，HEAD `1505bfa`。
> 写给执行者。**按 §6 分批执行，每批结束停下向用户汇报。** 线上数据库迁移、部署、修改生产 Worker 配置（队列消费者、定时触发）每一次都需要用户单独授权。main 推送遵循 AGENTS.md 的验证后快进规则。
> 2026-09-22：§5 产品决定已确认；本文件正文已按“不缓存回答正文、只记录状态”的方向校准。尚未实施数据层和接入，不代表已获得线上迁移授权。

---

## 0. 要解决什么

### 0.1 纯文字请求没有回执

带图片的回答走 `study_reply_jobs`：每一轮有固定的任务编号（由会话 id + 学生消息 id 生成），断线、重试都回到**同一个任务**，不会生成第二次、不会扣两次费。

纯文字回答（做题、聊天、讲题追问、讲题首轮无图时）走 `/api/ask-claude` 直接流式返回，**服务端不留任何记录**。会出问题的情况：

- 模型已经答完、已经结算扣费，但最后一段在路上断了（手机切网、进电梯、锁屏）。前端显示「回复中断，可以重试」，学生点重试 → **再生成一次、再扣一次费**。
- 学生在一个标签页等待时，又在另一个标签页 / 刷新后重发同一条消息 → 两次同时生成。
- 学习记忆上线后多了一个后果：第一次已经执行过的记忆操作，重试时模型可能再做一遍（新增会因为指纹重复被拒，但修改、删除可能重复发生）。

### 0.2 队列死信没人处理

`studywam-candidate-jobs` 队列（图片回答、查找错题、练习题、学习卡片）失败会重试 3 次，之后进入死信队列 `studywam-candidate-jobs-dlq`（`wrangler.jsonc` 已配置），但**没有消费者**：

- 消息在死信队列里放到过期（默认 4 天）后消失，没有任何记录或提醒。
- 对应的任务行停在 `queued` / `running` / `needs_reconcile`。学生那边轮询到超时，只看到「后台回答仍未确认完成」；预扣的额度要等定时清理才退回，而**有模型结果但结算失败**的任务不会被清理，需要人工查。

### 0.3 定时维护状态已更新

`wrangler.jsonc` 已配置每 10 分钟 cron，Worker scheduled 编排六项维护任务。D4 已将依赖从 Netlify 目录迁出（见 `NETLIFY_RETIREMENT_PLAN.md`）；线上执行情况仍需部署后的任务日志证明，不能据本地代码认定旧站点已退役。

---

## 1. 已有可复用的东西

| 已有 | 位置 | 用途 |
|---|---|---|
| 每轮固定的 `generationKey` | 三个会话 hook 已生成 `${会话 id}:${学生消息 id}`，目前只给图片任务用 | 直接作为纯文字回执的键 |
| 预扣 → 结算 → 释放 | `deepseek-billing.js` | 回执不改计费规则，只决定「要不要再调用模型」 |
| 图片任务的回执与恢复协议 | `study-jobs.ts`、`imageReplyJob.ts` | 状态划分、提示文案、测试写法照搬 |
| 维护入口 | `cloudflare/api/jobs/scheduled.ts` `runCloudflareMaintenance` | 配上 cron 即可在 Worker 运行 |
| PGlite 本地 SQL 测试 | `test/*-database.test.ts` | 新表与函数的规则测试 |

---

## 2. 纯文字回执设计

### 2.1 新表 `study_text_receipts`（迁移 `supabase_study_text_receipts.sql`）

| 列 | 说明 |
|---|---|
| `user_id` + `request_key` | 主键。`request_key` = `generationKey` 的 SHA-256（不存会话 id 原文） |
| `status` | `running` / `completed` / `failed` / `needs_reconcile` |
| `execution_token` | 每次 claim 新建 UUID；过期接管及删除后重建都不能复用旧凭证 |
| `dispatch_started_at` | 调用意图的不可逆标记；在预扣、写学习记忆或模型调用之前原子写入 |
| `heartbeat_at` | 生成中每 15 秒更新（与 SSE 心跳同频），判断是否「真的还在跑」 |
| 最小结算状态 | 只记录判断是否完成、是否已计费所必需的状态；不保存回答全文、提示词或记忆操作正文 |
| `created_at` / `completed_at` / `expires_at` | 保留 24 小时，过期由维护任务删除；插入时也顺带删除该用户已过期的行，不依赖定时任务 |

- RLS 开启，浏览器无任何权限；只经 Worker（service role）读写。
- `study_text_receipt_claim(user, key, token)` 原子新建或返回现有行。只有尚未写入调用意图、且失败或心跳超过 90 秒的执行可接管；接管更换凭证。已写入意图的执行，无论心跳或退款状态如何，都不能用相同键自动重跑。
- `study_text_receipt_begin` 只有第一次、且凭证仍有效时返回 true；false、超时或结果不明都必须停止后续调用。心跳与结束写入同样检查凭证及有效期。
- 保护范围是原定的 24 小时保留期，不承诺永久去重。第 2 批必须限制整个调用链的运行期限，并在期限内结束；过期请求不能继续启动模型。删除后新回执使用新凭证，旧回调不能修改它。
- 账号删除 `on delete cascade`；封禁清理加入这张表。

### 2.2 服务端流程（`study-answer.js`，只对带 `requestKey` 的纯文字请求）

1. 身份校验后 claim；只读的记忆加载可并行，任何预扣、模型调用、记忆写操作必须在 begin 成功之后。第 2 批须兼容 E12 合并准入的预扣／provider-start 顺序，不得先进入 `admit_study_answer` 再 begin。
2. claim 结果：
   - **凭证归当前请求**：执行 begin。只有明确收到 true 才能继续一次。完成并结算后写 `completed`；有计费或执行不确定性写 `needs_reconcile`。
   - **`completed`**：不调用模型、不扣费，返回“此前已完成”。原回答未送达时，只有学生确认重新生成并再次消耗额度后才建立新请求；不回放、不自动再调用、不重复执行记忆操作。
   - **其他执行拥有 `running`**：返回 409 `study_generation_in_progress`。心跳过期不是模型未开始的证据。
   - **已进入调用阶段的 `failed` / `needs_reconcile`**：返回不可自动重跑的状态；由学生明确发起新请求。即使原预扣已释放，也不能撤销调用意图后重用旧键。
3. claim / begin 失败或结果不明：停止生成并返回可恢复错误，绝不绕过回执继续调用。完成写回失败保留原调用意图，后续相同键仍被阻止。
4. 图片请求、识题阶段、旧前端（不带 `requestKey`）行为不变；本批 SQL 不改变这些路径。

### 2.3 前端（`src/ai/studyApi.ts`）

- 纯文字请求在 body 里带 `requestKey: generationKey`（三个 hook 已经传了 `generationKey`）。
- 区分“原请求已完成”与“正在生成”：已完成但未送达时展示说明及重新生成确认；取消不发请求，确认才建立新的请求键。文案集中在 `src/copy/`。
- 409 `study_generation_in_progress`：显示可重试的错误，文案放 `src/copy/`。

---

## 3. 死信处理设计

### 3.1 死信消费者

- `wrangler.jsonc` 增加 `studywam-candidate-jobs-dlq` 的消费者（`max_retries: 0`），Worker 的 `queue()` 按 `batch.queue` 区分正常队列与死信队列。
- 新表 `async_job_dead_letters`（同一个迁移文件）：`user_id`（任务存在时关联，注销级联删除）、`family`、`job_kind`（generation / replacement）、`job_id`、`received_at`、`action`（下表）、`job_status_before`、`note`（仅短错误代码，不存错误正文）。仅 service role 可读写，保留 90 天。

### 3.2 每类任务收到死信时怎么收尾

复用各任务现有的「过期收尾」函数，只是**不等 10 分钟、立即对这一个任务执行**：

| 任务状态 | 动作 |
|---|---|
| 已是 `succeeded` / `failed` | 只记录，不动 |
| 模型未开始（没有 `provider_started_at`） | 标 `failed`，释放预扣（学生不扣费），前端显示原有「未能完成，请重新发送」 |
| 模型已返回、结果已保存（`parsed_result` 不为空） | **不标失败**：保持 `needs_reconcile`，交给现有的结算恢复；记录 `action = reconcile_pending` |
| 模型已开始但没有结果 | 保持 `needs_reconcile`（无法确定模型是否计费），记录 `action = manual_review` |

- 每条死信写一行 `console.error("[dead-letter]", …)`，在 Cloudflare 的 Workers 日志里能按关键字查到。按 §5 决定点 E11-2 决定是否另加提醒。
- 管理员查看：本批不做界面；在计划记录里写明用 Supabase 表格视图查看 `async_job_dead_letters`。

---

## 4. 不在本计划内

- 图片请求的回执（已有）；识题阶段（很短、不带工具、失败即整体重发）。
- D4 删除 Netlify：只在 E11-3 需要时把**定时维护**提前搬到 Worker cron，其余仍按 D4。
- 管理员界面、邮件或推送提醒（除非 E11-2 选择）。

---

## 5. 已确认决定（2026-09-22）

| 编号 | 决定 |
|---|---|
| E11-1 | 对话选 C：只保存请求状态，不额外缓存回答正文。已完成但未送达时，由学生确认是否重新生成并再次消耗额度；保留防重复提交。此决定不改变既有套餐对话存储规则。 |
| E11-2 | A：只记录 Workers 日志与失败状态，不接入邮件提醒。 |
| E11-3 | cron 本地配置已存在，实际线上状态待日志核实；不再让用户重复决定技术事实。见 D4 计划。 |

实施前技术检查（2026-09-26 已完成数据层校准，运行时接入仍待第 2 批）：旧稿“心跳超时即可接管”和“claim 失败仍无回执调用”的策略不能直接沿用到重复保护承诺；必须结合 provider 是否开始、账本状态与执行 fence 校准，并用并发/过期回调测试证明不会偷偷再生成。这是尚未完成的技术设计，不是待用户再次选择产品方案。

---

## 6. 分批执行

### 第 0 批：Worker 定时维护（本地已由 D4 完成；线上待确认）

- `wrangler.jsonc` 加 `triggers.crons`；`worker.ts` 的 `scheduled` 调用 `runCloudflareMaintenance`（已有契约测试，补 cron 路由测试）。
- 确认各维护任务可重复执行（同一时间跑两次不出错），因为切换当天可能 Netlify 与 Worker 各跑一次。
- 上线需授权（修改 Worker 配置）。

### 第 1 批：回执数据层（2026-09-26 本地完成）

- `supabase_study_text_receipts.sql`：两张表、claim 函数、过期删除、RLS、封禁清理与账号删除覆盖。
- PGlite 测试：竞争 claim / 单次 begin / 仅未调用阶段过期接管 / 旧回调拒绝 / 完成及不确定状态禁止重跑 / 过期删除 / 跨用户隔离 / 浏览器无权限。

实施记录（2026-09-26）：新增两张无正文表及 claim、begin、heartbeat、finish、expire RPC。执行凭证以 UUID 区分每次接管及保留期结束后的重建；begin 在计费前锁住执行，优先防止重复消费。封禁清理通过现有 `purged_at` 更新触发，保留原清理函数的完整表清单；账号注销级联删除。死信表包含 replacement 任务区分及账号归属。新增 10 项 PGlite 测试；`npm run verify` 真实退出码 0：1491 项测试全部通过、四套 TypeScript 检查与生产构建通过；`git diff --check` 通过。本批无页面改动。GitHub fetch 因缺少凭据失败，未推送、未迁移、未部署。

与旧稿差异：取消调用阶段自动接管与回执故障放行；失败后仅未写调用意图的请求可直接重试。24 小时保留期不变；不存回答、提示词或记忆操作正文。PGlite 并发提交在单连接中排队执行，覆盖两种竞争先后顺序与旧回调；不把它描述为线上多连接压力测试。服务端、前端、定时清理调用和 DLQ 消费者尚未接入；线上迁移未执行。

### 第 2 批：纯文字回执接入（2026-09-26 本地完成，之后暂停）

- 服务端 §2.2，前端 §2.3。
- 测试：完成后断线重试只返回完成状态且不调用模型、不扣费、记忆操作不重复；明确确认后使用新请求重新生成；进行中返回 409；心跳过期仅未进入调用阶段可接管；claim / begin 失败或响应丢失不能调用模型；超过保留期不能启动旧执行；不带 `requestKey` 行为不变；图片与识题不受影响；流式与 JSON 两条路径。

实施记录（2026-09-26）：

- 新增 `cloudflare/api/ai/textReceipt.ts`；纯文字默认阶段携带 requestKey 时先领取执行凭证，再原子授权，随后才能预扣或写记忆。SHA-256 只在服务端落入回执，不保存原始会话编号。SSE 和 JSON 都在结算后写完成回执，异常记录失败或待核对；回执 RPC 超时、丢响应或缺迁移均不绕过保护。写完成失败保留调用意图，仍交付已生成回答。每 15 秒更新心跳，结束时停止并等待未完成写入；模型剩余时间受回执有效期约束。
- `src/ai/textReceiptRequest.ts` 在“已完成／不确定”状态使用既有原生确认框，取消不新发请求；同意后先把新 UUID 保存到账号独立的本机存储，再发送。普通重试、刷新后重试复用该编号；无法保存编号则停止。恢复状态继续显示原有手动重试按钮。全部新文案有中英文。
- 定时维护增加回执／死信记录保留期清理。带图、识题与不传 requestKey 的旧客户端保持原流程。带回执的 JSON 请求关闭原来的空输出自动二次调用；由学生明确重试及确认再生成。
- 新增 12 项测试，覆盖 SSE / JSON 完成后重试只生成及结算一次、并发、claim / begin 故障、授权响应丢失、完成写回失败、全站免费、过期调用状态、清理、取消／确认、刷新复用、账号隔离、本机存储故障与重试入口。`npm run verify` 真实退出码 0：1503 项测试全部通过、四套 TypeScript 检查与生产构建通过；`git diff --check` 通过。GitHub fetch 因缺少凭据失败，未推送。
- 完整应用用隔离的本地账号和模拟接口检查 1280 / 390 × 日夜 × 中英文 × 取消 / 确认，共 16 组；8 组取消后再手动重试并确认也通过。原生确认消息、请求次数和编号变化均检查；侧栏／底栏保留，无横向溢出。截图 `/tmp/e11-*.png`，浏览器结果 `/tmp/e11-browser.log`。未调用付费模型，不代表真实网络切换或真机验收。

与计划差异：复用现有原生确认框，不另建弹窗组件；确认后的编号只保存元数据并归入现有账号存储命名空间。保护仍限于 24 小时。生产必须先执行 `supabase_study_text_receipts.sql` 再部署，否则新请求会明确失败，不会静默退回无保护路径。线上迁移、部署均未执行。遵循 2026-09-26 最新 ROADMAP：本批提交后暂停 E11，不开始第 3 批；下一项为 F12 第 2 批。

### 第 3 批：死信消费者

- §3 全部；四类任务 × 四种状态的收尾矩阵测试；消费者对无效消息只记录不抛错。

#### 本次实施清单（2026-10-31，授权范围内的代码）

| 执行者 | 分支 | 范围 |
|---|---|---|
| Codex 子任务 | `grok/e11-b3-dlq-consumer` | 消费者、入口路由、定向测试、实施记录；禁止提交与推送 |

- 修改 `cloudflare/worker.ts`、`cloudflare/api/types.ts`，新增 `cloudflare/api/jobs/dead-letter-consumer.ts` 与 `test/dead-letter-consumer.test.ts`。DLQ 按名字分流，正常队列保持原逻辑；不改 wrangler 或 SQL。
- 四类旧任务覆盖 generation / replacement（仅练习和卡片存在 replacement）。状态决策先终态，再检查已保存结果，再检查 provider。所有消息逐条捕获错误并 ack；日志只存身份、状态和短代码，不含消息正文、模型结果、错误正文。死信表写入独立捕获并限制等待时间，失败不得影响收尾。
- 调查结论：练习与卡片没有 provider/parsed_result 回执和 needs_reconcile 状态，按 queued（确定尚未领取）与 running（结果未知）保守处理；不得将缺列当作模型未开始。queued 可按现有过期收尾形状、条件限定单个 id 与 queued 状态立即失败，无预扣可退。running 只记录 manual_review，未来回执协议另行授权。
- 图片回答与查错题已有执行 epoch 和回执。无模型结果且无 provider 标记时，若无预扣可做条件更新失败；存在预扣时现有释放 RPC 没有原子检查 provider 标记并终止任务的能力，不可先退款再改状态。提供可注入的原子单任务收尾接口，默认只记待授权，不调用不存在的 RPC。已有结果和 provider 不明两路按 epoch 与当前状态条件保持 needs_reconcile；不清空结果、不重新调用模型、不改计费规则。
- 新增材料识别与队友回合使用不同存储/回执协议，当前只记 manual_review 日志并 ack，不写受 family 约束的旧死信表、不重跑模型；保留现有各自维护路径，记录后续适配范围。
- 验收：四任务族 × 四状态的决策矩阵（区分真实表适配和注入能力）；终态 succeeded/failed、replacement、缺失行、无效/未知消息、表写失败/超时、收尾失败、并发条件失败、all_free 与 Worker 实际路由均有测试。相关现有测试至少包括 `cloudflare-queue.test.ts`、`scheduled-maintenance.test.ts`、`study-admission-jobs.test.ts`、`study-job-payload-shape.test.ts`、`study-provider-start.test.ts`、`study-background-jobs.test.ts`；按搜索结果补充直接相关测试。另跑 `npm run typecheck:cloudflare` 与 `git diff --check`，禁止 verify、全套测试、构建与浏览器。

#### PR #283 评审修正（2026-10-31，Entire 评审）

- A：study/batch 的 running / needs_reconcile 即使 provider、结果和 reservation 全空，也只记录 `manual_review / possibly_active_execution`，避免误伤已领取的执行；仅 queued 且三项全空可条件失败，并以状态和 epoch 条件阻止并发 claim 后的误更新。
- B：DLQ 复用主消费者既有 `validMessage`，统一身份校验；study/batch 使用 jobId，practice/card 按 truthy replacementId 选表，保留新任务族的严格字段规则，多余字段不写日志，避免两端接受规则分歧。
- C：queued 无预扣失败时同步写入 `billing_status: 'not_required'` 和收尾时间，保持计费终态一致；保留 batch 的 request_payload，以满足 NOT NULL 约束。
- D：新增共享死信队列名常量，Worker 按 batch.queue 精确分流；测试解析 wrangler JSONC 核对配置一致性，并覆盖正常、缺失及相似队列名，防止误入 DLQ。
- 测试结果：DLQ 34/34、consumer 相关 55/55、worker 9/9；`npm run typecheck` 四套检查通过。
- 同步材料识别 integration 中三处过时路由数断言 32 → 33，与既有 worker 测试一致；保留唯一性、methods 等业务断言，未改路由实现。
- 未改 wrangler、SQL、迁移或表；待授权的消费者配置、带预扣原子收尾与线上表状态核实仍未执行。安卓影响：无。

#### 实施记录（2026-10-31，授权范围内的代码）

- Worker 按 `studywam-candidate-jobs-dlq` 精确分流；新消费者只读任务行的必要状态，对旧四族按现有表结构收尾。终态只记录；已保存结果保持或改为 `needs_reconcile`；provider 已开始、结果未知时条件改为 `needs_reconcile` 并留人工核对。无预扣且未开始的 study/batch 以 id、user、status、attempt_count、provider/result/reservation 全部为条件，单条改 `failed` 并递增 attempt_count，阻止旧 epoch 的迟到回写。batch 的 `request_payload` 有 NOT NULL 约束，因此失败时保留该字段。练习／卡片（含 replacement）只在 queued 按现有过期形状条件失败；running 缺回执，仅记录人工核对。默认未接入任何新 RPC；存在预扣且尚未开始时记录 `manual_review / pending_atomic_cleanup`，只有注入具备原子保证的 `terminateUnstarted` 后才能释放。新材料识别和队友回合只验身份、记安全日志并 ack，因旧表 family CHECK 不支持而不插表。
- 日志只含校验后的身份、状态、动作与短代码；死信表插入失败独立捕获，1.5 秒上限并在支持时发送 AbortSignal。每条消息包括坏消息均独立捕获、最终 ack，不调用 retry、不调用模型。死信表可通过 Supabase 表格视图查看，线上是否已有 `async_job_dead_letters` 仍待核实；若表不存在，日志仍可用于人工查找，表写失败有 `record_failed` 日志。此次未连线上。
- `dead-letter-consumer.test.ts` 与 `cloudflare-queue.test.ts` 合计 37/37 通过；`npm run typecheck:cloudflare`、`git diff --check` 通过。主 agent 另跑 17 份直接相关现有测试，266 项中 265 通过，唯一原有基线失败为 `notebook-material-recognition-integration.test.ts:140` 的 registry 数量断言（expected 32，actual 33），未改无关 registry 或测试。未跑完整 verify、构建或浏览器。测试模拟 Supabase 条件更新与 AbortSignal，尚未验证线上原子事务。无网页或安卓客户端存储、登录、安全头变更。

主 agent 审阅最终 diff 后合并复验：19 份文件共 303 项，302 通过、上述同一基线断言失败；Cloudflare 类型检查与 diff 检查再次通过。具体命令如下（未执行生产构建命令；依赖边界单测内部会做内存中的导入分析）：

```sh
node --experimental-strip-types --test \
  test/dead-letter-consumer.test.ts test/cloudflare-queue.test.ts test/scheduled-maintenance.test.ts \
  test/study-admission-jobs.test.ts test/study-job-payload-shape.test.ts test/study-provider-start.test.ts \
  test/study-background-jobs.test.ts test/study-send-recovery.test.ts test/teammate-rounds-handler.test.ts \
  test/teammate-round-maintenance.test.ts test/notebook-material-recognition-integration.test.ts \
  test/cloudflare-dependency-boundary.test.ts test/ai-gateway.test.ts test/study-reply-jobs.test.js \
  test/practice-generation.test.js test/card-generation.test.js test/batch-check-async.test.js \
  test/batch-check-reliability.test.ts test/cf-job-001-execution-fencing.test.ts
npm run typecheck:cloudflare
git diff --check
```

**依赖线上迁移/配置、待 Albert 授权：**

1. DLQ 消费者配置：已完成（2026-10-31 用户授权，已加入 `wrangler.jsonc`；回退方法为删掉此项并重新部署）。
2. `async_job_dead_letters`：已完成线上核实，表及约束已存在；`study_reply_jobs`、`batch_check_jobs` 所需列及 `billing_status = 'not_required'` 均已存在，无需迁移。
3. study/batch 带预扣的原子收尾 RPC：下述事务草案待授权实现和迁移，当前仅提供注入接口。
4. 练习／卡片 running 的 provider 与结果回执协议，以及材料识别／队友回合的专用 DLQ 适配：本批仅人工核对，完整自动收尾需后续设计；不擅自增加列或扩大死信表 family 约束。

已接入的 Worker 配置片段（与 `wrangler.jsonc` 一致；回退方法为删掉此项并重新部署）：

```jsonc
// 在 queues.consumers 既有普通队列项之后追加
{ "queue": "studywam-candidate-jobs-dlq", "max_batch_size": 1, "max_batch_timeout": 1, "max_retries": 0 }
```

待授权的原子 RPC 草案（仅设计，不建 SQL 文件）：分别为 study/batch 提供 `terminate_*_unstarted_if_owner(p_job_id, p_user_id, p_execution_attempt, p_reservation_key)`。单一数据库事务内 `SELECT ... FOR UPDATE` 锁目标任务，核对 id、user、queued/running/needs_reconcile、epoch、相同 reservation、`provider_started_at IS NULL`、`parsed_result IS NULL`；锁同一账本行并确认仍是可释放的预扣，调用既有释放逻辑并核对成功；随后写任务 `failed`、`attempt_count + 1`、失败提示、`billing_status` 和收尾时间。任一检查失败返回 false 且不得释放或改任务；异常整笔回滚。需验证与现有 provider-start、claim、结算锁顺序兼容，并做数据库并发测试后才接默认适配器。旧 `release_*_if_owner` 以及 `cancel_study_reply_job` 均不满足同时检查 provider 与终态的要求，不能代用。练习／卡片 generation 与 replacement 没有 provider/结果回执，若希望 running 自动收尾，须另行授权设计回执和迁移。当前代码与生产配置、线上死信表状态相互独立；未取得配置或迁移授权前不部署（配置已于 2026-10-31 授权并在第 4 批接上；RPC 迁移仍未授权）。

### 第 4 批：本地整体验收 + 上线（上线每一步需授权）

- 本地：模拟「完成后断线」→ 返回已完成说明 → 取消不调用 / 确认后新请求生成；模拟任务重试耗尽 → 死信收尾、额度退回。
- 上线顺序：执行 SQL 迁移并确认 → push → 部署 → 在 Cloudflare 后台确认死信队列存在、消费者已挂上。
- 更新 `docs/ROADMAP.md`（E11、D5 状态）。

#### 实施记录（2026-10-31，接上 DLQ 消费者）

- 线上核查（2026-10-31 主 agent 用 Supabase、Cloudflare 连接器只读核实）：`async_job_dead_letters` 已存在，约束与 `supabase_study_text_receipts.sql` 一致；`study_reply_jobs`、`batch_check_jobs` 所需列及 `billing_status = 'not_required'` 均已存在，无需迁移。`studywam-candidate-jobs-dlq` 已存在，原无消费者，积压为 0。线上非终态任务仅 `batch_check_jobs` 的 `running` ×5，均为 2026-09-07 的旧任务，provider 已开始、无预扣、无结果；若其死信到达，只会条件改为 `needs_reconcile` 并记 `manual_review`，不退款、不扣费。带预扣未开始的仍只记 `pending_atomic_cleanup`，不调用 RPC。
- 改动：在普通队列消费者后加入一个 `studywam-candidate-jobs-dlq` 消费者，批大小和超时均为 1，`max_retries` 为 0，不设置 `dead_letter_queue`，且不加入 producers；同步补充 JSONC 配置约束测试。
- 验证：仅运行 `dead-letter-consumer.test.ts`、`cloudflare-queue.test.ts`、`scheduled-maintenance.test.ts`、`notebook-material-recognition-integration.test.ts`，76/76 项通过；`npm run typecheck:cloudflare`、`git diff --check` 通过。未跑完整 verify、构建或浏览器。本批以 PR #287 squash 合并到 main 由 Workers Builds 自动部署，部署版本与时间记在 ROADMAP 部署记录。回退方法：删除 `wrangler.jsonc` 中新增的 DLQ 消费者项并重新部署。安卓影响：无。

- 第 4 批仍未完成：本地端到端验收（断线回执、重试耗尽→死信收尾、额度退回）未做；带预扣未开始任务的原子收尾 RPC 仍待授权，因此「额度退回」目前只覆盖无预扣的情形；ROADMAP 的 E11/D5 状态由部署记录 PR 更新。

---

## 7. 验收标准

- 已完成的纯文字回答，普通断线重试**不会再调用模型、不会再扣费**；不承诺恢复原文，学生明确确认后才新生成并再次消耗额度。
- 同一条消息不会同时生成两次。
- 回执异常时按经过并发验证的恢复策略处理，不能以自动重复生成绕过保护。
- 每条死信都有记录；未开始的任务退回额度；有结果的任务不被误判失败。
- 旧前端与图片请求行为不变；`npm run verify` 通过，测试数只增不减。
