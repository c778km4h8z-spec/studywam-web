# 学习回合回答通道 · 方案（HARNESS_PLAN 第 5 批）

> R1 · 2026-10-10 · 基线：本地 `main` `beb114f`（HARNESS_PLAN 第 0–4 批已完成）。
> 写给执行者。**状态：已完成（2026-10-11）。** 5a / 5b 经 PR #5（`592afc6`）、5c / 5d 经 PR #6（`3c5cc0e`）合并进 `main`，已自动上线。2026-10-11 Claude 复核：本机 `npm run verify` 实际退出 0（2382/2382）、边界守卫在位、本机完整应用做题与聊天正常。遗留：两套图卡规则待统一（D3-2）。
> 按 §4 分批执行，每批结束停下汇报。不含数据库迁移、生产开关、付费调用、推送或部署。

---

## 0. 要解决什么

模型的回答里夹着三种**内部数据**：节点评价 `<node-evaluation>{…}</node-evaluation>`、示意图描述 `<diagram>{…}</diagram>`、「已正确待确认」标记 `<已正确待确认/>`。这些原始文本一路送到前端，再由**各个 hook 各自**变成学生看到的内容。

PR #3（节点内部元数据泄露）之所以要逐个出口修补，根源就在这里：做题、聊天、讲题追问三个 hook，流式显示、中途停止的快照、出错时保留的半截回答、完成后的解析，各写了一遍"原始文本 → 显示"，漏掉一处就会泄露。

第 5 批的目标：**整个前端只有一个地方会接触原始文本**，hook 和页面拿到的永远是已经分好的显示文字、图卡和节点评价。

## 1. 现状（2026-10-10 核实）

**存储和发给模型的上下文已经是结构化的，问题只在"收到回答 → 存进状态"这一段。**

- 消息里分开存着 `displayText`（干净的正文）、`diagrams`（带插入位置的图卡）、`evaluation`（节点评价）。
- 续问时由 `src/solve/evaluationMarker.ts` 的 `requestContentFor` 按这些字段把标记拼回去发给模型。模型要靠历史里的标记才能稳定地继续输出标记，这一点不变。
- 渲染组件 `src/ui/DiagramText.tsx` 从文字和已存的图卡还原出图片段，正在生成的半张图显示"正在画"占位。

**"原始文本 → 显示"这一步现在有三份写法：**

| hook | 流式过程中 | 完成时 | 停止 / 出错时的半截回答 |
|---|---|---|---|
| 做题 `useSolveSession` | `visibleStudyAnswer` + `projectDiagramMessage`（带学生原文和练习答案过滤） | `parseSolveReply` 取出节点评价 | 由保留的 `displayText` 和图卡还原 |
| 聊天 `useChatThread` | 只做 `stripNodeEvaluationText`，图卡交给渲染组件现场解析 | `projectDiagramMessage(visibleStudyAnswer(…))` | `stripNodeEvaluationText` |
| 讲题追问 `useExplainSession` | 同聊天 | 同聊天，学生原文另拼讲题内容 | 同聊天 |

讲题检查首轮（结构化 JSON 反馈，`src/explain/streamingFeedback.ts`）和识题（只取最终目录）是另外两种回答格式，不在本方案范围内。

**传输协议**：

- 纯文字 SSE 的事件是 `start`、`thinking`、`delta`、`usage`、`memory`、`done`、`error`；图片流的 `done` 另带完整 `result`，学习记忆的操作放在 `result` 里，没有单独的 `memory` 事件。
- 前端读流时会忽略不认识的事件（`src/ai/studyApi.ts` 的注释写明是为将来的元数据事件预留）。学习记忆的 `memory` 事件就是"内部数据单独一条通道"的现成先例。

