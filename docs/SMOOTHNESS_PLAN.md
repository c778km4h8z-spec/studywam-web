# 手感与视觉统一计划（2026-11-11）

> 来源：用户要求「找出一直没修的 bug，给出美观、丝滑的方案」。本文件是清单，先读 `AGENTS.md`。
> 用户已定（2026-11-11）：保留纸感和铅笔线条，只做统一和精修；**打磨循环暂停**；E2 从已取消的 E1 上解绑、现在就做；CI 和安卓发版本轮不管。

## 0. 分工表

| 批 | 内容 | 执行者 | 分支 | 状态 |
|---|---|---|---|---|
| P0-a | 长消息被截断（线上回归） | Claude 主 agent（很小） | 本分支 | 已修，随第一个 PR |
| P0-b | 发消息后画面不跟随（线上回归） | Claude 子 agent（sonnet）+ 主 agent 加固 | 本分支 | 已修，随第一个 PR |
| S0 | 把本次验收夹具收进仓库 | Claude 子 agent（sonnet） | 本分支 | 完成，随第四个 PR |
| S1 | 去掉根级 `:has()` | Claude 子 agent（sonnet） | 本分支 | 完成，随第二个 PR |
| S2 | 流式渲染只更新正在出字的部分 | Claude 子 agent（sonnet） | 本分支 | 完成，随第二个 PR |
| S3 | 滚动跟随合成一套 | Claude 子 agent（sonnet） | 本分支 | 讲题页完成，随第四个 PR；群聊、同学页、老师历史的实现未合并 |
| S4 | 触屏基线（hover、点按灰框） | Claude 子 agent（sonnet） | 本分支 | 完成，随第二个 PR |
| S5 | 首屏骨架、状态栏颜色、图片尺寸 | 主 agent（状态栏颜色） | 本分支 | 状态栏颜色完成；首屏骨架涉及启动与 PWA 预缓存，留待网页 + 安卓一起验；图片尺寸不做（9 处 `<img>` 都不在对话里） |
| E2 | 发送前的本地保存移出关键路径 | Claude 子 agent（sonnet） | `perf/e2-presend-save` | 未开工 |
| E2 → #582 | 见上，单独的 PR | — | `perf/e2-presend-save` | 已合并（`ac435f9b`）：用户 2026-11-12 回复「全合」；收益未验证 |
| VA | 文字精修：不合成假粗体、老师回复排版 | Claude 主 agent | 本分支 | 完成，随第三个 PR |
| V1–V5 | 视觉统一（第 2 批其余） | 待定 | 待定 | 未开工 |

P0-a 与 P0-b 是正确性问题。2026-11-11 用户回复「想怎么改就怎么改，大型重构都没问题」，按此直接修并开工后续各批。

子 agent 在各自的 git worktree 里本地提交、不推送；主 agent 审核、在真实浏览器里验证后并进会话指定分支再开 PR（本会话只允许推这一个分支）。

## 1. 验证方法与实测数字

2026-11-11 用户同意跑一次浏览器。做法：

- 生产构建（`vite build`，合成的 `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY`），本机 `vite preview`。
- 合成身份（`test/browser/notebooks-app-auth.ts`），`fetch` 全部在页面内拦截，不发任何外部请求。
- 假的耐用回复：`/api/study-reply-submit` 返回 `queued`，`/api/study-reply-status` 返回 `running`，`/api/study-reply-stream` 每 30 毫秒发 12 个字，共约 1400 字、带约 30 个公式；`start` 事件的 `requestId` 必须等于 `jobId`。
- Playwright + Chromium，视口 390 × 844，主页点「老师」进入对话。CPU 降速用 CDP `Emulation.setCPUThrottlingRate`。
- 夹具与脚本当时放在会话临时目录，不在仓库里；S0 负责收进 `test/browser/`。

### 1.1 流式回复的卡顿（生产构建，已有 3 轮历史，测第 4 轮）

| CPU | 理想出字时长 | 实际时长 | 长任务 | 长任务合计 | 帧间隔 p95 | 最长一帧 |
|---|---|---|---|---|---|---|
| 不降速 | 3.7 秒 | 5.8 秒 | 27 个 | 1.7 秒 | 67 毫秒 | 117 毫秒 |
| 降速 4 倍（近似中端手机） | 3.7 秒 | 18.3 秒 | 96 个 | 15.8 秒 | 333 毫秒 | 417 毫秒 |

降速 4 倍时，主线程 86% 的时间被占住，出字比网络送达慢 5 倍。

### 1.2 时间花在哪（不降速，同一轮回复）

| 项 | 耗时 |
|---|---|
| 样式重算（`UpdateLayoutTree`） | 约 2530 毫秒，112 次 |
| KaTeX 排版（JS） | 约 670 毫秒 |
| 读 `scrollHeight` / `clientHeight` 触发的强制布局 | 约 410 毫秒 |
| react-dom | 约 240 毫秒 |
| 布局（`Layout`） | 约 310 毫秒 |

