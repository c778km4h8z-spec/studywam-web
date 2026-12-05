# 学习 harness 收敛 · 计划

> R1 · 2026-10-10 · 基线：本地 `main` `3de56fe`（已含 PR #3 节点内部元数据泄露修复、PR #4 按需绘图）。
> 写给执行者。**状态：已完成（2026-10-11）。** 第 0–4 批与插队修复见下方实施记录；第 5 批按 `HARNESS_REPLY_PLAN.md`（方案 B）完成，5a–5d 均已合并上线。§6 的后续事项另行排期。
> 按 §4 分批执行，每批结束停下向用户汇报。本计划不含数据库迁移、生产开关、付费调用、推送或部署；任何一批若发现需要这些，停下来问。

---

## 0. 为什么做

StudyWAM 实际上是一个学习专用的 harness：模型外面那一圈——上下文组装、输出协议、护栏、工具与权限、流式运行时、计费、持久化——决定了产品质量。2026-10-10 用户与 Claude、Codex 讨论后形成的共识：

- **不换框架**。教学判断、掌握度、复习排期、节点批注这些学习专用的部分继续自己实现。
- **先收敛入口**。现在同一个学习回合有多条请求路径、多份参数定义和两份实现副本，每加一个参数或修一个泄漏都要在好几处分别改，漏改一处就是线上问题。
- 开源项目（Vercel AI SDK、Pi agent-core、Cloudflare Agents / Workflows、OpenHands、OATutor、promptfoo、ts-fsrs）的借鉴放到入口收敛之后，逐项另行决定（§6）。

---

## 1. 现状（2026-10-10 核实）

### 1.1 一个学习回合现在怎么走

本计划只管**学习回合**：做题、讲题、聊天，以及做题的识题阶段（`phase: "question_extraction"`）。批量找错题、练习生成、卡片生成是另外几类回合，本计划不动。

前端四处调用同一个 `askClaude`（[studyApi.ts:490](../src/ai/studyApi.ts)）：做题 [useSolveSession.ts:1064](../src/solve/useSolveSession.ts)、讲题 [useExplainSession.ts:560 / 995](../src/explain/useExplainSession.ts)、聊天 [useChatThread.ts:215](../src/chat/useChatThread.ts)。之后按「有没有图、要不要流式」分成四种投递方式：

| 投递方式 | 路径 |
|---|---|
| 纯文字 JSON | `POST /api/ask-claude` → [handlers/ask-claude.ts](../cloudflare/api/handlers/ask-claude.ts) → 原生 [api/ai/study-answer.js](../cloudflare/api/ai/study-answer.js) |
| 纯文字 SSE | 同上，`stream: true` |
| 带图 · 队列 | `study-reply-submit` → [compat/_lib/study-jobs.ts](../cloudflare/compat/_lib/study-jobs.ts) 把参数存进 `request_payload` → 队列消费者 → Worker 注入的原生 `study-answer.js`，按 payload **重新拼一个请求**（[study-jobs.ts:1177](../cloudflare/compat/_lib/study-jobs.ts)） |
| 带图 · 流 | 同上，结果经 `study-reply-stream` 推回 |

### 1.2 同一组参数被定义了几次

| 位置 | 做了什么 |
|---|---|
| 前端 `askClaude` | 同一组可选字段（`phase`、`thinking`、`memoryTools`、`diagramForbid`）在图片任务、SSE、JSON 三个请求体里各写一遍（[studyApi.ts:511–520、560–573、575–587](../src/ai/studyApi.ts)） |
| 文字路径 `study-answer.js` | 解构请求体并逐项校验（[study-answer.js:218–260](../cloudflare/api/ai/study-answer.js)）；模式白名单 `STUDY_MODE_KEYS`；语言从请求头读取 |
| 图片路径 `study-jobs.ts` | 提交时另组一份 `payload` 并按另一套规则校验（[study-jobs.ts:795–818](../cloudflare/compat/_lib/study-jobs.ts)），模式白名单是另一个常量 `STUDY_REPLY_MODE_KEYS`；回放时 payload 又被当成请求体，经过文字路径的同一段解析。**同一个请求被两套规则各校验一次。** 语言从请求头转存为 `replyLocale`，回放时再转回请求头；学段在提交时存入 payload，但答案处理器回答时又从账号资料读一次 |
| compat 副本 `compat/ask-claude.js` | 与原生 `study-answer.js` 平行的第三份解析（721 行 / 831 行）。生产环境的四种投递方式都已由 Worker 注入原生实现（[consumer.ts:77](../cloudflare/api/jobs/consumer.ts)、[async-jobs.ts:42/56/66](../cloudflare/api/handlers/async-jobs.ts)），这份只剩 compat 任务处理器的默认值和 7 个测试文件在用 |
| 模型调用层 | 两份 `deepseek-billing.js`（[compat 1064 行](../cloudflare/compat/_lib/deepseek-billing.js) / [原生 1101 行](../cloudflare/api/ai/deepseek-billing.js)）。第 0 批逐函数比对：**模型调用相关的 8 个函数不同**（`callDeepSeek`、`streamDeepSeek`、`callQwen` 等；记忆工具、上下文超限分类只在原生那份），线上一律注入原生版本；**计费辅助函数 14 个完全一致**（`settleTokenUsage`、`releaseTokenUsage` 等），但 compat 那份在线上仍被批量找错题和图片任务直接使用，不是死代码。`reserveTokenUsage` 只是原生把一段抽成了 `reservationFromRow`，行为等价 |

结果：**新加一个回合参数，至少要改前端 3 处、服务端 2–3 处**，测试也要两份运行时各跑一遍。

