# 主页：顶部老师、下面队友；做题并进老师对话（ROADMAP F20）

> 2026-10-29 建立。用户原话：「主页可以直接换成现在的队友页，做题不要了，然后技能全部自然整合进去给老师调用。这样最顶部就是老师，下面是队友。」
> 本文件是清单：调查结论、产品决定、分批、每批的文件 / 规则 / 验收 / 测试范围。实施记录写在每批自己的小节里。

## 0. 用户决定（2026-10-29，AskUserQuestion）

| # | 问题 | 决定 |
|---|---|---|
| D1 | 引导做题那套「一步步问、不直接给答案」怎么处理 | **合进老师对话**：去掉「引导做题 / 查找错题 / 聊天」切换，只剩一个老师对话。学生发来题目或卡住的一步，老师自己用引导的方式教；闲聊、问概念照常聊。 |
| D2 | 查找错题（拍作业照片一次找出错题） | **变成老师技能**：学生发作业照片说「帮我检查」，老师自己调用；错题清单显示在对话里，点一道就在同一个对话里讲。 |
| D3 | 侧栏首页那一项叫什么 | **「主页」**（英文 Home）。侧栏变成 主页 / 书架 / 我的。 |

## 1. 现状（主 agent 调查，main `26e4a0e0`）

- `/` 是 `solve` 路由（`src/app/routeConfig.ts`，侧栏名「老师」），页面是 `src/solve/SolveRoute.tsx` → `SolvePage.tsx`。首页输入框 `HomeComposer.tsx` 有模式切换：`guide`（引导做题，发 `mode: "solve"`，`useSolveSession.ts`）、`review`（查找错题，异步任务 `useBatchCheckController.ts` → `/batch-check-submit`）、「我来讲」快捷方式（`explainRequested`）和去聊天的入口。聊天是另一条客户端管线（`src/chat/useChatThread.ts`，`mode: "chat"`，路由 `/chat` 已隐藏）。
- 队友页 `/teammates`（`src/teammates/TeammatesPage.tsx`）是聊天应用式布局：左列 群聊 / 队友 / 联机房间 / 私信，右边一个对话。F18 U8（10-24）把「老师」从列表里拿掉了；`?with=teacher` 只打开第一个群或队友。
- 老师已经会自己调用的技能（只在**单人老师轮次**，`docs/TEACHER_TOOLS_PLAN.md` D-9）：讲题检查 `check_explanation`、给选项 `present_choices`、开始复习、薄弱点 / 长期报告 / 复习方案、生成卡片 / 练习、书架、错题查询、记忆、联网。队友页里的老师（群聊、私信）没有这些工具。
- 服务端提示词：`cloudflare/compat/_lib/study-prompts.js`。`solve` 用 `TUTOR_CORE`（开头写着「现在在『做题』里陪学生解一道题」），`chat` 只属于「综合」学科，用另一段。查找错题是 `batch_check` 模式，只能走异步任务（`study-answer.js` 对同步请求返回 `batch_check_async_required`）。
- **线上不是 main**：生产仍是 10-25 回退后的 v214 基线 hotfix 版本，Workers Builds 触发器为空（ROADMAP 10-24、10-26 记录）。本项合进 main 后不会自动上线。

## 2. 要做成什么样

- 打开 `/`：宽屏左边是对话列表，**第一行是老师**（老师头像和名字、最近一条、到期复习数），下面是群聊、队友、联机房间、私信，和现在队友页一样；右边默认打开老师。手机先显示列表（老师在最上面），点一行进对话，左上角返回列表。
- 老师那一行打开的就是现在的老师对话（`SolveRoute`，带全部技能、复习、选项、重做），不是队友页里存着的那份单人老师聊天。
- 老师对话里没有任何模式切换。发题目，老师引导；发作业照片说检查，老师调用查找错题；讲自己的思路，老师调用讲题检查；闲聊照常聊。
- 侧栏：主页 / 书架 / 我的。`/teammates`（含 `?with=`、`?join=`、`?room=`）继续能打开，转到 `/` 并带上同样的参数。

## 3. 其他决定（主 agent，按 AGENTS.md「能合理判断的自行决定」）

| # | 决定 |
|---|---|
| A1 | 新的老师对话一律走 `useSolveSession`（线上 `mode: "solve"`）。它已经带全部老师工具、复习、选项和重做。`mode: "chat"` 在服务端和客户端都保留，只为打开旧的聊天历史；`/chat` 路由不删，只是不再有新入口。 |
| A2 | 宽屏默认选中老师；手机先显示列表。`?with=teacher` 打开老师（不再是第一个群）。 |
| A3 | 老师对话里的「老师 / 队友一起讨论这道题」切换（`SolveChannelSwitch`）这次不动。 |
| A4 | 首页的「我来讲」快捷按钮去掉：学生讲思路时老师自己调用 `check_explanation`（U5 已是「不问直接做」）。 |
| A5 | 「查找错题」作为老师工具时，仍然遵守不可回归约束：**只返回清单；长度截断或格式不完整必须整次失败，不显示半截结果**。门控沿用 `batchCheck` 功能键和现有扣费，工具层不另写扣费。 |
| A6 | 老师工具仍只在单人老师轮次提供（D-9 不变），群聊和私信里的老师不加。 |
| A7 | 英文教学提示词尚未建立（`docs/ENGLISH_LANGUAGE_PLAN.md`），这次只改中文提示词；界面文案照常中英两份。 |
| A8 | 首页输入框的作业照片如果学生没说要检查，老师照常按题目引导；要不要调用查找错题由老师判断，规则写进工具说明。 |

## 4. 分批与分工

| 批 | 内容 | 依赖 | 并行 | 执行者 | 分支 |
|---|---|---|---|---|---|
| H1 | 主页布局与导航：列表顶部老师，右边老师对话；侧栏「主页」；`/teammates` 转主页 | — | 与 H2、H3、H4 并行 | Claude（sonnet 子 agent） | `claude/home-h1-layout` |
| H2 | 一个老师对话：去掉首页模式切换、「我来讲」快捷、聊天入口和查找错题模式 | — | 与 H1、H3、H4 并行 | Claude（sonnet 子 agent） | `claude/home-h2-one-teacher` |
| H3 | 提示词合并：`solve` 提示词同时会引导做题和自然聊天 | — | 与 H1、H2、H4 并行 | Claude（sonnet 子 agent） | `claude/home-h3-prompt` |
| H4 | 查找错题·服务端：老师工具 `check_homework` | — | 与 H1、H2、H3 并行 | Claude（sonnet 子 agent） | `claude/home-h4-homework-tool` |
| H5 | 查找错题·前端：清单显示在对话里，点一道接着讲 | H2、H4 | — | Claude（sonnet 子 agent） | `claude/home-h5-homework-client` |
| H4b | 查错结果存进回复任务（A11），队列投递也能用 | H5 | — | Claude（sonnet 子 agent） | `claude/home-h4b-result` |
| H5b | 前端接线：清单进对话、点题、A9 | H4b | — | Claude（sonnet 子 agent） | `claude/home-h5b-ui` |
| H7 | 截图打磨：去掉老师/队友切换、清单嵌入样式、空状态居中等 8 项 | H1–H6 | — | Claude（sonnet 子 agent） | `claude/home-h7-polish` |
| H6 | 收尾：主页上选中队友时顶栏不显示科目行（H1 遗留，只改 `src/home/home.css`，PR #239） | H1 | 与 H5 并行 | Claude（haiku 子 agent） | `claude/home-h6-subject-row` |

**H2、H4、H5、H4b、H5b 要一起发布**：H2 去掉了查找错题入口，H5 合入前老师还不会在对话里检查作业。

文件边界（并行时不碰别人的文件）：

- H1 只改 `src/app/`、`src/home/`（新建）、`src/teammates/`、`src/copy/shell.ts`、`src/copy/teammatesPage.ts`、`src/copy/help.ts`、`src/copy/onboarding.ts` 和对应测试；**不改 `src/solve/`**。
- H2 只改 `src/solve/`、`src/copy/paperSolve.ts`、`src/copy/solvePage.ts` 和对应测试；**不改 `src/app/`、`src/teammates/`**。
- H3 只改 `cloudflare/compat/_lib/study-prompts.js` 和对应测试。
- H4 只改 `cloudflare/api/studentPlan/`、`cloudflare/api/ai/studyTools.ts`、`cloudflare/api/ai/study-answer.js`（接线）、`shared/studyStreaming.ts`（新事件）、`shared/copy/`（服务端文案）和对应测试；**不改 `src/`**。

## 5. 每批的内容

### H1 主页布局与导航

改哪些文件：

- `src/app/routeConfig.ts`：`solve` 路由标题改「主页 / Home」（`src/copy/shell.ts` 的 `routes.solve`；若别处用 `routes.solve` 表示「老师」，另加键，不改语义），图标沿用；`teammates` 改 `navigation: "hidden"`。
- `src/app/RouteContent.tsx`：`/` 渲染新的 `src/home/HomePage.tsx`；`/teammates` 用 `<Navigate>` 转到 `/`，保留查询串。
- `src/home/HomePage.tsx`（新）：复用 `TeammatesPage` 的列表和对话区。把 `TeammatesPage.tsx` 里列表与各种 pane 拆成可复用的组件（例如 `TeammatesList`、`TeammatesPane`），HomePage 在列表最上面加一行老师（`ConversationRow`，老师头像 `teacherFace`、最近一条预览、到期复习数角标），选中时右边渲染 `SolveRoute`（props 照 `RouteContent` 里 `runtime.solve` 传入）。
- `src/teammates/TeammatesPage.tsx`：`isPageTarget` / `listedOrEmpty` 让 `teacher` 成为可打开的目标，且打开的是老师 pane（SolveRoute），不是存着的单人老师 `TeammateChat`。
- 样式：主页在 1280 宽是 app 侧栏 + 列表 + 老师对话三列；老师对话自带的 `PaperSolveSidebar`（题目侧栏）在主页里如果放不下，用 `src/home/` 下的 CSS 收起（不改 `src/solve/`），并在实施记录写明。
- 文案：`src/copy/help.ts`、`src/copy/onboarding.ts` 里「侧栏第一项『老师』」「做题页」这类说法改成「主页」「老师」，中英两份。

行为规则：

1. 宽屏 `/` 默认选中老师；手机 `/` 先显示列表。`?with=teacher` 打开老师，`?with=<队友或群>`、`?join=`、`?room=` 行为不变。
2. 老师那一行永远在列表最上面，不受「没有队友」空状态影响；没有队友时下面照常显示「添加第一位队友」。
3. 从书架重做、`/review`、历史记录继续老师会话等现有跳转仍落在老师对话（`/`），并选中老师。
4. Free 账号：老师那一行没有任何锁；队友的锁照旧。
5. 侧栏和手机底栏：主页 / 书架 / 我的，到期复习角标挂在「主页」。

验收：

- 打开 `/`，宽屏看到列表第一行是老师、右边是老师对话；点队友切到队友对话，点老师切回，老师对话状态（输入框草稿、进行中的会话）不丢。
- `/teammates?with=<id>` 转到 `/?with=<id>` 并打开该队友。
- 手机宽度先看到列表，进老师对话后能返回列表。

测试范围：`node --experimental-strip-types --test test/nav-tabs.test.js test/app-shell-nav-a11y.test.ts test/router-host.test.js test/help-route.test.ts test/teammates.test.ts test/teacher-byline.test.ts test/feature-runtime-ownership.test.ts test/page-split-interactions.test.ts test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts`，加上用 `rg` 找到的引用 `TeammatesPage`、`PRIMARY_NAV_ITEMS`、`routes.solve`、`routes.teammates` 的测试；`npm run typecheck:app`；`git diff --check`。新增测试 `test/home-page.test.ts`：列表顺序（老师第一）、`?with=teacher` 打开老师、`/teammates` 转向保留查询串、侧栏三项。

### H2 一个老师对话

改哪些文件：`src/solve/HomeComposer.tsx`、`src/solve/SolvePage.tsx`、`src/solve/SolveModeTools.tsx`、`src/solve/SolveRoute.tsx`（如需）、`src/copy/paperSolve.ts`、`src/copy/solvePage.ts`。

行为规则：

1. 首页输入框不再有模式切换（`guide` / `review`）、「我来讲」快捷按钮和去聊天的入口；发送一律走现有引导做题的发送（`runTurn(null, true)`，线上 `mode: "solve"`）。
2. `askMode === "review"` 那一整套首页 UI（批量检查等待、结果、错误块）从首页去掉；`useBatchCheckController` 的后台恢复逻辑**先保留**（页面恢复时还在跑的旧任务仍能显示结果），在实施记录写明，H5 再决定去留。
3. 占位符改成一句不带「做题」的话，例如「发题目、照片，或者想聊的事…」（中英两份，英文自拟）。
4. 首页空状态、`LastStoppedCard`、到期复习提示、重做（书架进来的 `isRedo`）不变。
5. 留在代码里但已无入口的 copy 键删掉；`test/i18n-cjk-ratchet.test.ts` 只减不增，按 AGENTS.md 运行 `npm run i18n:baseline` 锁定进度（不得为新增中文更新基线）。

验收：首页只有一个输入框，发文字、发图片都开始老师对话；重做、复习、选项照常。

测试范围：`node --experimental-strip-types --test test/solve-page-render.test.js test/composer-autosize.test.ts test/polish-2026-10-25.test.ts test/break-state.test.ts test/body-text-scale.test.ts test/teacher-explain-skill-client.test.ts test/review-chat-entry.test.ts test/page-split-interactions.test.ts test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts`，加上 `rg` 找到的引用 `HomeComposer`、`askMode`、`SolveModeTools`、`explainShortcut`、`AskModeKey` 的测试；`npm run typecheck:app`；`git diff --check`。

### H3 提示词合并

改哪些文件：`cloudflare/compat/_lib/study-prompts.js`，相关测试。

行为规则：

1. `TUTOR_CORE` 开头改成：老师面对的可能是一道题、卡住的一步、一张作业照片，也可能只是聊天、问概念、聊学习安排。**是题目时**，现有的引导规则全部照旧（不给答案、只问下一步、节点证据、图片为准等，一个字都不放松）；**不是题目时**，像现在综合学科的 `chat` 那样自然交流，不硬套解题步骤，也不说「我们来做题吧」。不要向学生宣布自己在切换方式。
2. 四门学科与综合都用这一段；`SOLVE_NOTES` 学科要点不变。`chat` 提示词保留不动（旧聊天历史还用）。
3. 只改中文；不改模式白名单、字段和协议。

验收：提示词里不再出现「现在在『做题』里陪学生解一道题」；新增断言覆盖「题目→引导、非题目→自然交流」两段规则都在、原有引导规则原文仍在。

测试范围：`node --experimental-strip-types --test test/conversation-prompts.test.js test/ask-claude.test.js test/study-turn.test.ts test/app-note.test.ts test/diagram-prompt.test.ts test/polish-2026-10-25.test.ts test/teacher-explain-skill.test.ts test/learning-eval-root.test.ts test/question-discovery.test.ts`，加 `rg` 找到的引用 `TUTOR_CORE`、`getStudySystemPrompt` 的测试；`git diff --check`。

### H4 查找错题·服务端：老师工具 `check_homework`

改哪些文件：`cloudflare/api/studentPlan/homeworkTool.ts`（新）、`cloudflare/api/studentPlan/teacherTools.ts`（注册）、`cloudflare/api/ai/studyTools.ts` / `study-answer.js`（接线）、`shared/studyStreaming.ts`（新事件）、测试。先读：`cloudflare/api/studentPlan/explainTool.ts`（同类的「技能」先例）、`generateTools.ts`（提交异步任务的先例）、`cloudflare/compat/batch-check-submit.js`、`batch-check-status.js`、`cloudflare/api/jobs/batchCheckModel.ts`、`cloudflare/api/ai/jevBatchCheck.ts`。

