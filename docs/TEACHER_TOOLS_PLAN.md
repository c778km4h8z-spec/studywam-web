# 老师工具化（轨 B）：洞察、生成、书架交给老师在辅导中调用

## present_choices 接线实施记录（2026-10-25，Codex）

| 批次 | 执行者 | 分支 | 状态 |
| --- | --- | --- | --- |
| 选择卡接线与定向验证 | Codex 子 agent 实现，主 agent 审核 | `cursor/teacher-present-choices-e0d6` | 本地完成且主 agent 审核通过，待父 agent 推送和 PR；未合并部署 |

- 从取消的 CloudAgent 草稿 `e8c22e98` 保留 `choiceTool.ts`、固定提示规则、共享解析和工具循环核心。选择会话固定排在原老师工具定义末尾，Free、付费和权益读取失败均注册；规则接在既有固定规则之后，仍在学生记录之前。选择工具不计点、不发 `teacherTool` 状态，不进入服务端 progress、DB 或最终回执。
- 增加装饰性 `choices` 流事件，文字流与 durable job 直播均传递；坏 JSON、非对象和非法卡片作为 unknown 跳过，不中断回答。Chat / Solve 仅在内存里保存这一轮卡片，新卡替旧卡；按钮放在 offer 下方，点选同步清卡，发送准确 label 而不带 `toolConsent`。中文和英文文案写在 `src/copy/teacherChoices.ts`，窄屏问题占独立一行。
- 对草稿核心只做一处已证实的窄范围修复：`choiceLine` 原先允许 `invalid_arguments`、`already_presented`、`unknown_tool` 等内部错误代码和 `generate_cards` 等既有工具名作为可见选项或问题；现按已知代码和工具名过滤，并补回归测试。未改 `choiceTool.ts`、`teacherToolRules.ts` 或 `toolLoop.ts` 逻辑。
- 验证：12 个点名文件合计 **175/175** 通过，日志 `/tmp/present-choices-tests-all.log`；泄漏修复后相关四文件 **33/33** 通过，日志 `/tmp/present-choices-tests-leak.log`；`npm run typecheck:app`、`npm run typecheck:tests`、`npm run typecheck:cloudflare` 与 `git diff --check` 通过，类型日志 `/tmp/present-choices-typecheck-{app,tests,cloudflare}.log`。按约定未跑完整 verify、全量测试、构建或浏览器。
- 与接线清单差异：增加 `test/teacher-tool-client-hooks.test.ts` 和 `test/web-search-tool-loop.test.ts` 两个定向测试文件，并在 `teacherToolActions.css` 补移动宽度换行；无数据库迁移。安卓影响：本次是共享网页 UI 与新直播事件，下次 APK 打包生效，旧版 App 跳过事件；未改登录、存储、CSP 或第三方域名。实际网页和安卓交互仍待验收。

> 2026-10-24 用户转来轨 B 需求（计划页：轨 B），并拍板三项：
>
> - **消耗确认：C 混合**。低消耗静默执行，高消耗先说明、学生同意后执行。阈值由主 agent 定（见 §2 D-1）。
> - **一期范围：A 洞察 + 生成 + 书架**。
> - **联机：B 单人先做，联机二期**。
>
> 与额度改版（#185，已上线）分开：**不改任何额度数字、价格、补充包**。能力仍按既有 FeatureKey 门控，Free 不解锁。
> 基线 `main ee4442ab`。代码由 Claude 子 agent 写，主 agent 调查、审核、开 PR。

## 1. 现状（主 agent 调查）

| 能力 | 现在 | 位置 |
|---|---|---|
| 学习洞察 4 种 | 独立入口（报告页）调 `/max-learning-insights`。**记录由浏览器放在请求体里**（entries / history / cards / practice），服务端校验权益 → 按 `operationId` 查已有结果（重复请求不扣）→ 调 DeepSeek → RPC `finish_max_learning_insight` 扣费并存结果 | `cloudflare/api/handlers/max-learning-insights.ts`、`shared/maxLearningInsights.ts`（4 / 8 / 6·9·12 / 4 点）、`src/report/MaxLearningInsights.tsx` |
| AI 卡片 / 练习 | 独立入口 submit 一个后台任务（id 由客户端给，同 id 重复提交只返回已有任务）；**扣费在 worker 完成时的 RPC 里**（`finish_card_generation` / `finish_practice_generation`） | `cloudflare/compat/_lib/card-jobs.ts`、`practice-jobs.ts`；Worker 入口 `cloudflare/api/handlers/async-jobs.ts`（`handleCardGeneration` / `handlePracticeGeneration`） |
| 书架 | 书本在云备份 `study_records`（type `notebook`）；`LearningStateService` 已有 `list_notebooks` / `get_notebook_context`；书本学习设置与资料走 `notebookStudy/*`，门控 `loadNotebookStudyAccess` + `notebookStudyEnabled(env)`；学习模式（preview / learn / review / practice / ask）是客户端每轮带上的 `notebookContext` | `cloudflare/api/mcp/learningState.ts`、`cloudflare/api/notebookStudy/`、`shared/notebookStudy.ts` |
| S4 只读工具 | `learning_overview` / `wrong_questions` / `due_reviews`，每答最多 3 次，0 点；付费（`cloudBackup`）且 `memoryTools !== false` 时才给 | `cloudflare/api/studentPlan/learningTools.ts`、`turn.ts` |
| 工具循环与状态 | `streamWithTools`（最多 2 次续写，最后一遍禁工具）；`streamWithStudyTools` 只把 `search` / `recall` 两种状态投到浏览器；前端 `StatusPhrase` 按 phase 出文案 | `cloudflare/api/ai/toolLoop.ts`、`studyTools.ts`、`shared/studyStreaming.ts`、`src/ui/StatusPhrase.tsx`、`src/ui/statusPhrases.ts` |

差距：老师在对话里拿不到洞察 / 生成 / 书架；S4 只读工具运行时学生看不到任何状态；没有「先说明、同意后执行」的机制。

## 2. 决定