### 1.3 这种结构已经造成的问题

- **PR #4（`691072a`，今天）**：画图开关在 compat 副本里早已接上（[compat/ask-claude.js:237](../cloudflare/compat/ask-claude.js)），生产实际运行的原生 `study-answer.js` 却没接，教学图协议在线上一直没生效。
- **规则与现实不符**：[compat/README.md](../cloudflare/compat/README.md) 和 `AGENTS.md`「模块边界」写着 compat 是「唯一实现、业务修改只改这一份」，但生产的文字请求跑的是原生副本。照规则改 compat 的执行者，改动不会上线。这很可能就是 PR #4 漏接的根源。
- **PR #3（`93de092`，今天）**：节点内部元数据泄露。补修要逐个覆盖做题、批注修正、聊天、讲题续问 / 摘要、历史保存 / 读取 / 恢复，因为内部评价和正文混在同一段文字里，每个出口都要单独过滤。
- **练习答案过滤**（`PRACTICE_ANSWER_FORBID_PLAN.md`）同样要在原生、compat 与图片队列三处分别接入。

### 1.4 已经有、可以直接复用的

- **跨运行时 / 投递方式的测试写法已经存在**：[ask-claude.test.js](../test/ask-claude.test.js)、[study-streaming.test.ts](../test/study-streaming.test.ts) 按「Compat / Cloudflare」两个运行时循环；[practice-forbid-transport.test.ts](../test/practice-forbid-transport.test.ts) 按 `json / sse / image` 三种投递方式循环；[on-demand-diagrams-api.test.ts](../test/on-demand-diagrams-api.test.ts) 有离线假模型的 SSE 帧构造。
- 流式协议：`shared/studyStreaming.ts`、`shared/studyJobStream.ts`、`shared/sse.ts`。
- 防重复：E11 纯文字回执与执行凭证（已上线）；图片任务的 `generationKey`。
- 输出解析：`shared/solveReply.ts`（节点评价）、`shared/diagramMessage.ts`（图描述）。
- 完整应用的浏览器驱动：`test/browser/*-driver.ts`，可配本地假模型。

---

## 2. 目标与边界

**目标**

1. 一个学习回合的参数**只定义一次、只校验一次**，四种投递方式走同一个解析入口。
2. 前端只有一个请求体构造函数。
3. 新加一个参数只改一处；只接了部分投递方式时，测试必须失败。
4. 只保留一份答案处理器和一份模型调用层。

**不做**

- 不改任何用户可见行为：同样的输入，模型收到的提示词和参数、前端收到的结果都不变（第 5 批除外，届时另行确认）。
- 不改提示词、不改模型输出协议（节点标签和图描述仍由模型写在正文里，服务端解析）。
- 不改教学判断、掌握度、SM-2 复习、学习记忆规则。
- 不改数据库、生产开关和 `wrangler.jsonc`，不做付费调用。
- 不引入 Vercel AI SDK、Pi、Cloudflare Agents / Workflows 等新依赖（见 §6）。
- 不动批量找错题、练习生成、卡片生成。

---

## 3. 设计

### 3.1 学习回合请求：`shared/studyTurn.ts`

```ts
type StudyTurnRequest = {
  subject: SubjectKey;
  mode: "solve" | "explain" | "chat";
  modelKey: "default";
  phase: "default" | "question_extraction";
  messages: StudyMessage[];
  thinking?: boolean;          // 旧客户端不传时保持原有思考模式
  memoryTools?: false;         // 只能关闭，不能强开
  diagramForbid?: string[];    // 已规范化
  locale: Locale;              // 边界处从请求头解析一次，之后作为字段传递
  requestKey?: string;         // 纯文字回执（E11）
};

function parseStudyTurnRequest(raw: unknown, ctx: { delivery: Delivery; headers: HeaderLike }):
  { ok: true; turn: StudyTurnRequest } | { ok: false; status: number; reason: string };
```

- 纯函数、无 I/O，前后端都能用，错误代码沿用现有的 `reason`（`invalid_mode`、`invalid_thinking` 等），文案仍取 `shared/copy/`。
- 两份模式白名单合并：`batch_check` 在文字入口的 409 提示和图片入口的拒绝，改成按 `delivery` 显式分支，不再靠两个常量。
- 前端新增 `buildStudyTurnBody(options)`，`askClaude` 的三个请求体都用它。
- 学段、画图开关、学习记忆属于**服务端上下文**，不是请求字段，第 2–3 批保持现有读取位置不动，只在附录 A 中登记。

### 3.2 图片任务的 `request_payload`

- ~~提交时存 `parseStudyTurnRequest` 的结果，回放时直接把它交给答案处理器，不再拼请求头。~~
- ~~兼容在途任务：回放时新旧两种形状都要能读，加 `schemaVersion` 区分。~~
- **第 3 批实施时的调整（2026-10-10）：存进任务的形状完全不变，不加 `schemaVersion`，语言仍经请求头回放。**
  - 原因一：重试时「恢复同一任务还是等待前一个」要求新请求的每个键都与已有任务相等（`study-jobs.ts` 中的 `matches`）。多出一个 `schemaVersion`，发布前已在排队的任务就对不上，用户重试会被导去等待，而不是直接恢复。变异实验也确认了这一点。
  - 原因二：把语言改放进请求体，等于让公开接口多接受一个客户端字段，而回放走请求头已经正确，改了没有收益。
  - 结果：新旧版本互相都能读，回退双向安全，不需要保留读旧形状的代码。第 0 批核实的时限仍然有效：排队 / 执行中的任务最长 15 分钟，成功和已结清的失败任务 24 小时后删除；需要对账的任务存放时间不定，形状不变让这一点不再构成风险。