行为规则：

1. 只在单人老师轮次、账号有 `batchCheck` 功能时注册（照 D-7 / D-8：没有就不注册，Free 照常教）；全免费模式按现有 batch check 分支处理。
2. 输入：本轮学生消息里的作业图片（没有图片时不提供工具或返回 rejected）。复用现有查找错题的实现（同一提示词、同一模型、同一扣费），不另写扣费。
3. 结果只有两种：完整清单，或整次失败。**长度截断、格式不完整一律整次失败，不交出半截结果**（与现有 batch check 校验同一份）。失败转成 rejected 交给老师，老师照常回应，不让整轮失败。
4. 异步任务：照 `generateTools.ts` 的做法提交任务；本轮内等待有上限（与 `check_explanation` 同级的时限），按时完成就把清单交给老师（forModel：题号和简短问题），并发新流式事件 `homeworkCheck`（完整结果，前端渲染用）；没按时完成就发带任务 id 的 `homeworkCheck`（`status: "pending"`），老师说「正在检查，好了会出现在下面」。任务 id 按「用户 + 图片摘要 + 学生本地日期」确定性生成，重复调用不重复扣（D-2）。
5. 每答最多调用 1 次；工具说明写清：学生明确要检查作业，或一次发来多题作业照片并问对不对时才用；单道题照常引导（A8）。
6. 新事件登记进 `shared/studyStreaming.ts`；旧客户端忽略未知事件（安卓下次打包才有）。

验收：单元测试覆盖 注册门控、完整清单、截断整次失败、超时转 pending、重复调用复用同一任务、Free 不注册。

测试范围：`node --experimental-strip-types --test test/teacher-explain-skill.test.ts test/teacher-generate-tools.test.ts test/teacher-tool-events.test.ts test/teacher-insight-tools.test.ts test/teacher-tool-intent.test.ts test/teacher-choice-tool.test.ts test/jev-batch-check.test.ts test/batch-check-async.test.js test/free-batch-check-entitlement.test.ts test/study-turn-matrix.test.ts test/compat-adapters.test.ts`，加新建 `test/teacher-homework-tool.test.ts`；`npm run typecheck:cloudflare`；`git diff --check`。

### H5 查找错题·前端

基线：H2 与 H4 合起来的分支（主 agent 先合好再派）。事件结构以 H4 实施记录为准，要点：

```ts
type HomeworkCheckEvent =
  | { status: "running" }
  | { status: "pending"; jobId: string }   // /batch-check-status?jobId= 可查
  | { status: "done"; jobId: string; result: BatchCheckResult }   // shared/batchCheck.ts，可直接交给 BatchCheckResultPanel
  | { status: "failed" };
```

H4 回报后主 agent 补充的两条决定：

- **A9 首轮带图**：现在首轮手动发图会先走「识题」阶段（`useSolveSession.ts` 的 `allowQuestionExtraction` → `phase: "question_extraction"`），这个阶段服务端不提供 `check_homework`。改为：**首轮发图且学生写了文字时，不走识题，直接按普通老师轮次发送**（老师读文字决定是检查作业、讲某一题还是先问清楚）；**只发图、不写字时保持现在的识题流程**（拆成题目清单让学生选）。不靠关键词判断「检查」意图。
- **A10 直播通道**：H4 只在老师事件能实时送达时注册工具（`onTeacherEvent` 存在，即图片任务的 durable 直播流）。H5 先确认老师对话里带图的轮次确实走这条流；不是的话停下回报，不要另造通道。

改哪些文件：

- `src/teacherTools/homeworkOnMessage.ts`（新）：照 `explainOnMessage.ts` / `storedChoices.ts` 的写法，把 `homeworkCheck` 事件存到**本轮老师回复**上（字段名 `homeworkCheck`），纯逻辑：附上、读回、更新 pending → done / failed、记下已讲的题。
- `src/ai/studyApi.ts`：解析新事件，交给会话；`src/solve/useSolveSession.ts`：收到事件写进老师消息并保存（存储、云同步、历史恢复要能带上这个字段——照 `explainCheck`、`choices` 在 `src/history/historyPersistence.ts`、`historyRestoration.ts` 和 `shared/conversationCloud.ts` 字段白名单里的做法登记）。
- `src/solve/SolvePage.tsx`：在老师回复下方（`reviewAccessory` 同一位置）用 `BatchCheckResultPanel` 显示清单；`pending` 时显示现有的查找错题等待状态，并用 `src/ai/batchCheckPolling.ts` 的 `pollBatchCheckJob` 接着轮询，完成后更新这条消息。
- `useBatchCheckController.ts`：H2 留下的旧入口恢复逻辑，如果此时已无调用方就删掉；仍有调用方就保留并在实施记录写明。
- 收尾 H2 留下的死字段：`SolveRouteActions` 里的 `openChat`、`submitBatchCheck`、`cancelBatchCheck`、`sendBatchCheckFeedback` 和提供方 `src/app/runtime/routes/solve.ts` 里对应的项，已无调用方的删掉。
- 状态文案：`running` 时回复下显示一句「正在检查作业…」（中英两份，放 `src/copy/`）。

行为规则：

1. 清单只在 `done` 且结果完整时显示；`failed` 只显示一句现有的失败文案（不显示半截）。
2. 点一道题：**留在同一对话**，发一条学生消息，内容用现有 `solveSessionCopy.batchIssueCaption(...)` 生成，并带上这道题对应的原图（`sourceImagesForQuestion` / `modelImagesForQuestion` 的现有逻辑）；这道题标成已讲（`is-done`），刷新后仍是已讲。不再新开一个做题会话。
3. 原图来自本轮学生消息里的图片；本机已没有原图时，按现有 `needOriginalImage` 文案提示。
4. 「都没错，是我做对了」反馈按钮沿用现有 `handleBatchCheckFeedback` 的上报。
5. 免费账号不会收到这个事件（H4 不注册工具），无需前端门控。

验收：老师回复下出现错题清单；刷新后清单和已讲标记还在；点一道题在同一对话里接着讲；`pending` 任务完成后清单自动出现。

测试范围：新建 `test/homework-on-message.test.ts`；`node --experimental-strip-types --test test/homework-on-message.test.ts test/teacher-tool-client-hooks.test.ts test/teacher-tool-actions.test.ts test/teacher-explain-skill-client.test.ts test/batch-check-async.test.js test/solve-page-render.test.js test/study-api.test.js test/review-chat-entry.test.ts test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts`，加 `rg` 找到的引用 `BatchCheckResultPanel`、`handleBatchIssueSelect`、`useBatchCheckController`、`conversationCloud` 字段白名单的测试；`npm run typecheck:app`；`git diff --check`。

### H4b 查错结果存进回复任务（H5 回报后新增，2026-10-29）

**为什么**：H5 核实 A10 不成立。完整应用的老师回答都以 `durable: true` 提交（`src/ai/replyRecoveryStorage.ts:195`），带图任务只有在 `STUDY_DURABLE_STREAM_ENABLED === "1"` 时才走 `durable_stream` 直播（`cloudflare/compat/_lib/study-jobs.ts:1015`、`:846`）。这个开关默认关闭，没写进 `wrangler.jsonc`，按 `docs/DURABLE_DIRECT_STREAM_2026-10-22.md` 要由 Albert 评估后决定。开关关着时走队列，老师事件无处可发（`study-jobs.ts:1401` 注释写明「老师事件只是直播装饰，绝不写进进度或回执」），H4 的门控又要求 `onTeacherEvent`，所以 `check_homework` 实际上从不注册。

**决定 A11（主 agent）**：不打开生产开关，改为把查错的**最终状态**存进这一轮回复任务的结果里。这是对「老师事件不进回执」的唯一例外，只针对 `homeworkCheck`，因为它必须在刷新、断线和队列投递后还能拿到。

- 回执写入走 `persist_study_reply_provider_result(p_parsed_result jsonb)`（`supabase_cf_job_001_execution_fencing.sql:38`、`:73`），jsonb 原样存，**不需要迁移**。
- `parsedResult` 增加可选字段 `homeworkCheck`：只存最后一个非 `running` 的状态（`pending{jobId}` / `done{jobId,result}` / `failed`），用 H5 已有的 `shared/storedHomeworkCheck.ts` 规范形态校验。
- 门控：去掉「必须有 `onTeacherEvent`」，改为「这一轮在回复任务的 worker 里执行」（队列和直播都算）；本轮内等待 45 秒的上限不变，但要确认不超过 worker 的预算（`STUDY_JOB_BUDGET_MS`），超出就缩短等待、更早转成 `pending`。
- 状态查询和回执读回（客户端轮询的状态接口、断线重连的 observer receipt）要把 `homeworkCheck` 原样带回；直播流照旧另外发实时事件。

改哪些文件：`cloudflare/compat/_lib/study-jobs.ts`（收集最后状态并写进 `parsedResult`）、`cloudflare/api/ai/study-answer.js`（门控）、`cloudflare/api/studentPlan/`、状态投影所在文件、`shared/`（结果类型）、测试。

验收：队列投递（开关关）下，带图且学生要求检查的轮次能注册工具、任务结果里有 `homeworkCheck`；状态接口返回它；直播投递行为不变；超时转 `pending`；`parsedResult` 里没有 `running`。

### H5b 前端接线（H4b 之后）

在 H5 已完成的纯逻辑上接界面：`useSolveSession` 从实时事件**或**最终结果里取 `homeworkCheck` 存到老师回复上；`SolvePage` 在回复下显示（`running` 只在直播时出现，队列时用现有的等待状态）；点题、已讲、反馈、pending 轮询；A9（`allowQuestionExtraction` 改为 `apiProblemImages.length > 0 && !caption`）；「正在检查作业…」文案；`SolveRouteActions` 死字段清理。`useBatchCheckController` 仍有调用方（`App.tsx` → `useSolveSession` 的 `deps.batch`），这批评估：如果旧查错入口已全部去掉，就连同 `deps.batch` 一起删。

### H7 截图打磨（2026-10-29，本地截图 1280 / 390 × 日 / 夜后新增）

截图：本地完整应用 + 模拟数据（驱动 `test/browser/home-page-driver.ts`，分支 `claude/home-screenshots`）。用户决定（2026-10-29）：**主页老师对话顶上的「老师 | 队友」切换去掉**（列表已能切到队友和群聊）。

要改的：

1. 去掉 `SolveChannelSwitch`（`src/solve/SolveChannelSwitch.tsx`）在老师对话里的使用，以及只为它存在的「队友围绕这道题讨论」那一栏（`SolvePage.tsx` 里 `channel` / `showTeammates` 相关）；组件与文案无人使用就删掉。`TeammateChat` 本身（队友页在用）不动。
2. 老师对话顶栏不显示学科名「其他」：会话学科是 `general` 时不显示学科名；具体学科照旧显示。
3. 查错清单嵌在老师回复里时（`HomeworkCheckBlock` → `BatchCheckResultPanel`）：
   - 不显示「查找错题」大标题；
   - 「作业照片 N 张」前不出现孤立的「·」（学科名为空时不渲染分隔符）；
   - 「点一道，进入引导做题」改成不带「做题」的说法，例如「点一道，接着讲」（中英两份）；
   - 两层标题收成一层，手机上不折行成两行大字。
   - 页面级（若还有别处使用整屏面板）保持原样，用参数区分。
4. 宽屏老师空状态（问候卡片 + 输入框）在右栏里垂直居中，不贴在上部。
5. 选中队友时，右栏顶部（队友名胶囊、「…」「编辑」按钮）与顶栏分割线之间留出间距。
6. 查错 `pending` 等待卡片与回复同宽；查错 `running` / `pending` 时不显示会话空闲提示（「正在等你 · 不着急」一类）。
7. 手机左上角菜单 / 新建两个手绘图标在截图里糊成几条线：先查是不是只在无头浏览器里出现（例如滤镜或字体没加载）；是真问题就修，是截图环境问题就在实施记录说明依据。
8. 测试驱动：`test/browser/rosterSeed.ts` 的 `.msc-mates-back` 在新主页上同时匹配两个元素（strict mode），把选择器收窄，让 teammates-* 驱动在新主页上可用。

验收：重跑 `test/browser/home-page-driver.ts` 的 20 张截图，上面 1–7 在图里都看得到改善；相关单元测试通过。

## 6. 不做

- 不改队友、群聊、联机房间、私信本身的行为；不给群聊里的老师加工具（A6）。
- 不删 `/chat`、`mode: "chat"` 和旧聊天历史（A1）。
- 不写英文教学提示词（A7）。

## 7. 发布与安卓

- 本项全部是网页代码，打包进安卓 APK；安卓要等下一次打包。不涉及登录、Turnstile、CSP、存储 key、service worker 或外部域名。
- 线上目前不是 main（§1 最后一条）。发布 main 前要先由用户决定是否把 F18 / F19 和本项一起上线。

## 8. 实施记录

（各批在下面写自己的小节：做了什么、测试数、与清单的差异。）

### H3 实施记录

执行者：Claude（子 agent），分支 `claude/home-h3-prompt`，基于 `dea30179`。只改了 `cloudflare/compat/_lib/study-prompts.js` 的 `TUTOR_CORE` 开头一段，加 `test/conversation-prompts.test.js` 一条新测试。

**改了哪几句（新旧对照）**

- 旧：「你是 StudyWAM 的老师，现在在「做题」里陪学生解一道题。StudyWAM 的原则是「不给答案，只问下一步」……」
- 新，拆成三段：
  1. 「你是 StudyWAM 的老师。学生找你时，可能发来一道题、一个卡住的步骤、一张作业照片，也可能只是聊天、问概念、聊学习安排。先看他这一条是不是要你带着解一道具体的题，再决定怎么回。」
  2. 「是题目时（……）：」后面接**原来那句原则原文**（不给答案，只问下一步……把关键的那一步留给他自己完成），再加一句「下面从「每一轮怎么回」起的全部引导规则都照常执行。」
  3. 「不是题目时（聊天、问概念、问学习方法、聊学习安排或心情，没有要你带着解的具体题）：」像自然交流的学习伙伴那样直接回应，先给有帮助的回答；不套用解题步骤、不用提示阶梯、不必每轮以问题结尾，不说「我们来做题吧」或催他拿题；信息不足且会改变回答时才问一个必要的问题；情绪交流先理解感受；聊天时学生拿出题目就自然按题目引导，不向学生宣布切换方式；题目进行中插一句概念或题外话，仍按「其他情况」简短回应后回到题目。
- 「每一轮怎么回」起的全部内容（提示阶梯、学生出错 / 答对、其他情况、正确性）、`NODE_EVIDENCE_RULE`、`IMAGE_SOURCE_OF_TRUTH_RULE`、`CORRECT_ANSWER_CLARIFICATION_RULE`、`SOLVE_NOTES`、`chat` 提示词、模式白名单、字段和协议：一字未动。旧断言：没有修改或删除。

**测试**

- 新增 `test/conversation-prompts.test.js`「F20 H3：老师提示词合并……」：五门学科都断言旧句子消失、身份段、两段规则（题目→引导、非题目→自然交流）、「不宣布切换」、12 处原有引导规则原文仍在；`chat` 提示词不变。
- 命令：`node --experimental-strip-types --test test/conversation-prompts.test.js test/ask-claude.test.js test/study-turn.test.ts test/app-note.test.ts test/diagram-prompt.test.ts test/polish-2026-10-25.test.ts test/teacher-explain-skill.test.ts test/learning-eval-root.test.ts test/question-discovery.test.ts test/on-demand-diagrams-api.test.ts test/annotation-math.test.ts`（最后一个是 `rg` 找到的另一个引用 `getStudySystemPrompt` 的测试）。
- 结果 175 项，173 通过，2 失败：`test/ask-claude.test.js` 的「pending Pro 用户的 solve 和 explain 都经过同一 effective feature gate」「免费用户直接 POST mode=explain……」（状态码 503，日志为 `entitlement lookup failed`）。把 `study-prompts.js` 还原到 `dea30179` 单跑该文件，同样这 2 项失败（46 过 2 败），与本批无关，是本环境的既有问题；我没有改。
- `git diff --check` 通过。没有跑 `npm run verify`、全部测试、全套 typecheck、构建、浏览器和付费模型。