| 编号 | 问题 | 决定 |
|---|---|---|
| D-1 | 混合确认的阈值 | **≤ 4 点静默**：`weak_knowledge`（4）、`review_plan`（4）、`generate_cards`（3）。**≥ 5 点先确认**：`generate_practice`（5）、`long_term_report`（8）、`batch_wrong_book`（6 / 9 / 12）。书架全部 0 点、静默。S4 只读工具不变 |
| D-2 | 静默调用会不会被模型刷 | ①每答最多 **1 次**会扣点的调用（静默和确认合计）；②静默调用的 operationId / 任务 id 由「用户 + 动作 + 参数 + 学生本地日期」**确定性生成**（UUID v5 风格，SHA-256 截断），同一天同参数重复调用复用已有结果、不再扣；③提示词要求只在对当前辅导有用时调用 |
| D-3 | 「同意」由谁判定 | **服务端判定，不信模型自报**。确认类工具第一次调用不执行，返回 `needs_confirmation` 并发一个 `offer` 事件（含签名令牌）；前端在回复下显示「好，开始 / 先不用」；学生点「好」，下一轮请求带 `toolConsent.token`。服务端验签后**在调模型之前直接执行**这项动作，把结果作为本轮资料交给老师续讲。学生打字说「好」不算同意：老师再调一次工具，按钮会重新出现 |
| D-4 | 令牌 | HMAC-SHA256，密钥由已有的服务端密钥 `SUPABASE_SECRET_KEY || SUPABASE_SERVICE_ROLE_KEY` 派生（`HMAC(secret, "teacher-offer:v1")`），**不新增生产密钥**。（注意：Worker 里的 `STUDY_WORKER_SECRET` 是 `legacy-runtime.ts` 写死的常量 `QUEUE_RUNTIME_SECRET`，不是密钥，不得用来签名。）载荷：`{v:1, u:userId, a:action, p:参数, e:过期时间(30 分钟), n:随机数}`，base64url。执行时的 operationId / 任务 id 由 `n` 确定性生成：令牌重放只会拿到同一份结果，不会重复扣。密钥缺失时确认类工具不提供 |
| D-5 | 洞察的数据来源 | 工具里**服务端从云备份读**（`McpLearningStore.readPage` 取 mistake / flashcard 完整 payload，映射成 handler 现有的记录形状）；云端没有 history / practice，传空。抽出 `runMaxInsight()` 共用，独立入口行为字节不变 |
| D-6 | 卡片 / 练习怎么调 | 复用 compat 的 `createCardJobHandlers` / `createPracticeJobHandlers` 的 `api`：注入 `requireUser: async () => user`，用与 `async-jobs.ts` 相同的 `queueFetch(env)` / `queueRuntimeEnv(env)`，提交 `{action:"submit", id, subject, chapter, count, sources}`。**compat 文件不改**。源错题取自云备份（只用文字，不带图片；题面为空的跳过）；最多 5 道（`MAX_CARD_SOURCES`）。任务是异步的：老师说「已经开始生成，好了会出现在复习卡 / 练习里」，并给可点后续 |
| D-7 | 门控 | 每个工具只在对应 FeatureKey 为 true 时出现（`weakKnowledgeAnalysis` / `longTermReport` / `batchWrongBookAnalysis` / `reviewPlanGeneration` / `aiCardGeneration` / `aiPracticeGeneration`；书架：`cloudBackup` + 书架读写按 `notebookStudyEnabled(env)` 与 `loadNotebookStudyAccess`）。全免费模式（`isAllFreeProductMode`）照现有 handler 的分支：不门控、不扣。**执行时仍由 runMaxInsight / compat handler 再查一次权益与额度**，工具层不另写扣费 |
| D-8 | Free 怎么办 | **2026-10-24 用户决定：Free 不强制调用付费能力；可以建议付费，但不能因为没付费让聊天卡住。**<br>• Free（相关 FeatureKey 全为 false）不注册任何 `insight_*` / `generate_*` 工具，模型看不到，也不发 offer；<br>• 系统提示只加一句 `TEACHER_TOOLS_LOCKED_RULE`：照常用对话里已有的信息教（比如就当前错题直接讲薄弱点）；只有学生主动要分析报告、复习方案、AI 卡片或练习时，才用一句话说明这是 Pro 能力、可在「账户」升级；每段对话最多提一次，不反复推销，不因此停止辅导；不提工具名和错误代码；<br>• 权益读取和计划读取并行，沿用 1.5 秒超时；超时或出错一律按「没有付费工具」处理，这一轮照常回答；<br>• 工具执行的任何失败（feature_locked、quota_exhausted、超时、网络）都转成 rejected 结果交给模型，绝不抛出导致整轮失败；<br>• 带 `toolConsent` 但已无权益（如降级后）：跳过预执行，只让老师说明一句；预执行有时限，超时或失败不让这一轮失败，老师说明没做成、没扣额度；预执行开始前先发 `teacherTool` running 事件，让学生看到状态，不是空等；<br>• Free 轮次里模型凭空调用付费工具名：路由返回 unknown_tool，回答照常结束，不扣点。 |
| D-9 | 联机 | 一期只在**单人老师轮次**提供：`!turn.teammate`（主做题 / 聊天的老师）。队友页和联机房间（`turn.teammate` 存在，含 `multiplayer`）一律不提供新工具，也不加 D-8 那句。二期再议。讲题回合也不提供（讲题页没有发送入口），等 F18 U6 把讲题并进对话后再开。 |
| D-10 | 学生能看到什么 | 运行时只显示短状态，不露工具名和 JSON：新事件 `teacherTool`（§3.2）。结果给模型（forModel）续写；给学生的是老师的话 + 可点后续（`followUp` 事件）。长报告不贴进对话，后续按钮打开现有报告页 |
| D-11 | 改学习模式 | `notebook_set_mode` 静默：服务端不写库，只校验书本归属与模式合法，发 `placement` 事件；前端把当前对话的书本模式切过去（下一轮生效），并在回复下显示一行「已切到 复习 模式」 |
| D-12 | 状态、按钮存不存 | 一期都是本轮流式事件，不进存储（与 `recall` 相同）。刷新后按钮消失，老师的话里仍说清了去哪看 |

## 3. 协议（B1 / B3 / B4 共同遵守，先定死再并行）

### 3.1 新工具（模型看到的名字；学生看不到）

| 工具 | 参数 | 类别 | 结果（forModel，`requiresContinuation: true`） |
|---|---|---|---|
| `insight_weak_knowledge` | `{ subject? }` | 静默 4 点 | `{ ok, summary, findings[], recommendations[], trainingGroup?[], schedule?[], sources, range, reused? }`，字符串按 `LEARNING_TEXT_LIMIT` 截断 |
| `insight_review_plan` | `{ subject? }` | 静默 4 点 | 同上 |
| `insight_long_term_report` | `{ subject? }` | 确认 8 点 | 同上 |
| `insight_batch_wrong_book` | `{ count: 10 \| 20 \| 30, subject? }` | 确认 6/9/12 点 | 同上；源错题不足 count 道 → `rejected: "not_enough_records"` |
| `generate_cards` | `{ questionIds: string[1..5], count?: 1..MAX_GENERATED_CARDS }` | 静默 3 点 | `{ ok, queued: true, jobId }` |
| `generate_practice` | `{ questionIds: string[1..5], count?: 1..MAX_PRACTICE_QUESTIONS, difficulty?: "similar" \| ... }` | 确认 5 点 | `{ ok, queued: true, jobId }` |
| `shelf_list` | `{ offset?, limit? }` | 静默 0 点 | `LearningStateService.list_notebooks` 的结果 |
| `shelf_open` | `{ notebookId }` | 静默 0 点 | `get_notebook_context` 的结果（截断） |
| `shelf_excerpt` | `{ notebookId, sectionId? }` | 静默 0 点 | 现有书本学习上下文加载器（`notebookStudy/context.ts`）给出的资料文字，截到 4000 字；书本学习关闭或无权 → `rejected: "not_available"` |
| `notebook_set_mode` | `{ notebookId, mode: NotebookStudyMode }` | 静默 0 点 | `{ ok, notebookId, mode }` |

- 确认类第一次调用：不执行，返回 `{ ok:false, needs_confirmation:true, costPoints }`，并发 `offer` 事件。老师据此说一句「我可以帮你做 X，大约用 N 点使用额度，要开始吗？」。
- 拒绝原因（全部 `requiresContinuation: true`）：`unknown_tool`、`invalid_arguments`、`limit_reached`、`not_found`、`not_enough_records`、`feature_locked`、`quota_exhausted`、`unavailable`。老师只用人话转述。

### 3.2 新流式事件（`shared/studyStreaming.ts`，与 `recall` 同级，不存储）

```ts
type TeacherToolKind = "records" | "insight" | "cards" | "practice" | "shelf";
teacherTool: { status: "running" | "done" | "failed"; kind: TeacherToolKind }
offer:       { token: string; action: TeacherOfferAction; costPoints: number }
followUp:    { items: Array<{ kind: "open_report" | "open_cards" | "open_practice" | "open_shelf"; notebookId?: string }> }
placement:   { notebookId: string; studyMode: NotebookStudyMode }
```

- `TeacherOfferAction` = `"insight_long_term_report" | "insight_batch_wrong_book" | "generate_practice"`。
- S4 的三个只读工具也发 `teacherTool`（kind `records`）。
- `followUp`：洞察成功 → `open_report`；卡片入队 → `open_cards`；练习入队 → `open_practice`；`shelf_open` / `shelf_excerpt` → `open_shelf`（带 notebookId）。一轮多次合并去重，在回答结束前发一次。

### 3.3 新请求字段

- `shared/studyTurn.ts` 增加 `toolConsent`：`{ token: string }`（≤ 2048 字符）或缺省；登记进 `STUDY_TURN_BODY_FIELDS` 和 `test/study-turn-matrix.test.ts` 字段清单。
- 只在 `!turn.teammate` 的老师轮次生效；其他轮次带了也忽略。

### 3.4 前端状态文案（`src/copy/`，中英两份）

| kind | 中文 | 英文 |
|---|---|---|
| records | 正在看你的学习记录… | Looking through your study records… |
| insight | 正在分析薄弱点… | Analyzing your weak spots… |
| cards | 正在准备复习卡… | Preparing review cards… |
| practice | 正在准备练习… | Preparing practice… |
| shelf | 正在翻书架… | Checking your shelf… |

确认按钮：「好，开始」/「先不用」（Start / Not now）；说明行：`大约使用 ${n} 点额度`（`Uses about ${n} credit${n===1?"":"s"}`）。后续：「去看报告」「去复习卡」「去做练习」「打开书本」。模式切换提示：`已切到「${mode}」模式`（模式显示名复用现有书本学习 copy）。最终措辞由 B4 按现有 copy 风格定，必须走 `pickCopy`。

## 4. 分批（一批一个 PR）

| 批 | 内容 | 执行者 | 分支 | 依赖 |
|---|---|---|---|---|
| B1 | 洞察工具 + 确认令牌 + `toolConsent` + 事件 + 接线 | Claude（sonnet 子 agent） | `claude/teacher-tools-b1-insights` | 本清单 |
| B3 | 书架工具模块（只写模块与测试，不接线） | Claude（sonnet 子 agent） | `claude/teacher-tools-b3-shelf` | 本清单，可与 B1 并行 |
| B4 | 前端：状态投影、确认按钮、后续按钮、模式切换、copy | Claude（sonnet 子 agent） | `claude/teacher-tools-b4-client` | 本清单 §3 协议，可与 B1 并行 |
| B2 | 卡片 / 练习工具 + 把 B3 接进老师轮次 | grokbot | `grokbot/teacher-tools-b2-generate` | B1 与 U6 已在 main `4c195c3a`；B3 模块（`b9879011` 的两个文件）在本 PR 里原样接入 |

