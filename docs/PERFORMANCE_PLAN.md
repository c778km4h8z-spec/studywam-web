# 回答速度优化计划（ROADMAP E 线：E8 → E1 → E10 → E3 → E2）

> R1 · 2026-09-18 · 基线：分支 `cloudflare-migration`，HEAD `f25ede2`。
> 写给执行者（Codex / 其他 agent）。**按 §6 分批执行，每批结束停下向用户汇报，等确认后再开始下一批**，一批一次提交。
> 本计划只授权**代码实现和本地验证**。修改线上 Worker 变量、部署、真实付费模型调用、使用真实账号采样，每一次都需要用户单独授权（见 `AGENTS.md`「规划入口与执行规则」）。
> 计划没写清楚的地方停下来问用户，不自行发明产品决定。

---

> **2026-09-25 新增第 2.8 批（ROADMAP E12，排在 F8 之前）**：用户决定把「登录校验改本地验签」「封号、权限、预扣、标记开始合并为一次数据库调用」「打开线上被动计时」一起做；执行细节写在第 2.8 批，执行者照做、不猜。此前取消的正式基线与拍照小测仍然取消，本批靠日常使用被动收集数据，不要求用户手动测试。

> **2026-09-22 状态校准**：继续执行 §6 第 2 批的 2026-09-19 决定：正式大规模基线、拍照小测和记录均取消，计时代码默认关闭。下文原先“先测再做”的安排是历史方案，不构成重新测速或付费调用授权。编译、回归和必要正确性测试继续执行。

## 0. 现状（2026-09-18 代码核对）

| 链路 | 现在 | 是否流式 |
|---|---|---|
| 纯文字做题 / 聊天 / 追问 | `POST /api/ask-claude`（`stream=true`）→ Worker 直接流式转发 DeepSeek | ✅ 流式 |
| 带图的普通回答（做题、讲题追问、聊天） | 提交持久任务 `study_reply_jobs` → `GET /api/study-reply-stream` 直连流（P5，`STUDY_IMAGE_STREAM_ENABLED=1`） | ✅ 流式 |
| **首轮手动带图做题** | 先 `phase=question_extraction` 整次识别题目目录（`shared/questionDiscovery.ts`，不流式，最多 16K token），单题再自动发起第二次教学调用，多题等学生选题 | ❌ 识别阶段整段等待，**两次模型调用** |
| **讲题检查首轮** | `src/explain/useExplainSession.ts` 的 `callExplain(plan.prompt)` 没有传 `onDelta`，整段返回后才显示 | ❌ 不流式 |
| 查找错题、结构化检查 | 队列任务 + 状态轮询 | ❌（产品上就是整批结果，本计划不改） |
| 发送前的本地保存 | 做题普通回合先写本地历史快照（IDB 图片、裁剪、刷新）再发请求 | 在关键路径上 |

已有计时埋点：`shared/studyTiming.ts`（阶段名白名单、只记耗时不记内容）。浏览器端需在 `sessionStorage` 设 `studywam:timing=1` 才开启，输出到 `console.debug`；服务端在 Worker 变量 `STUDY_TIMING_ENABLED=1` 时输出 JSON 到日志。`wrangler.jsonc` **没有配置日志持久化**，目前只能用 `wrangler tail` 实时看。**没有任何真实耗时数据。**

---

## 1. 目标与原则

- 目标：学生点发送后**更快看到第一个字**，带图首轮和讲题首轮尤其明显。
- **先测量，再优化。** E8 补全埋点 → E1 测真实基线 → 按数据决定 E3、E2 做不做、怎么做。E10（讲题首轮流式）结论明确，基线后直接做。
- 每项优化上线后**用同一方法复测**，写出前后对比；没有提升的改动要说明原因，必要时回退。
- 不能为速度牺牲：计费准确（预扣 → 结算、失败不扣量）、任务恢复（断线后找回原任务，不重复调用模型）、题目准确（图片为准规则、选题规则）、账号隔离。

---

## 2. 测量口径（E8 / E1 共用）

每次请求按下列节点记时间（浏览器与服务端各自用本地时钟，**不跨设备相减**；同一 `requestId` 关联）：

| 指标 | 起点 → 终点 | 说明 |
|---|---|---|
| 到首字 | 点击发送 → 浏览器收到第一个可见增量 | 学生感受最直接的指标 |
| 到首个可见帧 | 点击发送 → 首字真正画到屏幕（两帧 RAF 后） | 已有 `first_visible_frame` |
| 到完整结果 | 点击发送 → 最后一个增量 / 完整结果 | |
| 到保存完成 | 点击发送 → 本地保存完成（云同步另计） | |
| 服务端分段 | 读请求体、鉴权、功能判断、预扣、模型首 token、模型结束、结算、任务排队等待 | 大部分已有阶段名 |

场景（E1 每个场景至少 10 次，报告 p50、p95、载荷大小、重试次数）：

1. 纯文字做题首轮；
2. 纯文字追问；
3. 首轮带 1 张图（单题）；
4. 首轮带 1 张图（多题，选题后首答）；
5. 首轮带 2 张图、4 张图；
6. 带图追问；
7. 讲题检查首轮（纯文字 / 带图各一）；
8. 聊天首轮。

---

## 3. E8：补全埋点

在 `STUDY_TIMING_STAGES` 中新增（名字可按代码风格调整，写进实施记录）：

- `send_click`：学生点击发送的时刻（浏览器）。现在浏览器计时从构造请求时才开始，漏掉了发送前的本地保存。
- `context_ready`：请求内容准备完成、即将发出网络请求（浏览器）。`send_click → context_ready` 就是发送前本地工作的耗时（E2 的依据）。
- `request_body_read`：Worker 读完请求体（含图片 base64）的耗时（服务端）。
- `save_complete`：统一的「本地保存完成」（浏览器），做题、讲题、聊天三条路径都要记。
- `extraction_complete`：识别题目阶段结束（浏览器），用于 E3 拆分两次调用的耗时。

同时补一个**采集与汇总工具**（只在本地使用，不上线）：

- 浏览器：计时开启时，事件同时存进内存环形缓冲区（最多 500 条）；开发者工具里调用 `window.__studywamTimingExport()` 导出 JSON、`window.__studywamTimingClear()` 清空缓冲区（两个名字已写进 `docs/perf/BASELINE_RUNBOOK.md`，改名需同步更新该文档）。不写 IndexedDB、不发网络请求、不含内容和用户 ID。
- `scripts/perf/summarize-timing.ts`：读入浏览器导出的 JSON 与 `wrangler tail --format json` 的输出，按场景和 `requestId` 汇总，输出 §2 的 p50 / p95 表格（Markdown）。
- 测试：新阶段名进入白名单；缓冲区上限；导出不含内容字段；汇总脚本对样例数据计算正确。

---

## 4. E1：真实基线（需要授权）

执行前向用户说明并取得授权：

1. **临时**在生产 Worker 设置 `STUDY_TIMING_ENABLED=1`（这是生产配置变更）；测完改回。或者部署一个单独的测试 Worker——二选一由用户决定。
2. 使用**用户本人的测试账号**，场景 §2 共约 80–100 次真实模型调用（会消耗该账号额度，给出预计用量）。
3. 测试图片用用户提供或公开的练习题，不使用其他学生的数据。
4. 运行 `wrangler tail --format json` 采集服务端日志（需要用户的 Cloudflare 登录）。

产出：`docs/PERF_BASELINE_<日期>.md`，内容包括 §2 的表格、测量时的提交号 / Worker 版本、网络环境（如家用 Wi-Fi / 4G）、设备与浏览器、异常与重试。结论部分写明：每条链路最慢的是哪一段、占比多少，并据此给出 E3、E2 做不做的建议——**由用户决定**。

---

## 5. 各项优化

### 5.1 E10：讲题检查首轮改为流式

- `callExplain` 首轮直接调用（`plan.mode === "direct"`）也传入 `onDelta`，与追问一样逐字显示。
- 首轮输出里包含**历史标题**等内部内容（`HISTORY_TITLE_INSTRUCTION`，由 `parsedFeedback` 解析出 `{ text, title }`）：流式显示时必须把标题等内部标记**截留，不显示给学生**，做法参照做题路径「可见增量不含标题 / 评价 / 推理」的现有处理；完整结果到达后仍按现有逻辑解析标题。
- 分段模式（`chunked`，内容放不下时自动拆分）：只对最后一段汇总回答流式显示，前面的分段仍整段等待；分段中途撞限的重规划逻辑不变。
- 带图讲题首轮走持久任务时，同样使用直连流（P5 已有的 `study-reply-stream`），确认任务恢复、停止、失败标记与现有追问一致。
- 测试：首轮流式增量出现、标题不出现在可见文本、完整结果与改动前一致、停止 / 断线 / 重试 / 分段模式不回归。
- 上线后按 §2 场景 7 复测，写出前后对比。

### 5.2 E3：首轮带图少一次模型调用（先评估，再由用户选方案）

问题：首轮手动带图要先整次识别题目目录（不流式），单题还要再调用一次才开始教学。审计认为这是最大的结构性延迟。

**先做评估（需要授权，少量付费调用）**：准备 20–30 张真实作业图（单题、一页多题、跨页、看不清各若干，由用户提供或认可），对下面每个方案测「到首字」和「选题 / 识题是否正确」，写进评估记录，交用户选择：

| 方案 | 做法 | 优点 | 风险 |
|---|---|---|---|
| A 合并为一次 | 首轮直接用教学提示词带图流式回答；提示词要求「图中有多道题时，先只输出题目清单并请学生选择，不开始讲解」；服务端从流开头识别「这是清单」还是「已开始教学」 | 单题只调用一次，首字最快 | 多题判断失误会直接开讲错的题；输出协议要能被可靠识别 |
| B 并行 | 识别与教学同时发起；识别结果是单题就保留教学流，多题就取消教学流 | 单题快；多题判断沿用现有识别器 | 单题之外的情况白花一次调用（计费要能正确退还或记为平台成本） |
| C 维持两次，但识别阶段流式 + 更小预算 | 识别阶段也用直连流，显示「正在找题…」进度，并把 16K 输出上限按真实用量收紧 | 改动最小，准确率不变 | 仍是两次调用，提升有限 |
| D 按学生输入跳过 | 学生在输入框里已写明「第 3 题」或只拍了一题并勾选「只有一题」时，直接进入教学 | 不改模型协议 | 依赖学生操作，覆盖面有限 |

评估必须同时报告：计费（有无多扣或需退还）、任务恢复（断线后是否会重复调用）、选题正确率的变化。**用户选定方案后**，在本节补充实施细节再动手。

### 5.3 E2：发送前的本地工作移出关键路径（按基线决定）

- 只有当基线显示 `send_click → context_ready` 占「到首字」的比例明显（例如 p50 超过 150 ms 或占比超过 10%，以实际数据为准，由用户确认门槛）才做。
- 做法：保留「先写一条可恢复的待发状态」（断电、刷新后能找回这次发送），把历史重建、裁剪、刷新、云同步排队改到请求发出之后在后台完成。
- 测试：发送后立刻刷新 / 关闭页面，待发内容可恢复；后台保存失败有提示；不产生重复消息。

### 5.4 本计划之外（依赖基线结果，另行排期）

E4（图片直连流少一次状态查询）、E5（有边界的并行读取）、E6（模型路由）、E7、E9、E11（幂等与死信），在 E1 基线后按数据重新排序；需要时另写计划。

---

## 6. 分批执行

### 第 1 批：E8 埋点与汇总工具（本地）

§3 全部内容。测试见 §3。不需要授权。

#### 实施记录（2026-09-18，基于 `0c6c516`）

