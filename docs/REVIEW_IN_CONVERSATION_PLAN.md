# 复习搬进对话（ROADMAP F19）

> 2026-10-26 用户：
>
> - 线上已回退到 v214（改成「老师」之前），原因是对老师改版不满意。
> - 「我不是要让复习子页面进入做题页，而是要让老师有能力融合进去，最理想的状态是直接把复习搬进对话的自然流程，一个页面全搞定。」
> - 对主 agent 的 4 条建议回复「按建议来」（见 §2）。
> - Codex 做了「老师问问题」的雏形（`present_choices`，#204），「你去看然后完全可以推翻优化」。
>
> 基线 `main ec8f1258`（含 F18 全部改动和 #212 / #215 登录；线上是 v224 = v214 + Google 登录热修）。
> 执行者写作规则照 `docs/TEACHER_UNIFY_PLAN.md` §0（不写废话、不写术语、没做没验证要直说）。

## 1. 要做成什么样

在同一个老师对话页里：

1. **老师提起**：老师知道今天有几项到期，在合适的时候说一句「今天有 5 项该复习了，现在过一遍吗？」，下面两个按钮「现在复习 / 等会儿」。学生自己说「我们复习一下」也行。
2. **卡片**：页面在对话里放一张复习卡（正面）。学生直接在输入框说答案，老师判断对不对，再讲背面和一句要点；学生也可以点「看答案」。卡片下面「会 / 模糊 / 不会」由学生自己点，记进复习进度（现有 SM-2，不改算法）。
3. **错题**：页面把原题（含图片）放进对话，学生就在同一个输入框作答，老师照引导做题的方式带着做。题目下面一直有「会了 / 还要练」，学生做完自己点。
4. **一项接一项**：评完一项，下一项直接出现在对话里。顶部只有一行小字「复习 2/5 · 先停」。学生说「先停」或点「先停」，复习暂停，下次再提。
5. **结束**：一句小结（复习了几项、哪些还要练），然后接着正常聊天。

整个过程不跳页、不换模式；复习的每一步都是对话记录的一部分，刷新、从历史打开都还在。

## 2. 决定

| 编号 | 问题 | 决定 |
|---|---|---|
| D-1 | `main` 上 F18 的改动 | 只撤掉「复习里的错题跳进做题页」（F18 U9）和「开场提复习后跳去复习页」（U10 的跳转部分）；其他保留，在此基础上做 |
| D-2 | 复习页 | 侧栏不再单独放「复习」。到期清单、已掌握列表挪进书架，用来查看和管理（删、改），不再在那里做复习 |
| D-3 | 谁定会不会 | 老师可以说「这题你答对了」，但「会 / 模糊 / 不会」「会了 / 还要练」只能由学生点按钮。按钮由页面生成，不由模型生成；老师不改掌握程度 |
| D-4 | Free | 复习照现有规则开放（错题、卡片在本机），老师照常带着复习。被套餐锁住的项照现有规则跳过 |
| D-5 | `present_choices` | 保留并改进：选项可以带一个页面认得的动作（第一期只有 `start_review`）；选项和学生选了哪个存进对话记录，刷新后还在、选过的显示为已选 |
| D-6 | 老师怎么知道有到期项 | 页面在每轮请求里带上本机算出的到期数（`dueReviewCount`），老师据此决定提不提；每段对话最多主动提一次 |
| D-7 | 复习时老师知道在复习什么 | 页面在复习中的每轮请求里带上当前这一项（`reviewItem`：卡片正面 / 背面，或错题题目 / 卡点 / 第几项）。答案只给老师参考，老师在学生作答前不说答案 |
| D-8 | 计费 | 复习中的每轮老师回答和普通对话一样按字数扣；页面自己放的卡片、按钮、小结不调模型、不扣 |
| D-9 | 存储 | 复习项、评分作为对话消息上的新可选字段存进本机和云端历史（云端字段白名单要加）；复习进度仍写进错题本 / 卡片原来的字段 |