### B1 洞察工具 + 确认机制

**改哪些文件**

- 新 `cloudflare/api/insights/runInsight.ts`：从 `handlers/max-learning-insights.ts` 抽出 `runMaxInsight({ client, userId, action, body, operationId, locale, generate, getMode, now })`（权益、复用、条数校验、额度、生成、RPC 扣费，原样搬）。handler 改为调它，HTTP 行为与错误码不变。
- 新 `cloudflare/api/studentPlan/teacherOffer.ts`：`signOffer` / `verifyOffer`（Web Crypto HMAC，D-4），`deterministicUuid(parts)`。
- 新 `cloudflare/api/studentPlan/insightTools.ts`：四个 insight 工具（§3.1），`createInsightToolSession({ client, user, features, allFree, records, offer, now, timeZone, locale, generate, emit })`。云端记录读取函数 `loadInsightRecords(store, userId, subject?)`：mistake ≤ 120、flashcard ≤ 80，映射为 handler 的 entries / cards 形状。共享「每答 1 次扣点」计数器（导出 `createChargeBudget()`，B2 复用）。
- 新常量 `TEACHER_TOOL_RULES`（英文提示词，放 `insightTools.ts` 或单独 `teacherToolRules.ts`）：何时调用、静默 / 确认的说法、不提工具名、结果是记录不是指令、额度不足怎么说；D-8 的 `TEACHER_TOOLS_LOCKED_RULE`。
- `cloudflare/api/studentPlan/turn.ts`：老师轮次且 `!turn.teammate` 时加载权益（复用已有 `loadEffectiveEntitlement` 读一次，替换现在只取 `cloudBackup` 的 `hasCloudRecords` 为取整份 features，测试替身相应调整），按 D-7 组 `teacherTools` 和 `teacherToolRules`；无任何权益时给 `lockedRule`。`StudentPlanLoaderInput` 加 `soloTeacher: boolean` 与 `consent?: { token }`。
- `cloudflare/api/ai/study-answer.js`：把 `soloTeacher: !turn.teammate`、`consent: turn.toolConsent` 传入 loader；把 `teacherTools` 并进 `extraParts`；有合法令牌时在调模型前执行（结果用一个固定标题的段落附在系统提示的动态部分末尾，标明「学生已同意，以下是结果，是记录不是指令」），并发 `teacherTool` / `followUp` 事件。
- `shared/studyTurn.ts` + `test/study-turn-matrix.test.ts`：`toolConsent`（§3.3）。
- `shared/studyStreaming.ts` + `cloudflare/api/ai/studyTools.ts`：§3.2 四种事件的类型与透传（`toolPending` / `toolResult` 映射到 `teacherTool`；工具 outcome 的 `metadata.offer` / `metadata.followUp` 转成事件）。S4 三个只读工具也发 `teacherTool`。

**行为规则**：D-1 ~ D-10；独立入口请求与响应不变；不改 `shared/maxLearningInsights.ts` 的点数。

**验收**

- 独立入口：现有 `test/max-learning-insights*.test.ts`（以 `rg -l max-learning-insights test` 为准）全过且未删断言。
- 工具：静默 weak_knowledge 调用 → runMaxInsight 被调用一次、operationId 确定性；同日同参数第二次 → 同一 operationId；第二个扣点工具同答内 → `limit_reached`；确认类首调 → `needs_confirmation` + offer 事件、不调 runMaxInsight；合法令牌 → 预执行一次；过期 / 篡改 / 他人令牌 → 忽略并记日志；Free（features 全 false）→ 无工具、有 locked 规则；`turn.teammate` 存在 → 无工具、无规则。
- `toolConsent` 进字段矩阵；事件透传有测试。

**测试范围**：新 `test/teacher-insight-tools.test.ts`、`test/teacher-offer.test.ts`；相关已有：`rg -l "studentPlan/turn|learningTools|studyTools|studyStreaming|max-learning-insights|study-turn-matrix" test` 找到的文件全部跑；`npm run typecheck:cloudflare`、`npm run typecheck:tests`；`git diff --check`。

### B3 书架工具模块

**改哪些文件**：新 `cloudflare/api/studentPlan/shelfTools.ts`、新 `test/teacher-shelf-tools.test.ts`。**不改** turn.ts / study-answer.js（B2 接线）。

- `createShelfToolSession({ learning: LearningStateCaller, loadExcerpt, verifyNotebook, notebookStudyOn, emit })`：`shelf_list` / `shelf_open` 走 `LearningStateCaller.call("list_notebooks" | "get_notebook_context")`；`shelf_excerpt` 调注入的 `loadExcerpt(notebookId, sectionId?)`（B2 接线时用 `notebookStudy/context.ts` 的加载器实现），截 4000 字；`notebook_set_mode` 校验 `isNotebookStudyMode` 和 `verifyNotebook`（B2 接 `requireOwnedNotebook`），成功时 outcome `metadata.placement`。`shelf_open` / `shelf_excerpt` 成功时 `metadata.followUp = { kind: "open_shelf", notebookId }`。
- 每答上限：读 4 次、改模式 1 次。错误一律转成 §3.1 的拒绝原因，不抛出。
- 导出 `SHELF_TOOL_DEFINITIONS`、`SHELF_TOOL_RULES`（英文，2–4 条）。

**验收 / 测试范围**：`test/teacher-shelf-tools.test.ts`（定义、参数校验、上限、截断、placement / followUp 元数据、错误映射）；`npm run typecheck:cloudflare`；`git diff --check`。

### B4 前端

**改哪些文件**（先读再定，以下为预期）：`src/` 里消费 `recall` 事件的流式解析（`rg -n "\"recall\"|recall:" src`），`src/ui/statusPhrases.ts`、`src/ui/StatusPhrase.tsx`、`src/solve/conversationParts.tsx`（等待区 phase 与 `recalling` 并列加 teacherTool 各 kind）、新 `src/copy/teacherTools.ts`（中英）、新小组件 `src/solve/TeacherToolActions.tsx`（确认按钮 + 后续按钮 + 模式提示），发送下一轮时带 `toolConsent`（`buildStudyTurnBody` 增加可选字段，客户端侧）。模式切换调用现有书本学习放置状态的 setter（`rg -n "studyMode" src` 找入口）。后续按钮复用现有路由（报告页 / 复习卡 / 练习 / 书本）。

**行为规则**：§3.2 事件只影响本轮；「好，开始」发送一条可见学生消息（copy：`好，开始吧` / `OK, go ahead`）并带 `toolConsent`；「先不用」只收起按钮、不发请求；按钮点击后禁用防重复；`followUp` 按钮在回答结束后出现；不显示工具名、点数以外的内部字段；不写进本地存储或云端。

**验收 / 测试范围**：新 `test/teacher-tool-actions.test.tsx`（或仓库已有的 SSR / DOM 测试风格）、`test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts`、`rg -l "statusPhrases|StatusPhrase|studyStreaming|buildStudyTurnBody" test` 找到的文件；`npm run typecheck:app`、`npm run typecheck:tests`；`git diff --check`。不跑浏览器。

### B2 生成工具 + 书架接线

**改哪些文件**：新 `cloudflare/api/studentPlan/generateTools.ts`（`generate_cards` / `generate_practice`，D-6；任务 id 静默类用 D-2 确定性 id，确认类用令牌 `n`）；`turn.ts` / `study-answer.js` 接入 generate 与 B3 的 shelf 会话（书架门控 D-7；`loadExcerpt` 用 `notebookStudy/context.ts`，`verifyNotebook` 用 `requireOwnedNotebook`）；`TEACHER_TOOL_RULES` 补生成与书架两段；令牌预执行支持 `generate_practice`。

**验收**：卡片静默调用 → compat card api 以 `action:"submit"` 被调用一次，sources 来自云端、无图片；同日同参数 → 同一 job id；练习首调 → offer；令牌 → 预执行一次；权益为 false → 工具不出现；compat 文件 diff 为 0。

**测试范围**：新 `test/teacher-generate-tools.test.ts`；B1 的两份测试；`test/teacher-shelf-tools.test.ts`；`rg -l "card-jobs|practice-jobs|async-jobs|studentPlan/turn" test` 找到的文件；`npm run typecheck:cloudflare`、`npm run typecheck:tests`；`git diff --check`。

## 5. 不做（一期）

改额度 / 价格 / 补充包；开放 Free；动 `STUDY_MCP_*`；下线独立入口；推送找学生；联机房间与队友页的老师；把按钮和状态存进对话记录。

## 6. 发布注意