- 第 1 批代码与本地验证完成；第 2 批尚未开始。未 push、未部署、未改线上配置、未使用真实账号或付费模型。
- 新增五个计划节点：`send_click`、`context_ready`、`request_body_read`、`save_complete`、`extraction_complete`。发送起点接入做题 / 讲题 / 聊天；包含做题发送前的保存；失败保存不报完成。Worker 直接回答与图片任务提交从 body 读取之前开始计时，继续共用 Netlify 的请求隔离实现。
- 浏览器显式开启时，事件同时进入最多 500 条的内存缓冲区，可通过 `window.__studywamTimingExport()` 返回可 JSON 序列化的数组，导出后用 `window.__studywamTimingClear()` 清空；白名单重建事件，不包含题目、图片、错误正文、账号或用户 ID，不新增遥测网络请求或持久化。
- `scripts/perf/summarize-timing.ts` 支持浏览器 JSON 与 Wrangler 连续 JSON / NDJSON，按场景与 requestId 输出明细及 nearest-rank p50 / p95、有效样本数。用 spanId 关联 Queue 采用 jobId 前后的事件，不跨端或跨 span 相减。使用与采样口径见 `scripts/perf/README.md`。
- 单图自动教学继承原始点击起点、使用独立请求 span；讲题分段结果不报可见首字，最终反馈接入现有两帧可见性观察。尚未收到完整事件的指标显示缺失，不补零。
- 与计划的差异 / 补充：增加 `request_attempt` 数值事件，记录实际 POST UTF-8 字节数与自动重发次数（不含 GET 轮询）；场景标签及人工重试通过本地 samples 清单关联，不写入学生内容或线上业务协议。Netlify 的 body 已由平台读入，不伪造该段耗时。此批未改变界面布局或文案，因此未执行 1280 / 390 日夜视觉验收；真实端到端性能留待第 2 批授权。
- 验证：定向 17/17（含真实讲题 hook、原有流式与两端 provider 测试）；新增 6 项测试。全量 `npm run verify` **1268/1268**、四套 TypeScript 检查及生产构建通过（退出码 0），`git diff --check` 通过；最终讲题隔离复核另跑 4/4。构建仍有现有大 chunk 提示。
- Git：遵循 `AGENTS.md`「不自动提交或推送」，保留为本地待提交检查点；建议单次中文提交信息：`补齐回答耗时埋点与本地汇总工具`。


### 第 2 批：E1 真实基线（需要授权）

> **2026-09-19 用户决定：不做正式的大规模基线测量。** 多次尝试由 Claude 内置浏览器、Chrome 扩展、Luna、Grok Bot 执行均未跑通，成本超过收益。改为：
> - E10（第 3 批）结论明确，**不等基线直接做**，上线后由用户在日常使用中对比体感；
> - E3 只需判断「首轮带图时识题与讲解两次调用各占多少」：用户在计时开关与 `wrangler tail` 开启时，自己拍 5 道单题发送，Claude 从服务端日志计算两段耗时，写入 `docs/PERF_BASELINE_2026-09-19.md`，据此决定是否做第 4 批；
> - E2（第 5 批）暂缓。`docs/perf/BASELINE_RUNBOOK.md` 保留备用。
>
> **同日再修订：拍照小测也取消，不做任何记录。** E10 照常做；E10 上线后用户按日常体感判断拍照题是否仍慢，如仍慢，E3 默认采用最稳的方案 C（识题阶段流式显示进度 + 收紧输出上限，不改选题逻辑与计费），无需评估测量即可交执行者实施；方案 A / B 需要准确率评估，暂不考虑。计时代码保留在仓库中（默认关闭），以后需要时再用。

按 §4 执行，**操作步骤见 `docs/perf/BASELINE_RUNBOOK.md`**（默认由 Claude 用内置浏览器在用户的 Mac 上执行精简版，汇总在本地完成）。前提：第 1 批已 push 并部署到线上（需用户授权）。执行前先把「要改的线上配置、预计调用次数（精简版约 65 次）和额度、采集方式」发给用户，等授权。产出基线报告后停下，由用户决定 E3、E2 的优先级与门槛。

### 第 2.5 批：深度思考开关与文字流时间预算（2026-09-19 用户决定，Claude 执行）

背景：纯文字首字约 5 秒，大部分是模型思考（`reasoning_effort: high`）；文字流沿用旧同步函数的 26 秒总预算，思考久的复杂题可能被应用自己掐断；文字流没有心跳。

用户决定：

- 提问区加「深度思考」开关，**默认关闭**，按账号记住上次选择。开启 = 现在的思考模式；关闭 = 直接回答。
- 发送时把这一轮的选择记在学生消息上，请求从消息读取；重试重发同一条消息，沿用同一设置。图片任务把它写进任务数据，断线恢复原任务时不变。
- 拍照识题始终不思考；开关只控制之后的教学回答。
- 「查找错题」暂不加开关（切到该模式时开关隐藏）。
- 同时：「聊天」从做题提问框的模式切换里移出，**进入主导航**（做题 / 讲题检查 / 复习 / 我的书架 / 聊天 / 我的，手机底栏与电脑侧栏一致）。

实施记录（2026-09-19，基于 `5ab563e`）：

- 服务端（Worker `study-answer.js`，Netlify 版同步修改以保持两套测试一致）：请求字段 `thinking`（布尔），`false` 时 `thinking: disabled` 且不带 `reasoning_effort`；**不传时保持原来的思考模式**，保证未刷新的旧页面行为不变；非布尔值返回 400 `invalid_thinking`；识题阶段始终关闭。图片任务 `study-jobs.ts` 把 `thinking` 写入任务 payload。
- Worker 纯文字直接流式回答的时间预算改为 `DEEPSEEK_STREAM_TIME_BUDGET_MS = 10 分钟`（非流式、图片任务不变）；`createStudyStreamingBody` 每 15 秒发送 SSE 注释心跳 `: heartbeat`，客户端解析器忽略。
- 前端：`src/ai/thinkingPreference.ts`（账号键 `thinking-mode-v1`，默认关）、`ThinkingToggle`（`role="switch"`，关闭为淡色描边、开启为墨色加粗，不用青 / 朱）。放在做题首页提问框（手机宽度只显示图标）、做题与聊天共用的会话提问框、讲题检查首轮按钮上方与追问区。做题、聊天、讲题（首轮与追问）四处发送都把选择记在消息上并随请求发送。
- 导航：`routeConfig` 把 `chat` 改为主导航并排在「我的书架」之后；去掉「聊天归属做题」的高亮映射；做题首页模式切换只剩「引导做题 / 查找错题」，文字不再折行。
- 测试：新增 7 项（开关对请求的影响、识题始终不思考、非法值、流式预算不受 26 秒限制、非流式预算不变、心跳、按账号记住与按轮次固定）；更新导航与首页渲染的既有断言。`npm run verify` **1306/1306**，类型检查与构建通过；`git diff --check` 通过。完整应用本地验收（合成数据）：1280 日间、390 日 / 夜检查首页提问框、聊天页、侧栏与底栏六项，无横向溢出，开关状态刷新后保留。
- 未 push、未部署。
- 后续影响：学习记忆第 4 批需补测「思考关闭时能否调用记忆工具」。

### 第 2.6 批：图片任务 524 恢复（2026-09-19，Claude 执行）

问题：图片回答的提交、状态查询或实时连接如果遇到 Cloudflare 的 520–524 网关错误（524 = 源站超时），客户端不在可重试列表里，会直接报错；但原任务可能仍在运行或已经完成。

实施：

- `src/ai/imageReplyJob.ts`：可重试状态从 502/503/504 扩展为 `GATEWAY_RETRY_STATUSES`（加 520–524）。提交重试沿用同一 jobId，服务端按原任务接回（`resumed`），不会重新生成或重复扣费；状态查询遇到网关错误按原退避继续查询同一任务。
- 实时连接中断（含 524）时本来就会改为查询原任务，这次补上测试。原来的约定不变：实时连接失败之后如果查询也失败，就停下并提示「原回答状态暂未确认」，等学生主动重试。
- `studyApi.ts`：非 JSON 的 524 页面映射为 `ai_provider_timeout`（与 504 一致，文案「模型响应时间过长，可以重新发送一次」，可重试）。
- 测试 +3：提交与查询各遇到一次 524 后拿到原任务结果、两次提交 jobId 相同；实时连接 524 改为查询；524 HTML 页面的原因映射。`npm run verify` **1309/1309**。
- 未 push、未部署；不涉及数据库。

### 第 3 批：E10 讲题首轮流式（本地；上线需授权）

§5.1 全部内容。本地验证通过后停下；上线（push、部署）由用户授权，上线后复测场景 7。

#### 实施记录（2026-09-19，E10 本地完成）

- 开工时已读取 `a59bda8` 的决定及其后继 `9c3839e` 的同日再修订：直接实现 E10，不执行正式基线或拍照小测；第 4、5 批未开始。
- 首轮 direct 与分段后的 aggregate 传入 `onDelta`。前置分段仍使用完整 JSON 结果，原有上下文超限重规划、子段重拆、汇总重试与批注合并逻辑保留。
- 新增只读增量投影 `src/explain/streamingFeedback.ts`：从未闭合 JSON 中逐步提取 verdict / correct / missed / next 的字符串，处理跨增量转义与 Unicode；沿用现有内部标记过滤。历史标题、JSON 字段名、评分中间值和未校验批注均不进入流式预览。完整原文仍照旧解析标题、得分、批注并写入历史，未修改提示词或最终格式。
- 预览使用独立组件；生成时保留停止入口，手机自动收起题目编辑区。未完成状态与正式反馈分离，不将半截 JSON 当成最终检查结果，不开放基于半截结果的追问或完成操作。新增文案集中在 `src/copy/explainStream.ts`。
- 带图首轮复用现有 submit → `study-reply-stream` → 回执/状态恢复。任务身份固定到原学生消息和调用阶段；图片停止、断线、恢复历史再重试仍查询原任务，即使恢复后辅助上下文不再存在也不会因提示词哈希变化新建首轮任务。分段成功结果在当前会话内缓存，重试不重复已成功的段。
- 首轮停止/断线保留已显示内容，并把基础助手消息标为 `generationStatus: incomplete`；切换上下文前先保存，迟到回调由请求身份隔离。保存失败时提供只保存重试，生成已完成的结果不再调用模型。`App.tsx` 仅增加预览与现有持久化字段透传；无新后端协议、数据库迁移或生产开关。
- 与计划的实现细节补充：首轮协议实际是 JSON，因此使用增量投影，避免直接显示原始 JSON；为与追问一致，扩展现有基础历史消息的 incomplete 标记。没有将前置分段改为流式，也没有提前实现 E3/E2。
- 验证：定向 **49/49**（新增 7 项 E10 测试，覆盖任意拆分、首字早于 done、内部内容截留、最终标题/JSON 一致、图片停止/断线/历史恢复、保存失败、切换隔离；已有分段用例增加 direct/aggregate 流式与 chunk 非流式断言）。`npm run verify` 最终通过 **1275/1275** 测试、4 项 TypeScript 检查和生产构建，真实退出码 **0**；`git diff --check` 通过。
- 完整应用验收：通过 `src/main.tsx` 的真实路由、侧栏/底栏，在本地隔离账号与模拟 SSE 下检查 **1280×844 / 390×844 × 日 / 夜**，每组检查流式中与完成态，共 **8 张截图**；无横向溢出、无页面异常。复现说明和截图见 `docs/perf/e10-screenshots/README.md`。未使用真实账号或调用付费模型，不把该验收当成线上性能改善或真机验收。
- 本批在验证通过后一次本地提交；未 push、未部署、未改生产配置。按同日决定，上线后的体感由用户日常使用确认。


### 第 4 批：E3 评估（需要授权）→ 用户选方案 → 实施

先评估（§5.2），停下交用户选择；选定后补写实施细节，再实施与测试；上线后复测场景 3–5。

#### 实施记录：方案 C（2026-09-19，用户决定「继续做读题提速」，Claude 执行）

按 2026-09-19 的决定直接采用方案 C，不做评估测量；选题逻辑、提示词、计费方式都不变。