### 3.3 回归矩阵

第 1 批建立的「检查项 × 投递方式」表（2026-10-10 完成）。每一格都有测试，或写明不适用的原因；代号见表下说明：

| 检查项 | JSON | SSE | 图片·队列 | 图片·流 |
|---|---|---|---|---|
| 参数穿透：附录 A 每个字段从前端请求体到达模型请求 | M1 | M1 | M1 | M1 |
| 非法参数：四种投递方式拒绝一致，不调用模型 | M3 | M3 | M3 | M3 |
| 内部数据不进正文：节点评价不出现在增量和最终回答里 | M2 | M2 | M2 | M2 |
| 断流：中途断开、60 秒无活动、取消后不自动二次生成 | T1 | T2 | Q1 | S1 |
| 历史重开：保存 → 重开 → 续问，上下文与原来一致 | H | H | H | H |
| 重复提交：同一 `requestKey` / `generationKey` 不产生第二次模型调用和扣费 | R1 | R1 | Q2 | S2 |

- **M1**（新增，`test/study-turn-matrix.test.ts`）：字段清单 `TURN_FIELDS` 共 10 项，每项两个取值，各走完四种投递方式。发给模型的请求（系统提示词、学生文字、思考开关、工具）和学生最终看到的回答必须与纯文字 JSON 完全相同；换一个取值必须产生变化，证明字段确实送到了。守卫测试：服务端新解析的请求字段，必须登记进清单或 `NOT_IN_MATRIX`（写明原因）。另有前端测试：四种投递方式发出的请求体都带齐字段和语言请求头，图片任务编号对同一回合稳定、不同回合不同。
- **M2**（新增，同一文件）：同一份带节点评价和示意图的模型回复，经前端同一展示投影后，四种投递方式看到的文字相同；流式的每个前缀都不含节点标记。任意切分位置的情形由 `node-evaluation-text.test.ts`、`diagram-message.test.ts` 覆盖。
- **M3**（新增，同一文件）：6 类非法请求在四种投递方式下状态码和 `reason` 一致，都不调用模型；附录 B-1 的差异（`batch_check` 文字 409、图片 400）按 D4 固定。
- **T1**：`text-receipt-integration.test.ts`（响应丢失后回执阻止重复生成，不自动重新生成）、`stream-deadline.test.ts`「missing response headers and hanging JSON fallback obey the same deadline」。JSON 不是流，60 秒无活动不适用，由同步预算管（`thinking-mode.test.ts`）。
- **T2**：`stream-deadline.test.ts`（无活动退出并保留已显示文字、心跳续命、停止立即释放界面、供应商超时也能结算）、`study-streaming.test.ts`。
- **Q1**：`study-reply-jobs.test.js`「进程被强制终止后不会无限等待，也不会重调模型」「图片轮询跨过30秒仍收到回答，临时网络失败不重新提交」。队列没有流，60 秒无活动不适用，由任务时限管。
- **S1**：`study-image-stream.test.ts`（EOF 不算成功且重试不重新生成、取消会关闭供应商读取）、`study-image-stream-client.test.ts`（实时通道中断后取回原结果，不重新提交）；**第 1 批新增** `stream-deadline.test.ts` 两项：带图通道 60 秒无活动退出并保留已显示文字、心跳续命。此前只有纯文字流测过无活动截止。
- **H**：历史只保存最终文字，与投递方式无关。`history-node-evaluation.test.ts`（文字和图片续问都恢复干净的回答）、`on-demand-diagrams-history.test.ts`、`history-practice-forbid.test.ts`。
- **R1**：`text-receipt-integration.test.ts`「receipt SSE/JSON completion replay never reserves, dispatches, or repeats memory writes」「simultaneous requests dispatch once」。
- **Q2**：`study-reply-jobs.test.js`「提交仅派发任务编号，重试同一编号不重复创建；worker只执行一次」、`practice-forbid-transport.test.ts`（重试只重连、不再生成或扣费）。
- **S2**：`study-image-stream.test.ts`「simultaneous stream connections compete for the same atomic claim, never a second provider call」、`on-demand-diagrams-api.test.ts`（完成后重连只取原结果）。

---

## 4. 分批

每批：`npm run verify` 看真实退出码，`git diff --check` 通过，在本节对应批次下写「实施记录」，一批一次本地中文提交。

### 第 0 批：盘点（只读，不改代码）

- 补全附录 A：每个字段在前端哪里设置、文字路径怎么解析、图片路径怎么存和回放、默认值、两条路径的校验差异。
- 确认 compat `ask-claude.js` 与 compat `deepseek-billing.js` 的模型调用部分在生产中确实没有调用路径（routes、consumer、async-jobs 的注入逐一核对）。
- 核实图片任务的保留期（决定 §3.2 旧形状要兼容多久）。
- 跑一次 `verify`，记录基线测试数。
- **完成标准**：附录 A 完整；两条路径的每一处行为差异单独列出，**交用户逐条决定以哪边为准**，不自行统一。

### 第 1 批：安全网

- 按 §3.3 建立回归矩阵：先标出现有测试已覆盖的格子，只补缺的。全部使用离线假模型，不付费。
- 不改生产代码。如果补测试时发现现有 bug，先报告，由用户决定是否插队修。
- **完成标准**：矩阵每格有测试或写明不适用；`verify` 退出 0。

### 第 2 批：统一请求格式（纯文字路径）