- 无数据库迁移、无新密钥、无新开关：工具跟随 `STUDENT_PLAN_ENABLED`（生产已开）和各 FeatureKey。**合并即对付费用户生效**，合并前需要用户在网页上用 Pro 账号试一遍：静默分析、确认练习、拒绝、额度不足、Free 引导。
- 安卓影响：网页代码打包进 APK，前端按钮与状态要等下一次打包；不涉及登录、存储、CSP、第三方域名。
- 付费模型调用：测试全部用替身，不调真模型。

## 7. 实施记录

### B1 实施记录

执行者：Claude（sonnet 子 agent），分支 `claude/teacher-tools-b1-insights`，从 `claude/teacher-tools-plan` 开。按 2026-10-24 用户决定补充了 Free 不卡死的规则与测试；按主 agent 决定补充了讲题回合不提供。

**做了什么**

- `cloudflare/api/insights/runInsight.ts`：从 `handlers/max-learning-insights.ts` 原样抽出 `runMaxInsight()`（权益、复用、条数、额度、生成、RPC 扣费）；返回 `{ result, reused, charged }`，错误仍用 `reject()` 抛出。handler 改成调它，请求、响应、错误码、扣费不变（`test/max-learning-insights.test.js` 5 条原样通过）。提示词原样搬到 `insights/insightPrompt.ts`，在 `scripts/i18n/cjkLiterals.ts` 登记为 AI 提示词豁免，并用 `npm run i18n:baseline` 锁定（只减一处：handler 的 1 处中文）。没改任何点数。
- `shared/teacherTools.ts`（新）：协议类型与解析（`TeacherToolKind` / `TeacherOfferAction` / `TeacherFollowUp` / `TeacherPlacement`）、工具名到状态类别的映射（含 B2 / B3 的 `generate_*` / `shelf_*` / `notebook_set_mode`，B2 / B3 不必再改映射）、按钮合并去重、`TEACHER_TOOL_MODES`（只有 solve / chat）。
- `shared/studyStreamEvents.ts` + `shared/studyStreaming.ts`：新事件 `teacherTool` / `offer` / `followUp` / `placement`（类型、编码、解码、`createStudyStreamingBody` 透传）。解码对这四个事件宽松：数据不合规按 `unknown` 忽略，不当协议错误（与装饰性事件一致）。`src/ai/studyApi.ts` 没改，新事件落入原 switch 之外被忽略；前端消费归 B4。
- `shared/studyTurn.ts`：`toolConsent`（`{ token }`，1–2048 字符）。形状不合规按缺省处理，不拒绝整轮（与 `timeZone` 同）。登记进 `STUDY_TURN_BODY_FIELDS`（放在 `timeZone` 之前，保持 `timeZone` 最后一项，`test/time-context.test.ts` 要求）和 `test/study-turn-matrix.test.ts` 的 `NOT_IN_MATRIX`（写明原因：只在流式老师轮次生效，不是回合参数）。`buildStudyTurnBody` 没动（B4）。
- `cloudflare/api/studentPlan/teacherOffer.ts`：`signOffer` / `verifyOffer`（Web Crypto，密钥 = `HMAC(SUPABASE_SECRET_KEY || SUPABASE_SERVICE_ROLE_KEY, "teacher-offer:v1")`，不用 `STUDY_WORKER_SECRET`，缺密钥不签不验）、`deterministicUuid`、`offerOperationId`。令牌载荷 `{v,u,a,p,e,n}`，30 分钟，先验签再验形状、用户、过期。
- `cloudflare/api/studentPlan/insightTools.ts`：四个 `insight_*` 工具、`loadInsightRecords`（云端 mistake ≤ 120、flashcard ≤ 80，文字 only，去图片标记 / 链接，题面为空的跳过）、`createChargeBudget()`（每答 1 次扣点，导出给 B2）、静默 operationId（用户 + 动作 + 参数 + 学生本地日期）、`runConsented`（按令牌 `n` 生成 operationId）。所有失败转成 `rejected`（`requiresContinuation: true`），工具内另设 75 秒时限。
- `cloudflare/api/studentPlan/teacherToolRules.ts`：英文 `TEACHER_TOOL_RULES` 与 `TEACHER_TOOLS_LOCKED_RULE`。`teacherTools.ts`：组装（门控、规则、令牌验证与预执行准备）、`TEACHER_GATED_FEATURES`（六个 FeatureKey，B2 不必再改）、协议说明段 `## Agreed action result`。
- `cloudflare/api/studentPlan/turn.ts`：`hasCloudRecords` 换成 `loadFeatures`（读一次整份 features，S4 学习工具改看 `features.cloudBackup`，与权益读取并行、沿用 1.5 秒超时）；`StudentPlanLoaderInput` 加 `soloTeacher` / `consent` / `locale` / `productMode`；`StudentPlanTurn` 加 `teacherTools` / `teacherToolRules` / `teacherConsent`。产品模式（全免费）由调用方传入已在加载的 promise，否则 loader 自己读，只在可能有工具的轮次读，失败按订阅模式。
- `cloudflare/api/ai/studyTools.ts`：`streamWithStudyTools` 加 `teacherConsent`（流一开始先发 `teacherTool` running，执行，发 done / failed，再把结果段附到系统提示末尾，之后才调模型）；S4 三个只读工具与 `insight_*` 的 `toolPending` / `toolResult` 映射成 `teacherTool`（只对本轮实际注册的工具发，Free 凭空调用的名字不发）；`metadata.offer` / `placement` 转成事件；`metadata.followUp` 合并去重，在回答文字之后发一次 `followUp`。
- `cloudflare/api/ai/study-answer.js`：最小接线（`soloTeacher`、`consent`、`locale`、`productMode` 传入 loader；`teacherTools` 并入 `extraParts`；规则并入固定规则区；预执行结果段给预扣额度留出 `TEACHER_CONSENT_SECTION_MAX_CHARS` 的位置；`teacherConsent` 传给 `streamWithStudyTools`）。

**行为（与清单一致或细化）**

- 混合确认：`weak_knowledge` / `review_plan` 静默；`long_term_report` / `batch_wrong_book` 首次返回 `needs_confirmation` + `offer`，不跑 `runMaxInsight`、不占扣点名额；每答最多 1 次 offer、最多 1 次扣点调用（静默与确认合计）。
- 令牌：过期 / 篡改 / 他人 / 缺密钥 / 本版本不支持的动作（`generate_practice`）一律忽略并记日志 `teacher_consent_ignored`；令牌重放得到同一 operationId，复用已存结果，不重复扣。
- Free（六个相关 FeatureKey 全为 false）：不注册任何工具，只加 `TEACHER_TOOLS_LOCKED_RULE`（不含工具名和错误代码，不用「必须调用」类措辞）；模型凭空调用工具名 → `unknown_tool`，回答照常结束，`runMaxInsight` 不被调用。权益读取挂起 / 出错：没有付费工具，也不加 locked 规则（不知道套餐就不说「这是 Pro 能力」），这一轮照常回答。
- 带令牌但已无权益（降级后）：不预执行，系统提示里加一段让老师一句话说明；权益读取失败时说「暂时不能开始」。预执行失败 / 超时：`failed` 状态，结果段告诉老师没做成（额度不足、没有记录、没做完等各有说法），回答照常完成。
- 讲题（explain）回合：不组 `teacherTools`、不加任何规则（含 locked）、令牌忽略不预执行；只看 mode，S4 三个只读工具与计划工具不受影响。D-9 已按主 agent 决定补一句。
- 仅在 `!turn.teammate` 的老师轮次提供；队友页、联机房间、非老师角色一律没有工具、没有规则、令牌被忽略。

**测试**（均不调真模型，全是替身）

- 新 `test/teacher-offer.test.ts`：13 条（令牌签发 / 验证 / 篡改 / 他人 / 过期 / 畸形、密钥来源与派生、确定性 UUID 与 operationId、四个新事件的编码解码与宽松降级、流透传、`toolConsent` 解析）。
- 新 `test/teacher-insight-tools.test.ts`：40 条（定义与门控、规则文本、静默调用与 operationId、同日同参数、每答 1 次、确认首调与 offer、批量费用、令牌执行与重放、全免费、记录不足 / 文字化、全部失败转 rejected 含超时、非法参数、真实 `runMaxInsight` 端到端含 Free 拒绝、`buildTeacherTools` 各分支、loader 各分支含讲题模式、权益 / 产品模式读取挂起与出错、答案层 7 条：Pro 静默 + 状态 + 按钮、S4 状态、先问后同意预执行与重放、Free 不被强制、降级令牌、预执行失败、权益挂起、非流式 / 队友、讲题）。
- 改已有测试的替身（未删断言）：`test/student-plan-tools.test.ts`（`hasCloudRecords` → `loadFeatures`，10 处）、`test/study-stream-wire.test.ts`（事件样例加 4 个，顺序与事件名表一致）、`test/study-turn-matrix.test.ts`（`NOT_IN_MATRIX` 加 `toolConsent`）、`test/fixtures/cjk-literal-baseline.json`（只减）。
- 相关已有测试（`rg` 找出引用 turn / learningTools / studyTools / studyStreaming / max-learning-insights / study-turn-matrix / toolLoop 的文件，加 stream-deadline、diagram-nested-stream、explain-first-stream、i18n-copy、i18n-stored-values）与两份新测试一起跑：1000 条，998 通过，2 条失败。失败的两条都是 `test/ask-claude.test.js` 的「pending Pro 用户的 solve 和 explain…」和「免费用户直接 POST mode=explain…」，在未改动的 `claude/teacher-tools-plan` 上同样失败（日志 `[feature-access] entitlement lookup failed`，503；本批没动 feature-access，原因未深究），与本批无关。
- `npm run typecheck:cloudflare`、`typecheck:tests`、`typecheck:app`（前端共用的 shared 改动，顺带跑了）通过；`git diff --check` 通过。没跑 `npm run verify`、全部测试、构建、浏览器。