**与清单的差异**：无。顺带把 `test/annotation-math.test.ts` 也跑了（清单没点名，但它引用 `getStudySystemPrompt`）。

### H1 实施记录

执行者：Claude（sonnet 子 agent），分支 `claude/home-h1-layout`，基于 `dea30179`。

**做了什么**

- `/` 渲染新的 `src/home/HomePage.tsx`：登录后渲染 `TeammatesWorkspace`（从 `TeammatesPage.tsx` 导出的列表 + 对话区，原默认导出 `TeammatesPage` 行为不变），传入 `home` 参数：列表第一行是老师（头像、最近一条预览、到期复习数角标），右边默认是老师对话。老师对话就是原来的 `SolveRoute`，props 照 `runtime.solve` 原样传入。未登录或队友列表代码还没加载完时，老师对话单独显示（`.msc-home-solo` 用 `display: contents`，布局与改动前一致）。
- 队友列表代码用 `lazy` 在 HomePage 里加载（`lazyRoutes.ts` 的空闲预取保留，预热同一个模块），所以队友页的依赖（联机、聊天）不进主包；`SolveRoute` 仍在主包。
- `routeConfig.ts`：`teammates` 改 `navigation: "hidden"`；`solve` 路由名「老师」改「主页 / Home」（`shellCopy.routes.solve`，全仓没有别处用它表示老师）；侧栏和手机抽屉只剩 主页 / 书架 / 我的，到期角标仍挂在 solve 路由（现在是「主页」）。
- `RouteContent.tsx`：`/teammates` 用 `<Navigate replace>` 转到 `/`，查询串和 hash 原样带上（邀请链接 `?join=`、`?room=`、`?with=` 都能用）；`TeammatesRoute` 的 lazy 导出删除。
- `TeammatesPage.tsx`：新增 `{ kind: "teacher" }` 窗格（只在 home 里出现）；`?with=teacher` 在 home 里打开老师（在旧队友页里行为不变，仍是第一个群 / 队友）；选择会话时只改 `with / join / room` 三个查询参数，不再清掉地址上别的参数；被移除的队友 / 群在 home 里落回老师，旧页仍落回第一个群或空状态；`ConversationRow` 加 `badge`。
- 样式：新增 `src/home/home.css`；`src/app/phoneSlim.css` 里手机上「选中队友对话时应用顶栏让开」的两条规则加 `:not([data-pane="teacher"])`，老师窗格保留应用顶栏。
- 文案：新增 `src/copy/home.ts`（老师那一行的空预览、到期角标的无障碍文字，中英两份）；`shell.ts`（routes.solve）、`help.ts`、`onboarding.ts` 里「侧栏第一项『老师』」「做题页」「队友页」「首页」等说法改成「主页」，中英两份。
- 新增 `src/home/teacherPreview.ts`：老师那一行的第二行（回复中 / 最近一条文字 / 只有图 / 还没有消息）。

**老师对话不丢状态的做法**

`HomePage` 把 `<SolveRoute>` 作为 `home.pane` 交给 `TeammatesWorkspace`，窗格容器 `.msc-home-teacher` 始终渲染，选了别的会话时只加 `hidden`（`home.css` 里 `.msc-home-teacher[hidden] { display: none }`，否则会被自己的 `display: flex` 盖掉）。React 看到的是同一个元素，老师对话不卸载，输入框草稿、滚动位置等本地状态都在；`test/home-page.test.ts` 用「切到队友再切回，DOM 节点相同、挂载 / 卸载计数不变」守住。会话本身（`useSolveSession`、`useReviewChat`）原本就在 App 层，不受影响。

**为什么 `HomePage` 还要读 `conversation` / `reviewChat.view.active`**

- 手机：`/` 默认先显示列表，但会话进行中（`conversation` 非空或复习轮次进行中）时直接进老师对话。书架「开始复习」、历史记录「继续」、重做等现有入口跳到 `/` 后要立刻看到老师，这是清单第 3 条的落点。
- 其他窗格开着时，进行中的标志从无变有（例如在队友对话里触发「开始复习」），或应用的「主页」/「新题」按钮把地址改回 `/`（清掉了 `?with=`），会自动切回老师。

**测试**（均在本机跑，没跑 `npm run verify`、全部 `test/*`、完整 typecheck、构建和浏览器）

- 清单点名的 10 个文件 + `test/home-page.test.ts` + `test/teammates-page-no-teacher.test.ts`，以及按 `rg` 找到的相关测试 `review-chat-entry`、`router-navigation`、`route-policy`、`help-onboarding-ui`、`body-text-scale`、`desktop-layout`、`polish-2026-10-25`，加上渲染 `RouteContent` 在 `/` 的 `solve-route-render`、`teacher-explain-skill-client`、`support-surface-render`、`chat-explain-route-render`、`history-route-render`、`wrong-book-route-render`、`cards-route-render`、`student-plan-render`：共 27 个文件，240 项全部通过。
- 新增 `test/home-page.test.ts`（11 项）：主导航三项、老师在列表第一位且宽屏默认打开、`?with=teacher`、手机列表 / 会话中直接进对话、预览与角标、无队友时老师仍在、切换后老师对话不卸载（DOM 节点与挂载计数）、`/teammates?with=…#…` 转向保留查询串和 hash、队友对话开着时开始复习 / 点「主页」回到老师、预览函数。
- `npm run typecheck:app` 通过；`git diff --check` 通过。

**改动了别的测试的断言（逐条说明）**

- `test/nav-tabs.test.js`、`test/app-shell-nav-a11y.test.ts`、`test/review-chat-entry.test.ts`：主入口由 `solve / teammates / notebooks / mine` 变成 `solve / notebooks / mine`；侧栏标签 `老师 / 队友 / 书架 / 我的` 变成 `主页 / 书架 / 我的`；高亮和角标从「老师」变成「主页」（路由键不变）。`nav-tabs` 里另加 `teammates` 路由为 `hidden`、路径仍是 `/teammates` 的断言；`app-shell-nav-a11y` 的深链归属里加了 `teammates → solve`。
- `test/router-navigation.test.ts`：未知地址落到默认页后，被点亮的主入口名称由「老师」改为「主页」。
- `test/router-host.test.js`：`RouteContent` 不再从 `lazyRoutes` 引 `TeammatesRoute`、不再静态引 `SolveRoute` 值（改为 `HomePage` + 类型引入）；新增 `/` 渲染 `HomePage`、`/teammates` 用 `Navigate` 带查询串转向的断言。
- `test/help-onboarding-ui.test.ts`：引导第 2 步（老师是谁）中英文案按新说法改了匹配的正则，断言的意思（同一位老师、共用人设与记忆、参考学习阶段）不变。
- `test/help-route.test.ts` 的「enabled help is canonical…」在基线 `dea30179` 上就失败（要求页面含「同一位 AI 老师」，帮助页文案里没有）。顺手把帮助页那一句改成「队友群里的老师也是同一位 AI 老师」，该项现在通过。

**与清单的差异和假设**

- 清单写「把 `TeammatesPage.tsx` 拆成 `TeammatesList`、`TeammatesPane`」。实际没有拆文件：把原来的内部组件 `Teammates` 导出为 `TeammatesWorkspace` 并加可选的 `home` 参数，列表、各 pane、预览、房间区全部复用，没有复制代码。理由：拆开要搬动近百行共享状态（`pane`、`listOpen`、预览、房间），收益小、风险大；`HomePage` 只负责把老师对话和老师那一行的数据交进去。
- `isPageTarget`：`teacher` 仍不是「会话目标」（旧页行为和 `teammates-page-no-teacher.test.ts` 不变）；老师在 home 里是独立的 `teacher` 窗格，不是存着的单人老师 `TeammateChat`。
- 宽屏默认选中老师靠状态初值，不靠 `matchMedia`；手机先显示列表靠原有 `data-view="list"` + CSS 断点（≤767px）。
- 老师那一行的预览取自屏幕上这一场对话的最后一条，不是历史里最近一场；没有对话时显示「发题目、拍作业，或者随便聊聊」。
- 题目侧栏（`PaperSolveSidebar`）：1024–1599px 宽时在 `home.css` 里收起并把会话改成单列，≥1600px 保留；断点是估算值，需要真机 / 浏览器看。
- 1024px 以上，老师有进行中的会话时全局 CSS（`msc-theme.css` 的 `:has(.msc-solve-page.is-active)`）会把应用顶栏藏掉；老师窗格被隐藏时这条规则仍会匹配，所以 `home.css` 在选中队友时把顶栏显示回来。
- `App.tsx` 里 `headerControls`（科目行）和 `msc-page-session` 仍按 `tab === "solve"` 判断，所以主页上选中队友时顶栏仍会显示科目行；`App.tsx` 不在 H1 的文件范围，没动。
- 发布影响：本批全部是网页代码，只改路由、布局和文案，不涉及登录、Turnstile、CSP、存储 key、service worker 或外部域名；安卓要等下一次打包。

**需要真机 / 浏览器看的点**

1. 1280 宽、日 / 夜：应用侧栏 + 列表 + 老师对话三列是否放得下；有进行中的题目时题目侧栏是否收起，≥1600 是否出现。
2. 390 宽：`/` 先看到列表，老师在最上面；点老师进对话，顶部「返回对话列表」可回列表；应用顶栏（菜单、新题）在老师窗格里仍在，选队友时仍是队友自己的标题行。
3. 切到队友再切回老师：输入框草稿、滚动位置、进行中的回复都在。
4. 在队友对话里点侧栏「主页」或「新题」会回到老师；书架「开始复习」、历史「继续」、重做在手机上直接落在老师对话。
5. 旧链接：`/teammates`、`/teammates?with=…`、联机邀请链接 `/teammates?join=CODE` 转到 `/` 后行为正常。
6. 主页上选中队友时顶栏的科目行（见上，`App.tsx` 未动）是否显得多余，需要用户决定是否在后续批次里处理。

### H2 实施记录

执行者：Claude（sonnet 子 agent），分支 `claude/home-h2-one-teacher`，起点 `dea30179`。

**做了什么**

- `src/solve/HomeComposer.tsx`：去掉 `AskModeSwitch`（引导做题 / 查找错题 / 我来讲 / 聊天）、`AskModeKey`、`mode` / `onModeChange` / `explainLocked` / `explainActive` / `onToggleExplain` / `onOpenChat` / `hideModeSwitch` / `general` 这些 props，以及查找错题模式下的“当前套餐不支持图片”提示。只剩一个输入框；占位符 `paperSolveCopy.homePlaceholder`；输入框 `aria-label` 用 `inputMessage`，发送按钮用 `sendMessage`；深度思考 / 联网开关不再随模式隐藏。`inputId` 保留。
- `src/solve/SolvePage.tsx`：去掉 `askMode`、`explainShortcut` 状态；首页发送一律 `runTurn(null, true)`（线上 `mode: "solve"`），重做（`isRedo`）仍是 `runTurn(null, true, chatImages, { redoRecall })`。去掉首页查找错题的等待块（`batchWaiting`）、`BatchCheckErrorBlock`、`BatchCheckResultPanel` 和相关 props（`onOpenChat`、`onCancelBatchCheck`、`handleBatchCheck`、`handleBatchCheckFeedback`、`batchCheckBusy` / `Submitting` / `Error*` / `FeedbackGiven` / `ThinkingPhase` / `Images`）。保留：`batchCheck`（选清单里一道题之后的 `BatchIssueProgress` / `BatchConversationActions`）、`handleBatchIssueSelect`、`clearBatchCheck`、`batchDoneIssueIds`。第二个 HomeComposer（拆题清单下面）只在 `pendingQuestions` 时出现。
- `src/solve/SolveRoute.tsx`：不再把 `onOpenChat` / `handleBatchCheck` / `onCancelBatchCheck` / `handleBatchCheckFeedback` 传给页面。`SolveRouteActions` 里的 `openChat` / `submitBatchCheck` / `cancelBatchCheck` / `sendBatchCheckFeedback` 字段**保留**（`src/app/runtime/routes/solve.ts` 还在提供，那里不属于本批），注释写明已无用，待 H1 / H5 清理。
- 删除 `src/solve/SolveModeTools.tsx`（`SolveModeTools`、`InlineBatchCheckTool` 全仓库无引用，是死代码）。
- `src/copy/paperSolve.ts`：删 `askModesLabel`、`askModes`、`explainLockedHint`、`explainSeePlans`；新增 `homePlaceholder`（中：「发题目、照片，或者想聊的事…」；英：「Send a question, a photo, or anything you want to talk about…」）。
- `src/copy/solvePage.ts`：删无入口的键 `chatPlaceholder`、`inputReview`、`inputProblem`、`startReview`、`startGuide`、`reviewNoImages`、`findingMistakes`、`modes`、`switchMode`、`inlineCheck*`、`checking`、`startCheck`（中英各一份）。
- `useBatchCheckController` **没有改**：后台恢复逻辑原样保留（不再有新入口；恢复出来的旧任务在首页不再显示等待 / 结果 / 错误，H5 决定去留）。`src/App.tsx`、`src/app/`、`src/teammates/`、`src/home/` 没有碰。
- `explainRequested` 在 `useSolveSession.ts`、`studyApi.ts` 和服务端仍保留（重做追问等路径、服务端协议仍接受），只是首页不再发送它。

**测试（均用 `node --experimental-strip-types --test`）**

- 清单点名的 10 个文件，加上 `rg` 找到的引用 SolvePage / HomeComposer / askMode / 文案的 19 个测试文件（`solve-route-render`、`question-discovery-ui`、`bounce-learning-path`、`paper-solve`、`paper-completion`、`active-session-layout`、`session-stop-behavior`、`teacher-due-review`、`redo-images`、`design-tokens`、`solve-batch-lifecycle`、`review-chat-flow`、`notebook-picker`、`solve-redraw-guard`、`solve-practice-forbid`、`latex-rendering`、`teacher-byline`、`nav-tabs`、`router-host`、`app-shell-nav-a11y`）：共 255 项，254 通过，1 失败。
- 唯一失败是 `test/design-tokens.test.ts` “scaled font-size … 12px floor”：`src/explain/explainCheckedMessage.css:50` 写了 `calc(15px * var(--text-scale, 1))`，与本批无关（改动前的同一份起点就已存在，本批没碰该文件）。
- `npm run typecheck:app` 通过；`git diff --check` 通过。没有跑 `npm run verify`、全部 `test/*`、全套 typecheck、构建或浏览器。
- `npm run i18n:baseline`：基线仍是 89 处 / 15 个文件，没有变化。本批删的是 copy 模块里的键，不在 CJK 棘轮统计里，代码里也没有新增写死的中文。

**测试断言的改动（均为断言已被用户决定去掉的入口，改成“不再出现”）**