对照实验：运行时删掉全部含 `:has(` 的规则（90 条）后，同一轮回复的样式重算降到约 370 毫秒（减少约 85%），强制布局降到约 40 毫秒。结论：**卡顿的头号原因是 `:has()` 选择器**，其次才是公式重复排版。全部 CSS 里 `:has(` 有 103 处，其中约 60 处挂在 `:root` / `html` / `body` / `.msc-app` 上。

### 1.3 跟随（生产构建，第一轮回复结束后发第二条）

| 发送前的位置 | 发送后自己的消息 | 回复期间 | 回复结束后 |
|---|---|---|---|
| 停在回复开头（没动过） | 在可视区下方 233 像素，看不见 | 不动 | 距底 1210 像素，出现「回到最新」按钮 |
| 滚到最底（距底 0） | 只露出 7 像素 | 不动 | 距底 970 像素 |
| 距底 150 像素 | 看不见 | 不动 | 距底 1127 像素 |

三种情况都不跟随。发送后输入区长高 40 像素（滚动区 703 → 663），滚动位置只动了 7 像素。

## 2. P0：线上回归（都来自 2026-11-11 的打磨 PR）

### P0-a 长消息被截断

- 现象：没有折叠的消息正文最高只有一屏（`100dvh`），超出部分被 `overflow: hidden` 切掉，没有「展开」按钮。实测一条 1531 像素高的回复只显示 844 像素，结尾的提问看不到。流式过程中同样被切。
- 原因：`src/ui/messageFold.css` 里 `.msc-message-fold:not([data-message-folded]) .msc-message-fold-body { max-height: min(100dvh, 4000px); }`，由 #480「折叠消息收起高度过渡」加入。`min()` 取了较小值。
- 线上状态：2026-11-11 抓取 `studywam.com` 的 `ConversationScroll-*.css`，这条规则已在线上。
- 影响范围：`src/ui/WorkingLineTranscript.tsx`（老师回复、学生消息）、`src/teammates/TeammateChat.tsx`。
- 要改的文件：`src/ui/messageFold.css`、`test/message-fold-height-transition.test.ts`。
- 行为规则：
  1. 未折叠的消息正文不设有限的 `max-height`，任何长度都完整显示。
  2. 折叠态仍是 `26rem`。
  3. 收起 / 展开的高度过渡可以不要；要保留就不能靠给未折叠态设上限来实现。
- 验收：
  1. 测试改为断言「未折叠规则里没有有限的 `max-height`」，不再只匹配 CSS 字符串里有没有 `max-height`。
  2. S0 的驱动里加一条：1400 字回复结束后，`.msc-message-fold-body` 的 `clientHeight` 等于内容的 `scrollHeight`。
- 安卓影响：同一份 CSS，下次打包带入；不涉及登录、存储。

### P0-b 发消息后画面不跟随

- 现象：见 §1.3。发完消息看不到自己的消息，老师的回复在屏幕外出字。
- 原因：`src/ui/ConversationScroll.tsx:98–103`（#407「读历史时新消息不因 contentKey 强制滚底」）。`contentKey` 变化时判断「是否在底部」，但这时新消息已经进了 DOM，内容已经变高，判断永远是「不在底部」，于是关掉跟随。另外，输入区在等待回复时长高 40 像素，滚动容器变矮，没有任何逻辑把位置补回来（`ResizeObserver` 只观测内容，不观测容器）。
- 要改的文件：`src/ui/ConversationScroll.tsx`、`src/ui/conversationScroll.ts`、`src/solve/SolvePage.tsx`、`src/chat/ChatPage.tsx`、`test/conversation-scroll.test.js`、`test/conversation-history-follow.test.ts`（另用 `rg "ConversationScroll|conversationScroll" test` 找全）。
- 行为规则：
  1. **自己发消息一定跟到最新**，不管发送前停在哪里。实现方式：`ConversationScroll` 增加一个「发送计数」类的 prop（仿照现有 `navigationKey`），变化时恢复跟随并滚到最新。
  2. 「是否在读历史」只由用户的滚动手势决定，用滚动事件里记下的状态，不在内容变高之后重新测量。
  3. 滚动容器自身变矮或变高（输入区长高、键盘）时，跟随中的保持贴住最新，读历史的保持当前可见行。
  4. #407 要保住的行为不变：正在读历史时，别人的新消息（老师回复、状态变化）不把读者拽走。
  5. 长回复仍然停在回复开头（`conversationFollowTop` 不改）。
- 验收：
  1. 单元测试覆盖四种情况：在底部发送、停在回复开头发送、读历史时发送、读历史时来了新回复（不动）。先红后绿。
  2. S0 的驱动里 §1.3 三种情况都通过：发送后 1 秒内，自己的消息在可视区内；回复出字期间距「最新位置」不超过阈值。