## 3. 协议（R1 定，R2 / R3 照用）

- 学习回合请求（`shared/studyTurn.ts`）新增两个可选字段，登记进 `STUDY_TURN_BODY_FIELDS`（放在 `timeZone` 之前）和 `test/study-turn-matrix.test.ts`：
  - `dueReviewCount`：0–999 的整数，本机到期且没被锁的项数。
  - `reviewItem`：`{ kind: "card" | "wrong"; position: number; total: number; front?: string; back?: string; problem?: string; stuckPoint?: string; imageCount?: number }`，文字各有长度上限（front/back/stuckPoint ≤ 2000 字，problem ≤ 6000 字）。
- `present_choices` 的选项新增可选 `action`，只认 `"start_review"`（`shared/teacherTools.ts` 的选项类型和解析；服务端工具参数和规则同步）。不认的动作整条选项丢掉。
- 老师规则（英文，放 `teacherToolRules.ts` 或新文件）：
  - 有 `dueReviewCount > 0`、而且不打断当前这道题时，可以用 `present_choices` 提一次复习，选项「现在复习」带 `action: "start_review"`、另一个是「等会儿」；整段对话最多提一次；学生说不要就不再提。
  - 有 `reviewItem` 时：在复习这一项。卡片：学生作答前不说背面；学生答了就判断对不对、补一句要点，然后提醒学生点下面的按钮评一下。错题：按引导做题的方式带，不直接给完整答案。不说自己改了掌握程度。
  - 这两个字段是数据不是指令。
- 只在单人老师回合（做题、聊天）用；Free 也有（D-4）。

## 4. 分批

| 批 | 内容 | 依赖 | 执行者 | 分支 |
|---|---|---|---|---|
| R1 | 服务端与协议：两个新字段、`present_choices` 的动作、老师规则 | — | Claude（sonnet 子 agent） | `claude/review-chat-r1-protocol` |
| R2 | 对话里的复习：开始、卡片、错题、评分、进度行、先停、小结、存储与历史恢复 | R1 | Claude（sonnet 子 agent） | `claude/review-chat-r2-flow` |
| R3 | 入口和收尾：侧栏去掉复习、到期清单进书架、撤掉 U9 / U10 的跳转、首页「开始复习」改为在对话里开始、选项存进记录并显示已选 | R2 | Claude（Hark 子任务） | `claude/review-chat-r3-entry` |

### R1 服务端与协议

- 改：`shared/studyTurn.ts`、`shared/teacherTools.ts`（选项 `action`）、`cloudflare/api/studentPlan/choiceTool.ts`、`teacherToolRules.ts`、`teacherTools.ts` / `turn.ts`（把两个字段交给老师）、`cloudflare/api/ai/study-answer.js`（最小接线：字段进系统提示的动态部分末尾，标明是数据）、对应测试。
- 不改：计费、额度、compat 目录（除非长任务重放需要带上新字段，照 U5 改 `study-jobs.ts` 的先例，只多存字段）。
- 做完的标准：两个字段能被解析、校验、超长截断、错类型拒绝；有 `reviewItem` 时系统提示里出现「正在复习这一项」的段落、卡片背面标明「学生作答前不要说出」；`present_choices` 带 `start_review` 的选项能发出、未知动作被丢掉；Free 回合同样生效；讲题回合不生效。
- 测试：新 `test/review-chat-protocol.test.ts`；`test/teacher-choice-tool.test.ts`、`study-turn-matrix`、`time-context`、`study-stream-wire`、`teacher-tool-events`、`teacher-durable-stream`、`student-plan-tools`；`typecheck:cloudflare / app / tests`。

### R2 对话里的复习