- `solve-page-render.test.js`：首页不再含 引导做题 / 查找错题 / 我来讲 / `msc-mode-*`；新增只有一个 `textarea`、占位符是新句且不带「做题」；后台恢复批量任务不锁输入框的断言保留。
- `solve-route-render.test.ts`：同上；“用量被拦住只显示提示”原来靠 `/引导做题/` 不出现，改为 `msc-home-composer-input` / `msc-home-send` 不出现，否则变成空断言。
- `page-split-interactions.test.ts`：“我来讲”快捷、“聊天按钮”两个用例换成一个“没有模式切换 / 快捷 / 聊天入口，占位符不带做题”的用例，并保留无图片权益时锁图片按钮点击去订阅页。输入框 Enter / IME / 粘贴 / 停止的用例只去掉了多余的 `mode` 参数。
- `teacher-explain-skill-client.test.ts`：首页“我来讲”(Pro/Free) 两个用例改成“没有按钮，发送是 `runTurn(null, true)` 且不带 `explainRequested`”；“查找错题模式下点我来讲”用例删除（对应入口已不存在）。`explainRequested` 的请求体 / 服务端用例未动。
- `question-discovery-ui.test.ts`：“切到查找错题隐藏目录再切回”改成“首页没有模式切换，候选题目录一直在，只有一个输入框”。
- `bounce-learning-path.test.ts`：“批量检查等待屏动画”改成“首页不再出现批量检查等待屏和模式切换”。
- `composer-autosize`、`polish-2026-10-25`、`teacher-byline`、`teacher-due-review`：只删了已不存在的 `mode` / `onModeChange` / `handleBatchCheck` 参数。

**与清单的差异和假设**

- 清单写“`SolveModeTools.tsx` 改”，实际它是无引用的死代码，直接删除。
- 为了不动 `src/app/`，`SolveRouteActions` 里四个已无用的字段留着（见上）。
- 恢复出来的旧批量检查结果现在在首页不可见（因为入口和 UI 都去掉了），这与清单第 2 条“先保留后台恢复逻辑”的字面意思一致，但页面恢复后用户看不到旧结果；H5 要么把清单显示进对话，要么删掉控制器。
- “去聊天”入口去掉后，`/chat` 路由和 `mode: "chat"` 不变（A1）。

**需要真机 / 浏览器看的点（本批没做）**

- 1280 / 390 × 日 / 夜：首页只有一个输入框，上方没有模式条，布局没有留空；`.msc-ask-modes` 相关 CSS 已无使用方，是否清理留给后续。
- 发文字、发图片都进入老师对话；重做、到期复习、`LastStoppedCard`、老师选项照常。
- 拆题清单出现时下面的输入框仍可用。
- 安卓影响：纯网页界面改动，打包进 APK；不涉及登录、Turnstile、CSP、存储、service worker、外部域名。

### H4 实施记录

执行者：Claude（sonnet 子 agent），分支 `claude/home-h4-homework-tool`，基线 `dea30179`。只动服务端和共享协议，没有改 `src/`，没有改 `cloudflare/compat/`。

**工具**

- `check_homework`，无参数（`additionalProperties: false`），定义和固定规则（英文）在 `cloudflare/api/studentPlan/homeworkTool.ts`（`CHECK_HOMEWORK_DEFINITION`、`HOMEWORK_TOOL_RULES`）。规则写明：学生明确要求检查 / 批改作业，或一次发来多题作业照片问对不对时才用；单道题或某一步照常引导；每答最多 1 次；调用前先说一句在检查；结果为 done 时只说几道可能有问题、点两道题号、问先讲哪道，标「不确定」的说「可能有误」；pending 时说「还在检查，好了会出现在下面」；拒绝原因用人话说，不露工具名和错误码。
- 照片从**本轮最后一条学生消息**的内联 base64 图片里取（`homeworkImagesFrom`），模型不传任何东西。超过 4 张（`HOMEWORK_CHECK_MAX_IMAGES`）返回 `too_many_images`，不提交。

**门控**

- 注册条件（`buildHomeworkTools`，`teacherTools.ts`）：单人老师轮次（`!turn.teammate`）、答案阶段、本轮有图片、直播里能送出老师事件（`onTeacherEvent` 是函数，即图片任务的直播流）、模式是 solve / chat、`memoryToolsAllowed`、账号 `features.batchCheck === true`（全免费模式 `isAllFreeProductMode` 直接开放）、有队列绑定（`env.STUDY_JOBS`）。权益读取失败或超时 = 不注册，这一轮照常教。Free 套餐本来就有 `batchCheck`，所以 Free 也有这个工具。
- **与清单的差异（接线）**：`study-answer.js` 原来的 `soloTeacher` 要求本轮没有图片，所以老师工具从不出现在带图轮次。新加 `homeworkTurn = !turn.teammate && 有图 && 答案阶段 && typeof onTeacherEvent === "function"`，传给 `turn.ts` 的加载器；带图轮次**只**拿到这一个工具（返回在 `homeworkTools` / `homeworkRules`，不进 `teacherTools`），其余老师工具（洞察、生成、书架、讲题检查、选项）仍只在无图轮次。没有直播通道的图片任务（轮询取结果）不注册：否则 pending 的任务 id 送不到学生。`reviewChat` 的 `offerAvailable` 因此不受影响。
- 队友页的老师（`teammate.id === "teacher"`）和同学（`mate-…`）都是 `turn.teammate` 轮次，`homeworkTurn` 为 false，不注册。

**扣费路径（工具层不扣费）**

- 提交走 `cloudflare/api/studentPlan/homeworkJobs.ts`：用 `createBatchCheckSubmitHandler`（`batch-check-submit.js`）和 `createBatchCheckStatusHandler`（`batch-check-status.js`），注入方式与 `handleBatchCheckSubmit` / `handleBatchCheckStatus` 相同（`workerUrl`、`QUEUE_RUNTIME_SECRET`、`queueFetch`、`resolveProviderTokenPricing`）。提示词、模型（含 Jev 首轮）、整单校验、`assertStudyModeFeature`、`reserveTokenUsage` 预扣、worker 结算、失败退款全部是原来那一份。
- 确定性任务 id：submit 处理器不接受外部 id，所以 `withJobId` 给它一个只在 `batch_check_jobs` 的 `insert` 里补 `id` 的客户端代理。id = `deterministicUuid(["teacher-homework:v1", 用户, 各图 SHA-256, 学生本地日期, 第几次])`（`homeworkJobId`）。同一用户同一天同样的照片 → 同一 id：先用 status 查，找到就沿用，**不再 submit、不再预扣**；id 已被占用时 insert 失败，submit 处理器按它原有逻辑释放预扣。只有「前一次已 failed（已退款）」才用下一个编号重试，每组照片每天最多 3 次（`HOMEWORK_MAX_ATTEMPTS`）；`needs_reconcile` 不重试（原任务可能还在对账）。
- 每答最多 1 次（`createChargeBudget(1)`）。

**时限**

- `HOMEWORK_TOOL_WAIT_MS = 45_000`（与 `EXPLAIN_TOOL_TIMEOUT_MS` 同级），再受工具循环剩余时间和中止信号限制；每 2.5 秒（`HOMEWORK_POLL_MS`）读一次 status（走 status 处理器，所以失联重派发等恢复逻辑照常工作）；submit 本身最多 20 秒。时限内完成 → done；否则 pending，任务继续跑，不取消。submit 超时 / 抛错 → rejected `unavailable`（下次再问按同一 id 找回，不会重复扣）。

**整单失败**

- worker 已经在长度截断 / 格式不全时让任务 failed。工具对 `succeeded` 的任务再验一次（`homeworkResultFrom` → `parseBatchCheckResult` + `homeworkResultAccepted`）：`parseFailed`，或 `complete` 为 false 且没有任何 `unreadable`（半截清单），或条目超过 200 条，一律当失败，不交任何半截结果。比 worker 更严的一点：worker 对 `partial` 且无 `unreadable` 的结果放行（界面显示「未完成」一行），工具层不放行。
- 所有失败（`feature_locked`、`quota_exhausted`、`too_many_images`、`not_found`、`limit_reached`、`invalid_arguments`、`unavailable`）都转成 `{ ok: false, rejected }` 交给老师，metadata 带 `{status:"failed"}`，不抛出，整轮不失败。

**`homeworkCheck` 事件**（`shared/teacherTools.ts` 的 `HomeworkCheckEvent` / `homeworkCheckFrom`，登记在 `shared/studyStreamEvents.ts`，不存储，旧客户端按 unknown 忽略）

```ts
type HomeworkCheckEvent =
  | { status: "running" }                       // 老师开始检查（等待区状态行）
  | { status: "pending"; jobId: string }        // 没按时完成；jobId 是 batch check 任务 id，/batch-check-status?jobId= 可查
  | { status: "done"; jobId: string; result: BatchCheckResult }  // 完整清单
  | { status: "failed" };                       // 没有清单，清掉 running 状态
```

- `result` 是 `shared/batchCheck.ts` 的 `BatchCheckResult` 形状：`{ rawText: "", issues[], unreadable[], allClear, hasRemainder, parseFailureCode: null, parseFailed: false, complete, imageCount }`；`issues[]` 每项 `{ imageIndex, number, status: "problem", confidence: "certain" | "image_affected", errorType, transcript（≤2000 字）, hasFigure }`，`unreadable[]` 每项 `{ imageIndex, number, status: "unreadable", reason, message }`。可直接交给 `parseBatchCheckResult` / `BatchCheckResultPanel`。事件里**没有** `usage`（`/batch-check-status` 的 `result.usage` 才有，H5 需要刷新额度时从那里取）。
- 一次工具调用的事件顺序：`running`，然后 `done` / `pending` / `failed` 之一。已完成的任务再次调用会直接给 `done`（不经过 `pending`）。
- 不发 `teacherTool` 状态事件：没有给 `TEACHER_TOOL_KINDS` 加 `homework`（加了会让 `src/copy/teacherTools.ts` 的 `status[kind]` 类型报错，而 H4 不改 `src/`），状态行由 `running` 事件承担，H5 自己出文案。
- 事件经过的路径：`studyTools.ts`（`CHECK_HOMEWORK_TOOL` 的 toolPending / toolResult）→ `collectStudyStream`（`onTeacherEvent`）→ 图片任务直播 `createStudyJobStream`；文字流 `createStudyStreamingBody` 也能发（目前文字流轮次不会有这个工具）。事件不进回执、不进 `progress_text`。

**与清单的其它差异**

- 除清单列的 `shared/studyStreaming.ts` 外，事件还要登记到 `shared/studyStreamEvents.ts`（名字表和解码）、`shared/collectStudyStream.ts`、`shared/studyJobStream.ts`（转发），类型和解析放 `shared/teacherTools.ts`（与 `explainCheck` 同处）；`test/study-stream-wire.test.ts` 的事件白名单样例同步加了 `homeworkCheck`。
- 新增文件还有 `cloudflare/api/studentPlan/homeworkJobs.ts`（上面的提交 / 读取适配）。
- 安卓影响：服务端 + 共享协议，网页和 APK 的旧代码遇到 `homeworkCheck` 都按未知事件忽略；本批不改登录、存储、CSP、第三方域名。

**测试**

- 新建 `test/teacher-homework-tool.test.ts`：**28/28** 通过。覆盖 注册门控（有 / 无 `batchCheck`、全免费、无图、历史消息里的图、权益读取失败、无队列、队友 / 同学 / 无直播通道 / 非 solve-chat 模式不注册）、完整清单、全对、含看不清的清单、截断 / 半截 / 解析失败 / 超长 整次失败、failed / needs_reconcile、超时转 pending（时限与中止）、重复调用复用同一任务不重复提交、换日 / 换图是新任务、失败后下一个编号重试与上限、每答 1 次、各种拒绝转 rejected 且不抛出、submit 竞争、超过 4 张、事件解码 / 编码和两条流的转发、真实答案处理器（`createAskClaudeHandler`）和真实 durable 图片任务（`createStudyJobHandlers`）里的端到端、`withJobId` 和真实 batch check submit / status 处理器的 id 注入。
- 清单里点名的 13 个测试文件合计 249 项，247 通过；2 项失败是 `test/free-batch-check-entitlement.test.ts` 的前两项（503，在基线 `dea30179` 上同样失败，与本批无关）。另外跑了引用 `studyStreaming` / `collectStudyStream` / `studyJobStream` / `study-answer` / `turn.ts` 的 30 个测试文件：与基线逐项对比，仅多出的 `study-stream-wire` 一项已随白名单样例修好，其余 23 项失败（`web-search-integration` 等）在基线上同样失败。
- `npm run typecheck:cloudflare`、`typecheck:app` 通过；`typecheck:tests` 只剩 `test/review-card-sm2.test.ts` 一处既有错误（基线同样存在）；`git diff --check` 通过。没跑完整 verify、没有浏览器、没有真实模型调用。

**给 H5 的提示**：`homeworkCheck` 的 `pending.jobId` 就是 `/batch-check-status?jobId=` 能查的任务；`done.result` 可直接渲染；`failed` 只表示这次没有清单，老师的话里已经说明。

### H5 实施记录

执行者：Claude（sonnet 子 agent），分支 `claude/home-h5-homework-client`，基线 `b047ccba`（H2 + H4）。**只做完了纯逻辑和数据通路；界面接线、A9、控制器清理没有做，原因是 A10 没有通过（见下）。**

**A10 结论：不成立（按仓库里的配置）。停在这里等主 agent 决定。**

- 完整应用里每一轮老师回答都以 durable 方式提交：`src/ai/replyRecoveryStorage.ts:195` 给请求体加 `durable: true`，`SolvePage`/`useSolveSession` 的 `persistentRequest`（`canPersistHistory()`）在完整应用里恒为真，所以走 `durableStudyReply`。
- 服务端 `cloudflare/compat/_lib/study-jobs.ts:1015-1019` 的投递方式：`durable` + `stream` 且 `STUDY_DURABLE_STREAM_ENABLED === "1"` 才是 `durable_stream`（有直播流、有 `onTeacherEvent`）；`durable` 但开关没开，就是 `queue`（后台队列执行，客户端轮询 `/api/study-reply-status`），**没有直播流，`homeworkCheck` 事件无处可发**，H4 的 `homeworkTurn` 门控（要求 `onTeacherEvent` 是函数）因此不注册 `check_homework`。
- `STUDY_DURABLE_STREAM_ENABLED` 默认关闭，没有写进 `wrangler.jsonc`（只有 `STUDY_IMAGE_STREAM_ENABLED: "1"`，它只管不带 `durable` 的老式图片直连）；ROADMAP 2026-10-23 与 `PERFORMANCE_PLAN.md` §2.8.11 都写明“默认关闭，是否开启由 Albert 决定”。线上控制台里是否另有该变量，仓库里查不到。
- 开关打开时这条路是通的：H4 的 `test/teacher-homework-tool.test.ts` 用 `STUDY_DURABLE_STREAM_ENABLED: "1"` 的真实 durable 图片任务跑通了 `running` → `done`；客户端 `durableStudyReply` 的 `openStream` 读 `/api/study-reply-stream`，事件经 `studyApi.ts` 的流读取交给页面。但事件只在直播连接上发一次、不进回执，**连接中途断开（`durableStudyReply` 会重连）时清单会丢**，pending 的 jobId 也一样丢，页面没有第二条途径拿到。
- 可选的出路（都不在本批）：(a) 由 Albert 决定在线上打开 `STUDY_DURABLE_STREAM_ENABLED`；(b) 服务端补一条：把 `homeworkCheck` 的最后一个事件存进任务结果（回执 / `/api/study-reply-status` 的结果里带上），让 queue 投递和断线重连也能收到，这样 H4 的门控可以放宽到 queue 投递的图片轮次；(c) 两者都做。选 (b) 要回到 H4 改 `cloudflare/`。

**因此没做的（待 A10 定了再做）**

- A9（首轮发图且写了文字时不走识题）：这条只有在老师真能收到 `homeworkCheck` 时才有意义；现在改会让“图片 + 文字”的首轮白白失去拆题清单，所以没动 `useSolveSession.ts` 的 `allowQuestionExtraction`。改法很小：`apiProblemImages.length > 0 && !caption`。
- `SolvePage`/`SolveRoute`/`useSolveSession` 里的显示和点题接线、`useBatchCheckController` 及 `SolveRouteActions` 死字段的清理、`src/copy/` 新文案（“正在检查作业…”）：都没做。现在 `useBatchCheckController` 仍有调用方（`App.tsx` → `useSolveSession` 的 `deps.batch`），所以也不满足“无调用方才删”。

**做了什么（纯逻辑 + 数据通路，全部不改变现有界面行为）**