**旧版前端会存活多久**：PWA 当前采用 `skipWaiting: true` / `clientsClaim: false`：新 worker 自动激活，已打开页面仍由旧 controller 控制，健康会话运行中发现更新仍由横幅确认。2026-10-28 的[恢复修复](PWA_ROLLBACK_REFRESH_FIX.md)在 HTML 内联入口中恢复启动时已有 waiting 或已激活的新 worker，并在普通刷新时等待本次检查发现的更新激活；受 SW 控制的页面遇到构建资源加载失败时也可有界恢复。即使历史缓存 HTML 没有内联入口，只要浏览器发现并安装本次新 SW，它也会自动激活，后续导航或刷新可使用新 SW 的预缓存；旧 HTML 本身无法追溯改写，发现和安装也没有固定期限，因此仍不能承诺旧客户端的淘汰时间。Android 的网页 UI 打包在 APK 内，网页发布不会替换旧 APK 的前端代码，需下次打包更新。对方案 B 没有影响。

## 2. 两种做法

### 方案 A：服务端分通道（改传输格式）

- 服务端用同一套投影函数，把原始回答拆成干净的 `delta` 和新事件（如 `evaluation`、`diagram`），前端直接收结构化数据。
- 旧版前端仍然要原样的带标记文本，所以必须**协商协议版本**：新前端在请求里带一个新字段（如 `replyProtocol: 2`，要登记进 `shared/studyTurn.ts` 和矩阵）。带图任务的状态查询和流式推送是 GET 请求，要在读取时按请求头投影。
- **好处**：投影只在服务端一处，以后出现第二个客户端（原生 App 自带界面、第三方接入）可以直接用。
- **代价**：
  - 新旧两套协议要一直并存。按现在的 PWA 更新方式，停掉旧协议没有可以预期的时间。
  - 半张图的"正在画"状态要设计新的事件语义。
  - 服务端测试量加倍。

### 方案 B：在前端的网络边界分通道（不改传输格式）——推荐

- `askClaude`（`src/ai/studyApi.ts`）成为前端**唯一**接触原始文本的地方。它用一个共用的**教学回答投影器**处理增量：
  - 流式过程中交给 hook 的是 `onReply(快照)`：显示文字 + 图卡（含"正在画"占位），不含任何内部数据；
  - 完成时返回 `{ displayText, diagrams, evaluation?, replyKind }`。
- hook 只负责展示和保存，不再导入 `nodeEvaluationText`、`solveReply`、`studyAnswerText` 这些原始文本工具。由守卫测试保证；历史模块读旧记录、`evaluationMarker.ts` 拼模型上下文这两处除外。
- **好处**：
  - 服务端和传输格式完全不变，旧版 PWA 不受任何影响，不需要新字段、不需要协商、没有淘汰时间问题；
  - 投影器放在 `shared/`，以后真有第二个客户端，挪到服务端也只是换个调用位置。
- **代价**：原始文本仍然经过网络到达浏览器。这是学生自己的数据，不是安全边界；泄露问题只发生在显示和保存环节，而这两个环节都在边界之后。

**推荐 B**：它直接解决 PR #3 那类问题的根源（多处各自处理原始文本），而且没有 A 那种"两套协议并存、停不掉旧的"长期负担。等真的出现第二个客户端，再评估是否把投影器挪到服务端（即方案 A）。

## 3. 不做

- 不改提示词，不改模型输出协议（模型照旧在正文里写标记）。
- 不改服务端、不改传输格式、不改存储格式，不迁移历史记录。
- 讲题检查首轮的结构化反馈、识题目录，本方案不动。
- 不改续问时拼回标记的规则。

## 4. 分批（按方案 B）

### 5a：统一流式事件的类型定义（不改传输内容）

- 新增 `shared/studyStreamEvents.ts`：事件名和各事件数据的类型，以及编码 / 解码函数。纯文字 SSE（`shared/studyStreaming.ts`）、图片流（`shared/studyJobStream.ts`）、前端读流（`readStudyApiStream`）都改用它。
- 用逐字节对比测试锁定现有的传输内容：改动前后，同样的输入产生完全相同的 SSE 字节。
- 图片流把记忆操作放在 `result` 里、文字流单独发 `memory` 事件，这个差异只登记、不改。

