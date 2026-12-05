# 思考进度显示计划

> 2026-09-27 用户决定：等待模型第一个字时显示**真实的思考进度，不显示思考内容**。
> 背景：思考模式下模型可能先推理十几秒才输出第一个字，这段时间界面只有固定的状态短句，看不出模型是否在工作。

## 1. 已定

- 只传「模型正在思考」这一事实和时长，**任何推理原文（`reasoning_content`）都不离开服务端**。
  原因：解题模式要引导学生自己想，原始推理里通常直接写着答案。
- 不另外调用模型做概括，不增加费用，不改数据库。
- 进度必须来自真实信号：服务端收到模型第一段推理时才通知前端，前端从这一刻开始计时，第一个回答字出现时停止。
  不做按时钟假装推进的进度条。
- 关闭思考（ThinkingToggle）或模型没有推理片段时，不发通知，界面保持现有状态短句。

## 2. 现状（2026-09-27 核对）

- 模型流解析：`cloudflare/api/ai/deepseek-billing.js` 的 `parseProviderStream` 只取 `delta.content`，推理片段被直接丢弃。
- 纯文字提问：`/api/ask-claude` → `study-answer.js` → `shared/studyStreaming.ts` 的 `createStudyStreamingBody` 发 SSE（`start` / `delta` / `usage` / `memory` / `done` / `error`）。
- 带图提问（流式交付）：`/api/study-reply-stream` → `study-jobs.ts` 的 `stream` → `shared/collectStudyStream.ts`，只把可见文字转给 `streamDelta`。
- 排队轮询的任务没有实时通道，本计划不覆盖，保持现有阶段短句。
- 前端 `src/ai/studyApi.ts` 的 SSE 解析**忽略未知事件**，所以新增事件不会影响旧版本页面；旧服务端也只是不发这个事件。

## 3. 协议

新增 SSE 事件 `thinking`，数据为 `{}`：

- 只能出现在 `start` 之后、`done` 之前；一段连续的推理只发一次（记忆工具多轮调用时，每轮重新开始推理可以再发一次）。
- 不携带任何文字、字数或 token 数。
- 前端收到第一个非空 `delta` 即视为思考结束。

## 4. 分批

### 第 1 批：服务端发出思考信号

- `parseProviderStream` 看到非空 `delta.reasoning_content` 时产出 `{ reasoning: true }`（不带文字）；`NormalizedStreamDelta` 增加 `reasoning?: boolean`。
- `createStudyStreamingBody`：一段推理开始时发一次 `thinking` 事件。
- `collectStudyStream` 增加可选 `onThinking`；`study-jobs.ts` 的任务流把它转成同样的 `thinking` 事件。
- 记忆工具多轮包装（`streamWithMemoryTools`）透传 `reasoning`。
- 测试：推理原文不出现在任何 SSE 输出里；事件顺序；关闭思考时不发；计费和完成判定不受影响。

### 第 2 批：前端显示

- `studyApi.ts` 解析 `thinking`，新增 `onThinking` 回调。
- `useSolveSession` 收到后进入 `thinking` 阶段，记录开始时间。
- 等待行显示三色小球 + 「思考中 · N 秒」（每秒更新，读屏只在开始时朗读一次），第一个字出现后切回正常回答。
- 回答上方保留一行「思考了 N 秒」，只存在本次会话的内存里，刷新或换会话后消失（§5 Q1）。
- 文案放 `src/copy/`，中英两份。
- 完整应用 1280 / 390 × 日 / 夜检查；真实模型验收需要一次付费调用，单独请用户授权。

## 5. 用户决定（2026-09-27）

- Q1 → b：回答出来后在回答上方保留「思考了 N 秒」，只在本次会话里显示，不保存进对话数据。放在第 2 批一起做。
- Q2 → 讲题页检查讲解时**不显示**思考进度。第 3 批取消。

## 6. 实施记录

### 第 1 批（2026-09-27，本地提交）