- **识题走实时连接**：`study-jobs.ts` 不再把 `question_extraction` 排除在直连流之外（仍受 `STUDY_IMAGE_STREAM_ENABLED` 开关控制，线上已为 `1`）。之前识题要先排进队列，再每 1.5 秒查一次状态；现在提交后直接连 `/api/study-reply-stream`，任务完成立即拿到目录，省掉队列调度和轮询间隔。
  - 服务端识题阶段本来就不推送中间文字（`study-answer.js` 只在默认阶段使用 `onVisibleDelta`），实时通道只发 `start`、心跳、`usage`、`done`。
  - 客户端 `readStudyApiStream` 新增内部选项 `resultOnly`：忽略中间文字，只接受最终结果（避免目录 JSON 出现在界面上）；`askClaude` 在识题阶段打开实时通道时使用它。
  - 断线、网关错误的恢复与普通图片回答完全一样：查询原任务，不重新生成，不重复扣费。服务端返回排队时照旧轮询。
  - 「正在找题」进度沿用原来的 `discovering` 状态，不改界面。
- **收紧输出上限**：`QUESTION_DISCOVERY_MAX_TOKENS` 从 16,384 降到 4,096。识题不开思考、每题目录约 45 token，4K 约可容纳 90 道题；上限越低，额度预留越少，异常时失控输出的最长时间也越短。超出上限仍按原来的「整体失败，请重新发送」处理。
- 测试 +2：服务端识题任务走实时连接、只发最终目录、不开思考、上限不超过新值；客户端识题直连拿目录且不显示中间文字、排队时照旧轮询。原「识题只走排队」断言改为「开关关闭时识题走排队」。`npm run verify` **1311/1311**。
- 未 push、未部署；不涉及数据库。上线后由用户按体感判断拍照题是否仍慢；如仍慢，再考虑方案 A / B（需要准确率评估）。

### 第 2.7 批：调用模型前的准备工作并行（2026-09-19，用户决定「立刻做」，Claude 执行）

用户要求优先提速；换模型测速（需付费）与带图方案 B 暂不做，先做不花钱的并行化。

原来纯文字回答在调用 DeepSeek 前**依次**等待：身份校验（Supabase Auth）→ 封禁检查 → 读产品模式 → 套餐权限 → （记忆，已并行）→ 预扣额度 → 标记开始。

改动：

- **产品模式**与身份校验同时读取（`study-answer.js`，Netlify 版同步修改）；登录失败时丢弃。
- **封禁检查**与身份校验同时进行（`cloudflare/api/supabase.ts` `requireAuthenticatedUser`）：先用令牌里声明的用户 id（`claimedUserId`，不验证签名）发起查询；Supabase 确认的 id 一致才采用，不一致按确认的 id 重新检查；身份无效时报身份错误，不会泄露封禁结果。
- **套餐权限与学习记忆预取**（`study-answer.js`）：同样用声明的 id 和请求里的模式 / 学科 / 阶段，在身份校验的同时开始。确认的 id、规范化后的参数与预取完全一致才采用；否则按原顺序重新执行。预取不写入任何数据：记忆的「最近使用」改为采用后才写（`PromptMemories.markUsed`）。权限拒绝仍在预扣额度之前生效。
- 排队任务（没有令牌）走原顺序，行为不变。

效果：关键路径从「身份 → 封禁 → 产品模式 → 权限 → 预扣 → 标记」变为「max(身份, 封禁, 产品模式 → 权限, 记忆) → 预扣 → 标记」，每次回答少等 2–3 次数据库往返。具体毫秒数取决于 Worker 与 Supabase 之间的延迟，未实测。

仍是顺序的：预扣额度 → 标记开始 → 调用模型。两次写入都关系计费安全，合并需要改数据库函数（改动 SQL，需授权），留作下一步。

测试 +7（`test/answer-prep-parallel.test.ts`）：
- 声明 id 的解析。
- 封禁检查与身份校验同时开始，一致时只查一次。
- 不一致时重查、被封禁照常拒绝、身份无效不泄露封禁结果。
- 身份返回前三项预取都已开始、一致时各执行一次、采用后才写最近使用。
- 不一致时丢弃预取、按确认的 id 重做。
- 预取的权限拒绝在预扣前生效。
- 参数不同时不采用预取。

记忆注入测试改为显式调用 `markUsed`。`npm run verify` **1340/1340**。未 push、未部署。

### 第 2.8 批（ROADMAP E12）：回答前的准备工作压缩到一次数据库往返（2026-09-25 用户决定，排在 F8 之前）

> 本批写给**不参与讨论的执行者**，所以写得很细。**照做，不要猜。** 遇到 §2.8.10 列出的情况，停下来问用户。
> 本批分 a–f 六个小批，**每个小批一次提交，结束后停下汇报**。线上动作（部署、线上 SQL、改 Supabase 设置）每一次都要用户授权，见 §2.8.8。

#### 2.8.0 已定决策（2026-09-25，用户确认）

| 编号 | 决定 |
|---|---|
| S-1 | **登录校验改为在 Worker 本地验证令牌签名**，不再每次请求都访问 Supabase Auth（`auth.getUser`）。 |
| S-2 | **封号检查、套餐权限、预扣额度、标记开始，合并成一次数据库调用。** 封号检查不删除：它变成这次调用里的一次判断，不额外增加等待。 |
| S-3 | **打开线上服务端计时和日志保存**，靠日常使用被动收集数据，**不要求用户手动测试**，也不产生额外付费调用。 |
| S-4 | 本批排在 F8 英文版**之前**。 |
| S-5 | DeepSeek 自身的首字速度暂不处理（E3、E6 等照旧搁置）。 |
| S-6 | 环境事实：Supabase 项目在**新加坡**，当前 **Free 套餐**；Worker 使用 Queues，所以 Cloudflare Workers 是付费套餐。 |

#### 2.8.1 现状：回答前要等的往返（2026-09-25 代码核对，HEAD `4857302`）

**纯文字回答**（`POST /api/ask-claude` → `cloudflare/api/handlers/ask-claude.ts` → `cloudflare/api/ai/study-answer.js`）：

| 顺序 | 做什么 | 代码位置 | 往返 |
|---|---|---|---|
| 1（同时进行） | 登录校验 `client.auth.getUser(token)` | `cloudflare/api/supabase.ts` `requireUserIdentity` | Supabase Auth 1 次 |
| | 封号检查 `account_restrictions` | 同文件 `requireAuthenticatedUser` → `assertAccountActive`（用令牌里声明的 id 提前查） | 数据库 1 次 |
| | 读产品模式 `app_settings`，**然后**查套餐权限（`usage_entitlements` + 预支订单） | `study-answer.js` 约 169–196 行预取；`cloudflare/compat/_lib/feature-access.ts`、`effective-entitlement.ts` | 数据库 2 次（先后） |
| | 读学习记忆（权限 + 记忆列表） | `cloudflare/api/memory/injection.ts` | 数据库 1 次 |
| 2 | 预扣额度 `reserve_provider_token_usage` | `cloudflare/api/ai/deepseek-billing.js` `reserveTokenUsage` | 数据库 1 次 |
| 3 | 标记开始 `mark_deepseek_provider_started` | 同文件 `markTokenProviderStarted` | 数据库 1 次 |
| 4 | 调用 DeepSeek | | |

第 1 轮里最慢的是「产品模式 → 套餐权限」这两次先后查询，所以现在调用模型前**至少要等 4 次往返**。

**带图回答**（持久任务，`cloudflare/api/handlers/async-jobs.ts` → `cloudflare/compat/_lib/study-jobs.ts`）：

- 提交（`submit`，约 770–812 行）：登录校验与封号检查（同时）→ 读产品模式 → 查套餐权限 → 查已有任务 → 写任务。
- 打开流（`stream`，约 1327 行）：登录校验与封号检查 → 读任务。
- 执行（约 1073 行起，调用 `createAskClaudeHandler`）：`requireUser` 里再查一次封号（`assertActive`）→ 读产品模式 → 查套餐权限 → 预扣 → 写任务标记（`onTokenReservation`、`onProviderStarted`）→ 标记开始 → 调用模型。

#### 2.8.2 目标

| 链路 | 改完后 |
|---|---|
| 纯文字 | 本地验签（不联网）→ 学习记忆（1 次，请求一到就开始读）→ **`admit_study_answer`（1 次：账号存在、封号、产品模式、套餐权限、预扣、标记开始）** → DeepSeek |
| 带图提交 | 本地验签 → **`study_access_decision`（1 次）** → 查已有任务 → 写任务 |
| 带图执行 | **`admit_study_answer`（1 次，不标记开始）** → 写任务标记 → 标记开始 → DeepSeek |

纯文字回答从「至少 4 次往返」降到「2 次」（记忆 1 次 + 合并调用 1 次）；没有学习记忆的账号，记忆那一步很快结束。记忆能否也和合并调用同时进行，在 2.8e 看数据后决定（§2.8.8）。

#### 2.8.3 全批通用规则（不得违反）

1. **计费语义不变。** 预扣额、结算、释放、账本状态机（`reserved → provider_started → …`）完全不变。新 SQL 函数只**调用**已有的 `reserve_provider_token_usage`、`mark_deepseek_provider_started`、`resolve_effective_plan_key`，不复制、不修改它们。
2. **封号语义不变。** 被封号的账号，回答请求仍然被立刻拒绝（403 `account_banned`，提示文字与现在相同）。
3. **401 / 403 规则不变。** 只有令牌确实无效或过期才返回 401（前端据此刷新会话）；JWKS 取不到等服务问题**不能**返回 401，要退回 `getUser`。
4. **两个开关，方便回滚**（写在 `wrangler.jsonc` 的 `vars`；线上改变量即可回滚，不用改代码）：
   - `AUTH_LOCAL_JWT`：`"1"` 表示启用本地验签；其他值一律走原来的 `getUser`。
   - `STUDY_ADMISSION_RPC`：`"1"` 表示启用合并调用；其他值一律走原来的逐步流程。
   开关关闭时，行为必须与改动前**完全一致**。现有测试不改断言也要全部通过；用开关关闭的状态跑现有测试即可证明这一点。
5. **防止「先部署、后迁移」的事故**（2026-09-18 发生过）：`STUDY_ADMISSION_RPC="1"` 但数据库里还没有新函数时（PostgREST 返回 `PGRST202`，或错误信息包含 `Could not find the function`），当次请求退回原流程，并且每个 isolate 只打印一次日志 `study_admission_rpc_missing`。**不能**让用户看到错误。
6. **不新增中文字符串字面量。** 新文件的中文字面量必须为 0（`test/i18n-cjk-ratchet.test.ts`）。需要的错误提示一律复用已有的错误构造函数（见 §2.8.6 的错误对照表）。把已有字面量提取成同一文件内的函数时，数量不能增加，跑 `npm run verify` 确认。
7. **不改的文件**：`cloudflare/compat/ask-claude.js`、`cloudflare/compat/_lib/deepseek-billing.js`、`cloudflare/compat/_lib/supabase.js`。它们是旧入口，线上路由不走它们，只有测试引用。线上实际使用的是 `cloudflare/api/ai/study-answer.js`、`cloudflare/api/ai/deepseek-billing.js`、`cloudflare/api/supabase.ts`。
8. 新代码用 TypeScript。`study-answer.js` 是既有 JS 入口，可以在原文件里改；新逻辑放进新的 `.ts` 文件，由它调用。
9. 每个小批：`npm run verify` 退出码为 0、`git diff --check` 通过、测试数只增不减；中文提交信息，不加署名行。

#### 2.8.4 第 2.8a 批：打开线上计时与日志保存（只改配置和汇总工具）

1. `wrangler.jsonc`：
   - `vars` 里加 `"STUDY_TIMING_ENABLED": "1"`。
   - 顶层加：
     ```jsonc
     "observability": {
       "enabled": true,
       "head_sampling_rate": 1,
       "logs": { "enabled": true, "persist": true, "invocation_logs": false },
       "redact_query_string": true
     }
     ```
     这几个字段名已对照 `node_modules/wrangler/config-schema.json`（wrangler 4.131.1）。`invocation_logs: false` 关掉平台自动附带的请求元数据，只保留我们自己打印的计时行；`redact_query_string` 去掉 URL 里的查询参数。执行前用 `npx wrangler deploy --dry-run` 确认配置能通过校验。