### 5b：教学回答投影器，先接做题

- 新增 `shared/teachingReply.ts`：`createTeachingReplyProjector({ student, forbid?, expectedTargetMessageId?, evaluation })`，把现在做题 hook 里的 `visibleStudyAnswer` + `projectDiagramMessage` + `parseSolveReply` 收到一处，提供 `push(增量) → 快照`、`finish() → 最终结果`、`snapshotForStop()`。
- `askClaude` 新增 `onReply`，内部用投影器；为兼容尚未迁移的 hook，旧的 `onDelta` 暂时保留。
- 做题 hook 改用 `onReply` 和结构化结果，删掉自己的投影代码。
- **证明行为不变**：用现有做题 hook 的投影写法作参照，对一批夹具回答（含节点评价、示意图、练习答案过滤、半截标记、停止）在每一个切分位置比较：显示文字、图卡、节点评价、保存的记录完全相同。

### 5c：聊天与讲题追问改用投影器

- 两个 hook 改用 `onReply`，删掉各自的 `stripNodeEvaluationText` 流式处理和完成时的投影。聊天和讲题追问不解析节点评价（与现在一致）。
- 预计学生看不出变化：流式过程中的图卡现在由渲染组件现场解析，改用投影器后结果应该相同。**这一点用逐块对比测试证实；如果发现任何可见差异，先停下报告，由用户决定。**
- 迁移完成后删掉 `askClaude` 的旧 `onDelta` 路径。

### 5d：守卫与收尾

- 守卫测试：`src/` 下除历史模块、`evaluationMarker.ts` 和 `src/ai/` 以外，不得导入原始文本工具。
- 矩阵 M2 扩展：四种投递方式下，`askClaude` 交给 hook 的每个快照和最终结果都不含内部标记。
- 每批完成标准：`npm run verify` 实际退出 0；在带侧栏 / 底栏的完整应用里，做题、聊天、讲题追问按 1280 / 390 × 日 / 夜 × 中 / 英检查，覆盖流式显示、画图占位、中途停止、历史重开后续问。

## 5. 待用户决定（D3）

| 编号 | 问题 | Claude 的建议 |
|---|---|---|
| D3-1 | 采用方案 A（服务端分通道）还是方案 B（前端网络边界分通道） | **已定（2026-10-10 用户确认）：方案 B**。A 留到出现第二个客户端时再评估 |
| D3-2 | 5c 若发现聊天或讲题追问的流式显示有可见差异，以哪边为准 | **已定（2026-10-11 用户确认）：清理内部文字标记，保留现有图卡显示规则。** 标题 / 原文标签在流式与停止时隐藏，正确标记转既有确认句；坏图失败卡、纯图过渡、同次草稿与历史恢复的重试差别保持旧规则。图卡行为调整另行处理 |
| D3-3 | （只在选 A 时需要）协议版本怎么协商、旧协议保留多久 | 选了 B，不需要 |

## 实施记录

### 5a：统一流式事件的类型定义（2026-10-10）

- **新增 `shared/studyStreamEvents.ts`**：
  - 7 个事件（`start`、`thinking`、`delta`、`usage`、`memory`、`done`、`error`）的名字和数据形状；
  - 带类型的编码函数，内部仍调用 `encodeSseEvent`；
  - 心跳常量；
  - 前端用的解码函数 `decodeStudyStreamEvent`，校验规则逐条照抄原来 `readStudyApiStream` 里的写法：不认识的事件交回调用方忽略；`thinking` 不检查数据；`billing` 只要是对象（含数组）就保留。
- **三处改用它**：
  - `shared/studyStreaming.ts`（纯文字 SSE）、`shared/studyJobStream.ts`（图片流）改用带类型的编码和共用心跳。图片流原来写死的 15 秒心跳间隔也改用共用常量，值不变。
  - `src/ai/studyApi.ts` 的读流改为先解码、再按事件处理顺序与交付；删掉 `parseStreamEventData`。