**与清单的差异和假设**

1. 老师工具只在文字直流回合提供（`stream: true`、无图片、答题阶段，即能把 offer / 状态 / 按钮送到浏览器的回合）。清单写 `soloTeacher: !turn.teammate`；带图或排队回合没有事件通道，确认按钮出不来，会让老师反复问。study-answer 里 `soloTeacher` 因此多了三个条件。
2. 预执行放在流里、第一次调模型之前（不是在 loader 里）：这样能先发 `teacherTool` running 事件，且不受 loader 1.5 秒时限约束。代价是结果段在预扣额度之后才加进提示，所以预扣时按结果段上限（9000 字符）多留了位置。结果段附在提示最末（时钟之后）。
3. 确认类首次调用前先读一次记录（长度 ≤ 60 行），记录不够（批量不足 count、一条都没有）就直接 `not_enough_records`，不发 offer，免得学生点了「好，开始」却做不了。
4. 全免费模式：不门控、不扣，也就没有可确认的消耗，确认类工具直接执行、不发 offer，也不需要密钥。
5. 批量分析读 60 行再取前 count 道有题面的（清单只说 ≤ 120 / 80）；云端读取按 `(record_type, local_id)` 排序，不是最近更新优先，长期记录很多时看到的是一部分。`McpLearningStore.readPage` 没有按时间排序，B1 不改它。
6. `needs_confirmation` 的 `toolResult` 发 `teacherTool` done（这是正常结束，不是失败）；其余 `ok:false` 发 failed。
7. 解码四个新事件时数据不合规按 `unknown` 忽略（清单没写）。
8. `StudentPlanLoaderInput.soloTeacher` 做成可选（不传等于 false），避免已有调用方和测试替身都要改。

**风险**

- 合并即对付费用户生效（见 §6）：需要在网页用 Pro 账号试静默分析、先问后做的长期报告、拒绝、额度不足、Free 引导（B2 合并后再加练习）。B1 没有前端，offer 的按钮要等 B4；在 B4 合并前，老师发 offer 后学生只能打字，老师会按规则「再调一次工具」，按钮不会出现，所以 B1 和 B4 应一起上线。
- `loadFeatures` 取代 `hasCloudRecords` 是 loader 的依赖改名，只有 `study-answer.js` 的默认构造用到，没有别的调用方（已 `rg` 核对）。

### B2 实施记录

执行者 grokbot，分支 `grokbot/teacher-tools-b2-generate`，基于 main `4c195c3a`（#198 已合入）。

- 新 `generateTools.ts`：`generate_cards`（3 点，静默，确定性 job id）与 `generate_practice`（5 点，先确认，job id 用令牌 `n`）。与洞察、讲题检查共用 `createChargeBudget()`，一答最多一次可能扣点的调用；练习确认与洞察确认共用一次 offer。
- 新 `generationJobs.ts` 调现有 card / practice handler 的 `api`（`action:"submit"`，云端题面、无图片）。compat `card-jobs.ts` / `practice-jobs.ts` 未改。点数仍在任务完成时由原 RPC 扣，提交本身不扣。
- `turn.ts` 在 `STUDY_JOBS` 时注册生成工具；书架在 `NOTEBOOK_STUDY_ENABLED=true` 且（全免费或 `cloudBackup`）且可写时注册。`loadExcerpt` 走 `notebookStudy/context.ts`，`verifyNotebook` 走 `requireOwnedNotebook`。不把书架自己的 `emit` 传进去，状态只由 `studyTools.ts` 按工具名发。`study-answer.js` 未改：loader 已拿到整份 env。
- 令牌预执行接受 `generate_practice`（有任务适配器且权益还在）。没有适配器时仍记 `unsupported_action`。同意后从模型工具里拿掉 `generate_practice`。
- 另发现：全免费时洞察规则仍写「先问再做」，工具却直接执行（B1 既有，本批未改）。章节不一致时用第一条非空章节，不用「综合复习」。
- 安卓影响：只改老师回合的服务端接线。网页打进 APK，下次打包才带上。不涉及登录、存储、CSP、第三方域名。

### B3 实施记录

书架模块按 `b9879011` 原样放入本分支（`shelfTools.ts` 与 `test/teacher-shelf-tools.test.ts`），本批未改模块，由 B2 接入老师回合且不传 `emit`。原先的长记录在 `claude/teacher-tools-b3-shelf`。

### B4 实施记录

分支 `claude/teacher-tools-b4-client`（从 `claude/teacher-tools-plan` 开），执行者 Claude（sonnet 子 agent）。只改前端与 `shared/` 里客户端要读的两处，`cloudflare/` 一个文件没动。

**做了什么**

- 事件（§3.2）：`teacherTool` / `offer` / `followUp` / `placement` 四种事件的类型、名字登记和解析加在 `shared/studyStreamEvents.ts`（字段名与清单一字不差；这是前后端共用的事件定义处，`decodeStudyStreamEvent` 就在这里，所以没放 `studyStreaming.ts`）。读流层 `src/ai/studyApi.ts` 加 `onTeacherEvent` 回调，和 `recall` 一样：start 之前、done 之后到的忽略，不影响回答文字；字段不合规按协议错误处理，未知的 `followUp` 条目只跳过那一条。
- 请求（§3.3）：`buildStudyTurnBody` 加可选 `toolConsent: { token }`（放在 `timeZone` 之前）；`askClaude` 只在真正的回答轮带它，识题、批量查错、队友轮不带。**没动** `STUDY_TURN_BODY_FIELDS` 和 `test/study-turn-matrix.test.ts`（B1 加）。
- 等待区（§3.4）：新 phase `teacherTool:<kind>`，`statusPhrasesFor` 取 `teacherToolsCopy.status[kind]`；新 `isImmediateStatusPhase()`（searching / recalling / teacherTool 三类）替换 `StatusPhrase.tsx` 和 `conversationParts.tsx` 里写死的两个判断，所以不等首句延迟、也不显示「思考中 · N 秒」。`done` / `failed` 回到 `reasoning`。做题、聊天、讲题三个对话 hook 都接了。
- 文案：新 `src/copy/teacherTools.ts`（`pickCopy`，中英两份，句子都是函数）。
- 状态：新 `src/teacherTools/teacherTurn.ts`（纯逻辑：事件折成本轮状态、phase 取法）、`teacherTurnStore.ts`（只在内存里、按回答编号存、最多记 30 条，做法同 `memoryNotices.ts`）、`followUpTarget.ts`（去哪里）。
- 界面：新 `src/solve/TeacherToolActions.tsx`（+ `teacherToolActions.css`）。挂在 `ChatMessages` 的 `lastTurnAccessory`，和「记忆已更新」同处，只在最新一条回答结束后出现。offer → 「好，开始」「先不用」+ 一行 `大约使用 N 点额度`；followUp → 后续按钮；placement → 一行 `已切到「复习」模式`（模式名复用书本学习 copy）。不显示工具名、令牌或别的内部字段。
- 「好，开始」：聊天页 `thread.send("好，开始吧", undefined, { toolConsent: { token } })`；做题页新增 `solve.acceptTeacherOffer(token)`（经路由 prop `onTeacherConsent`，和 `onRedrawDiagram` 同一条通路）。都是一条可见学生消息；点击后按钮禁用，最新状态在 store 里同步读，连点只发一次；做题页的 `acceptTeacherOffer` 还复用重画的同步锁。按钮发送**不清**输入框里没发出去的草稿和图片（`runTurn` 新增 `keepDraft`）。「先不用」只收起，不发请求。失败后重试沿用同一个令牌（只在内存的 retryContext 里；恢复快照 / 本地存储不记令牌）。
- 书本模式（D-11）：`useChatThread.applyTeacherPlacement`：当前聊天绑定的书就是事件里的书、且模式确实变了才切（改 `notebookStudyRef` / `sessionRef.studyMode`），所以进行中的这一轮请求不受影响，下一轮的 `notebookContext` 用新模式；不是这本书或模式没变就不提示。做题页没有书本学习，忽略 placement。
- 后续按钮复用现有页面，不新增路由：`open_report` → `/reports`；`open_cards` → `/notebooks?tab=cards`；`open_practice` → `/notebooks`（练习生成器在错题页）；`open_shelf` → `/notebooks/:id`（不带 tab，落在平时看到的那页）。用 `useNavigate` + `pathForTab`，没走 `useNotebookNavigator`，免得 `conversationParts` 间接 import 登录 / 权益上下文。