- `shared/storedHomeworkCheck.ts`（新）：保存形态 `StoredHomeworkCheck` = `pending{jobId}` / `done{jobId, result, seen?, feedbackGiven?}` / `failed`；`storedHomeworkCheckFrom` 把值读回成唯一的规范形态（清单走 `homeworkCheckFrom`，半截清单和解析失败都是 null；`seen` 只留清单里真有的题号、去重；`running` 不保存）；`homeworkIssueId`（与 `questionQueue.batchIssueId` 同一个 `batch:图:题`）。
- `shared/conversationCloud.ts`：消息字段白名单加 `homeworkCheck`，只能在老师回复上、必须等于规范形态，否则 `invalid_homework_check`（照 `choices` 的写法）。
- `src/history/historyPersistence.ts`、`historyRestoration.ts`：保存和恢复老师回复上的 `homeworkCheck`（`running` 与半截清单在这里被丢掉）；刷新后清单和已讲标记都在。
- `src/ai/studyApi.ts`：新增选项 `onHomeworkCheck(event)`，在 `start` 之后、`done` 之前把 `homeworkCheck` 事件交给调用方；乱序忽略，不影响回答。没有调用方传它，现有行为不变。
- `src/teacherTools/homeworkOnMessage.ts`（新，纯逻辑）：附上（`withHomeworkCheckOnMessage`，完成的清单不会被后来的 live 事件覆盖）、读回（`homeworkCheckOf`、`homeworkListOf`、`homeworkForReply`）、`pending` → `done`/`failed`（`homeworkOutcomeFromJob` 把 `/batch-check-status` 的结果变成事件，没成整份清单一律 failed；`settleHomeworkCheck` 只改仍在等这个 jobId 的回复；`pendingHomeworkJobs` 列出要接着轮询的任务）、已讲标记（`withHomeworkIssueSeen`）、“都没错”反馈（`withHomeworkFeedback`）、回合开始时的快照与当前对话合并（`withCurrentHomeworkChecks`，防止回答期间 pending 完成被旧快照盖掉，做法同 `withCurrentNodeAnnotations`）、点一道题要发什么（`homeworkIssueTurn`：按保存的清单按 id 找题，文字由传入的 `caption` 生成——接线时传 `solveSessionCopy.batchIssueCaption`，图片用 `sourceImagesForQuestion` / `modelImagesForQuestion` 从那轮学生消息的图片里取；需要原图而本机没有时返回 `need_original`，接线时显示 `needOriginalImage`）。

**测试**

- 新建 `test/homework-on-message.test.ts`：**20/20** 通过（附上 / 读回 / pending→done / failed / 已讲标记 / 云端白名单读回 / 历史保存与恢复 / 流读取 / 点题的文字与图片 / 缺原图）。
- 一次合并运行：计划点名的测试文件（`teacher-homework-tool`、`teacher-tool-client-hooks`、`teacher-tool-actions`、`teacher-explain-skill-client`、`batch-check-async`、`solve-page-render`、`solve-route-render`、`study-api`、`review-chat-entry`、`page-split-interactions`、`question-discovery-ui`、`i18n-copy`、`i18n-cjk-ratchet`）加上 `rg` 找到的引用 `conversationCloud` / `historyPersistence` / `historyRestoration` / `studyApi` 的测试文件，共 1362 项，1338 通过，24 失败。24 项失败逐项在基线 `b047ccba` 上对照过，**全部在基线上同样失败**：`web-search-integration` 20 项（基线同为 20）、`study-api-reply` 1 项（“solve discovery keeps its raw response…”）、`chatgpt-worker` 1 项和 `combined-service-database` 1 项（本地 R2 / MCP HTTP）、`mcp-learning-writes` 1 项（该文件在基线上本地监听挂起，本次是手动结束的）。点名的基线失败 `design-tokens`、`ask-claude`、`free-batch-check-entitlement` 不在这批文件里，没有变多。
- 没有改动旧断言，没有删断言。
- `npm run typecheck:app`、`npm run typecheck:cloudflare` 通过；`typecheck:tests` 只剩 `test/review-card-sm2.test.ts` 的既有错误；`git diff --check` 通过。没跑完整 verify、没有构建、浏览器和真实模型调用。
- `npm run i18n:baseline` 没跑：本批没有新增或迁移界面文案，没有写死的中文，基线不变。

**与清单的差异**

- 清单第 1 条要求的存储、云同步、历史恢复已做，但事件还没有接到 `useSolveSession`，所以线上不会真的存下任何 `homeworkCheck`。
- 新增 `shared/storedHomeworkCheck.ts`（清单只写了改 `conversationCloud.ts`）：读回函数要被云端校验和 `src` 共用，放进 `teacherTools.ts` 会改动 H4 的文件。
- `needs_reconcile` 的 pending 任务按“还没结束”处理（保持 pending，下次打开再查），而不是旧批量检查那样当作失败。

**需要真机看的点**：本批没有界面改动，无需真机。等 A10 定下来、界面接好后：图片 + 文字首轮不再出现拆题清单；清单出现在老师回复下面；点一道题在同一对话里接着讲；刷新后清单和已讲标记还在；断线重连时清单不丢（见上面的风险）。

**安卓影响**：本批只加共享协议字段、历史字段和一个可选回调，不涉及登录、Turnstile、CSP、cookie/存储 key、service worker、第三方域名。界面接线后，旧版 APK 读到带 `homeworkCheck` 的云端对话时，其云端白名单（`canonicalSession`）不认识该字段，校验可能不通过（与 `choices` 当初引入时同类），要等下次打包；现在没有任何代码写入这个字段，所以本批不会发生。

### H4b 实施记录

执行者：Claude（sonnet 子 agent），分支 `claude/home-h4b-result`，基线 `b4f3da9f`（H2 + H4 + H5 纯逻辑）。只改服务端和 `shared/`，没有改 `src/`，**没有新增迁移、没有改 SQL**：`persist_study_reply_provider_result` 的 `p_parsed_result` 是 jsonb 原样存。

**门控信号**

- `createAskClaudeHandler` 新增构造参数 `replyJobWorker`（默认 false），由 `cloudflare/compat/_lib/study-jobs.ts:1415` 的回复任务 worker 传 `true`；不读请求 JSON，请求无法伪造。`homeworkTurn = 非队友 && 有图 && 答案阶段 && replyJobWorker === true`（`cloudflare/api/ai/study-answer.js:357`）。不再要求 `onTeacherEvent`。队列（开关关）和直播都经过这个 worker，所以都算；同步直连（`ask-claude.ts`）、队友轮次不传，不注册。
- 门控其余部分不变（`turn.ts` 的 `homeworkPossible`、`buildHomeworkTools`：`batchCheck` 权益、全免费模式、`env.STUDY_JOBS` 队列绑定）。`turn.ts` 里 `homeworkTurn` 的注释已改写。

**写入点**

- 收集：`shared/collectStudyStream.ts:37`。流里每个非 `running` 的 `homeworkCheck` 都过 `storedHomeworkCheckFrom`，保留最后一个合格的（后来的半截清单不覆盖已有的整份），放进返回结果的 `homeworkCheck`。这条路在有无 `onTeacherEvent` 时都走，所以队列也收集得到。实时事件照旧经 `onTeacherEvent` 另外发出。
- 落库：`cloudflare/compat/_lib/study-jobs.ts:538` 的 `studyReplyParsedResult` 把 `homeworkCheck`（再过一次 `storedHomeworkCheckFrom`）写进 `parsedResult`，随 `onProviderResult` 的回执（`persist_study_reply_provider_result`）保存；回执重试路径（同函数）和无回调的兜底路径（`:1623`）同样带上。`running`、半截清单、解析失败都是 null，不会出现在 `parsedResult` 里。首次完成时 worker 的回答 JSON（`response`）也带这个字段（数据本身来自同一份）。
- 这是对原来「老师事件不进回执」那条注释（`study-jobs.ts:1409` 附近）的唯一例外，注释已改写：只有 `homeworkCheck`，其余老师事件仍不进进度和回执。

**读回点**

- `/api/study-reply-status` 本来就返回 `job.response`（不做字段白名单），所以 `homeworkCheck` 原样带回；`response` 缺失时的兜底 `buildStudyReplyResponse(parsed_result)`（`study-jobs.ts:543`，状态接口 `fallbackResponse` 与恢复路径共用）把 `homeworkCheck` 单独取出，用 `storedHomeworkCheckFrom` 校验后再放回：非规范形态（半截清单、`running`）直接丢掉。断线重连的 observer 的 `done` 事件和 `createStudyJobStream` 的最终结果都是同一份 `response`，不需要改（`study-job-observer.ts`、`studyJobStream.ts` 没动）。客户端字段读取（`src/ai/studyApi.ts`）归 H5b。

**时限**

- `STUDY_JOB_BUDGET_MS` = 12 分钟（720 s）；工具循环把剩余时间作为 `timeoutMs` 传给工具。等待 `HOMEWORK_TOOL_WAIT_MS` = 45 s，不到预算的 6.3%，本身放得下。为防止在预算快用完时等待吃掉老师第二轮回答的时间，新增 `HOMEWORK_ANSWER_RESERVE_MS` = 90 s：等待 = `min(45 s, 剩余 − 90 s)`，不足 0 就不等，提交后立刻转 `pending`（`homeworkTool.ts:263`）。提交本身至少给 5 s（新增 `HOMEWORK_SUBMIT_MIN_MS`），否则零等待时拿不到任务 id。
- 注意这个预留对 26 s 的同步预算（`DEEPSEEK_TIME_BUDGET_MS`）下一律 `pending`，但那条路径本来就不注册工具。

**测试**

- 命令：`node --experimental-strip-types --test test/teacher-homework-tool.test.ts test/homework-on-message.test.ts test/study-stream-wire.test.ts test/batch-check-async.test.js test/compat-adapters.test.ts test/study-turn-matrix.test.ts`：**145/145** 通过（`teacher-homework-tool` 由 28 项增至 33 项）。
- 新增 5 项：`collectStudyStream` 只留最后一个非 `running`；队列（开关关）下带图轮次注册工具、回答 JSON 与 `parsedResult` 有 `homeworkCheck`；状态接口返回它、兜底重建时规范化读回；超时转 `pending`、`parsedResult` 没有 `running`、没调用工具的轮次没有字段；等待随预算缩短。真实答案处理器测试新增「队列无直播也注册」「worker 之外（含有实时事件）不注册」。
- 引用 `study-jobs` / `createStudyJobHandlers` / `persist_study_reply_provider_result` / `parsedResult` / `durableStreamOn` / `homeworkTurn` / `collectStudyStream` / `study-answer` 的 `test/` 文件（不含 `test/browser/`）共 51 个加上上面几个：747 项，725 通过，22 失败，全部是基线失败：`web-search-integration` 20、`ask-claude` 2；其余基线失败项（`study-api-reply`、`chatgpt-worker`、`combined-service-database`、`mcp-learning-writes`、`free-batch-check-entitlement`）不在这批文件里，没有变多。
- `npm run typecheck:cloudflare`、`npm run typecheck:app`、`git diff --check` 通过。没跑 `verify`、没有构建、浏览器和真实模型调用。

**改动旧断言（2 处，`test/teacher-homework-tool.test.ts`）**

1. 「事件走两条流」里原来断言结果里没有 `homeworkCheck|pending`；改为断言结果恰好多一个规范形态的 `homeworkCheck`，其余装饰仍不进结果（这条就是清单要求的例外）。
2. 「真实 durable 图片任务」里原来断言 `progress_text`/`response`/`parsed_result` 都不含 `homeworkCheck`；改为 `progress_text` 仍不含，`parsed_result` 和 `response` 必须带规范形态的 `done`，且不含 `running`。「没有直播通道/没有 onTeacherEvent 不注册」的旧测试改成「worker 之外不注册，worker 内有无直播都注册」，因为门控信号换了。

**与清单的差异**

- 清单写「`cloudflare/api/studentPlan/`」「状态投影所在文件」：状态接口无白名单，所以没改投影，只在重建函数里加了规范化读回。`studyTools.ts`、`shared/` 的类型文件没改（已有的 `StoredHomeworkCheck` 够用）。
- 多了 90 s 预留和 5 s 提交下限（清单只要求「超出就缩短」）。
- 文字直连流（`createStudyStreamingBody`）不收集该字段：带图轮次不走它，且工具不会注册到那里。

**风险 / 给 H5b**

- `response` 与 `parsed_result` 各存一份完整清单（最多 200 条、每条 transcript ≤2000 字），体积翻倍但仍是 jsonb 小对象。
- 回答失败（如截断）时这一轮的 `homeworkCheck` 不保存；同一天同样照片重试会按确定性任务 id 找回同一个批量检查任务，不重复扣费。
- H5b：客户端从实时事件**或**最终结果（`result.homeworkCheck`，stored 形态，无 `running`）取值；旧客户端忽略未知字段。
- 安卓影响：服务端加字段，旧 APK 的 `studyApi` 不读 `homeworkCheck`，忽略即可；不涉及登录、CSP、存储、第三方域名。

### H5b 实施记录

执行者：Claude（sonnet 子 agent），分支 `claude/home-h5b-ui`，基线 `bf47b61c`（H2 + H4 + H5 纯逻辑 + H4b + 最新 main）。只改 `src/` 与测试，没有动 `cloudflare/`、`shared/`、数据库。

**做了什么**

- `src/ai/studyApi.ts`：`askClaude` 的返回值多一个 `homeworkCheck`（保存形态，`storedHomeworkCheckFrom` 校验；取回执顶层的 `homeworkCheck`，直连流则取 `result.homeworkCheck`）。读不成规范形态（含 `running`、半截清单）就没有这个字段。
- `src/solve/useSolveSession.ts`：
  - `onHomeworkCheck`：事件原样（含 `running`）经 `withHomeworkCheckOnMessage` 放到进行中的老师回复上，只用来显示；非 `running` 的另记一份 `turnHomework`。
  - 回复完成时 `...homeworkForTurn(turnHomework, result.homeworkCheck)` 存到老师回复上，随这一轮一起落盘（历史保存、云同步字段 H5 已通）。
  - 回合开始时的快照、`save` 和最终的 `nextConversation` 都过 `withCurrentHomeworkChecks`：回答期间 pending 完成了，旧快照不会把它盖回去（有测试，把这三处注释掉测试会失败）。
  - 点题 `handleHomeworkIssueSelect({messageId, issueId})`：`homeworkIssueTurn`（文字用 `solveSessionCopy.batchIssueCaption`，图取那轮学生消息的原图）→ `runTurn(text, false, images, { homeworkIssue, keepDraft: true })`，**同一对话里的下一条学生消息**，不开新会话。已讲标记在 `runTurn` 里和这条学生消息同一次保存（`withHomeworkIssueSeen`），所以刷新后仍是已讲；没发出去（缺原图、回答中）就不标。缺原图用 `needOriginalImage`。
  - 「都没错」`handleHomeworkFeedback(messageId)`：沿用 `recordBatchCheckFeedback` 上报，成功后 `withHomeworkFeedback` 记 `feedbackGiven` 并保存；失败显示 `feedbackNotRecorded`；一份清单只报一次。
  - pending 轮询：新 hook `src/solve/useHomeworkCheckJobs.ts`。事实来源是对话里 pending 的 jobId（刷新、恢复历史会话后照样接着查），用 `pollBatchCheckJob` 查 `/batch-check-status?jobId=`，结果交 `homeworkOutcomeFromJob`（没成整份清单一律 failed；服务端不认识的任务也落成 failed；`needs_reconcile` 和超时保持 pending，下次打开再查），再用 `settleHomeworkCheck` 更新那条消息并保存；成功时刷新额度（`result.usage`）。只在做题页、已登录时查，换页 / 换会话 / 换账号 / 退出即 abort。
  - A9：`allowQuestionExtraction` 现为 `source === "manual" && !redo && !skipSplit && apiProblemImages.length > 0 && !caption`（`caption` 已 trim）。
  - 换科目时清空拆题队列：这个动作以前由 `useBatchCheckController` 的 `[deps.subject]` effect 顺手做，controller 删掉后搬进会话自己（`questionSubjectRef` + effect，不含首次挂载，那次本来就是空操作）。
  - 删了 `backToBatchList`、`handleBatchIssueSelect` 和所有 `deps.batch.*`。