- 退回方式（`AGENTS.md`「每个点进去的界面都必须能退回」）：本项不改导航和历史记录，PR 描述里写明未涉及。
- 安卓影响：同一份代码，下次打包带入。

## 3. 第 1 批：手感

### S0 把验收夹具收进仓库

- 新文件：`test/browser/smooth-app-server.ts`、`smooth-app-bootstrap.ts`、`smooth-driver.ts`（TypeScript，写法参照 `node-stream-app-*` 与 `teacher-ui-audit-bootstrap.ts`）。
- 内容：§1 描述的合成身份、假耐用回复流、390 × 844。输出 §1.1 的表（长任务合计、帧间隔 p95）、§1.3 的三种跟随情况、P0-a 的高度断言。
- 生产构建和开发服务器都能跑；数字以生产构建为准。
- 验收：在当前 `main` 上跑出的数字与 §1 同一量级，并写进本文件「实施记录」。
- 跑浏览器驱动前先问用户（`AGENTS.md`「验证」）。

### S1 去掉根级 `:has()`

- 要改的文件：`src/index.css`、`src/theme.css`、`src/msc-theme.css`、`src/desktop-shell.css`、`src/app/phoneSlim.css` 等含 `:has(` 的样式（`rg ":has\(" src --glob "*.css"` 列全），以及负责在根元素上写标记的地方（`src/app/AppShell.tsx`、`src/main.tsx`、`src/appearance/appearance.ts`、`src/auth/` 的外壳）。
- 行为规则：
  1. `:root:has(...)`、`html:has(...)`、`body:has(...)`、`.msc-app:has(...)` 这类「祖先看后代」的规则，改成由 JS 在 `document.documentElement` 上写属性（例如 `data-shell="app | auth | cover | loading"`、`data-theme`），CSS 改用属性选择器。
  2. 主题仍由现有逻辑决定，只是多写一份到根元素；各外壳自己的 `data-theme` 保留，避免一次改动过大。
  3. 组件内部、作用范围小的 `:has()`（例如某一行里有没有某个子元素）可以保留，但要逐条列在实施记录里。
  4. 视觉不变。
- 验收：
  1. S0 驱动：同一轮回复的样式重算合计从约 2530 毫秒降到 500 毫秒以内（不降速），降速 4 倍时长任务合计降一半以上。
  2. 加棘轮测试（仿照 `test/i18n-cjk-ratchet.test.ts`）：根级 `:has()` 数量只减不增，目标 0。
  3. 1280 / 390 × 日 / 夜截图前后对比无差异（跑截图前先问用户）。
- 安卓影响：涉及主题与外壳标记，网页和安卓都要看一眼登录页、主页、日夜切换。

### S2 流式渲染只更新正在出字的部分

- 要改的文件：`src/ui/MathText.tsx`、`src/ui/mathText.ts`、`src/ui/WorkingLineTranscript.tsx`、`src/solve/conversationParts.tsx`、`src/teammates/TeammateChat.tsx`、`src/multiplayer/RoomView.tsx`。
- 现状：`src` 里没有一处 `memo`；`PlainMathText` 每次渲染都重新调用 `renderRichTextHtml`；每 40 毫秒一次刷新（`src/ai/studyApi.ts:239`）会让屏幕上所有消息重排一遍公式，正在出字的那条整段替换 DOM。
- 行为规则：
  1. 已完成的消息行用 `memo`，props 不变就不重渲染。
  2. `renderRichTextHtml` 的结果按文本缓存（有上限的 LRU）。
  3. 正在出字的消息按段落切块：已经完整的段落和公式不再重建 DOM，只更新最后一块。
  4. 最终显示结果与现在逐字相同（公式、Markdown、图卡、批改标记）。
- 验收：
  1. S0 驱动：每次刷新的耗时不随历史轮数增长（3 轮历史与 10 轮历史相差不超过 20%）。
  2. 降速 4 倍时，实际出字时长不超过理想时长的 1.5 倍。
  3. 相关测试：`test/math-text.test.js`、`test/working-line*.test.ts`、`test/annotation-marks*.test.ts`、图卡相关测试（`rg "MathText|renderRichTextHtml" test` 找全）。改图卡路径时按 `AGENTS.md` 跑全类型图矩阵。

### S3 滚动跟随合成一套

- 现状：四套实现。`src/ui/ConversationScroll.tsx`（做题、聊天、演示）、`src/ui/useFollowLog.ts`（群聊、同学）、`src/explain/ExplainPage.tsx:302–306`（讲题追问，每次出字都强制滚到底，往上翻会被拽回）、`src/teacherThread/TeacherThreadHistory.tsx`。
- 行为规则（四处统一）：
  1. 自己发消息一定跟到最新。
  2. 读历史时不被拽走；出现「回到最新」按钮。
  3. 长回复停在回复开头。
  4. 容器尺寸变化时保持原来的状态（跟随或当前可见行）。