- 新增 `shared/studyTurn.ts`（类型、解析、校验）及其单元测试。
- 原生 `study-answer.js` 改为调用 `parseStudyTurnRequest`；前端 `askClaude` 的 SSE / JSON 请求体改用 `buildStudyTurnBody`。
- 注意：图片任务回放也会经过 `study-answer.js` 的解析，所以本批虽然只改文字路径，也会影响图片路径。
- **完成标准**：第 1 批矩阵四列全部通过，且行为不变；用现有浏览器驱动配假模型，跑做题、讲题、聊天主流程（中英各一次）。
- **回退**：本批是单个提交，`git revert` 即可恢复。

### 第 3 批：统一请求格式（图片任务路径）

- `study-jobs.ts` 提交时改用 `parseStudyTurnRequest`，`request_payload` 形状不变（见 §3.2 的调整）。
- 前端图片任务请求体改用 `buildStudyTurnBody`。
- **完成标准**：矩阵四列全部通过；新增测试锁定存储形状、旧版本留下的任务能回放、重试能恢复；浏览器主流程带图各一次。
- **回退**：单个提交。形状不变，新旧版本互读，回退双向安全。

### 第 4 批：只留一份实现（依赖决定 D1）

- 按 D1 收掉重复副本：compat `ask-claude.js` 改为直接转出原生处理器（它的唯一非测试用途是 `study-jobs.ts` 里 `makeAnswer` 的默认值）；compat `deepseek-billing.js` 改为从原生那份导入，不再自带实现（计费辅助函数线上仍在用，不能直接删）。
- 测试从「两个运行时」改为「一个运行时 × 四种投递方式」，覆盖面不减少。
- `AGENTS.md`「模块边界」和 `cloudflare/compat/README.md` 在 D1 确认时已写入过渡说明（第 0 批）；副本收掉后改成最终表述。
- **完成标准**：仓库里同一个学习回合只有一份答案处理器和一份模型调用层；`verify` 退出 0；测试总数的变化逐项说明。

### 第 5 批：统一事件格式，内部数据分通道（开工前另行确认，依赖 D3）

- 文字 SSE 与图片流 / 队列结果使用同一份事件类型：正文增量、思考进度、心跳、图卡、节点评价、记忆操作、结束、错误。
- 服务端解析出节点评价和图描述后，作为**独立事件**下发，正文里不再带内部标签。从根上消除 PR #3 那类泄漏，而不是在每个出口过滤。
- 这是唯一会改变「服务端 → 前端」传输格式的一批，要兼容仍缓存在用户手机上的旧版 PWA，具体方案在第 4 批完成后另写，交用户确认后再开工。
- **2026-10-10 用户决定 D3：方案 B**，具体做法见 `docs/HARNESS_REPLY_PLAN.md`。不改传输格式，改在前端的网络边界（`askClaude`）统一处理原始回答。上面三条是原设想，以那份方案为准；旧版 PWA 兼容问题因此不再存在。

---

## 5. 待用户决定

| 编号 | 问题 | 状态 / Claude 的建议 |
|---|---|---|
| D1 | 哪一份是正本 | **已定（2026-10-10 用户确认）**：以生产实际运行的原生 `cloudflare/api/ai/` 为正本，compat 中重复的部分在第 4 批收掉。`AGENTS.md` 与 `compat/README.md` 已写入过渡说明 |
| D2 | 放进 ROADMAP 的哪个位置 | **已定（2026-10-10 用户确认）**：第 0–1 批排在「按顺序做」第 7 项（F12 第 4 批）之前。**同日补充**：用户撤销 9/26「工程项不自行插队」的规则，产品项已基本完成，第 2 批以后按顺序继续，不再等第 1 批结果定位置；每批仍停下汇报 |
| D3 | （第 5 批前）是否改变给前端的传输格式，以及旧版 PWA 兼容多久 | **已定（2026-10-10 用户确认）：方案 B，不改传输格式**，见 `docs/HARNESS_REPLY_PLAN.md` |
| D4 | 附录 B 列出的四处路径差异，统一时以哪边为准 | **已定（2026-10-10 用户确认）**：全部按附录 B 的建议 |
| D5 | 基线有 7 项测试失败，`verify` 退出 1 | **已定（2026-10-10 用户确认）**：插队小批先修，只改测试，见实施记录「插队批」 |
| D6 | 在哪条线上做。本地 `main` 比 `origin/main` 多 17 个提交，其中有依赖未执行迁移 `supabase_mcp_learning_writes.sql` 的 F12 第 3 批，按「先迁移、后推送」不能整体推送 | **已定（2026-10-10 用户确认）**：继续在本地 `main` 上做。每批只改测试、文档和学习回合代码，以后需要单独发布时挑拣到发布分支 |

---

## 6. 之后另行决定的事（不在本计划内）