- **登记、未改的差异**：图片流的 `done` 带完整 `result`，记忆操作放在里面；文字流单独发 `memory` 事件，`done` 不带 `result`。图片流的 `usage` 总带 `billing`（可能为 null），文字流只在结算给出 `billing` 时才带。
- **测试**：新增 `test/study-stream-wire.test.ts`，共 9 项。
  - 逐字节锁定 6 项：文字流的成功、无结算、失败与错误码清洗、心跳，图片流的成功、无用量与失败。这 6 项是在改代码**之前**写好、并在原代码上通过的。
  - 每个事件编码后能原样解码；解码保持原来的校验规则。
  - 守卫：生产代码只能经共用定义收发学习回合事件（不得直接调用 `encodeSseEvent`、不得手写心跳），前端读流必须走解码函数。
- **验证**：
  - `npm run verify` 实际退出 0：2040/2040 项测试（比第 4 批多 9 项），四套类型检查与构建通过；`git diff --check` 通过。
  - 完整应用浏览器检查（本机 `thinking-acceptance` 服务器，模拟流依次发出 start / thinking / delta / usage / done）：中文做题时先显示「思考中 · 1 秒」，回答逐段出现，结束后显示「思考了 2 秒」，控制台没有错误。
- 传输内容不变，用户可见行为不变。

### 5b：教学回答投影器，先接做题（2026-10-10）

- **基线与范围**：核实用户指定的 5a 提交 `cf022519894d4cee190446960b6bc7996ee1f6d2` 为最新远端 `main`，在独立工作树 `/workspace/studywam-5b`、分支 `fix/teaching-reply-5b-2026-10-10` 实施。只接做题；聊天、讲题追问与旧 `onDelta` 留到 5c，全局守卫留到 5d。
- **共用投影器**：新增 `shared/teachingReply.ts`，组合既有 `visibleStudyAnswer`、`projectDiagramMessage` 与严格 `parseSolveReply`。提供 `push`、`snapshotForStop`、`finish`，输出显示文字、图卡及最终节点判定。原历史标题与题目转录解析机械搬到 `shared/historyTitle.ts`、`shared/problemTranscript.ts`，旧模块继续 re-export；转录协议值的中文检查豁免同步移动，不放宽文案基线。保留标题、原文、图形证据与纯图回答的既有空回答判断。
- **网络边界**：`askClaude` 增加本地 `replyContext`、`onReply` 与最终 `.reply`；请求体仍只通过 `shared/studyTurn.ts` 构造，投影上下文不入 wire。四种投递方式均可使用投影器；图片流最终以 canonical 最终 result 提取的完整文本为准，避免把未流出的标题、转录或节点判定丢掉。识题、首轮结构化讲题反馈和批量检查仍走原格式。
- **交付与保存**：沿用原 40ms delta 交付层，投影只推进已交给 UI 的文字。停止、失败与正常传输结束的 checkpoint 使用非流式快照，不带最终节点判定；abort 同步交付快照，先于离开保存，并保留旧缓冲区取消/失败 flush 语义。重试在首个新 delta 前保留旧结构化草稿，首个新 delta 到来时替换。客户端的 `initial` / `delta` / `stop` 交付标签用于状态处理，不是新增 SSE 事件。
- **做题入口**：`useSolveSession` 只消费快照和最终结果，删除自己的原始回答投影；使用完整本轮学生上下文和最后一条学生消息 id，不从截短后的模型上下文推导图标签证据或判定绑定。保留既有会话归属检查、保存与续问逻辑。
- **占位兼容**：正在绘图时仍保留渲染器需要的、不含 descriptor 的 `<diagram>` 占位及 pending 图卡；停止快照会去掉占位。因此本批的“安全快照”不能等同于所有字符串都没有任何标签；图形协议、渲染器与过滤算法均未改。
- **等价证据**：生产修改前，独立旧组合参照及实际挂载做题基线 30/30 通过；参照文件 SHA-256 `44942be96b3196f4c3630e1c0d1114ef7d45befce90c8b759785ba61b4e76df8` 未变。最终专项 66/66：27 个夹具、2903 个切分位置逐一比较流式/停止/最终正文、图卡、严格判定与历史保存记录，并覆盖实际挂载 API、空回答、纯图、失败、重试、缓冲区和离开同步保存。API 新专项 23 项与既有 41 项合计 64/64；历史、标题、节点、练习过滤相关专项 48/48。均为本地合成响应，无付费模型调用。
- **完整验证**：最终 `npm run verify` 实际退出 0：2129/2129 项（比 5a 多 89 项）、四套类型检查、Vite / PWA 构建通过；`git diff --check` 通过。首轮 verify 实际退出 1，2128/2129 通过，唯一失败是搬迁后的转录协议值未继承原中文检查豁免；移动原豁免后专项 3/3 通过，再完整重跑退出 0。首轮日志 `/tmp/studywam-5b-verify-attempt1.log`，最终日志 `/tmp/studywam-5b-verify-final.log`。构建只使用合成的公开 Supabase URL / publishable key，没有读取凭据。
- **浏览器**：完整应用 1280×900 / 390×844 × 日 / 夜 × 中 / 英，8/8 配置、24/24 做题 / 聊天 / 讲题追问流程通过，driver 实际退出 0。覆盖逐字符流、绘图占位、完成图卡、停止确认和 incomplete 保存、整页历史恢复后续问、普通数学比较与文字 / 管道表格回答。受验源码 / 夹具 10/10 哈希未漂移，96 张合成截图只存 `/tmp`；已人工查看四张代表截图。具体结果和两入口 5a 对照的限制见 `verification/teaching-reply-5b/BROWSER_QA.md`、`browser-results.json`。
- **边界**：未改服务端、提示词、Native 绘图参数、图形开关、存储格式或数据库；没有推送、合并、部署或启动 5c / 5d。真实模型、生产账号 / 云历史与真机 PWA 未验收。