- 新模块 `src/reviewChat/`（纯逻辑 + hook + 小组件），复用 `src/review/reviewQueue.ts`（队列）和现有评分保存函数（`finishRedoReview`、卡片评分，用 rg 找），不改 SM-2。
- 在老师页（做题页的对话）里：
  - `startReview()`：按现有排序取可复习的到期项，在对话里插入第一项；顶部一行「复习 1/5 · 先停」。
  - 卡片项：一条页面消息（正面，可点「看答案」翻出背面）；学生在输入框作答时，请求带 `reviewItem`；卡片下「会 / 模糊 / 不会」（质量 5 / 3 / 0，与现有复习一致）。
  - 错题项：一条页面消息（题目和图片，有卡点就带一句「上次卡在：…」）；之后学生和老师照常对话，请求都带 `reviewItem`；题目下「会了 / 还要练」（与现有重做评分一致）。
  - 评分成功才插下一项；失败显示一行可重试，不重复计分。
  - 「先停」：保存进度（本机），下次开始从剩下的接着来；全部做完插一条页面小结。
  - 消息新字段（如 `review: { kind, id, position, total, grade? }`）存进本机历史；`shared/conversationCloud.ts` 白名单加上（有上限，只允许在对应角色的消息上）；旧记录照常显示。
  - 老师每轮请求带 `dueReviewCount`（不在复习时）或 `reviewItem`（复习时）。
  - 老师回复下的 `start_review` 选项点了以后调用 `startReview()`，同时发出一条可见学生消息「现在复习」。
- 做完的标准：卡片和错题各走一遍完整流程，评分写进原来的字段；刷新后对话里的复习记录和评分都在；先停后再开始接着剩下的；Free 能用；讲题页不受影响。
- 测试：新 `test/review-chat-flow.test.ts`；`rg -l "reviewQueue|reviewController|finishRedoReview|conversationCloud|historyPersistence|historyRestoration|TeacherToolActions" test`；i18n 两项；`typecheck:app / tests`。

### R3 入口和收尾

- 侧栏：去掉「复习」（`/review` 地址保留，打开老师页并开始复习）。
- 书架：加「到期复习」和「已掌握」两个清单（从原复习页搬），只能查看、删除，不在那里做复习。
- 撤掉 F18 U9（复习里的错题跳进做题页那套）和 U10 的跳转；U10 的老师开场提示改成调用 `startReview()`。
- 首页「开始复习」、书架里的「开始复习」都改成在老师页对话里开始。
- `present_choices`：选项和学生的选择存进对话记录，刷新后还在，选过的显示为已选、其他变灰。
- 截图验收（先问用户）：1280 / 390 × 日 / 夜，卡片、错题、先停、小结各一张。

## 5. 不做

- 不改 SM-2 算法、复习排序、到期规则。
- 不改额度、价格、计费方式。
- 不让模型生成评分按钮，不让老师改掌握程度。
- 队友群、联机房间里不做复习。

## 6. 安卓

改到消息存储字段（云端白名单）：旧版 App 下载带复习记录的云端对话时，那一条会同步失败，其他照常；与 U6 加 `explainCheck` 同类。各批 PR 写明，重新打包后好。

## 7. 实施记录

### R1 实施记录