| 事项 | 前提 | 说明 |
|---|---|---|
| Vercel AI SDK 替换模型传输层 | 第 4 批完成（只剩一处要换） | 先做隔离试验，专门验证 DeepSeek 思考模式 + 工具调用 + 流式时 `reasoning_content` 的回传；计费、思考进度、心跳、执行凭证仍是我们自己的代码 |
| 画图改成工具调用 | 第 5 批完成 | 改变模型输出协议，需要付费跑 `prompt-eval` 的 16 个画图场景对比，每次运行单独授权 |
| Pi 式三视图分离（界面看到的 / 模型看到的 / 后台存的） | 第 5 批完成 | 参考 Pi `convertToLlm`；把对话云存储白名单、提示词拼装、MCP 学习状态投影收到同一处 |
| 评测自动判分 | 无 | 借 promptfoo 的「断言 + 通过 / 失败」做法，判分复用 `shared/` 里已有的校验；跑模型仍是付费调用 |
| E11 剩余批次（死信消费者） | 用户点名 | 目前暂停；断线恢复与防重复应在 E11 上继续，不另起一套 |
| Cloudflare Agents / Workflows / Think | 确有跨请求持久执行的需求时 | Think 仍处实验预览；接入会在 Supabase、R2 之外再加一层存储，并要改生产配置 |
| FSRS、知识追踪（参考 OATutor 的 BKT） | 产品决定 | 会改变复习日期并需要数据迁移，属于产品项 |
| 联网搜索 | 用户决定排期 | 已登记为 ROADMAP C10（2026-10-10，暂不排期）。在同一个工具调用循环里加搜索工具；第 2–4 批完成后再加更省事 |

---

## 附录 A：学习回合字段清单（第 0 批，2026-10-10）

前端各调用点实际传的选项：

| 调用点 | `phase` | `thinking` | `memoryTools` | `diagramForbid` | `generationKey` |
|---|---|---|---|---|---|
| 做题 [useSolveSession.ts:1064](../src/solve/useSolveSession.ts) | 首轮带图可为 `question_extraction` | 按轮固定 | —— | 练习入口 / 错题重做的答案标签 | `会话 id:最后一条消息 id` |
| 讲题检查 [useExplainSession.ts:560](../src/explain/useExplainSession.ts) | —— | 按轮固定 | `false` | —— | `讲解消息 id:check:调用键` |
| 讲题追问 [useExplainSession.ts:995](../src/explain/useExplainSession.ts) | —— | 按轮固定 | —— | —— | `会话 id:最后一条消息 id` |
| 聊天 [useChatThread.ts:215](../src/chat/useChatThread.ts) | —— | 按轮固定 | —— | —— | `会话 id:最后一条消息 id` |

服务端各字段的处理（「回放」指图片任务执行时，把 payload 当成请求体再交给 `study-answer.js` 解析一次）：

| 字段 | 文字路径 `study-answer.js` | 图片路径提交 `study-jobs.ts` | 图片路径回放 | 差异 |
|---|---|---|---|---|
| `subject` | `CHAT_SUBJECT_KEYS` | 同一常量 | 再解析一次 | 无；写了两份 |
| `mode` | `STUDY_MODE_KEYS`；`batch_check` → 409 | `STUDY_REPLY_MODE_KEYS`；`batch_check` → 400 | 再解析一次 | 见附录 B-1 |
| `modelKey` | 只接受 `"default"`（缺省视为 `"default"`） | 同一规则，另写一份 | 再解析一次 | 无；写了两份 |
| `messages` | `normalizeStudyMessages` + 旧附注包装 | 解析图片引用 → `normalizeStudyMessages`；超过 5.5 MB → 413 | `normalizeStudyMessages` + 旧附注包装 | 无；规范化做两次，已核实幂等 |
| `phase` | 白名单，非 `solve` 拒绝；识题时不思考、不带记忆、无回执 | 同一规则，另写一份 | 再解析一次 | 无；写了两份 |
| `stream` | 有 `true`、无图且非识题 → SSE，否则 JSON | 有 `true`、环境开关 `STUDY_IMAGE_STREAM_ENABLED` 打开且运行在 Worker → 流，否则队列；存为 `deliveryMode` | payload 不带 `stream`，处理器走非流式分支，增量经 `onVisibleDelta` 推出 | 见附录 B-3 |
| `thinking` | 布尔校验 | 布尔校验，另写一份 | 再校验一次 | 无；写了三遍 |
| `memoryTools` | 只能 `false`；布尔校验 | 同上，另写一份 | 再校验一次 | 无；写了三遍 |
| `diagramForbid` | 缺省 → 空；非法 → 视为没有并告警 | 非法 → 不写入 payload 并告警 | 再解析一次 | 无；结果等价，写了两份 |
| `requestKey` | 仅无图、非识题时领取 E11 回执；前端发原始键，服务端哈希 | 不适用：用 `jobId`（前端对 `[账号, "generation", generationKey]` 做 SHA-256） | —— | 两套幂等键，各自合理，不合并 |
| 语言 | 请求头 | 请求头 → `replyLocale` | `replyLocale` → 请求头（缺省中文） | 无；绕了一圈 |
| 学段 | 回答时读账号资料 | 提交时读账号资料并存入 payload | 注入的 `requireUser` 返回 payload 里的学段 | 见附录 B-2 |
| 画图开关 | 环境变量 `DIAGRAM_ENABLED` | —— | 同文字路径 | 无 |
| 学习记忆 | 处理器内读取（文字路径另有预取） | —— | 处理器内读取 | 无 |
| 非法参数的报错 | `UsageHttpError`：状态码 + `reason` + 文案 | `fail()`：状态码 + `reason` + 文案 | —— | 格式等价；校验顺序不同，见附录 B-4 |

## 附录 B：路径差异（D4，2026-10-10 用户确认全部按建议）