### 5c：聊天与讲题追问的兼容迁移（2026-10-11）

- **基线与决定**：另行授权的 5b 已合并 PR #5；开工及收尾前只读核实最新远端 `main` 为 `592afc67b9b38aef440b77922037b6ef9b1e098f`。新工作树 `/workspace/studywam-5cd`、分支 `fix/teaching-reply-5cd-2026-10-11`，未混入旧工作树的发布回执提交。先冻结旧聊天 / 追问组合、35 项基线和完整应用小范围对照，再报告直接采用 5b 的可见差异；用户决定清理内部文字、保留现有图卡规则，并授权继续 5c / 5d。差异和决定见 `verification/teaching-reply-5cd/VISIBLE_DIFFERENCES.md`。
- **入口迁移**：两个 hook 改用 `onReply` 和最终 `.reply`，删除普通回复的原始文字处理；使用完整学生上下文，不从裁剪后的模型上下文推导图证据，且 `evaluation:false`。沿用会话 / controller 归属检查、40ms 交付、同步 abort 停止、失败 / 离开保存与历史重开。聊天继续使用最终标题，讲题追问忽略最终标题。外部 `onDelta` 删除，私有读流回调仍留在 API 内；首轮讲题 JSON 只改为窄范围的 `onStructuredDelta`，识题及批量格式不变。
- **明确兼容策略**：共享投影器的聊天 / 追问选项在清理文字后保留旧流式图卡、普通前后空白和纯图过渡判断；坏图无描述的失败卡、失败卡标题及纯图状态仅存在于当前显示快照，写历史时仍用原白名单。同次停止 / 失败草稿重试在首个新 delta 前保留图卡与失败标题，历史恢复后的重试继续沿用旧短暂丢图规则。默认做题投影、图协议、校验和绘图实现不变。
- **安全返回**：带投影上下文的普通教学返回 `.text` 也等于 `.reply.displayText`，避免已迁移调用方从旧字段取到原始内部文字；canonical 原文先供严格判定、标题 / 转录与图卡解析，再清理返回。未带投影上下文的外部兼容调用仍不属于这个合约；5d 守卫要求仓库普通教学调用显式接入安全通道，不能把此项描述为任意调用的全局数据流证明。
- **专项证据**：聊天 / 追问候选 **82/82**，24 夹具、3368 切分位置、28 项真实挂载；每个前缀比较实际渲染、停止、保存和续问，批准的文字差异单列新期望。旧参照 SHA-256 `bca829253427fa957cb86888a8d9e44dd2202af53b4dba6c96e76c6974ffca3b` 未改。既有做题等价、API 与历史专项 **104/104**，四个 API 测试迁移专项 **47/47**；日志分别为 `/tmp/studywam-5cd-chat-equivalence-final.log`、`/tmp/studywam-5c-existing-special-safe-text.log`、`/tmp/studywam-5cd-four-api-migrations-safe-text.log`。一次已有做题挂载断言在 CPU 负载下只等固定 50ms，早于流读取交付；改为等待实际投影出现，断言内容与独立 40ms 时序专项不变。
- **完整验证**：`npm run verify` 实际退出 **0**，**2213/2213**（比远端 5b 多 84 项）、四套类型检查与 Vite / PWA 构建通过；日志 `/tmp/studywam-5c-verify-final.log`。使用合成公开 Supabase 配置，无环境文件或凭据读取；`git diff --check` 通过。
- **完整浏览器**：driver 实际退出 **0**；1280×900 / 390×844 × 日 / 夜 × 中 / 英，**8/8 配置、24/24 流程**，416 加强固定检查点、96 主链截图（共 512 合成截图），1493 个 rAF 语义变化帧。25 个受验源码 / 夹具哈希未漂移，控制台错误、外部请求与未 mock API 均为空；原基线和本批证据分开保存。根任务人工查看四张桌面 / 手机、日 / 夜、中 / 英代表截图。报告 `verification/teaching-reply-5cd/BROWSER_QA.md`；原始报告与 PNG `/tmp/studywam-teaching-reply-5c-final/`，日志同路径加 `.log`。首轮 frozen probe 及两次候选启动失败均为新增夹具的旧行为预期错误（等待容器未完全退场、做题正确标记本来整轮替换、replyKind 本来不写历史），保留失败日志后修正夹具并完整重跑，没有据此修改生产行为。
- **范围与限制**：只有前端回答边界、展示兼容、测试与记录变化。没有服务端、提示词、图形开关、Native 参数、绘图算法、存储格式、迁移或历史批量改写；没有真实模型调用、生产读写、推送或部署。真实模型、生产云历史和真机 / PWA 仍未验收。5d 的补丁与测试准备副本暂存 `/tmp`，不混入本批提交。