2. `shared/studyTiming.ts` 的 `STUDY_TIMING_STAGES` 末尾追加后续小批要用的阶段名：`"verify_token"`、`"auth_get_user"`、`"account_active"`、`"admit_study_answer"`、`"study_access_decision"`。只追加，不改已有的名字。
3. `scripts/perf/summarize-timing.ts` 增加 `--server-only` 模式：
   - 输入：Workers Logs 导出的 JSON，或 `wrangler tail --format json` 的输出（现有的 `parseTimingInput` 已经能解析）。
   - 只取 `runtime === "cloudflare"` 的事件，不需要 `samples.json`。
   - 输出 Markdown 表：按 `stage` 分组，列出次数，以及 `durationMs` 的 p50 / p95 / p99。
   - 另外算两个**总览指标**（同一个 `spanId` 内计算，不跨 span 相减）：
     - **我们的准备时间** = `provider_start` 的 `elapsedMs`（请求进入 Worker 到开始调用 DeepSeek）；
     - **DeepSeek 首字时间** = `provider_first_answer.elapsedMs − provider_start.elapsedMs`。
   - 缺失的值显示「—」，不补 0。补单元测试（用构造的事件，不用真实日志）。
4. `scripts/perf/README.md` 补一节「线上被动采集」，写明以下内容：
   - 数据从 Cloudflare 控制台 → Workers → `studywam-candidate` → Observability 查询，筛选条件 `kind = "study_timing"`；
   - 如何导出或查看；
   - 日志只含阶段名、耗时和随机 requestId，**没有题目、账号或用户 id**；
   - 保留天数以 Cloudflare 官网为准（付费版通常为 7 天），要在保留期内汇总。

   控制台的实际操作步骤由上线后第一次查询的人补进 README。
5. 浏览器端计时保持关闭，不改。
6. 完成标准：`npm run verify` 通过；dry-run 通过；汇总工具有测试。**部署需要用户授权**（§2.8.8 第 1 步）。

#### 2.8.5 第 2.8b 批：登录校验改为本地验签

**原理（给执行者的背景）**：Supabase 可以用非对称密钥（ES256 / RS256）给登录令牌签名，并在 `https://<项目>.supabase.co/auth/v1/.well-known/jwks.json` 公开验证用的公钥（JWKS）。Worker 缓存这份公钥后，就能自己验证令牌的真伪和有效期，不必每次都问 Supabase。**目前项目还在用旧的对称密钥（HS256）**，需要用户在控制台切换（§2.8.8 第 3 步）。切换前，本批代码会自动退回 `getUser`，行为与现在一致，所以本批可以先上线。

**依赖**：把 `jose` 加为直接依赖：

```bash
npm install jose@^6.2.12
```

`jose` 是成熟的 JWT 库，基于 WebCrypto，可以在 Workers 里运行。它已经作为 `@modelcontextprotocol/sdk` 的间接依赖在 lockfile 里，版本 6.2.12。**不要**自己手写签名验证。

**新文件 `cloudflare/api/auth/localJwt.ts`：**

```ts
export type VerifiedUser = {
  id: string;
  email?: string;
  user_metadata: Record<string, unknown>;
  app_metadata: Record<string, unknown>;
};
export type LocalVerifyResult =
  | { kind: "verified"; user: VerifiedUser }
  | { kind: "fallback"; why: "symmetric" | "unknown_kid" | "jwks_unavailable" | "disabled" };
export function localJwtVerifierFor(supabaseUrl: string): { verify(token: string): Promise<LocalVerifyResult> };
```

- 按 `supabaseUrl` 在**模块级**缓存 verifier：同一个 isolate 里的多次请求共用一份 JWKS 缓存。现在每个请求都会新建 Supabase client（`createWorkerSupabaseClient`），所以不能用 `supabase.auth.getClaims()` 自带的缓存，它挂在 client 上。
- JWKS：`createRemoteJWKSet(new URL(\`${base}/auth/v1/.well-known/jwks.json\`), { cacheMaxAge: 600_000, cooldownDuration: 30_000, timeoutDuration: 3_000 })`，其中 `base` 是去掉末尾 `/` 的 `SUPABASE_URL`。
- 先用 `decodeProtectedHeader` 读算法：
  - 读不出算法，或者算法以 `HS` 开头 → 返回 `fallback: "symmetric"`。
  - 其他算法 → 调用 `jwtVerify(token, jwks, { algorithms: ["ES256", "RS256"], issuer: \`${base}/auth/v1\`, audience: "authenticated", clockTolerance: 10 })`。
- 验证通过后，再检查以下条件，任何一条不满足都按**令牌无效**处理（抛出现有的 `invalidSessionError()`，401 `invalid_session`）：
  - `payload.role === "authenticated"`；
  - `sub` 是 UUID；
  - `exp` 存在。
- 错误分类（按 `jose` 的错误 `code` 判断，不要按错误信息判断）：

  | 情况 | 处理 |
  |---|---|
  | `ERR_JWT_EXPIRED`、`ERR_JWS_SIGNATURE_VERIFICATION_FAILED`、`ERR_JWT_CLAIM_VALIDATION_FAILED`、`ERR_JWS_INVALID`、`ERR_JWT_INVALID` | 401 `invalid_session`（令牌确实无效） |
  | `ERR_JWKS_NO_MATCHING_KEY`（`jose` 已按冷却时间自动重取过一次） | `fallback: "unknown_kid"`，交给 `getUser` |
  | `ERR_JWKS_TIMEOUT`、JWKS 网络错误或非 200、`ERR_JOSE_NOT_SUPPORTED`、其他未知错误 | `fallback: "jwks_unavailable"`，交给 `getUser` |

- `VerifiedUser` 从令牌字段映射：`id = sub`、`email`、`user_metadata`（缺失时为 `{}`）、`app_metadata`（缺失时为 `{}`）。服务端目前只用到 `user.id`、`user.email`（`cloudflare/api/mcp/oauth.ts`，严格端点，不走本地验签）、`user.user_metadata?.learning_stage`；2026-09-25 已用 grep 确认。
- 计时：本地验签记 `verify_token`；退回 `getUser` 时记 `auth_get_user`，并打印一行 `auth_local_fallback`，内容只有 `why`，**不打印令牌或用户 id**。

**改 `cloudflare/api/supabase.ts`：**

- 新增 `requireVerifiedUser(request, client, env)`：
  - 没有令牌时抛现有的 401 `auth_required`。
  - `env.AUTH_LOCAL_JWT === "1"` 时先本地验签；拿到 `verified` 就用它，拿到 `fallback` 就调用现有的 `requireUserIdentity`，再用 `toVerifiedUser(user)` 映射成同一形状。
  - 开关关闭时，直接走 `requireUserIdentity`。
  - 身份确认后做封号检查 `assertAccountActive`（记 `account_active`）。走 `getUser` 分支时，保留现有「与身份校验同时进行」的写法。
- `requireAuthenticatedUser` **保持原样**，给严格端点用。
- 把 `invalidSessionError`、`authServiceUnavailableError` 和封号错误导出，供新文件复用。封号错误要从 `assertAccountActive` 里提取成同一文件内的 `accountBannedError(reason)`，字面量数量不能增加。

**哪些端点改用 `requireVerifiedUser`（白名单，只改这些）：**

| 文件 | 说明 |
|---|---|
| `cloudflare/api/handlers/ask-claude.ts` | 纯文字回答 |
| `cloudflare/api/jobs/legacy-runtime.ts` 的 `workerUser` | 改成 `workerUser(request, env)`，`async-jobs.ts` 里 7 处调用一起改；覆盖带图回答、查找错题、出题、生成卡片的提交与状态查询 |
| `cloudflare/api/handlers/check-usage.ts` | |
| `cloudflare/api/handlers/conversations.ts` | |
| `cloudflare/api/handlers/learning-memory.ts` | |
| `cloudflare/api/handlers/cloud-backup.ts` | |
| `cloudflare/api/handlers/wrong-book-images.ts` | |
| `cloudflare/api/handlers/max-learning-insights.ts` | |

**以下严格端点保持 `getUser`（不许改）**：

- `account-status.ts`（注销、导出）；
- `billing-admin.ts` 与 `workerAdmin`（管理员）；
- `community.ts`；
- `manual-payment`、`manual-payment-proof`（付款）；
- `mcp/oauth.ts`（ChatGPT 授权）；
- 以后新增的端点**默认也是严格的**，要加进白名单必须写明理由。

加一个静态测试：读取上面严格端点的源文件，断言它们没有引用 `requireVerifiedUser`。

**语义变化（已知、接受，写进实施记录）**：

- 本地验签看不到「已退出登录」或「已改密码」：旧令牌在白名单端点上最多还能用到过期（Supabase 默认 1 小时）。严格端点不受影响。**不要**在控制台把令牌有效期调长。
- 账号被删除后，旧令牌在白名单端点上最多还能用 1 小时。2.8c 的合并调用会检查账号是否存在；其他白名单端点写库时会因为外键约束失败，属于可接受的边界情况。

**学习阶段要跟着刷新**：本地验签读取的是令牌里的 `user_metadata`，要等令牌刷新后才会更新。

- 在 `src/account/LearningStageSettings.tsx` 的 `save()` 里，`updateUser` 成功后调用 `await supabase.auth.refreshSession()`。刷新失败不报错，只意味着新阶段最迟在下次自动刷新（1 小时内）生效。
- 核对 `src/auth/AuthContext.tsx` 会在 `TOKEN_REFRESHED` 时更新 `accessToken`；如果不会，停下来问。
- 补测试：保存成功后刷新了会话；保存失败时不刷新。

**测试（新文件 `test/local-jwt.test.ts`）**：在测试里用 WebCrypto 生成 ES256 密钥对，导出 JWKS，用 `jose` 的 `SignJWT` 签发令牌，用假的 `fetch` 返回 JWKS。覆盖以下情况：

1. 有效令牌：得到正确的 id、email、`user_metadata`，**`getUser` 调用 0 次**。
2. 以下情况都得到 401 `invalid_session`，且不调用 `getUser`：
   - 过期；
   - issuer 不对；
   - audience 不对；
   - role 是 `anon` 或 `service_role`；
   - 签名被篡改；
   - `sub` 不是 UUID。
3. HS256 令牌 → 调用 `getUser` 一次。
4. 未知 kid → 重取 JWKS 一次，然后退回 `getUser`。
5. JWKS 返回 500 或超时 → 退回 `getUser`，结果不是 401。
6. 连续验证 20 个令牌 → JWKS 只请求 1 次。
7. `AUTH_LOCAL_JWT` 不是 `"1"` → 始终调用 `getUser`。
8. 没有令牌 → 401 `auth_required`。
9. 严格端点的静态测试。
10. `requireVerifiedUser` 在本地验签成功后仍然执行封号检查：被封号时返回 403 `account_banned`。

**完成标准**：

- 开关关闭时，现有测试全部通过。
- 开关打开、令牌是 HS256 时，行为与现在相同。
- 开关打开、令牌是 ES256 时，白名单端点不再调用 `auth.getUser`。
- `wrangler.jsonc` 的 `vars` 里加 `"AUTH_LOCAL_JWT": "1"`。

#### 2.8.6 第 2.8c 批：合并数据库调用（纯文字回答）

**新迁移 `supabase_study_admission.sql`**：新增两个准入函数，不改表，可以重复执行。**2026-09-26 用户补充确认**：前置一致性检查发现，权益周期过期但存在有效首购预支订单时，SQL 提前返回 Free，TypeScript 会采用预支套餐；本迁移同时替换 `resolve_effective_plan_key`，先把过期基础权益降为 Free，再继续检查有效预支订单，保持现有 TypeScript 权限语义。其余既有计费函数不改。旧版本 Worker 不会调用新增的准入函数，但会采用修正后的权益判断；新旧版本可以同时在线。执行者以下面的草稿为准，在 PGlite 测试里跑通；**不要改动函数的判断顺序或返回值含义**。