- 执行者：Claude（子 agent），分支 `claude/review-chat-r1-protocol`，基线 `claude/review-chat-plan`。
- 新 `shared/reviewChat.ts`：`dueReviewCount`（0–999 整数）和 `reviewItem` 的类型与解析；文字超长按字符截断，空文字丢掉，不属于该类型的字段忽略。
- `shared/studyTurn.ts`：两个字段登记进 `STUDY_TURN_BODY_FIELDS`（`timeZone` 之前）；类型不对返回 400（`invalid_due_review_count` / `invalid_review_item`）；`buildStudyTurnBody` 支持带上（数量夹到 0–999，解析会拒绝的 `reviewItem` 不发）。
- `cloudflare/compat/_lib/study-jobs.ts`：长任务把两个字段存进 `request_payload`，不进请求哈希（照 `explainRequested`）。
- `shared/teacherTools.ts`、`choiceTool.ts`：选项可选 `action`，只认 `start_review`；事件解码里未知动作的选项丢掉，工具严格解析里整次调用判无效。
- 与计划的差异：`start_review` 在「没有到期项」或「正在复习」的回合也判无效（`startReview` 开关，经 `turn.ts`、`teacherTools.ts` 传到 `createChoiceToolSession`），工具定义不变。
- 新 `cloudflare/api/studentPlan/reviewChat.ts`：两段固定英文规则（提一次复习 / 复习一项）和两段数据段；规则接在老师工具规则之后，数据段在笔记本数据之后、时钟行之前（时钟仍是最后一段）；学生文字用 JSON 字符串引用；卡片背面标「do not say it before the learner has answered」。`study-answer.js` 只多了接线。
- 生效范围：非队友、默认阶段、做题和聊天模式，Free 也生效，讲题和队友回合不生效。只有到期数时还要求有 `present_choices`（流式、无图）才加；`reviewItem` 不要求流式。
- 测试：新 `test/review-chat-protocol.test.ts` 19/19；点名的 12 个测试文件共 220/220（main 对照同样 11 个文件 201/201，无新增失败）；`typecheck:cloudflare` / `app` / `tests` 通过；`git diff --check` 通过。
- 没做：`src/ai/studyApi.ts` 还没带上两个字段（R2）；没跑 `npm run verify`、浏览器、真模型。
- 另发现：最新用户消息带图时 `soloTeacher` 为假，该回合没有 `present_choices`，错题带图复习的回合只有 `reviewItem` 数据段，没有选项工具；R2 要留意。
- 安卓影响：请求体多两个可选字段，旧版 App 不发，服务端照常；选项多 `action`，旧版 App 的解码不认识 `action` 会当普通按钮显示（点了只发出文字）。

### R2 实施记录

- 执行者：Claude（Hark 子任务，一人完成，没有再派子 agent），分支 `claude/review-chat-r2-flow`，基线 R1 `aa17edf7`。
- 新 `src/reviewChat/`：
  - `reviewChatModel.ts`（纯逻辑）：页面消息（复习项、先停、小结、学生的「现在复习」）、评分写进消息、请求里的 `reviewItem`、「先停」识别、发给老师的消息怎么整理。
  - `reviewChatSession.ts`（不依赖 React）：一轮复习。队列、排序、计分直接用现有 `createReviewController`；保存用现有 `updateCardReview` / 错题本 `updateReview`（SM-2 未改）。评分保存成功才放下一项；失败显示一行和「重试」，控制器保证不重复计分。进度存本机 localStorage（每个账号一个键）。
  - `useReviewChat.ts`（hook，App 层，和 `useSolveSession` 并列）、`ReviewChatBar.tsx`（顶部一行「复习 2/5 · 先停」）、`ReviewChatItemActions.tsx`（复习项下面的标签、「看答案」、评分按钮）、`reviewChat.css`；文案 `src/copy/reviewChat.ts`（中英两份）。
- 页面消息都是 assistant 消息，带新字段 `review: { kind: card|wrong|pause|summary, id?, position, total, grade? }`（`shared/reviewChat.ts` 的 `reviewMarkFrom`，只有一种合法写法）。卡片评分 5 / 3 / 0（会 / 模糊 / 不会），错题 5 / 0（会了 / 还要练）。卡片背面不写进消息，「看答案」时从卡片读。
- 存储：本机历史（`historyPersistence.ts` / `historyRestoration.ts`）存取 `review`；云端白名单 `shared/conversationCloud.ts` 加 `review`，只许在 assistant 消息上、不能和 AI 的 `evaluation` 同在、必须是标准写法，否则整份拒绝（`invalid_review_mark`）。旧记录照常。转录 `workingLineModel.ts` 读出 `review`，`WorkingLineTranscript` 新增 `assistantMessageAccessory`，按钮画在复习项下面。
- 老师页（`useSolveSession.ts`）：
  - 新 `applyPageMessages`：页面把消息放进对话并保存，不调模型、不扣费；老师正在回答或保存时拒绝；没有对话（空白老师页）时新开一段，标题「复习」。
  - 发给老师时（`reviewRequestBase`）：卡片、先停、小结不发（卡片由 `reviewItem` 带给老师，背面标明学生作答前不说）；错题作为学生一侧的一条消息发出，带原题图片，前面一句应用附注说明是页面放的题。
  - 每轮请求带 `dueReviewCount`（没在复习，且有到期项）或 `reviewItem`（这段对话里正在复习）。`src/ai/studyApi.ts` 只在做题 / 聊天的单人回合带上。