- 做法：以 P0-b 修好的 `ConversationScroll` 为准，讲题页改用它；群聊、同学页的 `useFollowLog` 保留对外接口，内部共用同一份判断函数（`src/ui/conversationScroll.ts`）。
- 验收：讲题追问出字时往上滚，位置不变；四个页面各有一条单元测试；S0 驱动加讲题一例。相关测试：`test/follow-log.test.ts`、`test/explain-followup-focus-scroll.test.ts`、`test/conversation-scroll.test.js`、`test/conversation-history-follow.test.ts`。

### S4 触屏基线

- 要改的文件：`src/app-base.css`（全局），以及含 `:hover` 的各样式文件。
- 现状：80 条 `:hover` 规则，没有一条限定 `@media (hover: hover)`；全站没有设置 `-webkit-tap-highlight-color`。
- 行为规则：
  1. 全局 `-webkit-tap-highlight-color: transparent`，按压反馈由现有的按下缩小承担。
  2. `:hover` 规则包进 `@media (hover: hover)`；`:focus-visible` 与 `:active` 不动。
- 验收：棘轮测试「裸 `:hover` 只减不增」；真机上点按钮后颜色不粘住（留给用户真机看）。

### S5 首屏、状态栏颜色、图片尺寸

- 要改的文件：`index.html`、`public/manifest.json`、`src/appearance/appearance.ts`、含 `<img>` 的 9 处组件（`rg "<img" src --glob "*.tsx"`）。
- 行为规则：
  1. `index.html` 内放一个随主题的静态骨架（背景色、字标位置），应用挂载后被替换。内联样式或脚本需要进 CSP 的 hash 清单（见 `docs/CSP_PWA_INSIGHTS_HOTFIX_2026-11-10.md`）。
  2. `<meta name="theme-color">` 随当前主题更新；现在写死 `#101314`，日间模式顶部是黑条。
  3. `<img>` 补 `width` / `height`（或 `aspect-ratio`）与 `decoding="async"`，图片加载完页面不跳。
- 验收：日间模式冷启动没有黑屏闪一下；图片加载前后滚动位置不变。
- 安卓影响：**涉及 CSP 与启动画面，必须网页和安卓两边验证**（`AGENTS.md`「Clients」）。

### E2 发送前的本地保存移出关键路径

- 用户 2026-11-11 决定：不再等 E1 基线，现在就做。
- 现状：`src/solve/useSolveSession.ts:843` 在发请求前 `await persistSnapshot(...)`。它调用 `src/history/useHistoryPersistence.ts:93` 的 `persistHistorySnapshot`，依次等待：预订写入、保存消息图片、保存整条会话（含裁剪旧会话）、安排删除墓碑、对全部错题和卡片构建云同步记录并排队、`refreshLocalStudyData()` 重读本地学习数据。
- 行为规则：
  1. 发请求前只等「可恢复的待发状态」：预订写入、保存图片、保存这条会话（不裁剪）。
  2. 裁剪、墓碑、云同步排队、`refreshLocalStudyData()`、批改学习同步改到请求发出之后在后台做，不阻塞请求。
  3. 后台部分失败时沿用现有提示（`historyCopy.solveNotSaved`），不重发请求，不产生重复消息。
  4. 回复结束后的那次完整保存不变，写入顺序仍由现有的写入票据保证。
  5. 聊天（`src/chat/useChatThread.ts`）与讲题（`src/explain/useExplainSession.ts`）若有同样的发送前等待，按同一规则处理，在实施记录里逐个写明。
- 验收：
  1. 用 `src/ai/studyTiming.ts` 已有的 `send_click → context_ready` 记前后数字，写进实施记录。
  2. 单元测试：发送后立刻模拟刷新，待发内容可恢复；后台保存失败有提示；不产生重复消息；切换会话 / 账号后后台任务不写到别的会话。
  3. 相关测试：`rg "persistHistorySnapshot|persistSnapshot" test` 找全。
- 安卓影响：涉及本地存储写入时机，网页和安卓都要验「发送后立刻杀进程再打开」。

## 4. 第 2 批：视觉统一（先出设计稿，用户看过再开工）

方向：保留纸感和铅笔线条，只做统一和精修。

| 编号 | 内容 | 现状 |
|---|---|---|
| V1 | 令牌：4 个断点、一条层级阶梯、一个按压值、间距与字号阶梯 | 断点约 20 种，`z-index` 19 种，按下缩小 63 处 7 种值，「滚动链不外传」46 处 |
| V2 | 6 个基础件：按钮、图标按钮、底部抽屉、弹窗、滚动区、列表行；各自带按压反馈、焦点环、滚动不外传、安全区 | 每个页面各写各的 |
| V3 | 12 层全局样式并进 `@layer`；删掉被 CSS 藏起来的旧节点组件（原 D1-6） | `msc-theme.css` 4442 行，后加载的文件靠覆盖生效；`src/ui/workingLineFlat.css` 只是隐藏 |
| V4 | 加载统一用骨架；空状态、消息排版、留白节奏重排 | 多处是「加载中」文字 |
| V5 | 棘轮测试：裸缩放值、裸 `z-index`、裸断点只减不增 | 无 |