```sql
-- StudyWAM：回答前的准备合并为一次数据库调用（PERFORMANCE_PLAN 第 2.8c / 2.8d 批）。
-- 只新增函数，不改表、不改已有函数；可重复执行；旧版本 Worker 不调用，可并存。
begin;

-- 判断顺序与原来的 TypeScript 流程一致：账号存在 → 封号 → 产品模式 → 权益行 → 套餐功能。
create or replace function public.study_access_decision(
  p_target_user_id uuid,
  p_feature_plans text[]  -- 允许本模式功能的有效套餐；null 表示该模式不需要功能检查
)
returns table (
  admission text,          -- ok | billing_skipped | account_missing | account_banned | entitlement_missing | feature_locked
  product_mode text,       -- subscriptions | all_free
  ban_reason text,
  effective_plan_key text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text;
  v_mode text;
begin
  if not exists (select 1 from auth.users as u where u.id = p_target_user_id) then
    admission := 'account_missing';
    return next; return;
  end if;

  select r.reason into v_reason
  from public.account_restrictions as r
  where r.user_id = p_target_user_id and r.banned = true;
  if found then
    admission := 'account_banned';
    ban_reason := v_reason;
    return next; return;
  end if;

  -- 与 shared/productMode.ts 一致：只有 {"mode":"all_free"} 视为全免费，其余一律 subscriptions。
  select s.setting_value ->> 'mode' into v_mode
  from public.app_settings as s
  where s.setting_key = 'product_mode';
  product_mode := case when v_mode = 'all_free' then 'all_free' else 'subscriptions' end;

  -- 全免费模式：原流程跳过功能检查和计费（assertStudyModeFeature 与 tokenBillingEnabled）。
  if product_mode = 'all_free' then
    admission := 'billing_skipped';
    return next; return;
  end if;

  -- 原流程：权益行不存在时返回 503 feature_access_unavailable。
  if not exists (select 1 from public.usage_entitlements as e where e.user_id = p_target_user_id) then
    admission := 'entitlement_missing';
    return next; return;
  end if;

  effective_plan_key := public.resolve_effective_plan_key(p_target_user_id);
  if p_feature_plans is not null and not (effective_plan_key = any(p_feature_plans)) then
    admission := 'feature_locked';
    return next; return;
  end if;

  admission := 'ok';
  return next;
end;
$$;

revoke all on function public.study_access_decision(uuid, text[]) from public, anon, authenticated;
grant execute on function public.study_access_decision(uuid, text[]) to service_role;

-- 准入 + 预扣 +（可选）标记开始，在同一个事务里完成。
-- 标记开始失败会抛出异常，整个事务回滚（预扣也撤销），不会留下半截状态。
create or replace function public.admit_study_answer(
  p_target_user_id uuid,
  p_feature_plans text[],
  p_reservation_key text,
  p_requested_model text,
  p_reserved_credits integer,
  p_provider text,
  p_provider_model text,
  p_mark_started boolean
)
returns table (
  admission text,          -- 同上，另加 reservation_rejected
  product_mode text,
  ban_reason text,
  effective_plan_key text,
  ok boolean,
  reservation_key text,
  reserved_credits integer,
  used_topup boolean,
  access_mode text,
  unlocked boolean,
  plan_key text,
  plan_label text,
  quota_limit integer,
  quota_used integer,
  remaining integer,
  topup_balance integer,
  model_usage jsonb,
  period_ends_at timestamptz,
  model_allowed boolean,
  reason text,
  provider_started boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  d record;
  r record;
  m record;
begin
  select * into d from public.study_access_decision(p_target_user_id, p_feature_plans);
  admission := d.admission;
  product_mode := d.product_mode;
  ban_reason := d.ban_reason;
  effective_plan_key := d.effective_plan_key;
  provider_started := false;
  if d.admission <> 'ok' then
    return next; return;
  end if;

  select * into r from public.reserve_provider_token_usage(
    p_target_user_id, p_reservation_key, p_requested_model,
    p_reserved_credits, p_provider, p_provider_model
  );
  ok := r.ok;
  reservation_key := r.reservation_key;
  reserved_credits := r.reserved_credits;
  used_topup := r.used_topup;
  access_mode := r.access_mode;
  unlocked := r.unlocked;
  plan_key := r.plan_key;
  plan_label := r.plan_label;
  quota_limit := r.quota_limit;
  quota_used := r.quota_used;
  remaining := r.remaining;
  topup_balance := r.topup_balance;
  model_usage := r.model_usage;
  period_ends_at := r.period_ends_at;
  model_allowed := r.model_allowed;
  reason := r.reason;

  if not coalesce(r.ok, false) then
    admission := 'reservation_rejected';
    return next; return;
  end if;

  if p_mark_started then
    select * into m from public.mark_deepseek_provider_started(p_target_user_id, r.reservation_key);
    if not coalesce(m.ok, false) or m.status is distinct from 'provider_started' then
      raise exception 'admit_study_answer: provider start marker failed (%)', coalesce(m.reason, m.status, 'unknown');
    end if;
    provider_started := true;
  end if;

  return next;
end;
$$;

revoke all on function public.admit_study_answer(uuid, text[], text, text, integer, text, text, boolean)
  from public, anon, authenticated;
grant execute on function public.admit_study_answer(uuid, text[], text, text, integer, text, text, boolean)
  to service_role;

commit;
```

说明：

- 函数内部引用的列都带了表别名，避免与返回列同名造成 plpgsql 歧义。如果 PGlite 报 `ambiguous`，只加限定名，不改逻辑。
- 套餐与功能的对应表只保留在 TypeScript 的 `PLAN_CATALOG` 里，由 Worker 把「允许的套餐列表」作为参数传入，**SQL 里不复制一份套餐表**。

**新文件 `cloudflare/api/ai/studyAdmission.ts`：**

```ts
/** 允许某学习模式对应功能的有效套餐；该模式不需要功能检查时返回 null。 */
export function featurePlansForMode(mode: string): PlanKey[] | null;
// 实现：feature = featureForStudyMode(mode)；为 null → null；
// 否则 Object.values(PLAN_CATALOG).filter(p => p.features[feature]).map(p => p.key)。

export type Admission =
  | { kind: "admitted"; productMode: "subscriptions"; row: ReservationRow; providerStarted: boolean }
  | { kind: "billing_skipped"; productMode: "all_free" }
  | { kind: "unavailable" };   // 数据库还没有新函数：调用方退回原流程（§2.8.3 第 5 条）

export async function admitStudyAnswer(client, input: {
  userId: string; mode: string; reservationKey: string; requestedModel: string;
  reservedCredits: number; provider: string; providerModel: string; markStarted: boolean;
}): Promise<Admission>;
```

- 被拒绝的情况直接抛出错误。下面是错误对照表，**全部复用已有的错误，不写新的提示文字**：

  | `admission` | 抛出 |
  |---|---|
  | `account_missing` | `invalidSessionError()`（401 `invalid_session`） |
  | `account_banned` | `accountBannedError(ban_reason)`（403 `account_banned`，与 `assertAccountActive` 相同） |
  | `entitlement_missing` | `new FeatureAccessError(503, <feature-access.ts 里现有的同一句提示>, "feature_access_unavailable", feature)` |
  | `feature_locked` | `new FeatureAccessError(403, <现有提示>, "feature_locked", feature)` |
  | `reservation_rejected` | 交给 `deepseek-billing.js` 现有的 `throwTokenUsageAccessError`（额度用完时它会查一次预支订单，只在拒绝时发生，可以接受） |
  | RPC 报错且判定为函数不存在 | 返回 `{ kind: "unavailable" }` |
  | RPC 其他错误 | 交给现有的 `tokenBillingError(error)` |

  提示文字要从 `feature-access.ts` 里提取成导出的常量或函数，字面量数量不能增加。
- `row` 的形状与 `reserveTokenUsage` 读取的 `rpcRow(data)` 相同。在 `deepseek-billing.js` 里把 `reserveTokenUsage` 中「由 row 构造预扣对象」的那段提取成 `reservationFromRow(row, { estimate, pricing, maxTokens, modelKey, productMode, reservationKey })`，两条路径共用，**不复制计算逻辑**。
- 计时记 `admit_study_answer`。

**改 `cloudflare/api/ai/study-answer.js`**（只在 `env.STUDY_ADMISSION_RPC === "1"` 且不是 `unlimitedMode` 时走新流程，否则代码路径完全不变）：

1. 身份：`handlers/ask-claude.ts` 在开关打开时，改用新的 `requireVerifiedIdentity(request, client, env)`。它与 `requireVerifiedUser` 的区别只有一处：**不做封号检查**，因为封号检查已经在合并调用里。这个函数**只允许**在两处使用：这里和 2.8d 的带图提交。加一个静态测试，确认其他文件没有引用它。开关关闭时继续用 `requireVerifiedUser`。
2. 不再提前读产品模式（`productModeLoad`），也不再预取套餐权限（`prefetch.feature`）。**学习记忆的预取保留不变。**
3. 计价配置：新流程在调用合并函数之前就要调用 `tokenPricingForModel`，因为此时还不知道是不是全免费模式。如果它抛错，退回原流程，不要直接返回 500。原流程在全免费模式下不需要计价配置，所以这样做不会改变原有行为。
4. 学习记忆仍然要在预扣之前等待完成，因为预扣的估算包含记忆和工具定义。估算方式不变。
5. 调用 `admitStudyAnswer`，`markStarted` 规则如下：
   - 没有 `onTokenReservation` 且没有 `onProviderStarted` 回调（即纯文字直连）→ `true`；
   - 否则（带图任务）→ `false`。
6. 结果处理：
   - `billing_skipped`：与原来的全免费分支相同（`usage = allFreeEntitlementResult(...)`，走原来的图片数量检查）。
   - `admitted`：用 `reservationFromRow` 构造 `tokenReservation`。已经标记开始时，把状态设为 `"provider_started"`，并**跳过**后面的 `markTokenProviderStarted`。
   - `unavailable`：退回原流程，从读产品模式开始逐步执行。
7. 「额度不足以处理这次输入」、`images_locked`、`image_limit_exceeded` 这几处检查仍放在预扣之后，位置不变。它们都在现有的 `try` 里，出错时 `catch` 会调用 `releaseTokenUsage`。`release_deepseek_token_usage` 允许释放 `provider_started` 状态的记录（`supabase_deepseek_token_billing.sql` 中该函数的 `if ledger.status not in ('reserved', 'provider_started')`），所以即使已经标记开始，也能正确退回额度。
8. 标记开始之后，如果 Worker 在调用 DeepSeek 前崩溃，账本会停在 `provider_started`。这与现在「标记开始 → 调用模型」之间的空窗是同一种情况，不是新风险。

**测试：**

- `test/study-admission-sql.test.ts`（PGlite）：参考 `test/cf-billing-wrapper-sql.test.ts`、`test/subscription-billing-v3.test.js` 的建库方式，加载真实迁移文件，至少包含：
  - `supabase_deepseek_token_billing.sql`；
  - `supabase_provider_token_billing_v2.sql`；
  - `supabase_payment_release_closure.sql`（提供 `resolve_effective_plan_key`）；
  - `consume_subscription_usage` 的最新定义（按现有测试的加载顺序）；
  - 新的 `supabase_study_admission.sql`。

  覆盖以下情况：
  1. 用户不存在。
  2. 被封号：返回封号原因，并且**没有写入账本**。
  3. 全免费模式：没有写入账本。
  4. 没有权益行。
  5. 免费用户请求讲题检查 → `feature_locked`，没有写入账本。
  6. Plus 用户做题 → `ok`；`p_mark_started=true` 时账本状态为 `provider_started`，`false` 时为 `reserved`。
  7. 额度用完 → `reservation_rejected`，原因 `quota_exhausted`。
  8. 同一个 reservation key 调用两次 → 幂等，与 `reserve_provider_token_usage` 的现有行为一致。
  9. 标记开始失败时抛出异常，并且整个事务回滚。
  10. 迁移文件执行两次不报错。
  11. `anon` / `authenticated` 角色没有执行权限。