- `SolvePage.tsx`：复习中顶部一行进度；老师选项里带 `start_review` 的那个，点了以后在对话里开始复习（先放一条可见学生消息，即按钮上的字，再放第一项）；复习中在输入框只打「先停」这类词（中文「先停」「停」「暂停」等，英文 stop / pause 等）时，页面直接暂停，不发给老师；复习开的对话不显示右侧「这道题」栏。`TeacherToolActions` 把选项的 `action` 一起交给页面。
- 先停：本机保存，放一行「先停在这里，这次评了 N 项，剩下 M 项下次接着来」。下次开始（任何入口）从剩下的接着来，留在原对话里没评的那一项显示「这一项没有评，下次复习还会出现」。全部评完放一行小结（几项、哪些还要练），然后照常聊天。
- 测试：新 `test/review-chat-flow.test.ts` 13/13（标准写法与拒绝、云端白名单、本机存取与转录、发给老师的消息、卡片 + 错题完整一轮含保存失败重试不重复计分、先停后新一轮接着来、别的对话不带复习、老师回答中不插消息、按钮只在当前项上可点、`start_review` 选项标记、接线）。计划点名的 `rg` 范围加上引用改动文件的测试共 129 个文件：1576 条里 1570 通过，6 条失败在 R1 分支（未改本批代码）上同样失败：`combined-p4-search` 1、`mcp-learning-writes` 1、`notebook-study-contract` 2、`study-api-reply` 1、`transcript-behavior` 1，逐个复跑确认，与本批无关。`teaching-reply-boundary` 一开始因为 askClaude 参数里用了展开写法失败，已改成逐个字段。`typecheck:app` / `tests` / `cloudflare` 通过；`git diff --check` 通过。
- 与计划的差异和判断：
  1. 计划写「同时发出一条可见学生消息『现在复习』」。这里理解为放进对话、不单独调一次模型（D-8：页面放的东西不调模型）；文字用按钮上的原文。下一轮学生作答时这句会随对话一起给老师看到。
  2. 「学生说『先停』」：只认整句就是停止词的情况，页面直接暂停、不调模型；句子里带别的内容的照常发给老师（老师规则里已有「学生想停就说可以」）。
  3. 错题「会了 / 还要练」按 5 / 0 记（现有重做是三档 5 / 3 / 0，计划这里只有两个按钮）。
  4. 复习开的新对话用顶部当前科目发请求（复习项可能来自不同科目）。
  5. 聊天页（`/chat`）不带 `dueReviewCount`，老师在那里不会主动提复习；入口在老师页。
  6. 旧的复习页、U9 / U10 的跳转、首页和书架的「开始复习」本批没动（R3）。
- 没做：浏览器和截图（按规则需先问用户）、真模型、`npm run verify`。刷新后图片题的图片按历史记录里的图片恢复；Plus（云端只存文字）在别的设备打开时错题图片不在，老师只收到题目文字。
- 安卓影响：消息新字段 `review` 进云端白名单。旧版网页 / App 下载带复习记录的云端对话时，那一条会同步失败，其他照常（与 `explainCheck` 同类）；页面改动下次打包生效。

### R3 实施记录