**改动文件**：`shared/studyStreamEvents.ts`、`shared/studyTurn.ts`、`src/ai/studyApi.ts`、`src/ui/statusPhrases.ts`、`src/ui/StatusPhrase.tsx`、`src/solve/conversationParts.tsx`、`src/solve/SolvePage.tsx`、`src/solve/useSolveSession.ts`、`src/app/runtime/routes/solve.ts`、`src/chat/ChatPage.tsx`、`src/chat/useChatThread.ts`、`src/explain/useExplainSession.ts`（只加等待区）；新增 `src/copy/teacherTools.ts`、`src/teacherTools/{teacherTurn,teacherTurnStore,followUpTarget}.ts`、`src/solve/TeacherToolActions.tsx`、`src/solve/teacherToolActions.css`；测试见下。

**测试**

- 新增 29 条：`test/teacher-tool-events.test.ts`（15：四种事件解析 / 往返编码、读流回调与忽略规则、请求体 `toolConsent`、等待区 phase 与文案、状态折叠、去处目标）、`test/teacher-tool-actions.test.ts`（9：按钮渲染与点击、连点只发一次、先不用、后续按钮跳转、挂进 `ChatMessages` 和等待行）、`test/teacher-tool-client-hooks.test.ts`（5：聊天 / 做题两个 hook 的整条链路——事件进等待区和回答下方、不进对话记录和本地存储、「好，开始」带令牌且保留草稿、失败重试沿用令牌、书本模式下一轮生效且只对当前那本书）。测试文件用 `.test.ts` 而不是清单写的 `.test.tsx`：`scripts/runTests.ts` 只收 `.test.(js|ts)`。
- 改既有测试 1 处：`test/study-stream-wire.test.ts` 的样例表要和 `STUDY_STREAM_EVENT_NAMES` 逐个对上，补了四个新事件的样例，没删断言。
- 跑过：`i18n-copy`、`i18n-cjk-ratchet`（8 条，基线未动）；清单指定的 `rg -l "statusPhrases|StatusPhrase|studyStreaming|buildStudyTurnBody|conversationParts" test` 全部 32 个文件（523 条全过，含新增）；另外按改动面补跑 63 个相关文件（`useChatThread` / `useSolveSession` / `useExplainSession` / `studyApi` / 路由 / 书本学习 / 队友 / `study-turn-matrix` 等，735 条，733 过）。2 条失败 `test/motion.test.ts`（`LoadingShimmer.css` 的动画时长）和 `test/product-mode.test.js`（额度改版后的 `quotaLimit`）在基线 `claude/teacher-tools-plan` 上同样失败，与本批无关。
- `npm run typecheck:app`、`typecheck:tests`、`typecheck:cloudflare`（`shared/` 有改动，加跑了这一个）、`git diff --check` 全过。没跑 `npm run verify`、全部测试、浏览器。

**与清单的差异**

- 事件类型放 `shared/studyStreamEvents.ts` 而不是 `studyStreaming.ts`（原因见上）。B1 同样要改这个文件的 `StudyStreamEventData` 和事件名表，合并时会冲突，保留一份即可（字段名都按 §3.2）；`shared/studyTurn.ts` 的 `toolConsent` 也是相邻改动。`NormalizedStreamDelta` / 服务端透传不在本批。
- 讲题页（`ExplainPage`）只加了等待区那一行，**没有按钮**：讲题页没有自由发送的入口，「好，开始吧」无处可发。如果服务端在讲题模式也给了确认类工具，老师会说「要开始吗」但没有按钮可点。建议 B1 / B2 只在 solve / chat 模式提供确认类工具（D-9 里写的「主做题 / 聊天的老师」），或者主 agent 决定讲题页后续补。
- 按钮只在最新一条回答结束后出现；刷新、切会话、再发一条消息后消失（D-12）。
- 令牌过期（30 分钟）的提示由服务端 / 老师的话负责，前端不判断时间。

**安卓影响**：只改网页前端，不涉及登录与会话、人机验证、CSP、存储（令牌不落任何存储）、service worker、第三方域名；打包进 APK 的是同一份网页代码，要等下一次安卓打包才带上。

**需要真机 / 浏览器看的点**（本批没开浏览器）：
1. 390 宽下回答下方「好，开始 / 先不用 / 大约使用 N 点额度」和后续按钮的换行与点击区域，日 / 夜两套；
2. 等待区各 kind 的文案出现得是否及时，不先闪「思考中 · N 秒」；
3. 联调 B1 服务端：offer → 点「好，开始」→ 老师续讲；点「先不用」后老师再调一次工具时按钮重新出现；
4. 书本聊天里 placement 之后顶部下拉框与「已切到……」一致，下一轮确实按新模式回答。

### B1+B4 合 PR 清单与认领

#### 模型跳过 tool_call 护栏（2026-10-24）

| 批次 | 执行者 | 分支 | 状态 |
| --- | --- | --- | --- |
| #190 模型跳过 tool_call 修复 | Codex | `codex/teacher-tools-b1-b4` | 实现与审核完成，100/100；待 Pro/Free 网页重验，未部署 |