- **一致性测试** `test/study-admission-parity.test.ts`：用一组权益组合，比较 SQL `resolve_effective_plan_key` + 功能判断的结果，与 TypeScript `loadEffectiveEntitlement` + `assertStudyModeFeature` 的结果，两者必须完全相同。组合包括：
  - 各套餐；
  - 已过期；
  - `unlocked`；
  - 有效与过期的预支订单；
  - 每种学习模式（solve、explain、chat）。

  **一旦发现不一致，停下来报告，不要自行修改任何一边。** 2026-09-26 已按此规则停下，并获得用户确认修复上述过期基础权益 + 有效预支订单的差异；授权范围内的修复见新迁移开头。
- `study-answer` 单元测试（用假的 `client.rpc` / `client.from` 记录调用）：
  1. 纯文字正常回答：在调用 DeepSeek 前，只调用了 `admit_study_answer` 一次和学习记忆的读取；**没有**访问 `account_restrictions`、`app_settings`、`usage_entitlements`，也没有调用 `mark_deepseek_provider_started`。
  2. 每种拒绝情况都返回正确的状态码和原因代码，并且没有调用 DeepSeek。
  3. 全免费模式按原逻辑处理。
  4. 标记开始之后出现 `image_limit_exceeded` → 调用了 `release`。
  5. 函数不存在 → 退回原流程并正常回答。
  6. 开关关闭时，调用顺序与现在完全相同。
- `test/answer-prep-parallel.test.ts`：只修改「套餐权限预取」相关的断言（这部分是本批有意删除的），并在实施记录里逐条说明。其他断言不动。

**完成标准**：以上测试都通过；`wrangler.jsonc` 的 `vars` 里加 `"STUDY_ADMISSION_RPC": "1"`。**上线必须先执行线上迁移，再部署**（§2.8.8）。

#### 2.8.7 第 2.8d 批：带图回答任务

1. **提交**（`study-jobs.ts` `submit`）：开关打开时，改为：
   - 身份用 `requireVerifiedIdentity`；
   - `client.rpc("study_access_decision", { p_target_user_id, p_feature_plans: featurePlansForMode(payload.mode) })`，**一次调用**替代原来的「读产品模式 → 查套餐权限」和封号检查；
   - 拒绝时的错误对照与 §2.8.6 相同；
   - `billing_skipped` 与 `ok` 都允许继续；
   - 函数不存在时退回原流程。
2. **执行**（约 1073 行 `makeAnswer` 的 `requireUser` 闭包）：开关打开时，不再调用 `assertActive`，因为封号检查已经在 `admit_study_answer` 里。`study-answer.js` 按 §2.8.6 第 5 步传 `markStarted=false`，之后的顺序**保持不变**：`onTokenReservation` → `onProviderStarted` → `markTokenProviderStarted` → 调用模型。原代码注释写明了必须先写任务标记、再标记账本，这个约束不能破坏。
3. **打开流**（`stream`）：开关打开时，身份用 `requireVerifiedIdentity`，因为同一个请求里马上会执行任务，封号在执行时由合并调用检查。**状态查询（`status`）**继续用 `requireVerifiedUser`，保留封号检查。
4. 查找错题、出题、生成卡片三类任务，本批**只享受 2.8b 的本地验签**，不做合并。
5. 测试：
   - 提交时只调用 `study_access_decision` 一次；
   - 执行时的调用顺序依次是 `admit_study_answer`（不标记）→ 任务标记 → `mark_deepseek_provider_started` → 模型；
   - 被封号的账号在提交阶段就被拒绝；
   - 提交之后才被封号的账号，在执行阶段被拒绝，并且没有调用模型；
   - 开关关闭时行为与现在相同。

**2.8d 实施记录（2026-09-26，本地完成）**

- 提交与打开流通过 `cloudflare/api/jobs/study-jobs.ts` 的身份适配器接入 `requireVerifiedIdentity`；状态查询仍用 `workerUser` / `requireVerifiedUser`。身份适配器仅用于这两个入口，其他三类任务和严格接口未扩大准入合并范围。
- `studyAdmission.ts` 抽取共享拒绝映射与缺函数日志，新增 `studyAccessDecision`；提交一次 RPC 检查账号、封号、产品模式与套餐。`ok` / `billing_skipped` 放行，缺函数恢复封号、产品模式、套餐检查，其他错误失败关闭。
- `queueRuntimeEnv` 透传已有开关，使 Queue 与请求内流式执行采用一致路径。执行不再重复检查封号，由 `admit_study_answer` 在预扣前重新检查；沿用 2.8c 回调分支的 `markStarted=false`，保存任务预留 → 任务开始 → 账本开始 → 调用模型的顺序未改。失败释放继续调用带执行归属校验的 `release_study_reply_token_usage_if_owner`。
- 新增 TypeScript 测试 15 项：提交调用数、提交时封号、执行前封号、缺函数回退及封号兜底、关闭开关的提交与执行、任务与账本顺序、失败释放、身份适配器与开关透传、六种准入结果映射。既有测试断言未改，无计费算法 / SQL / 用户文案 / 页面修改。
- `npm run verify`：1470 项测试、四套类型检查、生产构建通过（退出码 0）；`git diff --check`、`wrangler deploy --dry-run` 通过（退出码 0）。首次检查发现新增测试的环境类型转换缺少中间 `unknown`，修正后重跑全量通过；没有修改产品行为。既有构建大 chunk 提示保留。没有付费模型调用或线上验收，不据此声称真实提速。
- 与计划的路径适配：现存任务实现位于 `cloudflare/compat/_lib/study-jobs.ts`，原生入口位于 `cloudflare/api/handlers/async-jobs.ts`，身份适配器单独放在既有准入白名单允许的 `cloudflare/api/jobs/study-jobs.ts`；功能与顺序无差异。
- GitHub HTTPS 身份凭据不可用，读取远端仍失败，本批只作本地提交，不对未核实远端变基。没有推送、线上迁移、部署或密钥调整。下一批 2.8e，遵循下方逐步授权与先迁移后部署规则；2.8a 已于 2026-09-25 部署，至少三天的改动前计时积累尚未满足。本批提交标题「性能：合并带图任务准入并保留计费顺序」。

#### 2.8.8 第 2.8e 批：上线顺序、用户授权清单与复测

**每一步都需要用户单独授权**，按顺序执行，不能跳步：

1. **部署 2.8a**（打开计时和日志）。之后照常使用至少 3 天，作为「改动前」的数据。在这 3 天里继续做 2.8b–2.8d 的本地开发。
2. **部署 2.8b**（`AUTH_LOCAL_JWT="1"`）。这时令牌仍然是 HS256，日志里应该看到 `auth_local_fallback` 的 `why=symmetric`，行为与原来相同。
3. **用户在 Supabase 控制台切换签名密钥**（用户本人操作，这属于修改生产安全设置）：Project Settings → JWT Keys → 把旧的 JWT secret 迁移为新的签名密钥体系，生成 ECC（P-256）新密钥，再轮换，让它成为当前密钥。旧密钥会保留为「以前使用过」，已经签发的令牌在过期前仍然有效。**不要撤销旧密钥。**
   - 控制台的具体按钮名称，以操作当天的 Supabase 文档为准。
   - 执行者事先把步骤核对好写给用户。
   - 切换后 1 小时内，所有用户的令牌都会刷新为 ES256；日志里 `verify_token` 应该在几毫秒内完成，`auth_local_fallback` 应该接近 0。
4. **在 Supabase SQL 编辑器执行 `supabase_study_admission.sql`**（线上迁移），然后确认两个函数存在、只有 `service_role` 可以执行。
5. **部署 2.8c + 2.8d**（`STUDY_ADMISSION_RPC="1"`）。
6. 再照常使用至少 3 天，用 `--server-only` 汇总改动前后的数据，写成 `docs/perf/E12_BEFORE_AFTER_<日期>.md`。报告只写各阶段的 p50 / p95 和两个总览指标。
7. **根据数据由用户决定**（执行者不自行决定）：
   - 学习记忆的读取是否也与合并调用同时进行。要做就得用「记忆上限」来估算预扣，会让余额很少的用户单次可用的输出变短；
   - 是否把 Worker 固定放在新加坡附近（Cloudflare 的 Smart Placement 或区域放置）。这会让 Worker 到 DeepSeek 的距离变长；
   - 是否需要更多优化。

**回滚**：在 Cloudflare 控制台把 `AUTH_LOCAL_JWT` 或 `STUDY_ADMISSION_RPC` 改成 `"0"`，就回到原流程。数据库函数不需要删除。

#### 2.8.9 第 2.8f 批：清理（稳定运行两周后，需用户确认）

- 删除两个开关，以及它们保护的旧流程分支（`study-answer.js` 的产品模式预读和套餐权限预取、`study-jobs.ts` 提交里的逐步检查）；同步删除只测旧分支的测试，并在实施记录里列出。
- 函数不存在时退回原流程的逻辑也一并删除。

#### 2.8.10 遇到以下情况，停下来问用户

- 一致性测试发现 SQL 与 TypeScript 判断不一致。
- `jose`、wrangler 配置字段、Supabase 控制台的实际情况与本计划描述不符。
- 需要新增中文字面量，或者需要修改任何提示文字。
- 需要修改预扣额、结算、账本状态，或已有 SQL 函数。
- 现有测试需要修改的断言超出 §2.8.6 列出的范围。
- 发现白名单或严格端点清单以外、还在使用 `getUser` 的回答相关路径。

#### 2.8.11 实施记录

（每个小批结束后在这里追加：做了什么、测试数、与计划的差异、提交号；上线步骤记录授权时间、提交号、Worker 版本号。）

**普通回答关键路径修复（2026-10-22，Albert 在维护模式下单独批准，本地完成）**

- 客户端只让本次 IndexedDB 事务新建的任务直接 POST；既有记录、显式重试、丢失提交回执与冲突都查询同一 jobId。首次提交前完整 active 检查从 3 次降至 1 次，网络返回后的检查保留；本路径读取当前会话的 key，不再扫描全部历史。创建标记只在本次调用内存在，不改恢复记录格式。
- 普通提交并发读取准入与 owned job，保留准入拒绝优先及 notebook 降级恢复例外。答案准备并发读取记忆、notebook、搜索工具与旧准入；完整记忆、notebook、工具定义仍先加入预扣输入。失败关闭、取消、执行归属及账本顺序保持。
- 进度改为单飞后台写入并合并新快照，正文保持 750 ms 节流；成功、模型失败都在最终写入前排空。普通存储错误仍尽力而为，execution_lost 在后续事件或最终排空时阻止旧执行器保存结果及结算。
- 本次跳过计费写入合并：`begin_study_reply_provider` 含取消锁与 attempt 检查，现有参数不能同时保存 reservation 快照。无 SQL 迁移无法安全合并；保留「预扣 → reservation 行写 → job 开始 → ledger 开始 → 模型」。路由读取与 claim 也保留顺序，避免错误通道先抢占任务。
- 验证：新增 7 项边界用例；按源码引用、恢复、计费与进度选取 82 个测试文件，最终 **1041 通过 / 3 失败 / 0 跳过（共 1044 项）**。3 项分别位于 `combined-service-worker`、`study-background-observer-worker`、`study-image-stream-worker`，均因沙箱禁止 `127.0.0.1` 监听而报 `listen EPERM`，未能执行 Worker 集成断言。其余模拟边界及源码断言通过；app/tests/cloudflare 三套独立 `npx tsc -p tsconfig.<项目>.json --noEmit`、CJK ratchet 与 `git diff --check` 通过。首次回归发现旧 abort mock 仍拦截全历史读取，已改为当前会话读取并保留四阶段取消断言，7/7 复验通过。
- 测试使用本地 Node 24；会自动查找环境文件的旧 Vite 测试在排除 `.env*` 与密钥目录的临时源码副本运行，未读取或复制密钥文件。未提交、推送、迁移、部署、访问生产、调用付费模型、修改配置或运行浏览器/build/完整 verify。清单与测试选择口径见 [REPLY_LATENCY_FIX_2026-10-22.md](REPLY_LATENCY_FIX_2026-10-22.md)。
- 收益仅按用户提供的 220–260 ms 跨区往返推算：首次探测约省 **0.55 s**，提交并发约 **0.22–0.26 s**；答案准备依启用的搜索/notebook 可再重叠约 **0.22–0.68 s**（无额外读取时接近 0）；计费合并本次为 **0**。进度每次慢写不再阻塞读取约 **0.22–0.26 s**，但最终排空仍等待，累计首字/总耗时收益需上线后同口径复测，不能直接把各项上限相加。