### 5d：边界守卫与四投递隔离矩阵（2026-10-11）

- **独立批次**：5c 本地提交 `31e34d8ebcc1beefebe2e96609a704d54c2bc807` 后才应用 5d 的准备补丁与测试，继续使用同一独立分支；本批不改 5c 兼容策略或做题 5b 行为。
- **剩余出口**：讲题上下文的 assistant 文字改从 `requestContentFor` 构造，保留旧 `displayText` 字符串优先、其次 `apiContent` 字符串、否则空的顺序；显式 `evaluation:undefined`，不新增历史判定，用户消息原样通过。首轮讲题预览原 89 行机械移到 `src/ai/explainFeedbackProjection.ts`，旧模块仅 re-export。只归一化相对 import 后，与 5c 原文件逐字相同，SHA-256 `9f215970d7061333c783ddbd64c0dad395e19131b07b3a8e946d6fae684e0f38`；没有改变首轮 JSON 预览内容。
- **守卫**：`test/teaching-reply-boundary.test.ts` 用 TypeScript AST 扫描实际 `src/` 与 `shared/`；原始教学文字工具仅允许 API、历史和请求重建边界使用。覆盖静态 import / re-export、别名、barrel、namespace、字面动态 import / require；类型导入允许，字符串 / 注释不误判。普通 `src` 内 `askClaude` 调用须显式带 `replyContext` 与 `onReply`，旧 `onDelta` 被拒绝；首轮讲题 structured 回调、识题与批量仅按精确条件排除。未解析动态模块和未知 options spread 保守拒绝。真实全树扫描通过，20 个变异 / 例外测试通过；这是已知接口和依赖形态的守卫，不是任意数据流的形式证明。
- **矩阵 M2**：`test/teaching-reply-isolation.test.ts` 共 145 项，使用实际聊天 mode，覆盖文字 JSON / SSE、图片 stream / queue。检查每次 40ms 交付、初始 / 停止 / 失败 / 重试快照和 canonical 最终替换：正文 / API 文字及受投影返回 `.text` 不含内部节点 JSON 或图描述，合法判定仍严格校验并绑定本轮学生；`evaluation:false` 始终无判定。测试含多引号截图转录、截断 / 坏 JSON / 重复 / 无闭标签、普通数学比较、用户原文、临时图卡状态不入历史和请求。payload-free `<diagram>` 流式占位保留既有 5b 合约，结构化 spec / evaluation 字段保留。
- **专项**：边界 21、M2 145、讲题上下文 3，合计 **169/169 实际退出 0**；其中上下文 363 组输入、预算压缩和 canonical 不变对照，第三项仅证明旧入口与边界函数身份一致。日志 `/tmp/studywam-5d-boundary-m2-final.log`。既有首轮讲题、上下文 / 预算及 API 专项 **53/53 实际退出 0**，日志 `/tmp/studywam-5d-explain-special-final.log`；应用及测试类型检查退出 0，diff 检查通过。
- **完整验证**：本批 `npm run verify` 实际退出 **0**，**2382/2382**（比 5c 多 169 项）、四套类型检查与 Vite / PWA 构建通过；日志 `/tmp/studywam-5d-verify-final.log`。使用合成公开 Supabase 配置，无环境文件或凭据读取；`git diff --check` 通过。独立浏览器 driver 实际退出 **0**：1280×900 / 390×844 × 日 / 夜 × 中 / 英，**8/8 配置、24/24 流程、416 加强固定检查点**通过；另有 96 主链截图，共 512 张合成 PNG、1553 个 rAF 语义变化帧。2026-10-11 02:24:14.454–02:34:21.834 UTC 执行，包含本批三个 runtime 模块的 **28/28 文件哈希未漂移**，页面错误、未 mock API 与外部请求均为空。根任务重新计算全部哈希和 PNG 尺寸，并人工查看四张桌面 / 手机、日 / 夜、完成 / 停止 / 历史续问代表图。原始浏览器报告和截图 `/tmp/studywam-teaching-reply-5d-final/`、日志同路径加 `.log`，持久报告 `verification/teaching-reply-5cd/5d/` 与 `BROWSER_QA.md`。
- **跨批对照**：5c / 5d 的全部 416 对同语义检查点正文、公式、图卡数组 / 顺序及进入动画状态（class 存在）一致，纯图等待状态一致；冻结旧 main 的 36 对检查点也通过。6 项非纯图 `empty-diagram-pending` 的全页 gather 残留时序差异单列，不把独立运行的 rAF 帧数或全页等待数量描述为逐帧等价证明。
- **限制**：原始协议仍在模型 / 传输、历史读取及重新构造模型请求的明确边界内；首轮讲题 JSON、识题和批量格式仍按原协议处理。本批只本地提交；没有推送、部署、生产迁移 / 开关、凭据读取或真实模型调用。真实云历史、生产账号和真机 / PWA 仍未验收。