- `src/solve/HomeworkCheckBlock.tsx`（新）：老师回复下的显示。`running` →「正在检查作业…」（BounceDots + 一句）；`pending` → 原来的查找错题等待样式（`msc-batch-check-pending` + `StatusPhrase pool="batchCheck"`）；`done` → `BatchCheckResultPanel`（已讲的题带 `is-done`）；`failed` → 现有的 `solveSessionCopy.checkNotFinished` 一句。不显示半截结果：消息上只可能是整份清单或没有（`normalizeMessage` 里按保存形态再校验一次）。
- `src/solve/SolvePage.tsx`：`reviewAccessory` 里在 `StoredTeacherChoices` 前加 `HomeworkCheckBlock`（引导做题和重做两处都用它）；新 props `onSelectHomeworkIssue` / `onHomeworkFeedback`；滚动 key 加入清单状态；去掉 `BatchIssueProgress`、`BatchConversationActions` 及 `batchCheck`、`clearBatchCheck`、`handleBatchIssueSelect`、`batchDoneIssueIds`、`onBackToBatchList`。
- `src/ui/workingLineModel.ts`：`TranscriptMessage.homeworkCheck`，`normalizeMessage` 读 `running` 或保存形态。
- `src/copy/homeworkCheck.ts`（新，中英两份）：只有一句「正在检查作业…」/ "Checking your homework…"。失败句和清单文案沿用现有的。
- `src/teacherTools/homeworkOnMessage.ts`：新增 `homeworkForTurn(live, final)`。

**两条来源怎么合**

直播事件和最终结果各自先过 `storedHomeworkCheckFrom`（`running`、半截清单都成 null）。只有一个有就用那个；两个都有：进度更靠后的赢（done > failed > pending），同一级取最终结果；两个不同的 jobId 取最终结果。回执（`result.homeworkCheck`）是队列投递和断线重连的唯一来源；直播事件在回执没带时兜底。直播先到的 `running` 只活在进行中的那条消息上，回合结束就被最终消息取代，从不保存。

**A9 改法**

只改 `useSolveSession.ts` 里 `allowQuestionExtraction` 一个条件：多加 `&& !caption`。只发图不写字仍走识题（`phase: "question_extraction"`）；写了字（哪怕只有一句）就是普通老师轮次，图和字一起发给老师。不匹配任何关键词，测试里还读源码断言这段判断里没有 `test(` / `match(` / `includes(` / `RegExp`。

**删掉了什么（和为什么）**

- 删：`src/solve/useBatchCheckController.ts`（全仓库唯一的提交 / 取消 / 恢复入口 `handleBatchCheck` 在 H2 之后已经没有调用方，`submitBatchCheck` 只是 `routes/solve.ts` 里没人接的透传）；`App.tsx` 里的 `useBatchCheckController(...)`、`solveRef`、`batch` 传递，以及 `onNewProblem` 里对 `batch.batchCheckBusy / Submitting` 的判断；`useSolveSession` 的 `deps.batch`；`routes/solve.ts` 里 `batch` 上下文、全部 `batchCheck*` props，和 `SolveRouteActions` 的 `openChat` / `submitBatchCheck` / `cancelBatchCheck` / `sendBatchCheckFeedback` / `clearBatchCheck` / `backToBatchList`（`selectBatchIssue` 改名 `selectHomeworkIssue`，新增 `sendHomeworkFeedback`）；`BatchIssueProgress`、`BatchConversationActions` 组件。
- 保留（没有调用方但不在清单里，留给后续清理）：`src/solve/batchJobStatus.ts`、`activeBatchCheckJob.ts`（`App.tsx` 换科目时仍用 `clearActiveBatchCheckJob` 清旧指针；`BATCH_CHECK_POLL_TIMEOUT_MS` 被新轮询 hook 复用；`batchJobStatus` 现在只剩 `solve-batch-lifecycle` 测试在用）、`BatchCheckErrorBlock.tsx`（H2 起就没人渲染，只有 `page-split-interactions` 测试）、`phaseForBatchCheckStatus`、旧 `copy` 里的 `batchProgress / batchTitle` 等键、`source: "batch_check"` 的会话分支（打开老的历史会话仍要用）。
- 老用户 localStorage 里残留的 `studywam-active-batch-check:*` 指针不再有人恢复，30 分钟自然过期，换科目时也会被清。

**测试**

- 新建 `test/homework-check-ui.test.ts`：**24/24** 通过。覆盖：最终结果来源（整份清单、半截 / running / 乱格式一律没有）；直播来源（running 只在进行中的回复上、不保存，后面的整份清单保存；乱序事件忽略；running 没人接就随回合消失；pending 保留）；两来源合并规则；四种状态的显示（running / pending / done 含已讲标记 / failed）和半截清单不显示；重做对话里同样显示；点题、反馈的回调参数；pending 轮询（完成后换成整份清单并保存、刷新额度；failed / 半截清单 / 解析失败 / 无清单 / 服务端不认识的任务都落成 failed；仍在排队和 `needs_reconcile` 保持 pending；离开页面后不再查）；回答期间 pending 完成不被旧快照盖回（变异验证：去掉三处合并就失败）；刷新恢复（清单和已讲标记、pending 重新轮询并在同一条回复上完成、同一个会话）；点题在同一对话发出（`mode: "solve"`、同一个会话 id、带对应原图、只带那一张、文字等于 `batchIssueCaption`、已讲标记在界面和保存里都有、字够用的题不带图）；未知的题 / 缺原图（`needOriginalImage`，不发请求，不标已讲）；反馈只报一次并记到消息上；A9 两种首轮（只发图 → `phase: "question_extraction"`；有字 → 无 phase 的普通回合、图和字一起发；纯空格算没字）；老入口已删。
- 命令 `node --experimental-strip-types --test test/homework-check-ui.test.ts test/homework-on-message.test.ts test/teacher-homework-tool.test.ts test/subject-detect-client.test.ts test/solve-page-render.test.js test/solve-route-render.test.ts test/page-split-interactions.test.ts test/question-discovery-ui.test.ts test/bounce-learning-path.test.ts test/study-api.test.js test/study-api-reply.test.ts test/teacher-tool-client-hooks.test.ts test/teacher-explain-skill-client.test.ts test/review-chat-entry.test.ts test/batch-check-async.test.js test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts`：**248/248** 通过。
- `rg` 找到的引用你删改的名字的测试，加上改过的 `deps.batch` 夹具：`solve-batch-lifecycle`、`router-host`、`feature-runtime-ownership`、`question-workspace`、`question-discovery-recovery`、`paper-completion`、`break-state`、`teacher-byline`、`polish-2026-10-25`、`teacher-due-review`、`combined-persistent-stop-ui`、`combined-recovery-unmount`、`history-continuation`、`node-evaluation-hooks`、`on-demand-diagrams-history`、`quoted-reply-hooks`、`review-chat-persistence`、`session-stop-behavior`、`solve-redraw-guard`、`study-image-stream-hooks`、`teaching-reply-chat-equivalence`、`teaching-reply-equivalence`、`solve-practice-forbid`、`question-queue`、`self-claim`、`message-id`、`conversation-context-window`、`demo-replay`、`teaching-reply-boundary`、`history-practice-forbid`、`redo-images`、`paper-solve`、`active-session-layout`、`design-tokens`：**484/484** 通过；另跑 `review-chat-flow`、`nav-tabs`、`app-shell-nav-a11y`、`teacher-tool-actions`、`teacher-tool-events`、`teacher-choice-tool`、`study-reply-recovery`：54/54 通过。已知基线失败（`web-search-integration` 等）不在这几批文件里，没有变多。
- `npm run typecheck:app`、`npm run typecheck:tests` 通过（`test/review-card-sm2.test.ts` 的既有错误在这个基线上已不存在）；`git diff --check` 通过；`npm run i18n:baseline`：基线仍是 89 处 / 15 个文件，未变（新文案全在 `src/copy/`，没有新增写死的中文）。没跑 `verify`、全部测试、全套 typecheck、构建、浏览器或真实模型调用。

**改动的旧断言（逐条）**

- `solve-batch-lifecycle.test.ts`：
  1. 「批量检查的异步生命周期」读 `useBatchCheckController.ts` 源码，文件已删。换成同样性质的断言读 `useHomeworkCheckJobs.ts`：只认对话里的 pending、不提交新任务、只在做题页轮询、离开时 abort、写回前确认没被作废、整份清单判定交纯逻辑、任务 API 不碰 wrangler / cloudflare。
  2. 「subject 与 activeSubject」最后一段「换科目会重置批量任务和拆题队列」：改为断言换科目重置拆题队列的 effect 现在在 `useSolveSession.ts` 里（批量任务那一半随 controller 删除）。
- `router-host.test.js`：「每个 feature 的 runtime 都活在 route 之上」里的 runtime 清单从五份改四份，去掉 `useBatchCheckController`，并加一条断言 `App` 里不再有它。
- 其余测试只是把夹具里已经不存在的东西去掉，没有改断言：`deps.batch` 对象（17 个文件）、`handleBatchIssueSelect` → `onSelectHomeworkIssue`、`batchDoneIssueIds` / `onBackToBatchList`、`SolveRouteActions` 里被删的字段（`solve-route-render`、`teacher-explain-skill-client`、`solve-page-render`、`question-discovery-ui`、`teacher-byline`、`polish-2026-10-25`、`teacher-due-review`、`bounce-learning-path`）。`solve-page-render` / `solve-route-render` / `bounce-learning-path` 里「`batchCheckBusy: true` 不锁首页」的用例保留（那个 prop 现在无人读，用例等于断言多余 prop 被忽略）。

**与清单的差异**

- 清单第 5 条「`useBatchCheckController` 及 `deps.batch` 里只为它存在的部分」：全部删除，另外把换科目清空拆题队列搬进了会话（见上）；`App.tsx` 里 `onNewProblem` 的确认框不再看批量检查忙碌状态。
- 点清单里的题没有「下一题 / 回到清单」按钮（旧的 `BatchConversationActions`）：清单就在老师回复里，已讲的题在清单里打勾，往上翻就是。需要的话后续再加。
- 点题只带那道题对应的图（`modelImagesForQuestion`），字够用且无图形的题不带图；显示在对话里的学生消息图片同样只有这几张，第一条学生消息里的整页原图仍在上面。
- 产品决定（2026-10-29）老师调用查错的那一轮，回答和查错各自扣费、两笔都扣：本批没有改任何扣费代码；pending 完成时只刷新额度。

**风险 / 需要真机看的点**

- 样式没人看过：`BatchCheckResultPanel` 原来是整屏面板（带标题、「查找错题」字样、照片条），现在嵌在老师回复下面，宽度和间距（`.paper-batch-result`、`.msc-batch-check-pending` 的桌面宽度规则 `desktop-shell.css:353`）要在完整应用里按 1280 / 390 × 日 / 夜看一遍；pending / running 的跳动圆点位置同理。本批没有改 CSS。
- 要在真机上走一遍：发一页多题作业照片并说「帮我检查」→ 老师回复下出现状态 → 清单 → 点一道题在同一对话里接着讲 → 刷新后清单和已讲标记还在；pending 时刷新能接着出现；只发图不写字仍出现拆题清单；发图并写了字不再出现拆题清单。
- 轮询仅在 `tab === "solve"` 时进行；用户停在别的页面时 pending 不会推进，回来后接着查。
- 旧 APK 读到带 `homeworkCheck` 的云端对话时，其云端白名单可能不认识该字段（H5 记录里已写），下次打包才有。
- 安卓影响：纯网页界面和会话逻辑，打包进 APK；不涉及登录、Turnstile、CSP、cookie / localStorage 的 key（只是不再读写旧的 `studywam-active-batch-check:*` 指针）、service worker、第三方域名。需要网页和安卓两边都看一遍界面，但不在登录 / 安全门槛清单里。

### H7 实施记录

执行者：Claude（sonnet 子 agent），分支 `claude/home-h7-polish`，基线 main `990572b1` + 合入 `claude/home-screenshots`（只带来 `test/browser/home-page-driver.ts` 和 `teammates-app-server.ts` 的 `homeworkCheck` 场景，无冲突）。不改服务端。

**8 项怎么改的**

1. 去掉「老师 | 队友」切换：`SolvePage.tsx` 去掉 `channel` / `showTeammates` / `teammates` 面板那一栏和 `teammatesPanel` / `teammateNames` / `teammateIds` / `teammateGenders` 四个 props，顶栏的 `TeacherByline` 现在始终显示（以前有队友时由切换里的老师头像代替）。`SolveRoute.tsx` 不再用 `useTeammatesOffered`，也不再传这些 props。`TeammateChat` 没动（队友页、群聊页在用）。
2. 顶栏学科名：`showSubjectTitle = isRedo || solveSubject !== "general"`，`general` 时整块 `.msc-session-title` 不渲染；具体学科、错题重做照旧。
3. 查错清单嵌在回复里：`BatchCheckResultPanel` 新参数 `embedded`（`HomeworkCheckBlock` 传 `embedded`，其余用法默认 false、行为不变）。嵌入时不渲染 `<h2>查找错题</h2>`，只留一行小号「作业照片 N 张」，下面一层标题「找到 N 处…」；section 加 `is-embedded`，`paperBatch.css` 里为它单独收了字号（标题 18px）、内边距和行距，手机上标题不再折成两行大字。`copy.batchMeta` 学科为空时不再带「 · 」前缀（中英都改，非嵌入用法同样受益）。`choose`：「点一道，进入引导做题」→「点一道，接着讲」，英文 "Tap one and we'll go through it"。
4. 宽屏老师空状态垂直居中：`src/home/home.css` 里 `@media (min-width: 768px)`，主页里老师那一栏的未开始状态把 `.msc-welcome-scroll.is-empty` 改回 flex 列 + `justify-content: center`，并去掉 `layout-refresh.css` 的 `margin-top: clamp(...)` 和 `transform` 偏移（选择器带 `.msc-app` 前缀压过它们）。
5. 选中队友时右栏顶部：`teammatesPage.css` 的 `@media (min-width: 768px)` 里 `.msc-mates-chat-head { margin-top: 12px }`（用 margin 不用 padding，避免绝对定位的「…」「编辑」按钮和名字胶囊错开；与左边列表的 12px 顶距一致）。
6. 查错等待卡片与回复同宽：删掉 `desktop-shell.css` 里为旧整屏等待态写的 `.msc-solve-page .msc-batch-check-pending { width: min(66.6667%, 426.67px) }`。`running` / `pending` 时不显示「正在等你 · 不着急」：`WorkingLineTranscript.tsx` 里新增 `checkInFlight`（回复上的 `homeworkCheck.status` 为 `running` 或 `pending`），只用来隐藏 `awaitingLabel`，不影响「记忆已更新」之类的 accessory；`done` / `failed` 或没有清单时照旧显示。
7. 手机左上角两个图标糊成线：**是真问题，不是无头浏览器的截图环境问题**。原因：这两个图标（`AppShell.tsx` 里的菜单三条线 `<svg class="paper-pencil-wave">` 和 `HandIcon plus`）带了 `.paper-pencil-wave`，`paper.css` 给它 `filter: url(#pencil-rough)`；这个铅笔滤镜（高频颗粒噪声做 alpha 蒙版 + 位移）是给宽波浪线和边框设计的，用在 2px 笔画、22px 大小的图标上会把线吃成虚线 / 点。依据：用同一应用在 390 宽分别以 deviceScaleFactor 1 / 2 / 3 截图，三档下都是点状（DPR 3 仍是；对照其后的 StudyWAM 字标不受影响），去掉滤镜后三条线和加号清晰；`#pencil-rough` 已定义（`defs: true`），不是资源没加载；换成较轻的 `#pencil-mid` 仍是颗粒状。修法：`navDrawer.css` 里 `.msc-mobile-menu .paper-pencil-wave, .msc-mobile-new .paper-pencil-wave { filter: none; will-change: auto }`，路径本身仍是手绘曲线。别处的 `.paper-pencil-wave`（标题下波浪线）不变。
8. `test/browser/rosterSeed.ts`：返回按钮改为 `.msc-mates-pane > .msc-mates-back`（只匹配右栏自己的返回；老师那一栏的 `.msc-home-back` 在 `.msc-home-teacher` 里，不再同时命中）。同类写法还在 `teammates-group-driver.ts`、`teammates-cloud-driver.ts`、`teammates-page-driver.ts` 里（`.msc-mates-back`），本批没动，它们在新主页上若报 strict mode 同样改这一句。