**Durable 普通回答跳过 Queue 首次执行（2026-10-23，叠加 PR-C，Albert 单独批准，本地完成、默认关闭）**

- 新 durable + stream 在 Cloudflare 下可用 `deliveryMode=durable_stream`；GET stream 原子认领后复用原 worker，直接发送增量并继续保存 progress/response。私有 claimed row 避免重复认领，第二个连接、运行中任务与重连走原 observer；对客户端仍报告 observer，jobId/request_hash、预扣、provider-start、结算/退款与 attempt 围栏保持原协议，无数据库迁移。
- submit 仍发送只有 family/jobId 的 Queue 消息，首次兜底延迟 4 秒；Queue 先赢则 stream 观察，stream 先赢则 Queue 不再生成。状态恢复派发不延迟。浏览器 abort/reader.cancel 只关闭 durable 交付，完整执行、进度排空、保存与结算由 trackExecution/waitUntil 托管；旧图片直连的取消行为保留。
- stream 开始即发空 thinking，provider-start 成功后再发；补上客户端原本缺少的 stream 意图，并把 thinking 转为 running 进度，让 Chat/Explain 同样显示思考状态。复用现有组件与双语文案，不增加文案或展示 reasoning_content；推理正文流留后续单独评估，不混入答案、记忆或账务。
- 开关决定：新增 `STUDY_DURABLE_STREAM_ENABLED`，仅精确值 `1` 开启新任务准入，**默认关闭，未写入 wrangler 或线上配置**。HTTP waitUntil 的断线后存活窗口有限，默认关闭供 Albert 在完整验证与平台寿命评估后决定是否启用；关闭后新任务恢复立即 Queue，已接纳任务仍可按原身份完成。回滚优先关闭开关；回退代码到 PR-C 也能由原 Queue 执行 durable_stream（旧代码仍将 durable 作为 observer，Queue guard 对该标记不拒绝），不需回滚数据库。
- 验证：按指定源码引用选中 62 个测试文件，另补 SQL/计费/围栏/CJK 的 8 个，共 **70 文件、1075 项：1072 通过 / 3 失败 / 0 跳过**。3 项分别为 `combined-service-worker`、`study-background-observer-worker`、`study-image-stream-worker` 的本地 `listen EPERM`，未能验证 workerd 运行行为；新的 18 项 direct、6 项 Queue 与 25 项客户端全部通过，既有 observer/image/wire 27 项通过。app/tests/cloudflare 三套独立 `npx tsc -p tsconfig.<项目>.json --noEmit`、CJK/copy 与 `git diff --check` 通过。
- 验证说明：Node 24 定向运行，旧 Vite 测试放在排除 `.env*`、密钥目录的临时源码副本；首次临时依赖缓存只读导致 10 文件加载失败和 1 文件超时，改用可写临时缓存后全部复验通过；客户端新增测试曾把省略的 stream 键误期望为 false，改为期望 undefined 后 25/25 通过，未修改业务断言。没有读取或复制密钥，未提交、推送、部署、调用生产/付费模型、运行浏览器、build 或完整 verify。清单与完整测试选择方式见 [DURABLE_DIRECT_STREAM_2026-10-22.md](DURABLE_DIRECT_STREAM_2026-10-22.md)。
- 收益为用户提供时序的推算：去掉 2.2–3.1 秒 Queue 等待及最多约 1 秒 observer 可见性等待，首字预计约省 **2–4 秒**，需扣除两条链路不同的鉴权/读取/claim 时间，尚非实测；thinking 在 stream 认领后立即发送，不等模型或 DB 进度写入，发送到指示出现仍受 submit、鉴权与网络影响，不能保证固定 1 秒。
- 剩余风险：未接 stream 的已准入新任务多等 4 秒兜底；Queue 故障仍依赖既有状态恢复重派。waitUntil 不是无限执行保证，平台终止后可能没有完整答案，provider_started 之后不能改由 Queue 重跑，仍按原 stale/needs_reconcile 与账务恢复处理，保留未知 reservation。并发 receipt 恢复仍可能抢占最终结算 epoch，已补测试验证只重放原结果。进度存储维持 best effort，断线重连可能落后至最近快照/最终 receipt；原 512 KB 预览上限保留。真实 workerd 断线寿命、端到端延迟和完整应用视觉尚未验收。

**第 2.8a 批（2026-09-25，Claude 执行，本地完成，未部署）**

- `wrangler.jsonc`：`vars` 加 `STUDY_TIMING_ENABLED="1"`；顶层加 `observability`（`enabled`、`head_sampling_rate: 1`、`logs.persist`、`logs.invocation_logs: false`、`redact_query_string: true`）。`npx wrangler deploy --dry-run` 通过，没有配置警告。
- `shared/studyTiming.ts`：末尾追加 `verify_token`、`auth_get_user`、`account_active`、`admit_study_answer`、`study_access_decision`，已有名字不变。
- `scripts/perf/summarize-timing.ts`：
  - 新增 `--server-only` 模式（`summarizeServerTiming`）：输出两个总览指标（按「直连」和「后台任务」分开；带 `job_claim` 的 span 算作后台任务），以及各阶段的 p50 / p95 / p99。
  - `extractTimingEvents` 改为逐层查找已校验的计时事件，可以读 Workers Logs 的导出格式；`headers`、`body`、`request`、`response` 这几个字段不查找。
  - 新增 `dedupeTimingEvents`，去掉重叠导出里的重复事件。
- `scripts/perf/README.md`：补「线上被动采集」一节。
- 测试：新增 `test/server-timing-summary.test.ts`（3 项）。全量测试从 1375 项增加到 1378 项，`npm run verify` 退出码 0。
- 与计划的差异：总览里额外输出「DeepSeek 完整输出 ms」（开始调用模型到输出结束），便于对照；其余与计划相同。
- **已部署**（§2.8.8 第 1 步，2026-09-25 用户授权）：`main` 提交 `fbcc41b`，Worker 版本 `ec7464ff-373e-4fe7-beac-332b7527e3fa`，Cloudflare 记录时间 `2026-09-25 05:54:46Z`（台北 13:54）。部署前本地与远端跟踪分支一致、工作区干净；部署后 `https://studywam.com/` 返回 HTTP 200，未登录请求 `POST /api/ask-claude` 返回 401。无数据库变更。
- 改动前数据从这时开始积累，至少收集 3 天再部署 2.8b–2.8d。上线后第一次查询时，把控制台的实际操作步骤补进 README。

**第 2.8b 批（2026-09-26，Codex 执行，本地完成，未部署）**

- `jose@^6.2.12` 提升为直接依赖，既有锁定版本不变。新增 `auth/localJwt.ts`：按规范化 Supabase URL 缓存 verifier / JWKS，ES256 / RS256、issuer / audience / role / UUID / exp 校验；无效令牌返回原 401，HS256、未知 kid 与 JWKS 故障回退 `getUser`。公钥缓存 10 分钟、重取冷却 30 秒、超时 3 秒。
- 新增 `requireVerifiedUser`，接入全部指定白名单与 7 处异步任务调用。远程回退仍并行检查封号，确认身份不一致时重查；本地验签成功也检查封号。计时使用 `verify_token` / `auth_get_user` / `account_active`，回退日志只有事件名和 `why`。导出原错误构造函数，提示文案不变。
- `AUTH_LOCAL_JWT="1"` 仅写入待部署的本地配置；未修改线上变量或密钥，没有 SQL 迁移，也没有付费模型调用。
- 学习阶段 `updateUser` 成功后调用 `refreshSession`，刷新失败不覆盖保存成功结果。已核对 `AuthContext`：`TOKEN_REFRESHED` 携带的新 access token 会由 `preserveCurrentUserForSameSession` 采用。
- 验证：新增本地 JWT / 路由边界 24 项、真实组件保存 / 失败 / 刷新失败 3 项，共 27 项；全量 `npm run verify` **1429/1429**、四套 TypeScript 检查与生产构建通过（退出码 0），原有断言未修改，`git diff --check` 与 `wrangler deploy --dry-run` 通过（退出码 0）。既有构建大 chunk 提示仍存在。
- 页面验收：本地模拟 Auth / API、真实完整 App，在 1280×900 / 390×844 × 日夜四组完成「我的 → 学习阶段 → 大学 → 保存」；均显示保存成功，侧栏 / 底栏可见，文档宽度与视口一致。预览首次缺少反馈列表字段导致错误边界出现，补齐测试夹具后四组通过；未据此修改产品组件。此验收不替代真实账号、Supabase 切换密钥或真机验收。
- 与计划的兼容细节：`workerUser` 还被严格的付款和社区接口复用，因此 `env` 为可选参数；无 `env` 时保持原 `requireAuthenticatedUser`，只有计划指定的 7 处异步接口传 `env`。严格接口和 `workerAdmin` 源码不变，静态与运行时测试同时锁定边界。未知 kid 测试在 30 秒冷却后验证重取一次，遵守 `jose` 的节流规则。
- 已接受的语义边界：本地验签无法立刻感知退出登录 / 修改密码 / 删除账号，旧令牌可用至过期（计划所述默认最多 1 小时）；严格端点不受影响，封号仍立即拒绝。未调整令牌有效期。
- 推送状态：本机 GitHub HTTPS 凭据不可用，`git fetch origin main` 报无法读取 Username；未推送，也未对未经本次远端核实的跟踪分支执行变基。
- 下一批：2.8c；按规则先汇报并等待确认。本批提交用标题「性能：登录校验启用本地验签并保留严格接口」定位。

**第 2.8c 批（2026-09-26，Codex 执行，本地完成，未迁移 / 未部署）**