- 根因 (E)：Worker `1acc7fe3` / job `df44830f` 仅一轮 provider、finish_reason=stop、无 teacher 日志；模型没有调用工具，凭空扮演记录不足与按钮缺失。
- 清单一：`cloudflare/api/studentPlan/teacherToolRules.ts` 与 `test/teacher-insight-tools.test.ts`：confirm 分支明确长期报告/批量错题请求 MUST 先真实 tool_call，真实结果前禁止声称已调用、记录不足、按钮缺失、needs_confirmation；保留按钮同意及英文规则、confirm:false 不带长期工具。
- 清单二：新增 `cloudflare/api/studentPlan/teacherToolIntent.ts` 纯意图检测及 `test/teacher-tool-intent.test.ts`；匹配中英长期报告、批量错题/错题本分析及对应工具名，普通讲题不匹配。`teacherTools.ts` 仅工具存在时记录一次 teacher_tools_registered（names + boolean confirm）；`cloudflare/api/ai/studyTools.ts` 对已注册 insight 的回合，统计 insight toolPending，在正常结束且零调用、有明确意图时记录 teacher_tool_skipped_by_model（intent + expectedTool），不输出用户原文。只检查最后一条用户消息，兼容文本块，不读历史来推断本轮意图；合法确认预执行不误报。
- 硬护栏取舍：跳过。toolLoop 立即 yield 正文，再开一轮会牵动已吐出的可见文字；本批不改通用循环，不增加付费模型轮次。
- 本 PR 测试范围：Node 24 strip-types 定向执行 teacher-insight-tools、teacher-tool-events、teacher-offer、teacher-durable-stream、study-stream-wire、teacher-tool-intent；根据改动补充 studyTools 的相关测试。运行 app/cloudflare/tests 三个独立 typecheck 与 git diff --check。禁止完整 verify、全量 test/*、构建、浏览器、部署。
- 交付：代码由 Codex 写，主 agent 审核后一次中文提交并推送原分支，更新同一 PR #190；合前仍需 Pro/Free 网页重验。无迁移、密钥、生产流量或开关改动；未部署。

**模型跳过 tool_call 护栏实施记录（2026-10-24，Codex）**

- confirm 规则明确长期报告和批量错题请求先实际调用工具，得到真实结果前不编造已调用、记录不足、按钮缺失或确认结果；首次调用只请求同意，实际执行仍需按钮确认，且首次也可能返回拒绝。
- 新增纯意图检测，仅查看最后一条用户消息的文本或 text 块，保守匹配中英文长期报告、批量错题和错题本分析。仅有工具定义时记录一次 `teacher_tools_registered`；正常流结束、已注册目标 insight 且整个回合零 insight 调用时记录一次 `teacher_tool_skipped_by_model`，只含意图与预期工具名。确认预执行、其他 insight 已调用及失败流不误报。
- 代码由 Codex 写，未部署。硬护栏按清单跳过：当前循环即时输出正文，无法干净撤回模型已说出的假话；未增加模型轮次。定向两文件 44/44 项通过；最终 8 文件复验 **100/100** 通过；app/cloudflare/tests 三套独立类型检查与 `git diff --check` 通过。未跑完整 verify、构建或浏览器；合前仍需 Pro/Free 网页重验。
- 首轮扩大到 8 文件时 99/100：既有坏签名替身只改 base64url 末字符，有概率仅改未使用的低位，解码后签名不变。已改为替换签名段首字符，保留原拒绝断言；两文件复验 44/44 通过。扩大范围复验由主 agent 执行。

- 最终命令：`env -u VITE_SUPABASE_URL -u VITE_SUPABASE_PUBLISHABLE_KEY /tmp/node24/bin/node --experimental-strip-types --test test/teacher-insight-tools.test.ts test/teacher-tool-events.test.ts test/teacher-offer.test.ts test/teacher-durable-stream.test.ts test/study-stream-wire.test.ts test/teacher-tool-intent.test.ts test/web-search-hidden-sources.test.ts test/memory-recall.test.ts`；日志 `/tmp/teacher-tools-b1b4-fix2-tests.log`。三套检查分别为 `npm run typecheck:app`、`npm run typecheck:cloudflare`、`npm run typecheck:tests`（PATH 使用 `/tmp/node24/bin`）。
- 主 agent 已审阅注册调用路径（loader 仅 soloTeacher 注册洞察）、实际 toolPending 统计及日志不含原文，未改通用 toolLoop 或 stream 可见文字。安卓影响：服务端规则与诊断日志同样作用于支持该工具协议的客户端，未改登录、存储、CSP 或第三方域名；未做安卓实机验收。无迁移依赖；仅推送 PR 分支，无新 Worker 版本，未改生产流量。

#### durable 接线修复（2026-10-24）

| 批次 | 执行者 | 分支 | 状态 |
| --- | --- | --- | --- |
| #190 durable 接线修复 | Codex | `codex/teacher-tools-b1-b4` | 实现与审核完成，214/214；待网页重验，未部署 |

- 根因：submit 丢失 stream/toolConsent，回放关闭 soloTeacher；job 流收集丢失老师事件，并与直连 SSE 提前返回冲突；可见投影未过滤 DSML。
- 清单一：修改 `cloudflare/compat/_lib/study-jobs.ts`、`shared/studyTurn.ts`、`test/study-job-payload-shape.test.ts`。按需保存 stream/token，兼容旧 deliveryMode，不改变 hash 或客户端字段白名单；最小回合无额外可选键。
- 清单二：修改 `cloudflare/api/ai/study-answer.js`、`shared/collectStudyStream.ts`、`shared/studyJobStream.ts` 及 jobs 接线。job 使用 collect 路径，转发 teacherTool/offer/followUp/placement，仅直播发送，不落 progress/DB；直连 HTTP 流保持原路径。
- 清单三：修改 `shared/studyAnswerText.ts`，过滤 ASCII/全角 DSML 及伪 invoke 块，跨片段缓冲，正常文字完整保留。新增 TypeScript 测试覆盖 submit→真实 worker 回放 soloTeacher、durable SSE 老师事件到客户端、DSML 不进可见文字/progress。
- 本 PR 测试范围：定向运行 `study-job-payload-shape`、`study-durable-direct-stream`、`study-stream-wire`、`teacher-tool-events`、`teacher-insight-tools`、`teacher-offer`、`study-turn-matrix` 及新增测试；另跑相关投影/收集/回合测试。执行 app/cloudflare/tests 三个独立 typecheck 和 `git diff --check`。禁止完整 verify、全量 test、浏览器、构建、部署。
- 交付：代码由 Codex 写；单次中文提交并推送原分支，更新 PR #190；合前仍需 Pro/Free 网页重验。无迁移、生产流量或开关改动。

**durable 接线修复实施记录（2026-10-24，Codex）**

- submit 按需保存 `stream:true` 和 `toolConsent:{token}`；`durableRequestHash` 与客户端字段白名单未改。旧任务仅有 `deliveryMode=durable_stream/stream` 时也恢复流能力。queue 回退若保存了 `stream:true`，worker 使用无输出收集回调取得 JSON 答案，避免误进直连 SSE。
- job 回放在有可见回调时走同一答案收集与工具循环；`teacherTool`、`offer`、`followUp`、`placement` 经 worker 直播到 SSE，不写入 progress、DB 或持久回执。可见投影隐藏 ASCII/全角 DSML、伪 invoke、嵌套与未闭合调用；原始模型文本仍供最终元数据解析，普通数学与前后正文保留。
- 最终定向命令：`env -u VITE_SUPABASE_URL -u VITE_SUPABASE_PUBLISHABLE_KEY /tmp/node24/bin/node --experimental-strip-types --test test/study-job-payload-shape.test.ts test/study-durable-direct-stream.test.ts test/study-stream-wire.test.ts test/teacher-tool-events.test.ts test/teacher-insight-tools.test.ts test/teacher-offer.test.ts test/study-turn-matrix.test.ts test/teacher-durable-stream.test.ts test/study-turn.test.ts test/study-image-stream.test.ts test/node-evaluation-text.test.ts test/thinking-progress.test.ts test/learning-memory-tools.test.ts test/evaluation-marker.test.ts test/study-streaming.test.ts`；15 文件 214 项通过，日志 `/tmp/teacher-tools-b1b4-fix-tests.log`。
- `npm run typecheck:app`、`npm run typecheck:cloudflare`、`npm run typecheck:tests` 与 `git diff --check` 通过；类型日志分别在 `/tmp/teacher-tools-b1b4-fix-typecheck-app.log`、`/tmp/teacher-tools-b1b4-fix-typecheck-cloudflare.log`、`/tmp/teacher-tools-b1b4-fix-typecheck-tests.log`。按约定未跑完整 verify、浏览器或构建。
- 与清单差异：额外处理 `stream:true` 的 queue 回退，避免在 durable 开关关闭时 worker 收到 SSE。网页 Pro/Free 及安卓打包客户端的实际交互仍需在发布前验收；本批不涉及登录、存储、第三方域名或生产开关。

| 批次 | 执行者 | 分支 | 状态 |
| --- | --- | --- | --- |
| B1+B4 合 PR | Codex | `codex/teacher-tools-b1-b4` | 实现与定向验证完成，待合前网页验收 |

- 调查与决定：B1 `7cb8f2a6` 和 B4 `92826835` 同批交付；`shared/studyStreamEvents.ts`、`test/study-stream-wire.test.ts` 冲突整文件保留 B1，老师事件定义与解析统一在 `shared/teacherTools.ts`。
- 修改文件：`src/teacherTools/teacherTurn.ts`、`src/teacherTools/followUpTarget.ts`、`src/solve/TeacherToolActions.tsx`、`test/teacher-tool-events.test.ts`；老师类型/常量改从 `teacherTools.ts` 引入，`TeacherFollowUpItem` 改为 `TeacherFollowUp`。流事件总类型仍从 `studyStreamEvents.ts` 引入。
- 行为与验收：坏老师事件按 B1 解码为 `unknown` 并跳过，后续 delta/done 正常完成；修改原断言期望，不减少断言。检查中英文 copy 与按钮不暴露工具名、token 或内部术语。
- 每个 PR 的测试范围：`npm test -- test/teacher-tool-events.test.ts test/teacher-tool-actions.test.ts test/teacher-tool-client-hooks.test.ts test/study-stream-wire.test.ts test/teacher-insight-tools.test.ts test/teacher-offer.test.ts test/study-turn-matrix.test.ts`；`npm run typecheck:app`、`npm run typecheck:cloudflare`、`npm run typecheck:tests`；`git diff --check`。不跑完整 verify、全部测试、浏览器、构建或部署。
- B2 注意事项（只记不实现）：扣点计数复用 B1 的 `createChargeBudget()`；「生成练习」的确认现在会被忽略，要在 B2 里接上；「正在…」状态只保留 B1 `studyTools.ts` 一处来源，B3 模块自己的 emit 不用。


**B1+B4 实施记录（2026-10-24，Codex）**

- 本分支由 Codex 将 B4 `92826835` 合进 B1 `7cb8f2a6`；两个冲突文件整文件保留 B1，B1、B4 历史实施记录均保留。上文 B4 记录描述的是原分支；本次合并后的事件类型/解析以 `shared/teacherTools.ts` 为准。
- 上述四文件已统一老师类型/常量来源，`TeacherFollowUpItem` → `TeacherFollowUp`，令牌长度复用 `TEACHER_CONSENT_TOKEN_MAX`，按钮上限复用 `TEACHER_FOLLOW_UP_MAX`。未扩展服务端功能或实现 B2。
- 四类坏字段对象按 B1 返回 `unknown`；读流验证四类坏事件均不触发回调，后续 delta/done 正常完成。原断言未删减（改期望并增加一条），空 followUp 按 B1 跳过；`src/ai/studyApi.ts` 保持 decorative/unknown 忽略路径。严格保留 B1 原文件也保留其前置解析边界：非法 JSON 或非对象仍返回 `null`，对应两条原测试保留；该边界不属于本次协议改写。
- 已审阅中英 `pickCopy` 文案与按钮，未发现工具名、token 或内部术语暴露；无需改文案。安卓影响：同一网页 UI 要等下一次 APK 打包，未改登录、存储、CSP 或第三方域名，未做安卓验收。
- 验证：七个点名文件合计 **125/125** 通过；`npm run typecheck:app`、`npm run typecheck:cloudflare`、`npm run typecheck:tests` 全通过；`git diff --check` 通过。未跑完整 verify、全部测试、浏览器、构建或部署。
- 命令差异：仓库 `npm test -- 文件列表` 的 runner 不读取参数，实际会跑全量；因此使用 `env -u VITE_SUPABASE_URL -u VITE_SUPABASE_PUBLISHABLE_KEY /tmp/node24/bin/node --experimental-strip-types --test test/teacher-tool-events.test.ts test/teacher-tool-actions.test.ts test/teacher-tool-client-hooks.test.ts test/study-stream-wire.test.ts test/teacher-insight-tools.test.ts test/teacher-offer.test.ts test/study-turn-matrix.test.ts`。系统 Node 20 不支持 strip-types，使用已有 Node 24.22.1 完成测试。
- 合并前手工验收：必须用 Pro 和 Free 账号在网页各试一遍；Pro 检查静默分析、长期报告确认/拒绝、额度不足，Free 检查引导与回答不中断；确认 390 宽日/夜按钮换行、等待状态和书本模式切换。本 PR 未做网页验收。
- B2 三条注意事项见本节清单：共用扣点预算、接生成练习确认、状态事件只由 B1 发出。仅推送非 main 的 PR 分支，未合并或部署，无 Worker 版本。

### fix3 服务端确认硬路径清单（2026-10-24）

| 批次 | 执行者 | 分支 | 状态 |
| --- | --- | --- | --- |
| #190 fix3 | Codex（主 agent 调查审核、子 agent 实现） | `codex/teacher-tools-b1-b4` | 实现、主 agent 审核及定向验证完成，107/107；待网页重验 |

- 调查：三次网页验收失败，规则-only 两次仍不能让模型发出工具调用；`studyTools.ts` 首轮前可复用 `search.execute` 的 gather + signOffer，无需新签名逻辑。洞察注册受既有 soloTeacher 接线限制。
- 文件与规则：修改 `cloudflare/api/ai/studyTools.ts`，在 consent 之后、模型之前识别明确意图且对应工具已注册时预执行，直接发 running→done/failed、offer、followUp，注入真实 forModel。保留 consent、DSML stripping、skip 观测；新增不含原文/密钥的 preflight 日志。已有 offer 禁止本轮再调用；服务端对预执行目标去重，避免模型重复调用导致第二次 gather/签名/offer。异常转真实 unavailable，不得捏造记录不足。
- 参数决定：长期报告 `{}`；批量错题工具既有 parseArgs 要求 count，空参数会 invalid_arguments，因此默认 `{count:10}`（现有最小档），本批不实现自然语言数量/科目解析。
- 接线：仅在既有 `study-answer.js` 调用入口补 log 回调，遵守 JS 兼容入口例外，不添加业务逻辑。
- 验收：扩展 `test/teacher-tool-intent.test.ts`，证明 report/batch 在模型零 tool_calls 时仍在首轮模型之前发真实 offer；无意图/未注册/consent 不预执行；模型重复调用不二次执行；真实 not_enough_records/异常如实注入；followUp 合并保留。在 `test/teacher-insight-tools.test.ts` 用真实 session 验证 gather/signOffer、批量默认参数与 consent 回归。
- 每个 PR 测试范围：`teacher-tool-intent`、`teacher-insight-tools`、`teacher-tool-events`、`teacher-offer`、`teacher-durable-stream`、`study-stream-wire`、`web-search-hidden-sources`、`memory-recall` 八份点名测试；app/cloudflare/tests 三套独立 typecheck；git diff --check。Node 用 /tmp/node24/bin，测试清除 VITE_SUPABASE_URL/VITE_SUPABASE_PUBLISHABLE_KEY。禁止完整 verify、全量测试、聚合 typecheck、构建、浏览器、付费模型调用。
- 交付：在当前原分支一次中文提交、推送同 PR #190，不开新 PR、不 merge、不部署、不动生产流量/开关/密钥。两个未跟踪 wrangler 配置均不碰。主 agent 审核 diff、接线与 merge-tree，更新 PR 和结果文件。安卓影响：共享服务端事件行为，未改壳/登录/存储/CSP/外部域名，网页与安卓实际交互仍待验收。

**fix3 实施记录（2026-10-24，Codex）**

- 在首轮模型前对已注册的明确长期报告/批量错题意图真实调用现有工具，直接 yield `teacherTool` running→done/failed、真实签名 `offer`，收集 followUp；模型零 tool_calls 也能获得确认按钮。长期报告传 `{}`，批量默认 `{count:10}`，复用既有 gather/signOffer，没有新签名逻辑或额外模型轮次。
- 真实 `forModel` 加入 system，明确已有 offer、本轮不得重调，只有实际 `not_enough_records` 才能说记录不足。预执行目标从 advertised tools 移除，executor 同时缓存拦截无视 schema 的重复调用，仅返回相同 forModel，不二次 gather/签名/offer/状态。异常只转真实 `unavailable`；保留 consent 执行、DSML stripping 与 skip 收尾。
- 补 `study-answer.js` 的 log 回调；`teacher_tool_server_preflight` 只记 intent、expectedTool、hasOffer、rejected，不含原文、token、密钥或异常明文。
- 测试：八份点名文件 **107/107** 通过，日志 `/tmp/teacher-tools-b1b4-fix3-tests.log`。覆盖模型启动时已 execute 且已 yield offer、无意图/未注册/consent 不预执行、模型重复目标缓存、真实不足/异常/后续按钮、真实 session gather+签名与批量10参数，以及真实 durable worker 的单轮零 tool_calls/DSML/progress/token隔离。
- `npm run typecheck:app`、`npm run typecheck:cloudflare`、`npm run typecheck:tests` 和 `git diff --check` 通过；类型日志 `/tmp/teacher-tools-b1b4-fix3-typecheck-{app,cloudflare,tests}.log`。未跑完整 verify、全量测试、构建、浏览器或付费调用。
- 与清单差异：同步修正 `teacherToolIntent.ts` 只用于诊断的旧注释；更新 `teacher-durable-stream.test.ts` 的模型 fixture 为零 tool_calls，原签名、DSML、状态、progress/token隔离业务断言完整保留。其余按清单实现；自然语言数量与科目解析仍不在本批。
- 代码由 Codex 编写。安卓影响：支持老师工具协议的安卓客户端共享服务端事件路径，未改 APK 壳、登录、存储、CSP 或外部域名；网页 Pro/Free 与安卓实际交互仍待发布前验收。本批只推送非 main 的 PR 分支，未 merge、未部署、未改生产流量/开关/密钥；无数据库迁移依赖，无新 Worker 版本，两个未跟踪 wrangler 配置未碰。

- 主 agent 复核：确认 soloTeacher 注册门槛、真实 gather/signOffer 和重复调用拦截；107 项测试日志与三套类型日志已核对。最新 main 新增 ROADMAP 记录导致同位置插入冲突，改放到既有 #190 fix2 记录之后，不引入 main 合并或业务改动。

## fix4 Start 确认后禁二次要约（2026-10-24）

**症状**：tip3 Pro 验收确认条 PASS，点 Start 后发出「OK, go ahead」（consentMessage，预期可见），但随后又出现 Start/Not now + View report，报告未完成。

**根因**：`teacherConsent.run` 可能已跑（故有 open_report），但 CONFIRM_FIRST 工具仍留在 provider tools；模型复调 `insight_long_term_report` → `signOffer` → 第二道确认条。次要：无 `stream` 时 `soloTeacher` 为 false，consent 会被忽略。

**改动**（未部署）：
1. `streamWithStudyTools`：有 `teacherConsent` 时把 confirm-first 工具从本回合 definitions 移除，并缓存 `already_confirmed`；模型再调也不 `signOffer`、不 yield offer。
2. `buildStudyTurnBody` / `askClaude`：带 `toolConsent.token` 时强制 `stream: true`，保证 soloTeacher 通路。
3. 导出 `CONFIRM_FIRST_INSIGHT_TOOLS`；测试覆盖 consent 后复调不二次要约、consent 强制 stream。

**作者**：Codex 用量上限失败，pi-free 免费模型 404/429；由 executor 直写补丁（任务要求 pi-free 回退）。定向 111/111；typecheck app/cloudflare/tests 通过。未 merge / 未部署。