**删了什么**

- 文件：`src/solve/SolveChannelSwitch.tsx`、`src/teammates/TeammatePanel.tsx`（只有 `SolveRoute` 在用）、`src/teammates/useTeammatesOffered.ts`（同上）。
- CSS：`teammates.css` 开头整段（`.msc-solve-channels` / `.msc-solve-channel*`、`.is-teammates`、`.msc-solve-teammates` 及其媒体查询）；`phoneSlim.css` 里两条 `.msc-solve-channels` 规则；`desktop-shell.css` 的 pending 宽度规则。
- copy 键（`src/copy/teammates.ts` 中英各一份）：`channels`、`teammatesChannel`、`goAdd`、`placeholder`（只被 `TeammatePanel` 用）。`addFirstHint` 留着：`test/help-onboarding-ui.test.ts` 还断言它的英文。

**改动的旧断言（逐条）**

- `test/polish-2026-10-25.test.ts`「with teammates the switch carries…」整条重写为「顶栏没有切换，保留署名，只在真实学科时写学科名」：原断言「有切换时顶栏不写老师署名、老师按钮里有头像」不再成立，改为断言署名始终在、没有 `solve-channel`、旧 props 即使传入也不出现切换或队友一栏、`general` 时没有 `msc-session-title`、具体学科仍在。另删除对 `SolveChannelSwitch` 的 import 和「`SolveChannelSwitch.tsx` 用 `useTeacherDisplayName`」那一行源码断言（文件已删）。
- `test/break-state.test.ts`「两种等待反馈分工明确」：读源码的正则 `isOpen && assistantHasVisibleText && awaitingLabel && (` 改为多一个 `&& !checkInFlight`（原意不变，仍断言只在 isOpen 且有可见文字时渲染）。
- 新增：`homework-check-ui.test.ts` 两条（嵌入时无大标题 / 无孤立「·」/ 新说法 / 无「做题」；running、pending 不出现 `msc-line-awaiting`，plain 回复和 done 仍出现）；`paper-completion.test.ts` 一条（整页用法仍有 `<h2>查找错题` 和「数学 · 作业照片 2 张」，嵌入用法没有 h2、没有「 · 」）。

**测试**

- `node --experimental-strip-types --test test/home-page.test.ts test/homework-check-ui.test.ts test/solve-page-render.test.js test/solve-route-render.test.ts test/page-split-interactions.test.ts test/design-tokens.test.ts test/motion.test.ts test/body-text-scale.test.ts test/desktop-layout.test.ts test/mobile-shell-layout.test.ts test/teacher-byline.test.ts test/subject-auto-ui.test.ts test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts`：**116/116**。
- `paper-completion`、`break-state`、`polish-2026-10-25`、`help-onboarding-ui`、`teammates-page-no-teacher`、`teammate-image-queue-ui`：**68/68**。
- `rg` 找到的引用被删改名字的其他测试（`transcript-behavior`、`self-claim`、`wrong-book-layout`、`teacher-explain-skill-client`、`active-session-layout`、`web-search-client`、`conversation-motion`、`node-annotation-ui`、`follow-log`、`annotation-math-render`、`teaching-reply-chat-equivalence`、`latex-rendering`、`notebook-message-material`、`working-line`、`paper-solve-navigation`、`study-image-stream-hooks`、`router-host`、`solve-batch-lifecycle`、`bounce-learning-path`、`question-discovery-ui`）：**364/364**。
- `npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check` 通过。CJK 基线没有变化（新文案都在 `src/copy/`，没有新增写死的中文，未运行 `i18n:baseline`）。没跑 `verify`、全部测试、全套 typecheck、构建、真实模型调用或线上请求。

**截图对照**（重跑 `home-page-driver.ts`，20 张，输出 `/tmp/claude-0/-home-user-studywam/48dcc233-8eef-5d65-8992-8cbdd5521881/scratchpad/home-shots-h7/`，逐张看了 1280 日 / 390 日夜的 01、02、03、04、05）

1. 顶栏只剩「退出 / 返回对话列表 + 老师头像和名字 + …」，没有「老师 | 队友」。
2. 「其他」不见了。
3. 清单一层标题「找到 2 处可能有问题的地方」，上面一行小字「作业照片 1 张」（无孤立的点），「点一道，接着讲」；390 宽下标题一行。
4. 1280 老师空状态在右栏里垂直居中（卡片中心约 y=433，栏 72–775 的中点约 423）。
5. 队友的名字胶囊和「…」「编辑」与分割线之间有 12px。
6. pending 卡片与回复同宽（1280 下 600px，390 下 292px，与 done 清单一致）；pending 期间不再有「正在等你 · 不着急」。
7. 手机左上角菜单三条线和加号清晰。
- 无横向溢出（驱动打印的 `wide` 均为空）。

**风险 / 需要真机看的点**

- 第 4 项的居中依赖 `.msc-welcome-scroll` 在主页老师栏里撑满高度；1280×800 看起来对，其他窗口高度（尤其很矮的笔记本）没有逐个看，内容比窗口高时仍按原来的滚动。
- 第 7 项只去掉了两个头部图标的铅笔滤镜，图标现在比别处带铅笔颗粒的图标更「干净」；如果设计上想保留手绘颗粒，需要另做一个只给细线图标用的轻滤镜，真机（DPR 3）上看一眼。
- 手机顶栏现在在「返回对话列表」下面多一行「老师 + …」（`TeacherByline` 之前被切换代替），占一行高度；日夜 390 截图里看起来正常，真机确认。
- 安卓影响：纯网页界面和 CSS，打包进 APK；不涉及登录、Turnstile、CSP、存储 key、service worker、第三方域名。

### 审查修复（服务端，2026-10-29）

执行者：Claude（sonnet 子 agent），分支 `claude/homework-review-fixes`，基线 main `8c329cb7`。范围：`check_homework` 的 4 个服务端问题（代码审查发现），不碰扣费逻辑，不改前端合并规则 `src/teacherTools/homeworkOnMessage.ts`。

**1. 被拒的第二次调用把清单覆盖成 failed（确定）**
- `cloudflare/api/ai/studyTools.ts`：只对真正执行过的调用发终态事件。结果里读不出 `homeworkCheck` 的调用就是被拒的（`limit_reached`、`invalid_arguments`、`unknown_tool`，`refuse()` 不带 metadata）。已经有终态（done / pending / failed）时，被拒的调用不发任何事件，其 `toolPending` 也不再发第二个 `running`。还没有终态时（本回答里唯一的一次调用被拒），用 `failed` 收尾，不让界面一直显示 running；之后若有一次真正执行的调用，会重新发 `running`，再发它的终态。
- `shared/collectStudyStream.ts`：存进回复任务结果的状态取更好的一个：done > pending > failed，同级取后来的。已有 done 或 pending 时后到的 failed 不覆盖，已有 done 时后到的 pending 不覆盖。`failed` 之后来的 pending / done 照常覆盖。
- `homeworkOnMessage.ts` 的 `homeworkForTurn` 未改。

**2. 批量任务判为成功、却被工具拒收（可能，已确认）**
- 判断依据：
  1. 提示词（`cloudflare/compat/_lib/study-prompts.js` 的批量找错题规则）要求「任何看不清的内容必须放进 unreadable、status 才是 partial」，partial 且 unreadable 为空违反协议；
  2. 旧格式文本的同类情形（没有「其余看起来没问题」标记也没有 unreadable）在 `parseLegacyText` 里本来就是 `parseFailed`（`legacy_incomplete`），测试名也写着「截断的半截清单整次失败」；
  3. AGENTS.md「批量找错题只返回清单；长度截断或格式不完整必须整次失败，不能显示半截结果」；
  4. 工具的 `homeworkResultAccepted` 已经按这个规则拒收，只有结构化路径漏了同一条。
- 修法：`shared/batchCheck.ts` 的 `parseStructuredResult` 在「非 complete 且 unreadable 为空」时给出新的 `parseFailureCode: "partial_without_unreadable"`（`parseFailed` 为真）。worker `batch-check-worker-background.js` 原来就在 `parseFailed` 时走 `ai_output_invalid`（不可交付，释放预留、不结算），**compat 文件没有改**，也没有改扣费代码。服务端已解析保存过的形状（`complete` 与 `parseFailed` 都是布尔的对象）不重新判定，所以已存在的旧任务读回结果不变。
- 影响面：老首页的批量找错题和 jev 批量路径也走同一个共享解析，现在会把这种结果判为失败（并退款），而不是显示「issues + 还有部分没检查完整」。这是按不可回归约束收紧，需要主 agent 确认认可。
- 工具侧：当天同一组照片的确定性 id 不变，所以对「已 succeeded 但结果被拒收」的旧任务，视同前一次失败，换下一个 attempt 号重提（仍受每天 3 次上限）；本次调用中刚提交、等待时才变成 succeeded 且被拒收的任务，仍直接失败，不在同一次回答里再提交。`needs_reconcile`（提供方已跑完但结果未确认，批量检查会自行恢复）改为返回 `pending(jobId)`，不再是 failed，也不再重提。

**3. 提交超时或抛错时返回 failed（低）**
- `homeworkTool.ts`：提交超时或抛错时返回 `pending(jobId)`（id 是确定的，任务可能已建好并扣费，让浏览器轮询）。任务其实不存在时，状态接口返回 404 `batch_check_not_found`，前端 `src/solve/useHomeworkCheckJobs.ts` 对这个 reason 调 `onSettled(..., { status: "failed" })`，页面显示失败；这一点已读代码确认（未改前端）。
- 「返回 200/202 但 id 与期望不一致」单独记 `teacher_homework_submit_id_mismatch`（只含状态码，不含用户内容或图片），之后沿用原有流程。

**4. `timeoutMs === 0` 被当成无限制（低）**
- `homeworkTool.ts`：用 `typeof context?.timeoutMs === "number"` 区分「没有预算信息」（完整等待）和「预算为 0 或负数」（不等待，任务一建好就 pending）。
- 与 `toolLoop.ts` 的关系：循环没有总预算（`options.timeoutMs` 未设）时会给工具传 `timeoutMs: 0`。生产里 `study-answer.js` 总是传 `providerTimeoutMs`（>1000），所以不受影响；只有不带预算驱动 `streamWithStudyTools` 的测试会遇到。`test/teacher-homework-tool.test.ts` 的 `drive()` 因此改为传 `options: { timeoutMs: STUDY_JOB_BUDGET_MS }`。

**测试**
- 改动旧断言（逐条）：
  1. `test/teacher-homework-tool.test.ts`「a failed or stuck job…」：`needs_reconcile` 从期望 failed 改为期望 `pending(jobId)`，单独成为新用例；`failed` 的断言不变。
  2. 同文件「every way the batch check can refuse…」：删掉「提交抛错 → unavailable」一行，改在新用例里断言 `pending(jobId)`；其余拒绝原因不变。
  3. 同文件 `drive()`：加 `timeoutMs` 预算和多次调用参数（见上，不改任何断言）。
  4. `test/batch-check.test.js` 三个用例的夹具 `status` 从 `"partial"` 改为 `"complete"`（它们测的是 confidence / errorType 的默认值与去重，不是完整性；夹具原来是没有 unreadable 的 partial，现在按规则会解析失败），断言一条未动。
- 新增：`teacher-homework-tool.test.ts` 8 个净增用例（共 43 个，原 35 个；第二次被拒后仍是 done / pending，包括 `parsedResult`；先被拒后执行；唯一一次被拒用 failed 收尾；`collectStudyStream` 优先级；partial 无 unreadable 同日换 attempt 重提且 3 次封顶；共享解析判失败；`needs_reconcile`；提交超时 / 抛错 pending 与 id 不一致日志；预算 0 与负数不等待）；`batch-check.test.js` 1 个（解析）；`batch-check-async.test.js` 1 个（worker：parse 阶段失败、`ai_output_invalid`、释放预留、不结算）。
- 命令：`node --experimental-strip-types --test test/teacher-homework-tool.test.ts test/homework-on-message.test.ts test/homework-check-ui.test.ts test/study-stream-wire.test.ts test/batch-check-async.test.js test/batch-check.test.js test/jev-batch-check.test.ts test/free-batch-check-entitlement.test.ts test/compat-adapters.test.ts test/study-turn-matrix.test.ts test/i18n-reply-language.test.ts test/learning-memory-tools.test.ts test/memory-recall.test.ts test/study-image-stream.test.ts test/teacher-choice-tool.test.ts test/teacher-durable-stream.test.ts test/teacher-generate-tools.test.ts test/teacher-insight-tools.test.ts test/teacher-tool-intent.test.ts test/thinking-progress.test.ts test/web-search-hidden-sources.test.ts`：330 通过，0 失败（后一半是 `rg` 找到的引用 `collectStudyStream` / `parseBatchCheckResult` / `homeworkResultAccepted` / `streamWithStudyTools` 的测试）。
- `npm run typecheck:cloudflare`、`typecheck:app`、`typecheck:tests` 通过，`git diff --check` 通过。没跑 `npm run verify`、全部测试、构建、浏览器。
- 安卓影响：无（服务端逻辑与共享解析；不涉及登录、Turnstile、CSP、存储、service worker、第三方域名；打包进 APK 的前端代码没有改）。

### 审查修复（客户端，2026-10-29）

分支 `claude/client-review-fixes`（执行者：Claude 子 agent；已合入 #263 服务端审查修复，只有本文件冲突，两节都保留）。修代码审查在老师对话里的查错清单、科目行、主页上发现的 7 个客户端问题；没动 `cloudflare/`、`shared/collectStudyStream.ts`、`cloudflare/api/ai/studyTools.ts`。

**怎么修的**

1. **后续轮次把「科目：…」行显示给学生。** 把「隐藏」和「写回」分开：`src/solve/firstTurnPrompt.ts` 的 `firstTurnAsksSubject`（要求恰好一条学生消息）改成 `sessionAsksSubject`（只看**第一条学生消息**的 `apiContent` 有没有科目指令，其后的轮次不影响判断）。`useSolveSession.ts` 的 `detectSubject = sessionAsksSubject(base)`，不再带 `turnSubject === "general"`：只要会话的第一条学生消息带了指令，每一轮都隐藏并解析「科目：…」行（流式隐藏 + 最终解析去掉）。**最终规则**：
   - 隐藏：第一条学生消息带指令 → 每一轮都隐藏合法的科目行（包括会话学科已写回成 math、或老师答了「其他」之后）。
   - 写回：只在会话学科仍是 `general`、回复里有合法具体科目、且 `base` 里还没有任何一条**完整**的老师回复（`generationStatus !== "incomplete"` 且有正文）时发生。所以第一轮写回；第一轮被停止或失败（只留下 incomplete 的半截回复）时，后续**第一次成功**的回复写回；老师第一次成功回复答了「其他」或没写，之后再写的科目不改（科目由第一条成功的回复定）。