另记一处 390 宽的显示问题，并入 V4：块级公式比气泡宽时（实测公式 311 像素、气泡 292 像素）右侧溢出，没有横向滚动。

## 5. 打磨循环暂停

- 用户 2026-11-11 决定暂停。原因：#363–#579 两百多个 PR 各修一个选择器，没有共用基础件；当天至少带进两处线上回归（#407、#480）。
- #480 的测试只断言 CSS 文本里有 `max-height`，行为坏了测试仍然通过。恢复打磨前，先有 S0 的浏览器驱动和 V5 的棘轮测试。
- 恢复条件：第 1 批完成，V1、V2 落地，之后的打磨改基础件而不是逐个选择器。

## 6. 本轮不做

- CI（GitHub Actions）、安卓 0.8.0 发版与真机验收欠账：用户决定先不管。
- PR #261（云端对话向前兼容）：与 `main` 冲突于 `src/solve/SolvePage.tsx`、`src/solve/conversationParts.tsx`，落后 261 个提交；PR #321 落后 255 个提交、仍可干净合并。两者都等安卓验收，本轮不动。
- E3（首轮带图跳过识别）：需要真实样本和付费调用，另行授权。

## 7. 每个 PR 的测试范围

- 只跑清单里点名的测试文件：`node --experimental-strip-types --test test/<文件>.test.ts`，加 `npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check`。
- 禁止：`npm run verify`、全量 `npm test`、`npm run typecheck`（四套一起）、生产构建。浏览器驱动和截图先问用户。
- 一个子任务一个 PR；中文提交信息，不加署名行；推非 `main` 分支，不开 PR、不合并。
- 回报格式：分支、提交号、改动文件、测试数、与清单的差异、风险、安卓影响。
- 先后：P0-a、P0-b、S4、E2 互不重叠，可并行。S1 → S2 按顺序。S3 在 P0-b 之后。S5 单独做。

## 8. 实施记录

（各批完成后写在这里，一批一小节。）

### 调查与清单（2026-11-11，Claude 主 agent）

- 读代码、读路线图与未合并 PR；按用户同意跑了一次浏览器（§1）。
- 临时装了依赖并做了一次带夹具的生产构建，产物在会话临时目录，没有进仓库；没有改任何产品代码。
- 没有跑 `npm run verify`、单元测试或类型检查（本次只新增文档）。
- 未做：真机、安卓、桌面宽度的同一组测量；讲题页被拽回底部（S3）只读了代码，没有在浏览器里复现。

### P0-a、P0-b（2026-11-11）

- P0-a：删掉 #480 给消息正文加的高度上限与 `overflow: hidden`（折叠本来就是换成更短的预览文本，不靠裁剪）。原测试只匹配 CSS 文本里有没有 `max-height`，换成 `test/message-fold-no-clip.test.ts`：消息折叠样式里不得出现高度上限或裁剪。顺手修了块级公式比气泡宽时被切的问题（`.msc-richtext.has-math .katex-display` 自身横向滚动）。
- P0-b：子 agent 加了 `sendKey`（同一条会话里学生消息数增加 = 刚发了一条 → 恢复跟随并滚到最新），`contentKey` 变化时不再在内容变高之后重测「是否在底部」，`ResizeObserver` 同时观测滚动容器。
- 主 agent 加固三处：
  1. `sendScope`：换会话时条数变化不算发送，避免抢走「打开并定位到某一轮」的位置。
  2. 只有读者自己滚动（滚轮、触摸滑动、键盘翻页、拖滚动条）才改变「是否在读历史」。本组件自己设置的位置、浏览器滚动锚定、内容变矮后的位置收拢引发的 scroll 事件不再关掉跟随——加固前压力测试 9 次里有 1 次在流式中途丢掉跟随。
  3. 停在长回复开头时「回到最新」按钮稳定显示，不再随每次出字闪一下。