- 新迁移 `supabase_study_admission.sql`：新增 `study_access_decision` / `admit_study_answer`，账号存在、封号、产品模式、功能准入、预扣与可选的开始标记合并为一次事务；复用原有预扣与标记函数，拒绝不写账本、异常整笔回滚、迁移可重复执行，仅 service_role 可调用。
- 用户确认的计划修订：本地真实 SQL 与 TypeScript 对比发现，过期权益行 + 有效 Pro 首购预支订单在 SQL 被判 Free；用户确认后，仅在新迁移里替换 `resolve_effective_plan_key` 的过期分支，降为 Free 后仍检查有效预支订单。未改历史迁移、套餐表、价格、预扣估算、结算或释放算法。144 组组合（Free/Plus/Pro/Max × 周期有效/过期 × unlocked 开/关 × 无/有效/过期预支 × solve/explain/chat）均一致。
- `studyAdmission.ts` 统一套餐参数、RPC、错误与预扣对象构造，套餐清单从 `PLAN_CATALOG` 推导。原 `reserveTokenUsage` 与新路径共用 `reservationFromRow`，复用现有提示文字；准入记 `admit_study_answer`，缺函数日志每个 isolate 一次。
- 纯文字入口启用 `requireVerifiedIdentity`，封号由合并事务检查；成功路径不再预读产品模式 / 套餐权限，不再单独标记开始。记忆预取保留、输入估算仍包含记忆和工具定义；新路径仅在准入通过后更新记忆使用标记。回调存在时保留「任务开始 → 账本开始」顺序，为 2.8d 预留兼容。
- 缺函数 / 计价抛错时恢复原流程并补回封号检查；全免费模式保留原输出上限和图片限制；标记开始后的图片超限仍释放预扣。`STUDY_ADMISSION_RPC="1"` 只写入本地配置，未修改线上开关。
- 全量验证：`npm run verify` **1455/1455** 测试通过，四套类型检查与生产构建通过（退出码 0）；`git diff --check`、Worker `wrangler deploy --dry-run` 通过（退出码 0）。既有大 chunk / SSR 测试警告保留。专项验证新增 26 项：SQL 6 项、144 组一致性 1 项、回答 / 原生入口 / 拒绝 / 回退 / 回调顺序 19 项。`answer-prep-parallel.test.ts` 及其他既有断言全部未改；旧流程在开关关闭时仍走原调用顺序。无页面修改，本批不涉及视觉或真机验收。
- 线上步骤：先经授权执行 `supabase_study_admission.sql`（在既有 payment_release_closure、provider_token_billing_v2、subscription_billing_v3 之后，包括已确认的 SQL 权限修正），再从已推送 main 部署。关闭 `STUDY_ADMISSION_RPC` 只恢复 Worker 旧流程，不撤销已确认的 SQL 权限修正。原 Worker 可继续运行；本地通过不代表线上迁移完成或真实提速已验证。
- GitHub HTTPS 凭据仍不可用，本轮读取远端失败；尚未推送，不对未经本轮核实的远端执行变基。下一批为 2.8d，按规则本批汇报后等待确认。本批提交标题「性能：合并纯文字回答准入并修复预支权益判断」。



### 2026-10-22 延迟排查 PR-B：Worker 就近 Supabase（Smart Placement）

**依据**：10-20 线上计时日志里，回答前每次串行 Supabase 调用约 0.22–0.26 秒；区域统计显示中国用户落在 LAX（101 次）和 AMS，Supabase 在新加坡 ap-southeast-1。
**实施记录**：`wrangler.jsonc` 加 `"placement": { "mode": "smart" }`；`test/wrangler-production-parity.test.ts` 新增 1 条测试，确认生产配置生成脚本整份保留 placement、不把只在后台设置的开关写进文件（部署命令带 `--keep-vars`，后台的 HISTORY_SEARCH_ENABLED、STUDY_RECORDS_STORE、LEARNING_MEMORY_STORE 不受影响）。`wrangler deploy --dry-run` 通过。
**与计划的差异**：没用固定地区 `aws:ap-southeast-1`：D1 `STUDY_DB` 在北美东部（ENAM、未开读副本），固定到新加坡会让对话保存、记忆读写变慢；Smart Placement 按实测耗时选机房。只影响 fetch 处理，队列消费者（现在的回答执行器）、定时任务、Durable Object 不变。回滚：删掉这一段再部署。

### 第 5 批：E2（视基线而定）

§5.3。基线不支持时跳过，并在本文件记录原因。

每批的实施记录写在本文件对应小节下，并更新 `docs/ROADMAP.md` E 线状态。

---

### 队友后台回合队列延迟修复（2026-10-22，维护授权）

实施清单（先调查、后实现）：

- `cloudflare/api/teammates/roundService.ts`：队列入口的任务端口只立即查询一次状态，未完成即归还消费者；共享端口默认仍以 30 秒时间片轮询，Durable Object 房间不变。每次服务调用仍有 10 秒超时。
- `cloudflare/api/teammates/roundRunner.ts`：未完成子任务以 2 秒延迟续跑，保留忙碌及瞬态错误退避；使用已持久化的 turn/private ask 起始时间限制等待为 30 分钟（覆盖 12 分钟执行和 15 分钟孤儿恢复窗口）。到期仍先尝试接收已完成结果，只有仍需等待时失败收口，不改子任务计费或宣称退款。
- 复用规则：`nextStep` 与 `replyTaskBody` 保留原任务 ID/请求；提交处理器按账号和 ID 重连，不新增子任务。无需迁移、界面文案或生产配置变化。
- 验收：假时钟复现共享轮询耗时 30 秒；实际队列端口运行一步无 pause、只查一次并延迟入队；新端口重跑接收同一任务结果；卡住、瞬态失败及忙碌在持久上限后不再入队，私问亦覆盖。
- 本批测试范围：`test/teammate-round-service.test.ts`、`test/teammate-round-runner.test.ts`、现有 teammate round 系列、`test/multiplayer-room-core.test.ts`、`test/multiplayer-room-object.test.ts`、`test/multiplayer-rooms.test.ts`；源码引用搜索发现的相关测试一并运行；`npx tsc -p tsconfig.cloudflare.json --noEmit` 与 `npx tsc -p tsconfig.tests.json --noEmit`。禁止完整 verify、构建、浏览器、生产网络、读取密钥和提交/推送/部署。

实施记录（2026-10-22）：队列端口改为单次状态查询，未完成或状态查询暂不可用时 2 秒后续跑；提交抛出的瞬态错误仍等 5 秒，忙碌仍等 20 秒。以持久化的回合或私问起始时间限制等待 30 分钟，到期先查已完成结果，再以 `study_job_interrupted` 收口；共享端口保持 30 秒轮询。假时钟确认原共享轮询耗时 30,000ms，队列轮询等待为 0ms；新端口重跑复用同一请求及子任务，并保存完成结果。单次提交/状态服务调用仍可能各耗时至 10 秒，队列投递延迟也仍受平台调度影响。

验证：两份定向测试 20/20，CJK 检查 3/3；另跑 29 份现有 teammate/multiplayer/queue 测试文件，28 份通过，`test/multiplayer-client.test.ts` 的 6 项组件测试因 Vite 对共享只读 `node_modules/.vite/deps` 执行 rmdir 报 EROFS（单独诊断 23 通过 / 6 失败），未修改无关配置或测试。Cloudflare/tests 两套独立类型检查与 `git diff --check` 通过。默认 PATH 为 Node 20 的首次命令在测试启动前退出，随后使用本机 `/workspace/tools/node-v24.21.0-linux-x64/bin/node`（24.21.0）。无清单差异；新增 30 分钟父回合等待上限不取消子任务，也不改变其计费，极端恢复延迟仍需上线后观察。未提交、推送、部署或访问生产；完整 verify、构建和浏览器未运行。

### durable provider 开始合并 RPC（2026-10-23，Albert 维护特批）

实施清单（调查后、实现前）：

- 新增根目录 `supabase_study_reply_provider_start.sql`，只定义新函数及 service_role 授权。事务内依序写任务预留、调用 `begin_study_reply_provider`、调用 `mark_deepseek_provider_started`；预留写入复刻 `updateOwnedJob` 的 id / attempt_count / running 围栏并增加 user_id 校验。取消时返回任务、不开始账本；空任务结果映射 execution_lost。不得修改旧 SQL、表、索引、数据或权限策略。
- 新增 `cloudflare/api/ai/studyProviderStart.ts`；仅 durable、有预留且尚未 provider_started 的任务尝试合并。通过 `study-answer.js` 新可选回调接入，`study-jobs.ts` 提供任务与 payload 快照、接收返回任务并保持取消与 thinking 行为。缺函数按 isolate 缓存并回退原三步；其他路径、结算与退款保持。计费结果校验复用 `deepseek-billing.js` 原逻辑，时间白名单追加 provider_start_combined。
- 验收：假 Supabase 覆盖一次合并替代三步、缺函数及缓存、围栏失败、账本错误、取消、非 durable / 无预留 / 已开始不合并，以及纯新增迁移静态约束；搜索源码引用并运行相关测试。
- 本批验证范围：新增 `test/study-provider-start.test.ts`，既有 `test/study-background-jobs.test.ts`、`test/study-admission-jobs.test.ts`、`test/study-admission-answer.test.ts`、`test/answer-prep-parallel.test.ts`、`test/study-timing.test.ts`、`test/compat-adapters.test.ts` 以及源码引用搜索发现的直接相关测试；`npx tsc -p tsconfig.cloudflare.json --noEmit`、`npx tsc -p tsconfig.tests.json --noEmit` 与 `git diff --check`。禁止提交、推送、部署、生产网络、密钥文件、完整 verify、构建和浏览器。
- 迁移须由用户单独授权执行后才能获得单次往返收益；未迁移时安全回退，未对生产执行任何操作。

实施记录（2026-10-23）：新增纯增量 `supabase_study_reply_provider_start.sql`。新 RPC 在同一事务内按围栏写任务预留、调用既有 `begin_study_reply_provider`、调用既有 `mark_deepseek_provider_started`；取消返回任务而不开始账本，失去任务所有权返回空结果，账本拒绝或异常回滚此前写入。Worker 在 durable 纯文字、有预留且尚未开始时调用一次合并 RPC；缺函数（PGRST202、指向新函数的 42883 或 HTTP 404）在当前 isolate 缓存并走原三步，其余错误沿用计费错误与诊断。账本结果由从旧标记函数抽出的同一校验函数检查；任务与 payload 快照、取消和 thinking 行为保留。图片、队友、非 durable、无预留、已开始均继续原路径。合并调用不自动重试：旧 `begin_study_reply_provider` 对已开始任务拒绝重放，响应丢失后再次调用不能安全辨别是否已提交；失败后仍由既有任务恢复和计费路径处理。缺函数缓存要等 isolate 重建才会重新探测迁移。与清单的差异：按要求明确让图片和队友维持原路径，未修改其他 SQL 或生产配置。

验证：新增 `test/study-provider-start.test.ts` 9/9；`test/study-background-jobs-sql.test.ts` 18/18（PGlite 确认成功顺序、权限、取消、围栏、账本拒绝与异常的事务回滚）；`test/study-background-jobs.test.ts` 25/25、`test/study-admission-jobs.test.ts` 16/16；另四份源码引用回归 `study-send-recovery` 9/9、`study-durable-direct-stream` 18/18、`history-search` 13/13、`text-receipt-integration` 12/12。主 agent 同时跑 42 份相关回归 450/450；合计去重 50 份测试文件 570/570。两套独立 TypeScript 检查（Cloudflare、tests）与 `git diff --check` 通过。测试使用 Node 24 `--test-isolation=none`，避免该环境默认隔离只报文件通过而未执行用例。未运行完整 verify、构建、浏览器；未读取密钥、访问生产、执行线上迁移或提交推送部署。上线前需先由用户授权执行本次新迁移并核对函数授权，否则只能得到安全回退而无往返收益。

## 7. 与其他计划的关系

- **学习记忆（`docs/LEARNING_MEMORY_PLAN.md`）**：记忆第 0–3 批可与本计划第 1–2 批并行（互不修改同一链路）。记忆**第 4 批（回答中调用记忆工具）要等本计划第 3、4 批完成**后再做，工具调用只在改完后的流式链路上实现一次。记忆注入会增加约 2,000 输入 token，第 2 批基线应在记忆注入上线**之前**测，记忆上线后补测一次，看首字延迟的变化。
- **App 拆分（`docs/APP_SPLIT_PLAN.md`）A1**：公式编辑器按需加载改善的是首屏加载，不是回答速度，与本计划独立；两者都不要同时改 `src/App.tsx` 的同一区域。
- **Netlify 退役（D4）**：`netlify/functions/_lib/study-jobs.ts` 仍被 Worker 复用；本计划改动服务端时两边保持一致。

---

## 8. 验收标准

- 基线报告存在，且每项上线的优化都有同口径的前后对比。
- 讲题首轮逐字显示，学生看不到内部标题等标记。
- 首轮带图的方案经用户选定，选题正确率不低于改动前（以评估样本为准）。
- 计费、任务恢复、停止、断线重试、账号隔离不回归；`npm run verify` 通过，测试数只增不减。