- `parseProviderStream`（`cloudflare/api/ai/deepseek-billing.js`）给推理片段加 `thinking: true` 标记；推理原文仍只在服务端流转，供记忆工具续写回传。
- `shared/studyStreaming.ts` 新增 `createThinkingRunTracker`（一段连续推理只算一次，出现可见文字后结束），`createStudyStreamingBody` 据此发空的 `thinking` 事件。
- 带图任务流：`collectStudyStream` 增加 `onThinking`，经 `study-answer.js` 的 `onThinking`、`study-jobs.ts` 的 `streamThinking` 接到 `createStudyJobStream` 新增的 `thinking` 通道；排队轮询任务不变。
- 记忆工具包装（`streamWithMemoryTools`）对外只交出 `{ thinking: true }`，推理原文留在内部。
- 新增 `test/thinking-progress.test.ts` 9 项：去重规则、模型流解析、SSE 事件顺序与空数据、关闭思考不发、任务收集器、任务流、记忆工具包装、线上回答接口端到端（含计费结算一次）、现有前端忽略新事件。全部用例同时断言推理原文不出现在任何输出里。
- 验证：在只含本批改动的干净工作树里 `npm run verify` 通过（1561 项测试、四套类型检查、构建）。主工作区另有未提交的免费 Max 改动，其测试文件有类型错误，与本批无关。
- 与计划的差异：只改线上的 `cloudflare/api/ai/` 一份解析器；`cloudflare/compat/ask-claude.js` 这条旧入口目前只被测试引用，不发 `thinking` 事件。
- 前端尚未使用 `thinking` 事件，所以本批上线后用户看不到变化；旧页面会忽略这个事件。

### 第 2 批（2026-09-27，本地提交）

- `studyApi.ts` 解析 `thinking` 事件，新增 `onThinking`；只在 `start` 之后、`done` 之前生效，顺序不对时忽略，不为装饰性事件中断回答；识题的结果专用通道（`resultOnly`）不触发。
- 新增 `src/solve/thinkingProgress.ts`：由 `thinking` 开始、第一个回答字结束；记忆工具续写时再想的时长累加到同一条回答，不足 1 秒写 1 秒。
- `useSolveSession` 维护 `thinkingStartedAt` 与 `thinkingSecondsById`（只在内存里，不写进消息，因此不进本地存储和云端）；经 `routes/solve.ts` → `SolvePage` → `ChatMessages` 传下。
- 等待行：收到思考通知后，状态短句换成 `ThinkingElapsed`（三色小球 +「思考中 · N 秒」，每秒刷新；秒数对读屏隐藏，读屏只朗读一次「正在思考」）。没有思考通知时保持原状态短句。
- 回答上方：`WorkingLineTranscript` 对有记录的回答写一行「思考了 N 秒」（`.msc-line-thought`，12px、淡墨色）。讲题页不显示（用户决定）。
- 文案：`src/copy/conversation.ts` 新增 `thinkingFor` / `thoughtFor`，中英两份。
- 测试：新增 `test/thinking-progress-ui.test.ts` 4 项（计时规则、流读取两项、等待行与回答上方的渲染）。旧用例 `solve-batch-lifecycle` 用正则锁定请求收尾代码块，所以不在收尾里清计时；等待行只在 `aiBusy` 时显示、新请求开始时清零，效果相同。
- 验证：只含本批改动的干净工作树里 `npm run verify` 通过（1565 项测试、四套类型检查、构建）。
- 浏览器：新增本地验收入口 `test/browser/thinking-app-server.ts`（端口 5198，假账号 + 先发思考通知再出字的假回答流；`launch.json` 配置名 `thinking-acceptance`）。完整应用 1280 日间两轮对话：等待行秒数按 1→2→3 走，回答出来后两轮上方各有「思考了 4 秒」；390 夜间：三色小球 +「思考中 · 2 秒」显示正常。1280 夜间与 390 日间未单独截图。
- 真实模型（用户授权付费调用，本地直接调用线上用的 `streamDeepSeek` + `createStudyStreamingBody`，共 2 次成功、1 次本机连接超时未到达模型）：响应头 4.07 秒到达，0.3 秒后收到 `thinking`，12.46 秒第一个字，即界面实际显示约 8 秒真实思考；另一次 9.1 秒才收到推理、推理只持续约 0.9 秒，沉默主要来自本机连接模型服务慢。两次推给前端的内容都只有 `start` / `thinking {}` / 回答文字 / `done`，没有推理原文。未经过真实账号登录的完整应用链路，需要用户上线后实测。