- 浏览器验证（用户授权，生产构建 + 合成夹具，390 × 844，CPU 降速 4 倍，每种情况 4 次共 16 次）：停在回复开头发送、在最底发送、距底 150 像素发送，发送后自己的消息都在可视区内，回复结束时停在回复开头；回复出字时往上翻 600 像素，位置不被拽走；1531 像素高的回复完整显示。16 / 16 通过。
- 测试：滚动与对话相关 8 个文件 93 / 93，`message-fold*.test.ts` 18 / 18，`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。未跑完整 verify。
- 与清单的差异：P0-a 没有保留收起 / 展开的高度过渡。P0-b 的场景测试是纯函数加源码断言，真实滚动行为由浏览器验证覆盖，驱动待 S0 收进仓库。
- 安卓影响：同一份前端代码，下次打包带入；不涉及登录、存储、CSP、service worker。未在真机或安卓上验证。
- 退回方式：未改导航与历史记录。

### S1、S2、S4、状态栏颜色（2026-11-12）

同一夹具、生产构建、390 × 844、已有 3 轮历史时测第 4 轮（约 1400 字、30 个公式，理想出字 3.7 秒）：

| 指标 | 修改前（§1） | S1 + S2 之后 |
|---|---|---|
| 不降速：长任务 | 27 个，合计 1.7 秒 | 0 个 |
| 不降速：帧间隔 p95 / 最长 | 67 / 117 毫秒 | 17 / 33 毫秒 |
| 降速 4 倍：出完用时 | 18.3 秒 | 5.4 秒 |
| 降速 4 倍：长任务 | 96 个，合计 15.8 秒 | 15 个，合计 0.9 秒 |
| 降速 4 倍：帧间隔 p95 / 最长任务 | 333 / 371 毫秒 | 67 / 82 毫秒 |
| 样式重算合计（不降速） | 约 2530 毫秒 | 约 107 毫秒（只做 S1 时约 575 毫秒） |
| KaTeX 排版（JS，不降速） | 约 670 毫秒 | 约 20 毫秒 |

注意：修改前的数字是在 P0-a 修复之前测的，那时长回复被截到一屏高，画面里的内容比现在少。

- **S1**：新增 `src/app/rootFlags.ts`（`useRootFlag` / `useRootShell` / `RootFlag` / `RootShellMarker`，引用计数，无 `document` 时跳过）。外壳挂载时在 `<html>` 写 `data-root-shell`、`data-root-theme`；主页、同学页、做题页写 `data-home-view`、`data-home-pane`、`data-mates-view`、`data-mates-teacher`、`data-solve-active`、`data-teacher-bubbles`。CSS 从 `:has()` 改成属性选择器，逐条核对特异性。`:has(` 从 103 处降到 36 处，根级为 0；保留的都在叶子附近（一行内部、控件自身、笔记本页内）。删了两条永远匹配不到的规则（`.msc-page:has(.msc-confirm-layer)`、`body:has(.auth-page) #root`）；`.msc-page:has(> 主页 | 同学页)` 改成 `App.tsx` 写的 `msc-page-mates` 类。棘轮测试 `test/css-root-has-ratchet.test.ts` 基线 0。
- **S2**：`renderRichTextHtml` 结果按文本缓存（LRU 300），KaTeX 按公式缓存（LRU 600）；`MathText` 用 `memo`，富文本按顶层块（段落、标题、整个列表）增量更新 DOM，已完成的块不重建；转录每一轮抽成 `memo` 过的 `TurnItem`（`src/ui/turnRowEquality.ts` 按内容比较）。子 agent 报告分块渲染与整段渲染对 288 个前缀逐字一致。与清单的差异：块级公式不是独立块（跟所在段落走）；同学聊天、联机房间没有行级 `memo`，只吃到 `MathText` 缓存；做题页的 `reviewAccessory` 是内联函数，历史行仍会重渲染，但公式不再重排。
- **S4**：75 条带 `:hover` 的规则原地包进 `@media (hover: hover)`（38 条混有非 hover 选择器的先拆分）；`src/index.css` 的 `html` 加 `-webkit-tap-highlight-color: transparent`。棘轮测试 `test/css-touch-baseline.test.ts` 基线 0。
- **状态栏颜色**：`useRootShell` 在主题变化后把 `<meta name="theme-color">` 设为根元素上生效的 `--paper`。浏览器里核对：日间 `#E8E0CF`，夜间 `#1A1815`。
- **截图对比**（开发服务器，12 个路由加老师对话 3 个状态 × 390 / 1280 × 日 / 夜，共 60 张，像素比对）：S1 后 52 张逐像素相同，其余是流式中途的时序帧、焦点状态和 P0-b 带来的「回到最新」按钮；S2 后 59 / 60（差的 1 张是流式中途帧）；S4 后 50 / 60，差的 10 张只有日期文字（跨了一天）。
- **单元测试**：引用到 S1、S2 改动文件的 152 个测试文件逐个运行，失败 17 项，与 `main`（`72ea99cb`）上同一批文件的失败逐项相同，新增失败 0。这 17 项是改动前就有的（`design-tokens`、`desktop-layout`、`break-state`、`teacher-bubbles` 等），本轮没修。S4 由子 agent 对 203 个读 CSS 的测试文件做了改动前后对比，新增失败 0（主 agent 复跑了其中的棘轮与受影响文件）。`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。未跑完整 verify。
- **安卓影响**：S1 涉及外壳与主题标记，登录页、加载页、主页和日夜切换随下次打包带入，发版前按 `RELEASE_CHECKLIST.md` 验。没有改登录逻辑、CSP、存储、service worker。未在真机或安卓上验证。
- **退回方式**：未改导航与历史记录。主页窗格的显示条件从 `:has()` 换成等价的根属性，手机单栏下「老师」窗格、同学窗格的顶栏让位由截图对比覆盖。

### E2（2026-11-12，未合并，PR #582）

- 子 agent 完成实现与测试；主 agent 收紧两处（完整保存与改动前逐步相同；后台收尾等主线程空闲，最多 2 秒）。
- 浏览器实测「点发送 → 请求发出」：CPU 降速 4 倍时中位数 `main` 547 毫秒、E2 549 毫秒（各 6 次）；不降速约 63 毫秒。夹具是空账号、云备份关闭，被挪走的步骤本来就便宜，量不出差别。发送后立刻刷新，消息可恢复。
- 结论：收益只可能出现在数据多、开了云备份的账号上，未验证；又贴近存储时机，所以单独开 PR，不合并，等用户用真实账号看过再定。

### VA 文字精修（2026-11-12）

用户 2026-11-11：「动用你的全部审美，想怎么改就怎么改」。字体不换（`DESIGN_SYSTEM.md` 2026-09-23 修订：全部界面与正文用 Kalam / ZCOOL KuaiLe），只纠正渲染和排版。这一批由主 agent 直接做：要边看截图边调，子 agent 不能开浏览器。

- **不再合成假粗体**（`src/index.css` 的 `html`：`font-synthesis-weight: none`）。ZCOOL KuaiLe 只有一个字重；样式里 135 处 600 / 700，浏览器一直在把中文笔画描粗冒充粗体。老师回复整段是 700（`src/paper-solve.css:51`），所以正文一直是糊的，和细线条的公式也不搭。关掉合成后中文按字体本来的样子显示，拉丁字母与数字照常用 Kalam 的真粗体。全站生效，一行可回退。
- **老师回复的层次**（`src/msc-theme.css` 的 `.msc-richtext`）：
  - 小标题（`#` 标题行，或整段只有一句加粗，如「**第一步：先看已知条件**」）：字号 1.1 倍、上方留白、行首一道朱色短划。整段加粗由 `src/ui/mathText.ts` 多加一个类名 `msc-richtext-lead`，HTML 结构不变。
  - 句内重点：荧光笔底色，不靠加粗。
  - 列表、段落间距略放开；列表符号用淡墨色。
  - 公式字号从 KaTeX 默认的 1.21 倍收到 1.1 倍，和文字坐在一条线上；390 宽下原来溢出的块级公式现在放得下。
- **避头尾**：短的行内公式（源码不超过 28 个字符）和紧跟的标点包进 `.msc-math-keep` 不换行，句号不再单独掉到下一行。块级公式、长公式、公式编辑器不包。
- 测试：新增 `test/rich-text-typography.test.ts` 4 项；引用到这三个文件的 17 个测试文件逐个运行，失败 1 项，是 `main` 上本来就失败的；`typecheck:app`、`typecheck:tests`、中文字面量棘轮、两个 CSS 棘轮通过。未跑完整 verify。
- 浏览器：390 / 1280 × 日 / 夜看了老师对话，390 日间看了主页、讲题、书架、历史、报告、我的、聊天、订阅。标题、正文、小字的层次仍然分明，没有发现因为去掉假粗体而分不开的地方。
- 没看的：英文界面、平板宽度、联机房间与同学聊天、支付页、管理员页。英文界面用 Kalam 真粗体，理论上不受影响。
- 安卓影响：同一份样式，下次打包带入；安卓 WebView 的 `font-synthesis-weight` 自 Chromium 97 起支持。不涉及登录、存储、CSP。未真机验证。
- 退回方式：未改导航。

### S0 验收夹具入库、S3 讲题页（2026-11-12）

- **S0**：`test/browser/smooth-app-bootstrap.ts`（合成账号 + 假耐用回复流）、`smooth-app-server.ts`（`dev` 5290 / `build` / `preview` 5291）、`smooth-driver.ts`（`perf` / `follow` / `profile` / `presend` / `all`，输出 JSON）、`smooth-shots-driver.ts`（60 张截图与 `compare` 像素比对）。`follow` 或「长回复被截断」不通过时退出码为 1；其余只报数字。主 agent 实际跑过 `build`、`preview` 和 `follow`（每种情况 2 次、CPU 降速 4 倍，8 / 8 通过）；`perf`、`profile`、`presend`、截图两个子命令入库后没有再跑，逻辑照搬调查时跑过的临时脚本。
  ```
  node --experimental-strip-types test/browser/smooth-app-server.ts build
  node --experimental-strip-types test/browser/smooth-app-server.ts preview &
  node --experimental-strip-types test/browser/smooth-driver.ts follow
  ```
  跑浏览器驱动前先问用户（`AGENTS.md`「验证」）。
- **S3 讲题页**：`src/explain/ExplainPage.tsx` 原来每次 `explainMessages` 或 `explainBusy` 变化都把反馈区强制滚到底。新增 `src/ui/followScroll.ts`（不依赖 React 的跟随状态机，判定与 `ConversationScroll` 一致）和 `src/ui/useFollowScroll.ts`；讲题页改用它：跟随中才滚到底，读者自己往上翻后不动，自己再发追问或首次出现反馈时恢复跟随。`revealQuotedFollowUpRow` 没动。
- 浏览器验证（生产构建，390 × 844）：追问慢速出字时往上滚 500 像素。修复前（`main` `d4115af0`）位置 1963 → 1.5 秒后 2541 → 结束时 3198，被拽回；修复后 1944 → 1944 → 1944。
- 测试：`test/explain-follow-scroll.test.ts` 7 项；讲题相关 5 个文件 35 / 35；`typecheck:app`、`typecheck:tests` 通过。未跑完整 verify。
- 与清单的差异：S3 只做了讲题页。群聊与同学页（`useFollowLog`）、老师历史（`TeacherThreadHistory`）仍是各自的实现，没有并成一套；讲题页反馈区没有「回到最新」按钮。
- 安卓影响：同一份前端代码，下次打包带入；不涉及登录、存储、CSP。未真机验证触摸滑动。
- 退回方式：未改导航。

### 旧失败测试归零（2026-11-12）

`main` 上有 17 项单元测试在本轮之前就失败（2026-11-08 归零之后，打磨循环 #363–#579 期间变红；没有 CI，没人发现）。子 agent 逐项查了是哪次提交让它变红的，16 项转绿，1 项留给用户决定。

- **测试过时（9 项，只改测试）**：#378（aria-hidden / inert 挪到外层 `li`）、#401（红点槽位）、#402、#416、#424、#536、#537、#570、可选苏格拉底导师。按新结构调整检查位置，原业务断言保留。
  - `explain-feedback-actions` 不是内存不足：断言失败时要把整棵 DOM 序列化进差异信息，进程内存暴涨被内核杀掉。改成 `assert.ok(a === b)`。
- **样式违反设计规范（改产品代码）**：`design-tokens.test.ts` 守着「不许装饰性阴影」「颜色 token 只在 `theme.css` 定义」「圆角只用 token」。
  - 主按钮按下、输入法组字底线、书架搜索聚焦底线、已保存按钮左侧青条：`box-shadow: inset …` 换成 `outline` 或背景渐变，位置和粗细不变。
  - 复习保存状态浮层的模糊投影、老师和学生气泡的淡影（#420）：删掉。
  - `--msc-shell-divider` 从 `desktop-shell.css` 的两处定义移到 `theme.css`，值不变。
  - `:focus-visible` 的 `border-radius: inherit` 删掉（它取的是父元素圆角）。
  - 老师回复小标题短划的圆角 `2px` 换成 `var(--radius)`（这条是本轮 VA 自己带进来的违规）。
- **截图对比**（入库后的 `smooth-shots-driver.ts`，60 张）：48 张逐像素相同，不同的 12 张都是老师对话（气泡淡影、小标题短划），放大看几乎分辨不出。
- **留给用户决定的 1 项**：`design-tokens.test.ts ::「键盘焦点：focus-visible 块不得取消 outline」`。`src/focus.css` 里 `@media not (any-pointer: fine) { :focus-visible { outline: none } }` 来自 #462「触摸点按后不残留焦点环」，和设计规范直接冲突，二者只能留一个：
  - 坚持规范：删掉这个块，触屏上点输入框会出现焦点环；平板接外接键盘时焦点可见。
  - 接受触屏例外：在 `design-tokens.test.ts` 里正式登记这条例外。
- 测试：原 12 个目标文件加本轮新增的守卫共 19 个文件，123 项通过，1 项失败（上面这条）；子 agent 另对引用到被改源文件的 82 个测试文件做了前后对比，新增失败 0。`typecheck:app`、`typecheck:tests` 通过。未跑完整 verify，所以不能说全量测试已归零——这 12 个文件之外可能还有红的。
- 安卓影响：只改 CSS 和测试，下次打包带入；不涉及登录、存储、CSP。

### E2 合并（2026-11-12）

用户看过「空账号上量不出提速、动了云同步排队时机」的说明后回复「全合」。合并前把 #582 试合到当时的 `main`（`e38c572e`）上重跑：历史持久化与讲题相关 8 个文件 63 / 63，`typecheck:app`、`typecheck:tests` 通过。squash 合并为 `ac435f9b`。收益仍未在数据多的真实账号上验证；回退方式是 revert 这个提交。