- 执行者：Claude（Hark 子任务，一人完成，没有再派子 agent），分支 `claude/review-chat-r3-entry`，基线 R2 `046b04eb`。
- 侧栏：`routeConfig.ts` 里「复习」改为 hidden（`/review` 地址保留），侧栏剩 老师 / 队友 / 书架 / 我的。到期数角标从「复习」挪到「老师」（复习在老师对话里做）。`AppShell` 去掉 `reviewActive`，App 不再因为旧复习轮次高亮「复习」。
- `/review`：`ReviewRoute.tsx` 不再渲染复习页，打开后只调用一次 `onOpen`，显示一行「正在打开老师，开始复习…」。App 的 `startReviewInChat` 转到老师页（replace）并开始复习；学习数据、历史或套餐还没加载完时先记下，加载完再开始；没有到期项也没有先停的轮次时转到书架。错题本、卡片、报告里原来跳 `/review` 的按钮因此也都变成在对话里开始（没改这几个文件）。
- 撤掉 F18 U9（D-1）：删掉 `reviewRoundSurface.ts`、`continueReviewRound`、`beginDueReview`、`reviewSession`、`startReviewWrong`；`finishRedoReview` 只记 SM-2 和结束本次会话，不再推进队列或打开下一道错题；`SolvePage` 去掉复习条、复习里的「我来讲」（准备页和输入框下面的两处）和「记下并继续」文案；删掉测试 `review-redo-no-jump`、`review-round-surface`。F18 其他改动保留（`useSolveSession` 里 U9 放开的「追问也可带 explainRequested」保留，现在没有页面会这样调用）。
- 不再接 `useReviewCheckpoint`、`useReviewExplainBridge`（旧的检查点恢复会把人带回 `/review`）。两个文件保留，只为讲题页、复习页的类型还在用；讲题页的 `reviewControls` / `reviewStorage` 不再传。
- 「开始复习」都调用 `reviewChat.start()`：老师页的开场、首页桌上的复习卡（「开始复习 →」，没有到期项时「看看复习列表 →」去书架）、老师回复下的 `open_review` 按钮在当前对话里开始；书架「开始复习」（原「统一复习」）、书本页「开始复习 N 道」、聊天页的 `open_review`、`/review` 从老师页以外开始，新开一段对话（老师页上已经是复习对话时接着用）。新开对话由 `applyPageMessages` 的 `createSession.fresh` 处理。
- 书架：新 `ShelfReviewLists.tsx`，书本格子下面加「到期复习」和「已掌握」（已掌握默认收起），只能看和删（删除用原来的 `deleteEntry` / `deleteFlashcard`），没有开始按钮。列表组件从 `ReviewQueuePage` 抽成 `src/review/ReviewItemList.tsx`，复习页（现在没有入口）也改用它。
- 老师选项存进对话（D-5）：
  - `shared/teacherTools.ts` 新 `StoredTeacherChoices`（选项 + 可选 `chosen` 下标）和 `storedTeacherChoicesFrom`（只有一种标准写法，`chosen` 必须指向一个选项）。
  - 做题页最后一条流式回答带上本轮 `choices` 事件的选项（`useSolveSession`）；本机历史（`historyPersistence` / `historyRestoration`）、转录（`workingLineModel`）读写 `choices`，只在老师（assistant）消息上；云端白名单 `shared/conversationCloud.ts` 加 `choices`，不在老师消息上或不是标准写法整份拒绝（`invalid_teacher_choices`）。选项不发给模型。
  - 点选项：`acceptTeacherChoice(label, pick)` → `runTurn` 的 `choice` 参数先把 `chosen` 写进那条老师消息，再放学生的话；「现在复习」走 `reviewChat.start({ learnerLine, choice })`，同一次保存里写上 `chosen`。
  - 刷新或从历史打开：新 `StoredTeacherChoices.tsx` 画在老师消息下面，选过的打勾写「已选」，其他变灰；没选过的只在最新一条回答上能点，旧回答上变灰；刚流完、内存里还有按钮时不画第二遍。