| 编号 | 差异 | 影响 | Claude 的建议 |
|---|---|---|---|
| B-1 | `mode: "batch_check"` 在文字入口返回 409（提示改走批量找错题），在图片入口返回 400（模式不合法） | 前端从不这样发，用户看不到 | 统一后按投递方式显式分支，**两边各自保留现有状态码** |
| B-2 | 学段：图片任务用**提交时**的学段，文字请求用**回答时**的学段 | 只有在一个图片任务排队的几分钟内改了学段才会不同 | 保持现状。把学段登记为「服务端上下文」，图片任务提交时快照，这本身是合理的 |
| B-3 | `stream` 在文字路径表示「这次连接用 SSE」，在图片路径表示「想要流式投递」，还受环境开关限制 | 无 | 统一格式里拆成独立的 `delivery`，不再让一个字段承担两种含义 |
| B-4 | 同时有多个非法参数时，两条路径先报哪个错不一样（文字先查 `memoryTools` / `thinking`，图片先查 `subject` / `mode`） | 只影响构造出来的异常请求 | 统一为文字路径的顺序 |

## 实施记录

### 第 0 批（2026-10-10，只读盘点，未改代码）

- **D1、D2 落地**：`AGENTS.md`「模块边界」与 `cloudflare/compat/README.md` 写入过渡说明（学习回合以 `cloudflare/api/ai/` 为正本）；`ROADMAP.md` 把本计划第 0–1 批排在「按顺序做」第 7 项之前。
- **附录 A、B 补全**：发现四处路径差异，都不会产生用户可见变化，交用户确认（D4）。
- **生产调用路径核实**：路由表中 `ask-claude` 只指向原生处理器；队列消费者与 `async-jobs` 对图片任务注入原生 `createAskClaudeHandler`，对练习、卡片注入原生 `callDeepSeek`，对批量找错题注入原生 `callModel`。compat `ask-claude.js` 在线上没有调用路径，只是 `study-jobs.ts` 中 `makeAnswer` 的默认值，另有 7 个测试文件引用。compat `deepseek-billing.js` 的模型调用函数在线上没有调用路径，**计费辅助函数线上仍在用**，已逐函数比对与原生一致（结论已改进 §1.2 和第 4 批）。
- **图片任务时限**：执行最长 15 分钟；成功和已结清的失败任务 24 小时后删除；需要对账的任务存放时间不定（结论已改进 §3.2）。
- **基线验证（`3de56fe`）**：`npm run verify` **实际退出 1**，1994 项测试中 1987 项通过、7 项失败；单独运行四套类型检查和生产构建，都退出 0。7 项失败都与本计划无关，在本批之前就已存在：
  - 6 项测试用 `new URL("../", import.meta.url).pathname` 拼目录，仓库路径含空格（`Claude code`）时会被编码成 `%20`，Vite 和 `readdirSync` 因此找不到文件：`bounce-learning-path`、`bounce-motion`、`explain-format-recovery`、`explain-initial-diagrams`、`solve-practice-forbid`、`motion`。路径不含空格的环境不受影响。
  - 1 项 `chatgpt-worker.test.ts:64` 断言「本发布不含学习写回迁移」。它来自 10-03 独立发布分支 `b19b7f8`；本地 `main` 自 `9eccd29` 合并起，同一测试又在第 13 行加载了这份迁移，所以必然失败。已推送的发布线 `9f3b281` 不加载迁移，不受影响。
- **用户答复（2026-10-10）**：D4 全部按附录 B 的建议；D5 插队修复；D6 继续在本地 `main` 上做。联网搜索登记为 ROADMAP C10，暂不排期。
- 本批文档与 D5 修复在同一次 `verify` 下验证后，分两次本地提交，见下方插队批。

### 插队批：修复基线测试（D5，2026-10-10）

- 6 个测试（`bounce-learning-path`、`bounce-motion`、`explain-format-recovery`、`explain-initial-diagrams`、`solve-practice-forbid`、`motion`）把 `new URL(...).pathname` 改为 `fileURLToPath(new URL(...))`。
- `chatgpt-worker.test.ts` 恢复为合并前完整 main（`e2a5345`）的版本。去掉的两段断言来自独立发布分支 `b19b7f8`：一段断言测试库没有学习写回表（失败点），另一段断言三个新写工具名不存在（前一段失败后没有执行到）。两段都只适用于不含 F12 第 3 批的发布线。
- 只改测试，不改产品代码。`npm run verify` 实际退出 0：2056/2056 项测试通过（原先 7 个文件加载失败，各只计 1 项，修好后它们的子测试都计入了），四套类型检查与构建通过；`git diff --check` 通过。
- 提交：`17609f3`（测试修复）。第 0 批文档另行提交。

### 第 1 批：安全网（2026-10-10）

- **新增 `test/study-turn-matrix.test.ts`（23 项）**，对应 §3.3 的 M1–M3：
  - 字段清单驱动的参数穿透：10 个字段，每个两种取值，各走完四种投递方式。服务端统一使用原生答案处理器，带图任务经过真实的 `study-jobs.ts` 提交、执行和流式推送；模型、数据库、队列都是离线替身。
  - 守卫：解析 `study-answer.js` 的请求体解构和两个处理器里的 `body.*` 读取，新字段必须登记。这是第 2 批前的临时做法；第 2 批把解析集中到 `shared/studyTurn.ts` 后，守卫改为直接对照那里声明的字段表。
  - 内部数据不进正文、非法参数一致、前端四种请求体与语言请求头、图片任务编号稳定。