2. **窗格隐藏时仍计时。** App 里加 `teacherVisible` 状态（默认 true），传给 `useSolveSession` 的新可选 dep `teacherVisible`；`useActiveStudyDuration` 的 `enabled` 和 `useHomeworkCheckJobs` 的 `enabled` 都加了 `deps.teacherVisible !== false`。「可见」= `pane.kind === "teacher"` 且不是手机列表视图（`listOpen` 为真且窄屏 `(max-width: 767px)`，用 `matchMedia` 加 `change` 监听，和该页现有断点一致）；宽屏上列表和窗格同时显示，算可见。信号的传法：`TeammatesWorkspace` 的 `home.onTeacherVisibleChange`（`pane.kind === "teacher"` 变化时调用，卸载时回报「可见」）← `HomePage` 的 `onTeacherVisibleChange` prop ← `RouteContent` 的 `runtime.onTeacherVisibleChange`（可选）← App 的 `setTeacherVisible`。没有新造全局单例。
3. **点题可能带错照片。** 选了「`need_original`」方案：`homeworkIssueTurn` 里手上的照片数（`sources.length`）少于记录的张数（`check.result.imageCount` 与学生消息 `imageCount` 的较大者，已有的 `total`）时，凡是 `hasFigure`（含转写为空）的题一律返回 `need_original`，不发任何照片；只靠文字就够的题照旧发送。没有做保留顺序的占位（那要改 `historyRestoration.ts` 与 `imageObjects` 的存取，不在客户端小修范围）。
4. **轮询先完成被最终快照改回 pending。** `nextConversation` 现在是对**整份**（含新回复）调用 `withCurrentHomeworkChecks([...settledBase, 新回复], conversationRef.current)`，在给 `conversationRef.current` 赋值之前完成。
5. **停止或出错丢失查错状态。** `partialReply` 加上 `homeworkForTurn(turnHomework, undefined)` 和 `choicesForReply(turnChoices)`（与完成路径一致），并对结果再套一次 `withCurrentHomeworkChecks(…, conversationRef.current)`，免得停止时把期间已完成的检查改回 pending。
6. **查错停在 pending 没有轮询。** `useHomeworkCheckJobs` 在轮询超时（15.5 分钟）、任务 `needs_reconcile`（或其他拿不到结果的状态）、`getStatus` 抛出非重试错误（`batch_check_not_found` 仍然落成 `failed`）三种情况进入「暂时查不到」：返回 `{ stalledMessageIds, retry }`；`HomeworkCheckBlock` 新增 `stalled` / `onRetry`，显示一句提示和「再查一次」按钮、停掉动画（文案在 `src/copy/homeworkCheck.ts`，中英各一份）。点按钮、页面回到前台（`visibilitychange` 且可见）、网络恢复（`online`）都会重启轮询（effect 的 key 里加了 `attempt` 计数）。纯会话内的显示状态，没有新增持久化字段，库里仍是 `pending`。接线：`useSolveSession` 返回 `homeworkStalledIds` / `retryHomeworkCheck` → `buildSolveRouteProps` → `SolveRoute`（`actions.retryHomeworkCheck`，可选）→ `SolvePage`（`homeworkStalledIds` / `onHomeworkRetry`）→ `HomeworkCheckBlock`。
7. **窗格隐藏再显示滚动位置跳到底部。** `ConversationScroll` 的 ResizeObserver 回调开头加 `if (element.clientHeight === 0) return;`。

**测试**

- 新增 `test/client-review-fixes.test.ts`（9 项）：窗格隐藏时不计时（学习时长租约不出现）、不轮询，显示后两者恢复，再隐藏租约释放（第 2 项）；轮询在回答进行中先完成，回答结束后仍是 done 且不再重复询问（第 4 项）；停止后 pending 与选项保留、出错后 pending 保留（第 5 项）；`needs_reconcile` / 轮询超时（用 `Date.now` 偏移模拟）/ 不可重试错误三种卡住情形显示「再查一次」，点按钮、`online`、`visibilitychange` 分别重查，`batch_check_not_found` 仍是 failed（第 6 项）；0 高度回调不改变跟随状态（第 7 项）。
- 加在现有文件里：`subject-detect-client.test.ts`（`sessionAsksSubject` 的新语义、第二轮科目行不显示也不存、老师答「其他」后第二轮仍隐藏且科目不变、第一轮失败后第二轮成功写回；第 1 项）；`homework-on-message.test.ts`（缺照片时带图题 `need_original`，计数只来自检查记录时同样；第 3 项）；`homework-check-ui.test.ts`（`SolvePage` 把 stalled 画成提示和按钮）；`home-page.test.ts`（手机列表视图下通知不可见、点进老师恢复、回列表又不可见，宽屏列表与窗格同显算可见；队友盖住老师时通知 `onTeacherVisibleChange`，选回和卸载后恢复为可见；第 2 项）。
- **改动的旧断言**：`subject-detect-client.test.ts` 里 `firstTurnAsksSubject` 改名 `sessionAsksSubject`，原断言「带两条学生消息的会话不是科目轮（`false`）」按新规则改成 `true`（指令留在第一条学生消息里，后续轮次也要隐藏），并补一条「只有第一条学生消息算」；`solve-batch-lifecycle.test.ts` 里读源码的正则 `enabled: deps.tab === "solve" && Boolean(deps.accessToken) && …` 加入 `deps.teacherVisible !== false &&`。其余旧断言没动。
- 命令：`node --experimental-strip-types --test test/homework-check-ui.test.ts test/homework-on-message.test.ts test/subject-detect-client.test.ts test/subject-auto-ui.test.ts test/home-page.test.ts test/solve-page-render.test.js test/solve-route-render.test.ts test/break-state.test.ts test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts test/client-review-fixes.test.ts test/solve-batch-lifecycle.test.ts test/active-session-layout.test.ts test/explain-session-history.test.ts test/active-study-duration.test.ts test/active-study-duration-hook.test.ts test/polish-2026-10-25.test.ts test/working-line.test.ts test/follow-log.test.ts test/teacher-explain-skill-client.test.ts`：合入 main（含 #263）并补手机列表视图后 **260/260**。
- `npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check` 通过。CJK 基线没有变化（新文案都在 `src/copy/homeworkCheck.ts`，未运行 `i18n:baseline`）。没跑 `verify`、全部测试、全套 typecheck、构建、浏览器、模型调用或线上请求。

**需要真机看的点**

- 手机上「返回对话列表」后老师窗格按不可见处理（不计时、不轮询），点进老师恢复；断点用 `matchMedia`，真机转屏 / 分屏跨过 767px 时信号是否即时跟随要看一眼。
- 「再查一次」那一行的版式（`.msc-batch-check-stalled`，按钮不撑满宽度）只做了结构测试，1280 / 390 × 日 / 夜没有看过。
- 第 7 项在真机浏览器里的实际表现（`display:none` 后 `scrollTop` 是否被清零、再显示时回到哪）只在测试里用替身模拟，要在浏览器里切队友再切回老师确认。
- 安卓影响：纯网页界面逻辑，打包进 APK；不涉及登录、Turnstile、CSP、存储 key、service worker、第三方域名。新增的 `visibilitychange` / `online` 监听在 WebView 里是标准事件，仍建议下次打包时在安卓上看一眼切后台再回来会重查。

## 浏览器驱动修复 · 2026-10-31

执行者：Codex（主 agent 审核，子 agent 分别负责 page/cloud、group、home），分支 `grok/fix-teammate-drivers`，基线 `af19aba2`。清单见 [TEAMMATE_DRIVERS_2026-10-31.md](TEAMMATE_DRIVERS_2026-10-31.md)。首轮用户授权浏览器驱动，并要求暂不提交、不推送、不建 PR、不改 ROADMAP、不改产品代码；续修时用户明确授权本批提交、推送当前非 main 分支并开 PR 给 Albert 审，禁止合并。若确认为 page 产品 bug 才修改产品。所有浏览器请求限制在本地合成后端，外部请求被拦截。

### 复现与修复范围

- 修改前复现：page 的 `nav order` 失败；group 读取已删除的 `src/app/runtime/sidebarSession.ts` 报 ENOENT；cloud 首轮发送等待 45 秒超时，页面实际提示图片尚未就绪；home 等 `[data-homework-check="pending"]` 超时。原始日志、失败截图在 `.shots/baseline/`。
- page/cloud 改为主页入口，并收窄返回按钮选择器。旧内嵌 PNG 的 IDAT CRC 无效，改读仓库已有且校验有效的 `public/favicon-32.png`；草稿图片预上传按当前协议准备；合成后端缺少预上传服务时，仅草稿图片 PUT 用协议已有的 405 inline fallback，普通云同步仍走真实 conversation handler 与本地 SQL。合成登录 token 改为带本地账号 sub 的无有效签名 JWT（只在此 server 的 Vite transform 注入，不改共用 a4 auth fixture）；新图片预上传需要从 sub 选择所属账号，旧普通字符串 token 会在请求前失败。memory API 的测试身份也同步识别该合成 sub。
- group 的源码哈希改为当前受控且存在的产品文件（不再从历史 diff 读取已删除路径）。题内通道按 H7 #258 改为主页三人群聊，继续验证串行发言、提及、引用、记忆、离开恢复、停止与删除。
- home 的合成后端补查错状态接口；从 `running` 切到 `needs_reconcile` 制造「再查一次」，并记录长老师对话中段切队友、切回老师的实际滚动数值。只改测试驱动与 fixture，没有新增产品 data 属性。

### 旧断言调整依据

1. 「聊天 / 队友 / 我的」顺序改为「主页 / 书架 / 我的」：F20 首页与导航决定（本计划 H1/H7 #258）。
2. 独立队友列表里的老师私聊改为主页独立老师行；旧老师私聊不再用 `teammate.id = teacher`：F18 U8（`TEACHER_UNIFY_PLAN.md` U8 实施记录）与 F20 H1。队友默认空、群聊至少一位队友、老师主页行的断言保留。
3. 老师回复不再写名单 `teacherMemory`，请求也不带它：`MEMORY_TEACHER_PLAN.md` D3 / 第 3 批（2026-10-17）统一学习记忆；群内老师 notes 写回、队友自己的记忆写回继续验证；旧名单老师笔记的删除改用 legacy 数据验证兼容清理。
4. 题内 `#solve-channel-*` 改主页群聊行；题目附带上下文改为独立群聊无原题，老师原对话仍保留；原老师句子引用改为群聊消息句子引用，继续断言预览及请求里的 quote：H7 #258 明确移除老师 / 队友切换。群聊存储检查改指向 `mates-` 独立会话。

5. 同学请求的 `memoryTools === false` 改为请求体 `memoryTools === undefined`：`MEMORY_TEACHER_PLAN.md` 第 3 批允许同学只读 `memory_search`；当前合成后端不承接服务端群回合，浏览器 fallback 的 `classroomRuntime.ts` 明确允许 true，`shared/studyTurn.ts` 只序列化 false，因此线上请求体省略此键；已由实际请求确认，保持严格字段断言。
6. 旧题内「删除本题队友讨论」改为主页群聊「新对话」：H7 移除题内入口，当前独立群聊用 `resetTeammateConversation` 开新对话；仍检查群消息清空、老师原对话保留。离开当前群聊改去现有书架 `/notebooks`，不再用旧 `/chat`。

### 验证与截图

- `home-page-driver.ts`：1280 / 390 × 日 / 夜，32 张最终截图，通过。保留原 20 场景图，新增每组重查按钮、切换前滚动位置、切回后滚动位置三张图。重查显示：「暂时查不到检查进度。网络恢复或回到这个页面时会自动再查，也可以现在手动查一次。」及「再查一次」。
- 滚动容器 `.msc-home-teacher .msc-conversation-scroll`：1280 日/夜切换前后均为 `scrollTop=221, scrollHeight=892, clientHeight=401`（距底 270）；390 日/夜前后均为 `894, 2460, 433`（距底 1133）。未复现切回老师跳到底。
- 续修最终 page 8/8、group 8/8、cloud 3/3 通过；page 40 张、group 11 张、cloud 4 张最终成功截图。原始输出 `.shots/final/`，交付目录 `/workspace/teammate-shots/` 按驱动分子目录；旧失败截图未纳入本次交付。
- 截图均为本地合成数据，目录 `.shots/` 不提交；每张图说明、关键文字及滚动数据在 `.shots/summary.json`。主页重查图：`home-page/06-home-check-retry-{1280,390}-{day,night}.png`；切换前后对照：`home-page/07-home-teacher-scroll-before-*`、`home-page/08-home-teacher-scroll-return-*`。旧首轮 `07-home-teacher-scroll-return-*` 是补拍前的产物，以 07-before / 08-return 为准。
- `npm run typecheck:tests`、`git diff --check` 通过；相关单元测试 `test/teammate-request.test.ts`、`test/memory-page.test.ts`、`test/teacher-call.test.ts` 共 **27/27** 通过。没有跑完整 `npm run verify`、生产构建或外部模型调用；仅使用 GitHub 交付接口。按续修授权建立一次提交、推送非 main 分支并开 PR 待 Albert 审；不合并、不部署，没有产品代码改动。安卓影响：仅测试与文档，不改变 APK 行为；未做真机验收。


### 续修判定与交付（2026-10-31）

- **page 为测试时序问题，未修改产品。** 实际复现证据：`/workspace/teammate-shots/teammates-page/1280-day-en-live-diagnostic.json` 中，thinking 刚出现时行文本是 `BCD\nLet's add 1/2 + 1/3 together.`；后端任务 held 后变为 `BCD\nReplying…`，对应会话持久化 `pending=true`。`TeammateChat.tsx` 的顺序是先 `setRound`，再等待 `beginContribution`，之后 `sync(next)` 更新列表。驱动原来在第一个信号出现时同步读列表，早于 pending 提交；现在等待后端 held、再等待列表的正确文案，保留原 replying 断言、四人发言顺序及状态写回断言，没有用任意 sleep 掩盖问题。
- **group 为折叠分块后的选择器过时。** `MemoryPage.tsx` 的 `BlockRow` 默认折叠，只在展开时渲染条目。驱动按刚保存的记忆摘要找到块头，检查 `aria-expanded` 并展开，然后继续验证条目、原文证据、编辑、删除。依据 `MEMORY_PAGE_REDESIGN_PLAN.md` 分块设计，未修改产品。
- 补正旧断言 `sinceTeacher=0` → `1`：`shared/teacherCall.ts` 的 `messages.length - 1 - at` 包含老师发言后的这条新用户消息；`test/teammate-request.test.ts` 同样断言该情形为 1。仍保留“不再次叫老师”的发言顺序与调用计数断言。
- 续修最终三个驱动：page **8/8**、group **8/8**、cloud **3/3**，全部通过；截图最终目录 `/workspace/teammate-shots/{teammates-page,teammates-group,teammates-cloud}/`。此前主页截图和滚动数值仍有效，已在该目录下的 `home-page/` 和 `home-page-summary.json` 保留。

- 审核：主 agent 已看 diff 与实际截图、核对 held 任务和 IndexedDB pending、确认记忆展开后证据保留；GitHub 比较确认 main 仍为基线 `af19aba2`。本次不合并；计划只推送非 main 分支，不触发 Worker 发布，无新增 Worker 版本。提交采用近期仓库提交已有的 GitHub noreply 身份，不更改共享 Git 用户配置。

- 交付阻塞：将最终截图复制到 `/workspace/teammate-shots/`、写共享 Git 元数据并提交/推送分支的目录权限申请被执行工具拒绝（`rejected by user`），命令未执行。当前没有新提交、推送或 PR。最终 55 张队友截图与诊断已整理在 worktree `.shots/delivery/`，汇总 `summary.json` 含此前主页 32 张说明。待目录权限开放后继续同一批交付。