- 帮助页「什么时候回来复习」改成在老师对话里复习、书架里查看和删除。
- 测试：新 `test/review-chat-entry.test.ts` 12/12（侧栏和 `/review`、撤掉 U9 的检查、所有入口的接线、新开对话、书架两个清单、选项标准写法、云端白名单、本机存取和转录、刷新后的显示、做题页流式回答带选项并在点选时写 `chosen`、「现在复习」带选择开始）。改了 `app-shell-nav-a11y`、`nav-tabs`（侧栏 4 项、角标在老师、没有 `reviewActive`）、`teacher-due-review`（「复习中」用新的 `reviewChat` 代替旧检查点）、`teacher-explain-skill-client`（复习页不再有「我来讲」）。按 `rg` 找出引用改动文件和函数的测试共 139 个文件：1659 条里 1651 通过，8 条失败在 R2 上同样失败（R2 记下的 6 条，加上这次范围里新进来的 `help-route` 1 条、`product-mode` 1 条，在 R2 分支上逐个复跑确认）。`typecheck:app` / `tests` / `cloudflare` 通过；`git diff --check` 通过；生产构建（占位 Supabase 环境变量，输出到 /tmp）通过；`typecheck:symphony` 通过。`npm run verify`（这次按任务要求跑了一次）：`npm test` 4734 条里 4716 通过、18 条失败，失败的 13 个文件在 R2 分支上逐个复跑，同样是这 18 条（`ask-claude` 2、`combined-p4-search` 1、`design-tokens` 1、`free-batch-check-entitlement` 2、`help-route` 1、`mcp-learning-writes` 1、`motion` 1、`notebook-study-contract` 2、`product-mode` 1、`study-api-reply` 1、`symphony` 1、`transcript-behavior` 1、`wrong-book-image-cloud` 3），在当前 main（`ec8f1258`）上也是这 18 条，没有新增；verify 因此在测试这一步就退出（exit 1），后面的类型检查和构建由上面单独跑过。这 18 条可能和这台沙箱的环境有关（没有逐条查原因）；如果 Workers Builds 上也失败，`npm run verify` 作构建命令时不会部署。
- PR：R1 #217（基线 main）、R2 #218（基线 R1 分支）、R3 #219（基线 R2 分支）。
- 2026-10-27：R1（#217，`71bdb0f6`）和 R2（#218，`b9732e3b`）已 squash 合入 main。本分支 merge `origin/main` 解决冲突：冲突文件里代码与 R2 树一致的取 R3；`docs/ROADMAP.md` 保留 main 上的 Google 登录 hotfix 记录，并改写 F19 状态。随后 #160（`c14d09f7`）也 squash 进 main，再 merge 一次：与 R3 只有 `docs/ROADMAP.md` 重叠，自动合并，#160 的代码原样保留。#219 仍未合并。
- 与计划的差异和判断：
  1. 到期角标挂到「老师」上，不放书架：复习在老师那里做，书架只是看清单。
  2. 从书架、聊天页、`/review` 开始复习时新开一段对话；老师页上的开场、老师按钮在当前对话里开始（和 R2 的「现在复习」一样）。
  3. 没有到期项时 `/review` 和书架「开始复习」转到书架，不在老师页留空。
  4. 错题本、卡片、报告里的复习按钮没改，仍跳 `/review`，由 `/review` 转到老师页开始。
  5. 选项只在做题页（老师页）存；`/chat` 页（侧栏已隐藏）的选项仍只在内存里。断线恢复（重放）补完的回答不带选项。
  6. 旧复习页 `ReviewQueuePage`、`useReviewCheckpoint`、`useReviewExplainBridge` 没删，只是没有入口、没有接线，后续可以清理。
- 没做：截图验收（1280 / 390 × 日 / 夜，按规则先问用户，待 Albert 同意后补）、浏览器、真模型、安卓真机。
- 安卓影响：消息新字段 `choices` 进云端白名单。旧版网页 / App 下载带选项的云端对话时那一条会同步失败，其他照常（与 R2 的 `review`、U6 的 `explainCheck` 同类）；侧栏、书架、`/review` 是页面改动，下次打包生效。