- **`test/stream-deadline.test.ts` 新增 2 项**：带图流式通道的 60 秒无活动退出和心跳续命。此前只有纯文字流测过。
- **矩阵其余格子**由现有测试覆盖，出处已写进 §3.3。只有 S1 的「60 秒无活动」是缺口，已补上。
- **验证测试本身有效**：在源码里逐个注入 6 种漏接，确认每一种都会让矩阵失败，然后用 git 还原源码。注入的 6 种是：图片任务丢掉 `thinking`；原生处理器不再传画图开关（重现 PR #4）；图片回放把语言写死成中文；服务端新增一个未登记的字段；前端图片请求丢掉 `memoryTools`；图片任务丢掉 `diagramForbid`。
- 第一次 `verify` 测试全过，但测试类型检查报了 1 处（SSE 响应体类型未收窄），修正后重跑：`npm run verify` 实际退出 0，2081/2081 项测试（比基线多 25 项），四套类型检查与构建通过；`git diff --check` 通过。
- **只改测试和文档，不改产品代码。** 发现但未处理：无。
- 同日用户撤销 9/26「工程项不自行插队」规则（见 §5 D2、ROADMAP §3），第 2 批以后按顺序继续，每批仍停下汇报。

### 第 2 批：统一请求格式，纯文字路径（2026-10-10）

- **新增 `shared/studyTurn.ts`**：
  - `STUDY_TURN_BODY_FIELDS`：服务端从学习回合请求体读取的全部 10 个字段。
  - `parseStudyTurnRequest(raw, entry)`：纯函数，白名单由入口传入。`shared` 不能依赖服务端的提示词文件，所以常量仍留在原处。失败时返回状态码、`reason` 和文案键。
  - `buildStudyTurnBody(input, transport)`：前端请求体，键的顺序与原来手写时一致。
- **实现与设计稿（§3.1）的差异**：
  - 消息内容仍由服务端的 `normalizeStudyMessages` 校验（要检查图片格式），解析函数只把它原样带出。
  - 白名单字段的错误文案沿用 `canonicalRequestValue` 的原文。新文件不能写死中文，所以适配函数用同样的值再校验一次，让原函数抛出原来的错误。
  - `stream` 解析为 `wantsStream`（附录 B-3），只表示"客户端希望流式"。
  - 校验顺序固定为附录 B-4 定下的文字路径顺序。
- **原生 `study-answer.js`**：删掉手写的解构和逐项校验，改为 `parseStudyTurnRequest(body, STUDY_TURN_ANSWER_ENTRY)` 加 `throwStudyTurnFailure`；后面原来读 `raw*` 和 `body.requestKey` 的 8 处都改读 `turn.*`。图片任务回放也会经过这段解析。compat 副本未改，留到第 4 批收掉。
- **前端 `askClaude`**：纯文字 SSE 和 JSON 两个请求体改用 `buildStudyTurnBody`。图片任务的请求体按计划留到第 3 批。
- **测试**：
  - 新增 `test/study-turn.test.ts`，共 11 项：默认值、去空格转小写、可选开关、`diagramForbid` 规范化、每类失败的状态码 / `reason` / 文案键、字段失败与 `canonicalRequestValue` 一致、多字段不合法时按顺序报第一个、无迁走模式时按不合法处理、前端请求体键的顺序、前端能发的字段都已声明。
  - 矩阵守卫改为对照 `STUDY_TURN_BODY_FIELDS`。图片提交在第 3 批前仍扫描 `study-jobs.ts`。另新增 1 项：答案处理器不得绕过解析函数直接读取请求体。
- **验证**：
  - `npm run verify` 实际退出 0：2092/2092 项测试（比第 1 批多 11 项），四套类型检查与构建通过；`git diff --check` 通过。
  - 完整应用浏览器检查（本机 `thinking-acceptance` 服务器，模拟接口，1024×768）：做题、聊天、讲题检查在中文、英文下各跑一遍，回答都正常显示。记录下来的请求体字段齐全、顺序与原来一致，语言请求头正确，控制台没有错误。服务端改动不经过这个模拟接口，由矩阵覆盖。
- **用户可见行为不变**；没有迁移、生产配置改动或付费调用。

### 第 3 批：统一请求格式，图片任务路径（2026-10-10）

- **`cloudflare/compat/_lib/study-jobs.ts` 提交处**：删掉手写的 `canonicalRequestValue` ×4、`diagramForbid` 规范化，以及 `thinking` / `memoryTools` / 阶段的逐项校验，改为 `parseStudyTurnRequest(body, STUDY_TURN_IMAGE_ENTRY)` 加 `failStudyTurn`。
  - 白名单仍是 `STUDY_REPLY_MODE_KEYS`，不设迁走模式，所以 `batch_check` 仍返回 400（附录 B-1）。
  - 投递方式改读 `turn.wantsStream`（附录 B-3）。
  - 校验顺序改为与文字路径一致（附录 B-4，D4 已确认）。
  - 现在直接读请求体的只剩 `jobId`、`recoveryProtocol` 两个传输字段。
- **存储形状**：与改动前完全一致，没有加 `schemaVersion`。这与 §3.2 原设计不同，原因写在 §3.2「第 3 批实施时的调整」里。
  - 唯一的差别：客户端显式传 `phase: "default"` 时，旧版本会把它存下来，新版本不存。回放和恢复比较本来都把「没有」当成默认阶段，新测试也覆盖了这种情况。真实前端从不这样发。
- **前端**：`askClaude` 的图片任务请求体改用 `buildStudyTurnBody`。键的顺序不变：没有 `generationKey` 时图片任务编号由请求体哈希得出，顺序变了编号也会变。至此三种请求体都由同一个函数生成。
- **测试**：
  - 新增 `test/study-job-payload-shape.test.ts`，共 4 项：
    - 完整回合与最小回合的存储形状逐键锁定；
    - 照抄旧版本形状写入的任务（含显式默认阶段）回放后，发给模型的请求与新任务一致；
    - 重试能恢复旧版本留下的任务，换了参数的重试仍然等待。
  - 矩阵守卫新增 1 项：图片提交处直接读请求体的只能是传输字段，并且必须调用统一解析。
- **变异验证**：给存储参数加 `schemaVersion` 时，形状测试和「恢复旧任务」测试都失败；让阶段总是被存下时，最小形状测试失败。第一次变异实验时「恢复旧任务」这项没有失败，原因是测试里的旧任务是新代码写的，已改为逐键照抄旧版本的形状。
- **验证**：
  - `npm run verify` 实际退出 0：2097/2097 项测试（比第 2 批多 5 项），四套类型检查与构建通过；`git diff --check` 通过。
  - 完整应用浏览器检查（本机 `node-evaluation` 验收服务器，模拟带图任务的提交和状态查询）：中文、英文下各做一轮文字题，再附一张合成的 1 像素图片续问，走真实的带图任务路径。回答和缩略图都正常显示。提交体的键与顺序与改动前一致（学习回合字段在前，后面是 `jobId`、`recoveryProtocol`、`stream`），没有未模拟的接口，没有内部数据泄漏，控制台没有错误。为了启动这台服务器，临时在 `.claude/launch.json` 加了一条配置，用完已还原。
- 用户可见行为不变；没有迁移、生产配置改动或付费调用。

### 第 4 批：只留一份实现（2026-10-10）

- **compat 三个文件改为适配层**，逻辑全部转到 `cloudflare/api/ai/`：
  - `cloudflare/compat/ask-claude.js`：721 行 → 34 行。`createAskClaudeHandler` 直接创建原生处理器，只补旧入口的默认值（`getSupabaseAdminClient`、`requireAuthenticatedUser`、`env = process.env`）；原有的导出名都保留，都指向原生实现。
  - `cloudflare/compat/_lib/deepseek-billing.js`：1064 行 → 28 行。`export *` 转出原生模块，只有 `callDeepSeek`、`callQwen` 包一层，没有显式传入时从 `process.env` 取凭证和 Qwen 配置。批量找错题、练习、卡片和图片任务处理器照旧从这里导入，拿到的就是原生的计费函数（第 0 批已核实两份逐函数一致）。
  - `cloudflare/compat/_lib/study-request.js`：136 行 → 3 行。两份原本逐字相同，现在只转出。
- **与计划的差异**：
  - 计划只点名前两个文件，`study-request.js` 也是逐字相同的副本，一并收掉。
  - compat 处理器没有直接转出原生处理器，而是包了一层默认值：compat 原来不接受 `env` 参数，一直从 `process.env` 读配置；任务处理器的默认 `makeAnswer` 和测试都依赖这一点。
- **行为变化**（只影响不经过线上 Worker 的 compat 默认路径，线上一律注入原生实现）：
  - compat 默认路径现在具备原生处理器的全部功能，包括学习记忆注入（开关未开时不注入）、思考进度、上下文超长分类。
  - compat 模型调用原来会打的 `[ask-claude] provider …` 错误日志不再出现，日志统一由原生边界负责。
  - 非法 `diagramForbid` 的告警日志改为原生格式。
- **测试**：
  - 新增 `test/compat-adapters.test.ts`，共 6 项：
    - compat 计费模块和消息校验模块转出的就是原生的同一份函数（只有两个带默认值的调用函数例外），导出名单相同；
    - compat 答案模块原有的导出名都由原生实现提供；
    - `callDeepSeek`、`callQwen` 没有显式凭证时读 `process.env`，显式传入的优先；
    - compat 处理器默认用 `process.env`，此外与原生处理器的回答和模型请求完全相同，显式传入的 `env` 整体取代 `process.env`；
    - 三个适配文件的行数有上限，防止逻辑再长回来。
  - 两个变异实验（去掉 `callDeepSeek` 的环境变量默认值、把处理器默认 `env` 改成空对象）都被拦下。
- **测试数变化**：2097 → 2031，删掉 72 项，新增 6 项。删掉的全是同一份代码的重复运行（compat 与原生两个运行时各跑一遍），明细如下：
  - `ask-claude.test.js` 的 Compat 运行时 48 项；
  - `on-demand-diagrams-api.test.ts` 的 compat 运行时 15 项；
  - `practice-forbid-transport.test.ts` 的 legacy 3 项，由 `native-practice-forbid.test.ts` 覆盖；
  - `study-streaming.test.ts` 2 项；
  - `stream-deadline.test.ts`、`question-discovery.test.ts`、`study-timing.test.ts`、`i18n-reply-language.test.ts` 各 1 项。
  - `thinking-mode.test.ts` 的循环在单个测试里，数量不变。
  - `product-mode.test.js` 继续经过 compat 入口测试产品模式，保留，顺带覆盖适配层。
- **规则**：`AGENTS.md`「模块边界」和 `cloudflare/compat/README.md` 的 D1 过渡说明改成最终写法：只有一份实现；compat 同名文件只是适配层，不得再写逻辑；学习回合字段只在 `shared/studyTurn.ts` 定义。
- **验证**：`npm run verify` 实际退出 0：2031/2031 项测试，四套类型检查与构建通过；`git diff --check` 通过。中文字面量基线不需要更新（这三个文件不在基线里）。这一批不改页面，所以没有做浏览器检查。线上受影响的只有一处：批量找错题和图片任务用到的计费辅助函数，现在改由原生模块提供。第 0 批已逐函数核实两份一致；本批又逐行对比了 `reserveTokenUsage`，原生版本把同一段代码抽成 `reservationFromRow`，用同样的参数重算 `usage`，返回值相同。
- 没有迁移、生产配置改动或付费调用。
