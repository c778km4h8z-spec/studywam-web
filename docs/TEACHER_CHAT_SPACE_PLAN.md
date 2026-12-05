# 老师对话：手机上对话区太小、历史对话打不开、一条连续对话（ROADMAP F23）

> 2026-11-07 用户（附 iPhone 截图，主页老师对话，复习中）：
>
> - 「老问题又出现了，对话框被挤得很小很小，上下的组件把对话框给占满了，导致对话根本就没空间。」
> - 「我们现在到底是每次和老师对话新开对话框，还是一个对话框包含所有？如果是新开的话，我发现一个 bug：我历史的对话，我居然没有办法找到那个对话。」
> - 「DS-Bot 还是 OpenManus bot，一个对话已经很成熟了，我觉得是可以做的。」
>
> 基线 `main 2ac588c`。本清单只授权代码与本地验证；不跑完整 verify；不跑浏览器驱动 / 截图（要先问用户）。

## 1. 调查结论（主 agent）

### 1.1 对话区为什么只剩三分之一屏

截图是 390 宽手机，主页老师窗格（`TeammatesPage` 的 `.msc-home-teacher` 里嵌 `SolvePage`）。从上到下：

| # | 一整行 | 代码 | 大约高度 |
|---|---|---|---|
| 1 | 应用顶栏（菜单、+、StudyWAM） | `AppShell` | 57px（保留） |
| 2 | 「‹ 返回对话列表」 | `TeammatesPage.tsx` 271–274 `.msc-home-back`（#313 加的） | 40px |
| 3 | 「复习 1/1 · 先停」 | `SolvePage.tsx` 542 `ReviewChatBar`（在标题行**外面**单独一行） | 30px |
| 4 | 「老师 …」 | `SolvePage.tsx` 543 `.msc-session-header` | 50px |
| 5 | 「这段对话还没下载到本机…」 | `SolvePage.tsx` 570 `localStorageError`；开始复习后**不清除、不能关** | 30px |
| 6 | 对话区（唯一能滚动） | `ConversationScroll` | **≈255px** |
| 7 | 「回到最新」按钮 | 手机上按设计在滚动区下面占一行（`msc-theme.css` 2809） | 44px（只在往上翻时） |
| 8 | 输入框 + 「深度思考 / 联网搜索」**第二行** | `conversationParts.tsx` 426 `ChatComposer`；首页输入框手机上早已收进「+」（`phoneSlim.css` 3.），对话中的这个没收 | 125px |
| 9 | 「旁支追问」整行按钮 | `SideChat.tsx` 62 `.msc-side-chat-entry`，在输入框**下面** | 50px |

一屏 844px 里，对话区只有约 30%。2、3、5、8 的第二行、9 是这次多出来的。

### 1.2 历史对话为什么「找不到」

- 现在是**每点一次「+」就新开一段对话**。老师那一行只打开当前这一段；旧的在 ☰ 抽屉的「最近」（只列 10 条）和抽屉顶上的放大镜（进「历史」页）。主页上没有任何「以前的对话」入口，很难发现。
- 截图里的红字「这段对话还没下载到本机，请联网后重试」就是打开旧对话失败：用户当时有 4G。
  - 这句只来自 `useHistoryActions.ts` `hydrate()`（63–65 行）：本机只有摘要（`summaryOnly`），向云端取完整对话后，重新读出来**仍是摘要或读不到**，就报这句。其它失败（云端不存在、图片校验失败、本机已改）各有自己的提示，不是这句。
  - 「历史」页（`HistorySessionList.tsx` 114 行）对「只有摘要、云端也没有正文」的记录不让点；抽屉的「最近」（`RecentHistory.tsx`）**没有这个判断**，什么都能点。
  - 失败后错误留在老师对话顶上，开始复习、点「+」都不消失，也没有关闭按钮。

### 1.3 「一个对话包含所有」

现在老师已经有：长对话摘要与保留原话（DS-Bot 0.2.4 B）、记忆、`history_search` 工具（F15，能搜以前对话的原文）。所以「老师记得以前聊过什么」的底子已经有了，缺的是**界面上的一条连续对话**。主 agent 的建议见 §3，等用户确认后再分批。

## 2. 这次先修的两批（S1、S2，并行，文件不重叠）

| 批 | 内容 | 执行者 | 本地分支（从 `claude/happy-planck-ndupmq` 开） |
|---|---|---|---|
| S1 | 手机上把 2、3、5、8、9 收进已有的行，对话区变高 | Claude（sonnet 子 agent） | `claude/teacher-space-s1-layout` |
| S2 | 旧对话能打开；打不开时说清原因；错误不粘在页面上 | Claude（sonnet 子 agent） | `claude/teacher-space-s2-history` |
| S3 | 手机上点旧对话真的切到那段对话（S1、S2 合入后） | Claude（sonnet 子 agent） | `claude/teacher-space-s3-open` |

子 agent 只在本地分支提交、不推送；主 agent 审核后合进 `claude/happy-planck-ndupmq`，开一个 PR。

### S1 手机布局

改哪些文件：`src/teammates/TeammatesPage.tsx`、`src/solve/SolvePage.tsx`、`src/reviewChat/ReviewChatBar.tsx`、`src/reviewChat/reviewChat.css`、`src/solve/conversationParts.tsx`（`ChatComposer`）、`src/sideChat/SideChat.tsx`、`src/sideChat/sideChat.css`、`src/app/phoneSlim.css`、`src/home/home.css`、需要的 `src/copy/*.ts`（中英两份）、对应测试。**不改** `src/history/`、`src/app/RecentHistory.tsx`、`src/app/MobileDrawer.tsx`、`src/copy/history.ts`（S2 的）。

行为规则：

1. **返回并进标题行**。去掉老师窗格上方单独的「‹ 返回对话列表」行；返回改成老师标题行（`.msc-session-header`）最左边的 44px 图标按钮（`ChevronLeft`，`aria-label` / `title` 仍是「返回对话列表」），点它调用原来的 `backToList`，行为不变。
   - 做法：`TeammatesPage` 用一个小 context（新文件，例如 `src/home/homePaneBack.tsx`）把 `{ label, onBack }` 交给 `home.pane`；`SolvePage` 的标题行在有 context 时最先渲染这个按钮。不往 `App.tsx` 加东西。
   - 只在单栏时显示，断点与 `HOME_SINGLE_COLUMN_QUERY`（`(max-width: 1023px)`）一致，≥1024px 隐藏（与 `phoneSlim.css` 里 `.msc-mates-back.is-icon` 的现有规则同一断点）。
   - 老师窗格所有状态（空白欢迎、对话中、重做、做完的总结面板、额度用完）都要有这个箭头。
   - AGENTS.md「每个点进去的界面都必须能退回」三条（手机返回键、页内返回箭头、菜单点「主页」）不得回归；`test/home-page.test.ts`、`test/teammates-pane-history.test.ts` 里对返回行的断言改成对新按钮的断言，**业务断言不删**。
2. **复习进度并进标题行**。`ReviewChatBar` 放进 `.msc-session-header`，在老师名字和「…」之间，一行小字「复习 1/1 · 先停」；宽屏照旧居中。出错时错误和「重试」可以换到第二行（只在出错时）。
3. **全局错误可关**。`localStorageError` 那一行（`msc-session-global-error`）加一个「×」关闭按钮（文案进 copy，中英两份），点了调 `setLocalStorageError("")`；手机上字号用 `--meas-size`，最多两行。
4. **输入框工具收进「+」**。`ChatComposer` 在 ≤560px 时照首页输入框的做法：用现有 `src/ui/ComposerToolsMenu.tsx`，「深度思考 / 联网搜索」收进「+」面板，打开着的那个仍以图标显示在输入行里；不再有第二行。宽屏不变。
5. **旁支追问不占行**。去掉输入框下面的整行按钮：入口改为老师标题行「…」菜单里的一项（菜单在 `SolvePage` 的 `renderActiveSessionMenuActions`）；点了用现有的旁支事件（`src/sideChat/sideQuestion.ts`）打开旁支面板。手机上打开的面板是盖在输入框上的底部面板（固定定位、最高 70dvh、纸色背景、自带关闭），宽屏位置不变。「…」菜单不存在的情况（没有 `sessionActions`）保留原来的按钮，不丢入口。
6. 不改：应用顶栏、「回到最新」按钮（只在往上翻时出现）、复习卡片本身、宽屏布局。

验收（390 宽，复习中，同截图）：对话区以上只剩应用顶栏 + 一行老师标题（含返回、名字、复习进度、…）；输入框只有一行加安全区；对话区高度至少是原来的两倍。宽屏 1280 看起来与现在一致（除了旁支入口进了「…」）。

测试范围：
- `rg -l "SideChat|sideChat|ReviewChatBar|ChatComposer|conversationParts|msc-home-back|backToList|paneHistory|phoneSlim|ComposerToolsMenu|msc-session-global-error|msc-session-header" test --glob '!*.json' --glob '!test/browser/**'` 列出的 28 个文件全部跑（用 `node --experimental-strip-types --test <文件…>`；`.js` 测试同样这样跑）。
- 加跑 `test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts`。
- 新增断言：返回按钮在标题行内、旧返回行不再渲染；复习进度在标题行内；错误可关；`ChatComposer` 手机上工具在「+」里；旁支入口在「…」里、面板手机上是底部面板。
- `npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check`。

### S2 旧对话能打开

改哪些文件：`src/app/RecentHistory.tsx`、`src/history.ts`（或新建小模块放共用判断）、`src/history/HistorySessionList.tsx`（改用共用判断）、`src/history/useHistoryActions.ts`、`src/cloud/useConversationSync.ts`、`src/cloud/conversationSync.ts`、`src/localStudyStorage.ts`（确有需要才动）、`src/copy/history.ts`、对应测试。**不改** `src/solve/SolvePage.tsx`、`src/teammates/`、`src/app/phoneSlim.css`（S1 的）。

行为规则：

1. **先找到根因**：复现「本机是摘要、云端有完整对话（`cloudBody`）、网络正常，打开后仍报『还没下载到本机』」。按 `useHistoryActions.hydrate` → `cloudRuntime.restoreConversation` → `useConversationSync` 的 `hydrate` → `conversationSync.restoreConversation` → `restoreCloudConversation` → 重新读取 这条链路逐段查：哪一步让重新读到的记录仍是 `summaryOnly` 或为空（例如写回时保留了 `summaryOnly`、读的是另一个 owner 作用域、并发的旧摘要同步把正文又覆盖回摘要、锁里返回值丢失等）。先写一个失败的测试，再修。找不到能复现的根因时如实回报，不要猜着改。
2. **抽屉「最近」与历史页同一个判断**：把 `HistorySessionList` 的 `canOpen`（有 `cloudBody`，或不是摘要且有消息）抽成共用函数，两处都用。打不开的那条在「最近」里照样列出，但显示为不可点，带一句原因（复用 `historyCopy.summaryOnly`）。
3. **报错说清原因**：`hydrate` 失败分三种提示：离线（`navigator.onLine === false`）→ 现在这句；云端没有完整对话 → 「这段对话只有摘要，云端没有完整内容」；其它（在线但没取到）→ 「这段对话没取到，请稍后再试」，并 `console.warn` 一个原因代码（不含对话原文）。文案进 `src/copy/history.ts`，中英两份。
4. **错误不粘着**：成功打开另一段对话、点「+」开始新对话、开始复习时，清掉上一次打开失败留下的 `localStorageError`。在动作层清（`useHistoryActions` 或新对话 / 开始复习的处理函数里），不改 `SolvePage.tsx`。只清「打开历史失败」这一种，其它错误照旧。
5. 存储协议、云端字段、计费都不改；不加迁移。

测试范围：
- `rg -l "RecentHistory|useHistoryActions|cloudLoadFailed|HistorySessionList|restoreConversation|useConversationSync|restoreCloudConversation|summaryOnly" test --glob '!*.json' --glob '!test/browser/**'` 列出的测试文件全部跑（`test/fixtures/`、`test/helpers/` 不是测试，跳过）。
- 加跑 `test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts`。
- 新增：根因复现测试（修前失败、修后通过）；「最近」不可点摘要条目；三种报错；新对话 / 开始复习清错误。
- `npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check`。

### S3 点旧对话要真的到那段对话（2026-11-07 用户补充：「能找到，但是点进去没有办法到达那个对话」）

调查（主 agent）：手机上（主页单栏，≤1023px）从 ☰「最近」或「历史」页点一段旧对话，对话其实已经载进老师窗格，但屏幕仍停在对话列表。原因在 `src/teammates/TeammatesPage.tsx` 的「把老师带回前台」effect（`attention` / `selection` 那段）：

- 老师窗格本来就是选中的（`pane.kind === "teacher"`），effect 直接 `return`，不管列表是否盖在上面（`listOpen && narrow`）；
- 它只在 `home.startOpen`（有对话或在复习）从假变真时触发；已经有一段对话时再打开另一段，`startOpen` 一直是真，不触发；
- 从「历史」页回到 `/` 时 `TeammatesWorkspace` 重新挂载，挂载那一刻对话还没载入，`listOpen` 初始为真，之后同样被上面两条挡掉。

改哪些文件：`src/home/HomePage.tsx`、`src/teammates/TeammatesPage.tsx`、`test/home-page.test.ts`（或新测试文件）。不改 `paneHistory.ts` 的规则、不改 `src/history/`。

行为规则：

1. `HomePage` 把当前老师会话的 id（`solve.sessionId`）作为 `home.sessionKey` 交给 `TeammatesWorkspace`。
2. 老师对话**不在屏幕上**（`pane.kind !== "teacher"`，或手机上 `listOpen` 为真）时，下面任一情况把老师窗格带到前台，走现有 `open({ kind: "teacher" })`（从手机列表打开会 push 一条历史记录，所以手机返回键 / 浏览器后退回到列表）：
   - `startOpen` 从假变真（现有行为，保留）；
   - `sessionKey` 变成一个**新的非空**值（打开了另一段对话）。
3. 不触发的情况：老师已经在屏幕上；`sessionKey` 变空（点「+」新话题）；学生自己退回列表后同一段对话继续进行（id 不变）；同一次地址变化已由 `locationReaction` 处理（保持现有 `handledByLocation` 语义）。
4. AGENTS.md「每个点进去的界面都必须能退回」三条不回归：打开旧对话后，手机返回键回到列表；页内返回箭头回到列表；菜单点「主页」回到主页默认视图。

验收：手机宽度，主页列表 →（老师没有对话）抽屉「最近」点一段 → 直接看到那段对话；已在老师对话里 → 退回列表 → 抽屉点另一段 → 看到另一段；「历史」页点一段 → 看到那段；三种情况下手机返回键都回到列表。宽屏行为不变。

测试范围：`test/home-page.test.ts`、`test/teammates-pane-history.test.ts`、`test/home-workspace-navigation.test.ts`、`test/router-host.test.js`、`test/router-navigation.test.ts`、`test/teacher-chat-space-layout.test.ts`；`rg -l "sessionKey|startOpen|onTeacherVisibleChange|TeammatesWorkspace" test --glob '!*.json' --glob '!test/browser/**'` 找到的其它文件；`typecheck:app`、`typecheck:tests`。新增用例覆盖上面的验收（渲染测试，模拟手机宽度的 matchMedia）。

安卓影响：S1、S2 都只改网页界面与本机读取逻辑，不碰登录、存储结构、CSP、service worker；随下一次打包带上。S1 的标题行和底部面板需要在安卓 WebView 和 iOS PWA 真机看安全区。

### S5 老师标题并进应用顶栏、横线纸铺满（2026-11-07 用户看了 #334 后的反馈）

用户原话：「下方那个不同颜色的纸为什么两边会空出来？要么就铺满。」「老师和右上角的三个点、左边的返回都可以移到最顶部：老师放到顶部最中间，三个点移到右上角，返回的箭头其实就是左上角三条横的功能。」用户选择（AskUserQuestion）：老师居中、对话里隐藏 StudyWAM 字标；只铺满横线纸，输入框保留圆角卡片。AGENTS.md「每个点进去的界面都必须能退回」第 2 条已加例外。

| 批 | 内容 | 执行者 | 本地分支 |
|---|---|---|---|
| S5 | 单栏（≤1023px，与 `HOME_SINGLE_COLUMN_QUERY` 一致）老师对话在屏幕上时：应用顶栏 = ☰、+、居中「老师」、右上角「…」；去掉老师窗格里的标题行和返回箭头；横线纸左右贴边 | Claude（sonnet 子 agent） | `claude/teacher-space-s5-topbar` |

行为规则：

1. **顶栏插槽**：`AppShell` 的 `.msc-title-row` 里加一个空插槽（例如 `.msc-header-pane-slot`），用一个小 context（新文件，如 `src/app/headerSlot.tsx`）把插槽元素交给页面；不往 `App.tsx` 加逻辑。
2. **谁放进去**：主页老师对话（`SolvePage`，在 `HomePaneBack` context 里时）用 `createPortal` 把「老师」（`TeacherByline`）和「…」（`headerSessionActions`，只在会话进行中存在）放进插槽：老师居中（相对整条顶栏居中，不是相对剩余空间），「…」贴右。复习进行中，「复习 1/1 · 先停」作为居中「老师」下面的第二行小字（「先停」点击区域不小于 44px 高）；复习出错的错误与「重试」放在对话区顶部一行（只在出错时）。
3. **什么时候显示**：只在单栏且老师窗格真的在屏幕上时（`.msc-home-page[data-view="pane"][data-pane="teacher"]`，≤1023px）显示插槽内容，并隐藏 StudyWAM 字标与老师窗格里原来的 `.msc-session-header`；列表、队友、群聊、房间、宽屏都照旧（宽屏仍是窗格里的标题行）。
4. **去掉返回箭头**：单栏老师窗格不再渲染返回箭头（S1 的 `.msc-home-pane-back`）；回到对话列表靠 ☰ → 「主页」（`locationReaction` 现有「主导航回默认视图」逻辑）和手机返回键（S3 push 的历史记录）。两种都要有测试。
5. **横线纸铺满**：单栏时对话横线纸（`.paper-solve-page.is-active .msc-conversation-scroll` 及复习 / 重做同类纸面）左右贴到屏幕边缘（抵消 `main` 的左右内边距，含安全区），文字仍保留原来的左右留白；输入框保持圆角卡片和两边留白。
6. 不改：队友 / 群聊 / 房间的顶栏（它们在手机上本来就隐藏应用顶栏）、宽屏布局、C1–C3 的连续对话行为。

验收（390 宽）：顶栏一行：☰、+、正中「老师」、右上「…」，没有 StudyWAM 字标；对话区上方没有别的行；横线纸左右贴边；☰ → 主页回到列表；手机返回键回到列表；列表页顶栏照旧显示 StudyWAM；复习中「老师」下有「复习 1/1 · 先停」。1280 宽与现在一致。

测试范围：`test/teacher-chat-space-layout.test.ts`（改为断言新布局）、`test/home-page.test.ts`、`test/teammates-pane-history.test.ts`、`test/home-workspace-navigation.test.ts`、`test/router-navigation.test.ts`、`test/mobile-shell-layout.test.ts`、`test/desktop-layout.test.ts`、`test/app-shell-nav-a11y.test.ts`、`test/teacher-byline.test.ts`、`test/active-session-layout.test.ts`、`test/review-chat-flow.test.ts`、`test/design-tokens.test.ts`、`test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts`，加 `rg -l "msc-home-pane-back|homePaneBack|msc-mobile-brand|msc-title-row|AppShell|ReviewChatBar" test --glob '!*.json' --glob '!test/browser/**'`；`typecheck:app`、`typecheck:tests`。浏览器复验另问用户。

### S7 对话改成气泡式一条线，像 DS-Bot（2026-11-07 用户看了 #335 线上后的反馈）

用户原话：「怎么改成这样了，下面还是『中午好』，上面又叠了对话。而且刚进去的时候还显示消息在云端，要我手动点才出来。云端的消息默认一律直接显示，并且对话应该如右图。」并选择「像图2」（DS-Bot 风格：居中的小字时间线和事件行、左右圆角气泡、底部胶囊输入条）。

| 批 | 内容 | 执行者 | 本地分支 |
|---|---|---|---|
| S7 | 主页老师对话改为气泡式连续对话；有旧段时不再显示欢迎卡和「摊在桌上的」；云端旧段自动载入 | Claude（sonnet 子 agent） | `claude/teacher-thread-s7-bubbles` |
| S8 | 查清复习错题的图片为什么没传给老师（截图里老师说「图片没有传过来」）并修 | Claude（sonnet 子 agent） | `claude/review-image-s8` |

S7 规则：
1. **有旧段时没有欢迎页**：当前段为空且有旧段时，不渲染问候卡、「摊在桌上的」、首页大输入框；显示连续对话（旧段在上）+ 底部输入条（与对话中同一个 `ChatComposer`，第一句话照常开新段、带图照常）。到期复习改为对话末尾一行居中小字「今天有 N 项该复习了 · 开始复习」（按钮调用现有开始复习）。没有任何旧段的新用户照旧显示欢迎页。
2. **时间线**：段与段之间、同一段里相隔超过 1 小时的消息之间，显示居中小字「11月7日周六 14:22」（`Intl` + `intlLocale()`；今天 / 昨天用相对写法如「昨天 5:10」）。去掉 C1 的横线分隔。
3. **云端自动载入**：只有摘要、云端有正文（`cloudBody`）的旧段，在载入到它时自动取回正文显示，不再要求点「载入完整对话」；取回失败才显示摘要和「重试」。同时最多一个请求，不重复取。
4. **气泡**（只在主页老师对话，含旧段；队友 / 群聊 / 房间 / 讲题页不变）：学生消息靠右圆角气泡（最大宽 80%）；老师消息靠左圆角气泡（最大宽 88%），图表、公式、批注、选项、复习按钮放在老师气泡里或紧随其下；颜色只用主题变量（日 / 夜都可读，深浅对比），不许 `box-shadow`；去掉这个视图里的横线纸背景。系统事件（复习进度、已评分、页面插入的小结等）用居中小字行。
5. **布局**：宽屏对话居中一列（最大约 760px），手机全宽左右 12–16px 留白；输入条改为胶囊形（大圆角），「+」在左、麦克风 / 发送在右，固定在底部。S5 顶栏不变。
6. 不改存储、协议、模型请求；旧段仍只读；AGENTS.md 三种退回不受影响。

验收：截图 390 / 1280 × 日 / 夜：有旧段且当前段为空时没有「中午好」；时间线居中；云端段不用点就显示；气泡左右分明；输入条在底部。测试范围：`test/teacher-thread*.test.ts`、`test/teacher-chat-space-layout.test.ts`、`test/home-page.test.ts`、`rg -l "ChatMessages|WorkingLineTranscript|welcome|msc-welcome|paper-home-sheet|TeacherThreadHistory" test` 列出的、`design-tokens`、`motion`、i18n 两项；`typecheck:app`、`typecheck:tests`。

### S9 / S10 主页左栏、「+」菜单、队友长相（2026-11-07 用户看了 #338 宽屏截图）

用户原话：「顶部往上拉一点；电脑端老师左侧就不需要退出了，因为左侧本来就是切换的（也可以做成全屏，那就保留退出）。左侧这一栏废话太多了，限制的提示可以在免费版有了一个队友、想创建另一个的时候再弹出来。添加队友和创建房间的按钮可以做得再好看一点；左上角那个 + 应该没用了，可以设计成添加队友的按钮。」选择：「+」弹出小菜单；还可以选择队友长什么样；手机端也要设计；截图后直接合并。

| 批 | 内容 | 执行者 | 本地分支 |
|---|---|---|---|
| S9 | 宽屏去掉老师「退出」、顶部收紧；左栏去掉说明文字；「+」改为创建菜单；限制提示改为按需弹出 | Claude（sonnet 子 agent） | `claude/home-s9-create-menu` |
| S10 | 添加 / 编辑队友时能挑长相（存进名单，云端与旧版本兼容） | Claude（sonnet 子 agent） | `claude/mate-look-s10` |

S9 规则：
1. **宽屏（≥1024）老师窗格**：不显示「退出」（左栏就是切换）；老师标题行与对话之间的上方留白收紧（标题行与对话首行间距不超过 12px，标题行高度不超过 48px）。不做全屏。
2. **「换个话题」**：宽屏的「+」不再是换个话题；换个话题进老师「…」菜单（宽屏与手机都有）。手机上老师窗格顶栏的「+」照旧是换个话题。
3. **「+」创建菜单**：宽屏应用顶栏的「+」、手机对话列表视图的「+」，点开小菜单：添加队友 / 新建群聊 / 新建或加入房间（图标 + 文字，用现有 `ActionMenu`）。宽屏与手机列表视图都这样；手机老师窗格里不变。
4. **左栏去说明**：去掉「先添加队友，再建群聊」「队友是陪你练习的 AI 同学…Free…Pro…」「还没有联机房间…」等说明段；分组标题（群聊 / 队友 / 联机）保留；某组为空时只留一行淡色小字「还没有」或直接不显示该组（自行判断，宽屏与手机一致）。原来每组下面的大链接（新建群聊、添加第一位队友、新建 / 加入房间）去掉，入口统一在「+」菜单；分组标题右侧可放一个小「+」图标按钮直达（≥44px 点击区）。
5. **限制提示按需弹出**：免费版达到队友上限（`FREE_TEAMMATE_LIMIT`）、或群聊需要更高套餐时，点「添加队友 / 新建群聊」才弹出说明（现有限制文案复用，进 copy），不再常驻左栏。
6. AGENTS.md 三种退回：打开「添加队友」等子界面仍 push 历史；返回键 / ☰ → 主页照旧。

S10 规则：
1. 名单成员可选存 `look`（`face/hair/eyes/mouth/extra` 各在 `MATE_LOOK_CHOICES` 范围内的整数）；没有就照旧按 id 生成。校验在 `shared/teammateRoster.ts`；名单云端同步的字段白名单（用 rg 找 teammate roster 的云端校验）同步接受这个可选字段；旧版本客户端读到时忽略、不丢（照现有向前兼容做法，见 `docs/CLOUD_FORWARD_COMPAT_PLAN.md`）。
2. 添加 / 编辑队友界面加「长相」：大头像预览 + 每项（脸型、发型、眼睛、嘴、配饰）左右切换，外加「随机」；发型按性别可选范围（`HAIR_BY_GENDER`）。所有显示队友头像的地方读存下的长相。老师长相不变。
3. 文案中英两份；不新增迁移（若云端存储需要迁移，停下回报）。

验收与测试：S9、S10 各自点名相关测试（`rg` 涉及文件），`typecheck:app`、`typecheck:tests`（S10 若改服务端加 `typecheck:cloudflare`）；合并后主 agent 用浏览器截图 390 / 1280 × 日 / 夜验收后合并（用户已同意）。

## 3. 一条连续对话（C，2026-11-07 用户选「一条连续对话」）

### 3.1 补充调查（主 agent）

- 重新打开 App 时老师那一行是空白欢迎页，不会接上次的对话（`useSolveSession` 不在启动时恢复会话，只有回复恢复）。旧对话只能去抽屉找，这是「找不到」的主要原因。
- 本机历史列表（`historySessions`）每段都带消息文字（`useHistoryActions` 继续对话就用它），图片另取（`restoreHistoryMessages`）；只有摘要的段要从云端取（S2 修好的那条路）。
- 老师已有 `history_search` 工具和使用规则（`cloudflare/api/history/index.ts` 169 行）；开关 `HISTORY_SEARCH_ENABLED` 在 Worker 后台设置。

### 3.2 决定

| # | 决定 |
|---|---|
| T1 | **界面是一条，存储仍按段**。每段还是现在的一个会话（本机、云端、R2、删除、搜索照旧），界面按时间接起来。不把整条合成一个文件。 |
| T2 | **哪些段算老师对话**：`historyType` 为 `solve` 和旧的 `chat`；不含讲题检查（`explain`）、书架项目里的学习（有 `notebookId`）、队友 / 群聊会话、已删除的。 |
| T3 | **顺序**：按最后活动时间（`updatedAt`）从旧到新，当前这一段永远在最下面、紧挨输入框。从历史里打开一段旧的 = 让它成为当前段（现有「继续对话」），它就出现在最下面。 |
| T4 | **打开 App 接着上次**：老师没有进行中的会话、也没在复习时，自动接上最近一段老师对话，条件是它在本机有完整消息、没标「做完」、最后活动是今天（本地日期，凌晨 4 点换天）且不超过 150 条消息；否则当前段为空（下一句话开新段），更早的段照样在上面能翻到。 |
| T5 | **「+」变「换个话题」**：行为同现在的 `resetSolve`（下一句话开新段），文案与 `aria-label` 改为「换个话题 / New topic」；上面的旧段不消失。 |
| T6 | **旧段只读**：选项、复习按钮、重试等在旧段里不可点（不传交互回调）；图表、公式、批注照常显示。只有摘要的段显示摘要和「载入完整对话」按钮。 |
| T7 | **老师上下文不变**：每轮只带当前段（现有摘要与保留原话机制照旧），更早的靠记忆和 `history_search`，不增加每轮费用。C4 在规则里补一句。 |

### 3.3 分批（依次做，都改 `src/solve/`，后一批在前一批分支上继续；S1、S2 合进来之后开工）

| 批 | 内容 | 执行者 | 本地分支 |
|---|---|---|---|
| C1 | 往上翻看以前的对话（T1–T3、T6） | Claude（sonnet 子 agent） | `claude/teacher-thread-c1-view` |
| C2 | 打开 App 接着上次、「+」变「换个话题」（T4、T5） | Claude（sonnet 子 agent） | `claude/teacher-thread-c2-resume` |
| C3 | 老师规则补一句（T7） | Claude（haiku 子 agent） | `claude/teacher-thread-c3-prompt`（与 C1 并行，只改服务端） |

#### C1 往上翻看以前的对话

- 新目录 `src/teacherThread/`：
  - `threadSegments.ts`（纯逻辑）：从历史列表挑出老师段（T2）、排序（T3）、去掉当前段；按段分页（一次给一段）。
  - `useTeacherThread.ts`：已载入的旧段、`loadOlder()`；载入时用现有 `restoreHistoryMessages` 取图片；账号切换时清空。
  - `TeacherThreadHistory.tsx`：每段一条分隔线（日期 + 标题，日期用 `intlLocale()`），下面是只读消息（复用现有消息渲染，不传交互回调）；顶部放一个哨兵，滚到顶时 `loadOlder()`；往上插入后保持当前看到的位置不跳。
  - 文案 `src/copy/teacherThread.ts`（中英两份）。
- `SolvePage.tsx`：对话中在 `ConversationScroll` 最上面放 `TeacherThreadHistory`；空白欢迎页也放在欢迎内容上面，打开时停在最下面（欢迎内容和输入框在屏幕里）。只在主页的老师对话里出现（重做错题、讲题页不出现）。
- 验收：有 3 段旧对话时，往上翻依次出现，分隔线日期正确；旧段里点不了选项 / 复习按钮；只有摘要的段显示「载入完整对话」，点了能载入（失败有提示）；换账号后看不到上一个账号的段；当前段的发送、停止、复习、回到最新都不受影响。
- 测试：新 `test/teacher-thread.test.ts`；`rg -l "ConversationScroll|ChatMessages|SolvePage|historyRestoration|restoreHistoryMessages" test --glob '!*.json' --glob '!test/browser/**'`；i18n 两项；`typecheck:app`、`typecheck:tests`。

#### C2 打开 App 接着上次、「+」变「换个话题」

- 启动恢复（T4）放在动作层（如 `useHistoryActions` 或新的小 hook），复用「继续对话」那条路；不切页、不弹错误（失败就保持空白当前段）；只在主页老师对话、账号历史已载入后做一次。
- 顶栏「+」（`AppShell` 的 `msc-mobile-new`、抽屉底部按钮）文案改「换个话题」，行为不变。
- 主页老师行的预览照旧取当前段最后一句；当前段为空时取最近一段的最后一句。
- 验收：今天聊过 → 关掉重开，看到原对话、能接着发；昨天聊的 → 重开是空白当前段，往上翻能看到昨天的；点「换个话题」后上面的段还在；复习进行中、重做进行中不被自动恢复打断。
- 测试：新 `test/teacher-thread-resume.test.ts`；`rg -l "useHistoryActions|msc-mobile-new|newProblem|teacherPreview|HomePage" test --glob '!*.json' --glob '!test/browser/**'`；i18n 两项；`typecheck:app`、`typecheck:tests`。

#### C3 老师规则补一句

- `cloudflare/api/history/index.ts` 的 `history_search` 规则后面加一句（英文）：学生在界面上看到的是一条连续对话，更早的话题在上面但不在你的上下文里；学生提到上面说过的内容而你这里没有时，用 `history_search` 找，不要假装记得。只在有这个工具时出现。
- 测试：`rg -l "history_search|createHistoryToolLoader" test --glob '!*.json' --glob '!test/browser/**'`；`typecheck:cloudflare`。

安卓影响：C1、C2 只改网页界面与本机读取，不碰登录、存储结构、CSP、service worker；随下一次打包带上。C3 只改服务端提示。

## 4. 实施记录

（各批完成后由主 agent 写在这里。）

### S1（Claude Sonnet 子 agent）

分支 `claude/teacher-space-s1-layout`（从 `bc2e41f` 开），本地提交，未推送。

做了什么（六条规则逐条）：

1. 返回并进标题行：新增 `src/home/homePaneBack.tsx`（context + `HomePaneBackButton`，44px 图标按钮，`aria-label` / `title` 仍是「返回对话列表」）。`TeammatesPage` 用 `HomePaneBackProvider` 把 `{ label, onBack: backToList }` 交给 `home.pane`，去掉 `.msc-home-back` 整行；`SolvePage` 的 `.msc-session-header` 最先渲染箭头。`backToList`、`openNavigation`、`paneHistory.ts` 没动。CSS 在 `phoneSlim.css` 第 6 节：`≤1023px` 显示，`≥1024px` 隐藏（与 `HOME_SINGLE_COLUMN_QUERY` 同一断点）。空白欢迎页（`:not(.is-active)`）的标题行原本整行隐藏，加了 `:has(> .msc-home-pane-back)` 例外：只留箭头一行。`home.css` 里 `.msc-home-back` 规则删掉；`test/browser/*` 三个驱动里的选择器同步改成 `.msc-home-pane-back`（没跑）。
2. 复习进度：`ReviewChatBar` 新增 `inline` 属性，搬进标题行（名字与「…」之间，`margin-inline: auto`，宽屏居中）；出错时加 `has-error`，占满一行换到第二行（`reviewChat.css`）。
3. 全局错误可关：`localStorageError` 行加「×」（`solvePage` copy 新键 `dismissError`，中英两份），调 `setLocalStorageError("")`；手机上字号 `--meas-size`、最多两行。只改了 `localStorageError` 这一行（`usageCheckError` 等未动）。
4. 输入框工具收进「+」：`ChatComposer` 在输入行里加 `.msc-chat-phone-tools`（`ComposerToolsMenu` + 两个开关，宽屏 `display: none`）；≤560px 隐藏原来的第二行 `.msc-composer-tools`，开着的开关留作图标，输入行多一列放「+」。宽屏第二行照旧。
5. 旁支入口：「…」菜单（`renderActiveSessionMenuActions`）新增一项，调 `requestSideQuestion("")`（`sideQuestion.ts` 不用改，空问题本来就能打开）；`SideChat` 新增 `entryInMenu`（= `sessionActive && isValidElement(sessionActions)`），为真且面板未开时不渲染整行按钮；没有菜单时保留原按钮。面板打开时 `.msc-side-chat-entry.is-open`，≤767px 是固定底部面板（70dvh、`--paper` 背景、自带关闭）。
6. 没动：应用顶栏、「回到最新」、复习卡片、宽屏布局。

测试：
- 28 个相关测试文件 + `test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts`：分两次跑，184 + 293 条全部通过（失败 0）；另新增 `test/teacher-chat-space-layout.test.ts`，单独跑 6 条通过（源码断言：返回在标题行且旧行没了、断点与 `HOME_SINGLE_COLUMN_QUERY` 一致、复习进度在标题行、错误可关且中英两份、`ChatComposer` 手机工具在「+」、旁支入口在「…」且手机是底部面板）。
- `test/home-page.test.ts` 的 stub `SolveRoute` 改为像 `SolvePage` 一样用 `useHomePaneBack` 渲染箭头，返回断言的选择器 `.msc-home-back` 改为 `.msc-home-pane-back`，业务断言一条没删。
- `npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check` 通过。没跑 `npm run verify`、浏览器、截图。
- 新中文全部进 `src/copy/solvePage.ts`，没动 i18n 基线。

与清单的差异：
- 旁支入口的「…」菜单项复用 `sideChatCopy.open`（「旁支追问」），没新增文案键。
- 空白欢迎页的标题行用 CSS 例外显示（清单没提这个细节）。
- 安卓影响：未改登录、存储、CSP、service worker 或第三方域名；但网页 UI 打包进 APK，这些布局改动要等下一次安卓打包才会带上。

风险：
- 没有在浏览器 / 真机里看过，CSS 全凭读代码：标题行在 390 宽下四个元素（箭头、名字、复习进度、「…」）是否挤得下、`has-error` 换行、欢迎页只剩箭头一行的高度，都需要看。
- `ChatComposer` 的输入行是 grid，手机上多一列给「+」；`replyQuote.css` 里 ≤319px 的三列覆盖规则没改，极窄屏下「+」会被自动放到第二行，未验证。
- `.msc-chat-phone-tools` 把 `ThinkingToggle` / `SearchToggle` 在 DOM 里多渲染一份（首页输入框同做法，靠 CSS 隐藏）；所有用 `ChatComposer` 的页面（做题、讲题、队友以外的聊天页）手机上都会得到「+」。
- 错误行 `-webkit-line-clamp: 2` 会截断更长的错误文字，只在 ≤767px。

需要真机 / 浏览器看（390 × 日 / 夜，1280）：复习中的老师窗格高度（目标至少原来两倍）；空白欢迎、对话中、重做、总结面板、额度用完五种状态的箭头；手机返回键 / 浏览器后退 / 菜单点「主页」三种退回；「+」面板开关与开着时的图标；「…」里的旁支追问与底部面板（键盘弹起时是否被挡）；复习出错时的第二行；1280 宽屏与之前一致。

### S2（Claude Sonnet 子 agent）

分支 `claude/teacher-space-s2-history`。

- **根因（已定位，未做浏览器复现）**：`src/App.tsx` 调 `useHistoryActions` 时 `cloudRuntime` 只传了 `{ schedule }`，没有 `restoreConversation`（原 567 行）。于是 `useHistoryActions.ts` `hydrate()` 的 `if (!cloudRuntime.restoreConversation) throw new Error(historyCopy.cloudLoadFailed)` 在真实应用里永远命中：本机只有摘要（`summaryOnly`）的旧对话从不向云端取正文，直接报「还没下载到本机」，与网络无关（4G 也一样）。清单里猜的各段（写回保留 `summaryOnly`、owner 作用域、并发覆盖、锁返回值）逐段读过，`restoreCloudConversation` 写入的是全新对象、锁正常返回，没有发现问题。`test/history-continuation.test.ts` 之前传了 `restoreConversation` 的 fixture，所以测试一直是绿的。
- **复现**：`test/history-open-recovery.test.ts` 第一条检查 App 接线，修前失败、修后通过（已用 stash 验证）。
- **做了什么**：
  1. `App.tsx` 把 `cloudRuntime.restoreConversation` 接进 `useHistoryActions`。
  2. `src/history.ts` 新增 `canOpenHistorySession`，`HistorySessionList` 与 `RecentHistory` 共用；「最近」里打不开的条目显示为禁用（`disabled`、半透明，`title` 为 `historyCopy.summaryOnly`）。样式在 `src/app/navDrawer.css`。
  3. `hydrate()` 失败分类：离线 → 原句；`cloudCopy.cloudMissing` → 新句 `cloudSummaryOnly`；其余（没接线、返回空、仍是摘要、其它异常）→ `cloudFetchFailed`，并 `console.warn("[history] open failed:", <原因代码>, <错误名>)`，不带对话原文。图片校验失败、本机已改（`LocalStudyStorageError`）、被取消（`AbortError`）保持各自原提示。文案进 `src/copy/history.ts` 中英两份。
  4. 清错误：`useHistoryActions` 记住自己写入的「打开失败」文案，`clearHistoryOpenError()` 只在当前错误仍是这句时清掉；打开另一段对话、`replaceHistoryContinuation`（新对话）、`App.tsx` 的 `startReviewInChat`（开始复习）都会调用。其它错误不动。没有改 `SolvePage.tsx`。
- **测试**：跑了清单 rg 列出的测试文件加 `test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts`（24 个文件 236 条）以及改过的 `history-continuation` 与新文件 `history-open-recovery`（2 个文件 18 条），全部通过；`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。新增 3 条（`history-open-recovery`）+ 6 条（`history-continuation`：离线、没接线、云端没有、返回空且 warn 无原文、打开另一段清错误、新对话清错误）。未跑完整 verify、构建、浏览器。i18n 基线未更新。
- **与清单差异**：没有写 `useConversationSync` / `conversationSync` / `localStudyStorage` 的改动（链路本身没问题）；「开始复习」的清除放在 `App.tsx` 的 `startReviewInChat`，而不是组件里。
- **风险**：「最近」里禁用的摘要条目在手机上看不到 `title` 提示，只有半透明；若要显示原因文字需要主 agent 再定样式。`startReviewInChat` 清错只在 App 层，若别处另有开始复习入口不经过它则不会清。真机上未验证。

### S3（Claude Sonnet 子 agent）

分支 `claude/teacher-space-s3-open`（从 `bd5ff24` 开），本地提交，未推送。

- **做了什么**：
  1. `HomeTeacher` 新增可选字段 `sessionKey`（注释写明含义）；`HomePage` 把 `solve.sessionId`（非字符串按空处理）作为 `home.sessionKey` 交给 `TeammatesWorkspace`。
  2. `TeammatesWorkspace` 的「把老师带回前台」effect 记录上一次的 `sessionKey`（`previousSession`），依赖里加 `sessionKey`。`handledByLocation` 仍先消费，已被地址变化处理的这次直接返回。
  3. 老师窗格已选中（`pane.kind === "teacher"`）但手机列表盖着（`listOpen && narrow`）时，`startOpen` 由假变真或 `sessionKey` 变成新的非空值 → `open({ kind: "teacher" })`；老师已在屏幕上、`sessionKey` 变空或 id 不变都不触发。`pane.kind !== "teacher"` 时原有行为不变，另外 `sessionKey` 换新值也会打开老师。没改 `paneHistory.ts`，`open` 仍按 `openNavigation` 从手机列表 push。
- **三种退回方式怎么验证的（渲染测试，模拟 390 宽 matchMedia）**：
  1. 手机返回键：sessionId 从空变 id 后老师窗格显示，历史记录多一个 location key，`navigate(-1)` 回到列表。
  2. 页内返回箭头：退回列表后换成另一个 id，老师窗格显示，点 `.msc-home-pane-back` 回到列表。
  3. 主导航「主页」：显示老师后发 `primaryNavOptions` 导航，回到列表且没被新逻辑顶回老师；之后同一 id 再渲染也不切。
- **测试**：`test/home-page.test.ts` 新增 4 条（共 28 条）：空变 id 打开并可后退、换成另一个 id、变空 / 不变 / 老师已显示不额外 push / 主导航不被顶回、宽屏不变；去掉 `HomePage` 的 `sessionKey` 传递后前 3 条失败（已核对）。清单指定的 6 个文件加 `test/working-line.test.ts`（rg 找到的另一个相关文件；`router-host.test.js` 已在清单内）共 7 个文件 109 条全部通过；`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。没跑 `npm run verify`、全部测试、构建、浏览器。
- **与清单差异**：无功能差异。`startOpen` 假变真且老师被列表盖着时也会打开老师（清单规则 2 的字面要求）。
- **安卓影响**：只改网页导航逻辑，不碰登录、存储、CSP、service worker；随下一次打包带上。
- **风险**：只在渲染测试里验证；真机上「历史」页回到 `/` 时，`TeammatesWorkspace` 重新挂载，若挂载那一刻 `sessionId` 已经是新值（初始值就等于新值，没有变化），本逻辑不触发，此时靠挂载时 `startOpen`（有对话）决定 `listOpen`；对话尚未载入、之后才有 id 的先后顺序需要真机确认。

### 主 agent 审核（2026-11-07，S1、S2、S3 与动效第 5 批合并后）

- 核对 S2 根因：`main` 的 `src/App.tsx` 调 `useHistoryActions` 时 `cloudRuntime` 只传了 `{ schedule }`，`hydrate()` 第一行就抛「还没下载到本机」。属实；后台同步本来就会用同一个 `restoreConversation` 把摘要换成正文，所以接上它不是新的存储行为。
- 核对 S3：从历史页回 `/` 时先导航、后载入会话，挂载时 id 仍是旧的，新逻辑能触发；选中队友时换会话切回老师，与原来「开始复习切回老师」同类。
- 主 agent 小改：
  - 返回按钮的 context 改为稳定引用（否则 `TeammatesPage` 每次渲染都让整个老师对话重渲染），同步改 `test/teacher-chat-space-layout.test.ts` 的源码断言；
  - `test/mobile-drawer.test.ts` 的历史假数据补上消息（S2 的「能否打开」判断让无消息的假记录变成不可点，S2 漏跑此文件）；
  - 旁支底部面板去掉 S1 加的装饰阴影，改为 `--edge` 实线边（`test/design-tokens.test.ts` 不允许阴影；S1 测试范围漏了这个文件，动效子 agent 误报为基线问题）。
- 合并后测试：S1 / S2 / S3 / 动效相关 76 个文件 896 条，895 通过；唯一失败 `teaching-reply-chat-equivalence` 的「讲题停止重试」一条，单独重跑两次 83/83 通过，是并发跑时的偶发失败，与本次改动无关。`typecheck:app`、`typecheck:tests`、`git diff --check` 通过；`git merge-tree` 与 `main 2ac588c` 无冲突。未跑完整 verify、浏览器或真机。
- 需要真机看：390 宽复习中的对话区高度；五种状态的返回箭头与三种退回；「+」面板；「…」里的旁支和底部面板（键盘弹起）；从抽屉「最近」/ 历史页打开旧对话直接到达；抽屉开合边缘、列表与窗格滑入、按钮按下松开、底部菜单的弹簧手感；系统「减少动态效果」时全部静止。

### S4 截图验收后的修正（Claude Sonnet 子 agent）

分支 `claude/teacher-space-s4-fixes`（基于 PR #334 的本地提交 `4d2f45b`）。

**问题 1：390 宽对话输入框被挤窄（输入框 126px、占位符折两行、「+」偏低）。**
- 「添加图片」收进「+」面板第一项（`cc.addImage`，文案没有新增）。`ComposerToolsMenu` 加可选 `leading(close)`，渲染在开关之前。
- 文件选择用一个常驻在 `ChatComposer` 行内的隐藏 `<input type="file" accept="image/*" multiple>`（`.msc-chat-file-input`，不在 label 里、不在面板里）。面板项的点击处理同步 `inputRef.click()` 再关面板；宽屏的 label 用 `htmlFor` 共用同一个 input（键盘 Enter / 空格同样 click 它）。
- 不能上传图片时面板项显示锁并调用 `onOpenSubscription`；`chatImageBusy || aiBusy` 或达到本轮图片上限时禁用。
- ≤560px：网格改 4 列 `auto minmax(0,1fr) auto auto`（「+」、输入框、麦克风、发送），行内图片 label 隐藏，「+」`align-self: end`，与麦克风 / 发送底边一致。>560px 不变。`HomeComposer` 没有改动（它不用 `ChatComposer`，也不用 `leading`）。

**问题 2：「…」菜单里没有「旁支追问」。** 根因：`ActiveSessionMenu` 不接 `renderExtraActions`，只接 `pageActions`。`SolvePage` 把旁支追问单独做成 `renderSideChatMenuAction(close)`，`cloneElement` 额外传 `pageActions`；`renderExtraActions` / `onAddToWrongBook` 的传法没动（它们本来不生效，不顺手「修好」，那是另一个产品决定）。`ActiveSessionMenu` 的注释改成如实描述。条件仍是 `sideQuestionAvailable()`；`entryInMenu` 仍是 `sessionActive && isValidElement(sessionActions)`（调用方都是 `ActiveSessionMenu`），没有菜单时 `SideChat` 保留自己的按钮。

**复验（`test/browser/teacher-space-driver.ts`，用户已同意这轮浏览器检查）**：全部场景 pass（02、03 照旧 not-covered）。
- 场景 4（390 日）：textarea 178 × 46px（≥170、≤52）；面板为「加图片 / 深度思考 / 联网搜索」；行内图片 label 不可见；行内只有 1 个文件 input；「+」、麦克风、发送底边都在 827。
- 场景 5（390 日 / 夜）：「…」菜单里有「旁支追问」（真实点击），底部面板打开：fixed、贴底、390 × 290、无 box-shadow。已删掉驱动里直接调 `requestSideQuestion` 的兜底。
- 场景 1（1280 日 / 夜）：图片 label 仍在行内。
- 截图：`/tmp/claude-0/-home-user-studywam/95c68662-32ae-5b3d-a98d-c6fab59a76b6/scratchpad/teacher-space-shots-s4/`（`05-plus-panel-390-day.png`、`06-composer-row-390-day.png`、`07-menu-390-day.png`、`08-side-chat-sheet-390-day.png` 等）。

**单元测试**：`test/teacher-chat-space-layout.test.ts`（更新「+」里有图片、共用 input、旁支经 `pageActions`）、`composer-autosize`、`side-chat`、`side-chat-client`、`active-session-layout`、`study-send-retry-ui`、`teammate-image-queue-ui`、`study-image-stream-hooks`、`design-tokens`、`i18n-copy`、`i18n-cjk-ratchet`，共 11 个文件 113 条全过（`rg` 查到的相关测试只有第一个文件）。`npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check` 通过。没跑 `npm run verify` / 全量测试 / 构建。

**风险**：真机 iOS 上「面板项点击 → 同步 click 隐藏 input」只在 Chromium 里验证过，需真机确认选图弹窗能出来。面板里图片图标与另两项的图标宽度略有差别（视觉小差异）。没有真实上传图片的端到端验证（驱动里没有选文件）。

### 浏览器截图验收（2026-11-07，用户同意「先截图再合并」）

- 驱动 `test/browser/teacher-space-driver.ts`（完整应用 + 本地合成后端，外网全部拦截，不调模型）。截图主 agent 逐张看过。
- 390×844：对话区 567px，占 67%（改前约 30%）；对话区上方只有应用顶栏 52px + 老师标题行 52px（返回箭头、老师、「…」）；`.msc-home-back` 0 个。1280：返回箭头不显示，布局与改前一致；夜间正常。
- 第一轮发现两处问题，S4 修正后复验通过：手机输入框被挤到 126px（改为图片也进「+」，复验 178×46，占位符一行）；「…」菜单没有旁支追问（`ActiveSessionMenu` 只接 `pageActions`，改为单独传这一项；复验菜单有「旁支追问」，真实点击打开底部面板，无阴影）。
- 打开旧对话：先聊一段、「+」再聊一段、回列表，抽屉「最近」点第一段 → 直接进老师窗格且是那段内容；`goBack()` 回列表；页内返回箭头回列表。
- 动效：学生消息 `msc-spring-student-in` 0.532s、抽屉 0.361s、窗格 `msc-mates-slide-from-right`，缓动均为 `linear(…)`；减少动态效果时全部 `none`。
- 未覆盖：复习进度在标题行、错误行「×」（合成后端没有到期复习 / 写入失败的种子），由单元测试覆盖。真机（iOS PWA / 安卓 WebView）的安全区、键盘弹起、iOS 上「面板项触发选图」仍需用户看。
- 合并前复跑：相关 20 个测试文件 161 条，159 通过；`session-stop-behavior`、`study-image-stream-hooks` 两个文件在并发跑时文件级失败，单独跑 17/17、40/40 通过。`typecheck:app`、`typecheck:tests` 通过，与 `main 2ac588c` 无冲突。

### C1（Claude Sonnet 子 agent）

- **分支**：`claude/teacher-thread-c1-view`（从 `b1c2731` 开出）。
- **做了什么**：主页老师对话里往上翻能看到以前的老师对话段（T1–T3、T6）。
  - `src/teacherThread/threadSegments.ts`（纯逻辑）：`isTeacherThreadSession` / `teacherThreadSegments`（`solve`、旧 `chat`、无 `historyType` 的早期记录；排除 `explain`、有 `notebookId`、`isTeammateConversationSession`、已删除、不可打开的、当前段；按 `updatedAt` 从旧到新）、`nextOlderSegment`（每次给还没载入的最新一段）、`threadDividerDate`（`Intl.DateTimeFormat` + `intlLocale()`）。
  - `useTeacherThread.ts`：已载入的旧段、`loadOlder()`、`loadFull(id)`；图片用 `restoreHistoryMessages`（只读本机图片库）；摘要段的「载入完整对话」走 `cloudRuntime.restoreConversation(id)`，只取回正文、不切换当前段；换账号清空并作废在途结果；某段被删或变成当前段后不再显示。
  - `TeacherThreadHistory.tsx` + `teacherThread.css`：每段一条分隔线（日期 + 标题）+ 只读 `ChatMessages`；顶部哨兵用 `IntersectionObserver`（`observeTop` 属性可注入，测试用）；载入失败后要先离开顶部再回到顶部才重试，避免在顶部反复请求；往上插入后按 `scrollHeight` 差值补偿 `scrollTop`，贴底的人不动。
  - `src/copy/teacherThread.ts`：中英两份。
  - `ChatMessages` 新增 `readOnly`：不显示「正在等你」、回答下的按钮（记忆提示、老师工具、复习）、错误与重试、重画图、批注入口、标注发送。
- **接线**：`App.tsx` 给 `buildSolveRouteProps` 传 `teacherThread: { ownerId, sessions: historySessions, restoreConversation, fallbackImageIds }`（一处）；`solve.ts` 透传；`SolvePage` 新增 `teacherThread` 属性，在非重做的欢迎页（滚动区最上面，`pinBottom`）和对话中（`ConversationScroll` 最上面）渲染。「只在主页」靠两点：只有主页的 `SolveRoute` 经 `RouteContent` 拿到这个属性，重做错题分支（`isRedo`）根本不渲染；未使用 `useHomePaneBack` 或 context。
- **测试**：新 `test/teacher-thread.test.ts` 10 条（段筛选与排序、分页、日期、只读、摘要段载入与失败、换账号 / 删除 / 不写存储、无账号不渲染、失败不循环重试）。相关测试文件 74 个共约 855 条全部通过（分 4 批；`test/break-state.test.ts` 重跑 22 条）；`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。未跑 `verify`、全部测试、构建、浏览器。
- **与清单的差异**：
  - `test/break-state.test.ts` 有一条源码断言匹配 `awaitingLabel={awaitingStudentPhrase(theme)}`，改成允许 `readOnly ? null : ` 前缀，断言本身保留。
  - 没有改 `ConversationScroll`：顶部插入的位置补偿放在 `TeacherThreadHistory` 里（插入前记录 `scrollHeight` / `scrollTop`），因为 `ConversationScroll` 的锚点逻辑只管 visualViewport 缩放，内容在上方变高时不补偿。
  - 欢迎页不是 `ConversationScroll`，所以用 `pinBottom` 在“载入前就在底部”时载入后继续停在底部。
- **安卓影响**：只改网页界面与本机读取，不碰登录、存储结构、CSP、service worker；随下一次打包带上。
- **风险**：
  - 旧段里的图片在插入之后才加载完成时，高度变化不再补偿，读者可能有一小段位移。
  - 对话很短时哨兵一直可见，会连续自动载入旧段（每次一段，直到内容超出一屏或没有更多）。
  - 旧段会随 `historySessions` 刷新而更新；正在读的旧段被云端同步替换时不保持位置。
  - 旧段整体 `opacity: 0.88` 是视觉判断，需要真机确认。
- **需要真机看**：390 / 1280 × 日 / 夜，往上翻时位置不跳；有 3 段旧对话依次出现、分隔线日期正确；贴底看最新消息时旧段载入不拉离底部；欢迎页打开时停在最下面；摘要段「载入完整对话」；换账号后看不到上一个账号的段；旧段里没有可点的选项 / 复习按钮；公式、图表在旧段里正常。

### C2（Claude Sonnet 子 agent）

- **分支**：`claude/teacher-thread-c2-resume`（从 `8714244` 开出，C1 之上）。
- **做了什么**：
  - **打开 App 接着今天的对话（T4）**：新 `src/teacherThread/useTeacherResume.ts`。账号历史载入（`historyReady`）、当前是主页（`tab === "solve"`）后，只做一次：老师对话为空、没在重做（`solve.activeEntryId`）、没在复习（`active` / `paused`）、没在继续别的历史（`continuingHistoryId`）、输入框没字时，用 `resumableTeacherSegment`（`threadSegments.ts`）判断 `teacherThreadSegments(historySessions)` 的最新一段：做题类、本机有完整消息（非 `summaryOnly`）、没标 `completed`、没有 `wrongBookEntryId`、最后活动是今天（本地日期，凌晨 4 点换天，`learningDayKey`）、1–150 条消息；只看最新一段，不往前找。条件第一次齐了就算“做过”（之后点「换个话题」不会再接）；换账号对新账号再判断一次。
  - **静默继续**：`useHistoryActions` 新增 `resumeTeacherSilently(session, { stillValid })`，与“继续对话”共用同一条恢复路径（`runContinue`），但不 `handleTabChange`、不设 `continuingHistoryId`（它同时是“用户在继续别的历史”的信号，不能自己拦自己）、失败不写错误；读完正文后、套用前用 `stillValid` 复查用户有没有已经开始打字 / 复习 / 重做；旧聊天类、讲题类、只有摘要的不接。公开的 `continueHistorySession` 签名与行为不变。`App.tsx` 只加一处 hook 调用和一个传给路由的字段。
  - **「+」变「换个话题」（T5）**：`src/copy/shell.ts` 的 `newProblem` 改为“换个话题 / New topic”（同一个键只用于顶栏 `msc-mobile-new` 和抽屉底部按钮，没有别的含义），`newProblemFailed` 文案同步；`AppShell` 的 `msc-mobile-new` 补 `title`。行为仍是 `resetSolve`。仓库里没有另一个宽屏侧栏的“新对话”入口（宽屏同样走这两处）。
  - **主页老师行预览**：`teacherPreview(conversation, busy, previousSegment)`，当前段为空时取最近一段老师段的最后一句，没有就照旧；`HomePage` 用 `teacherThreadSegments(sessions, 当前段 id)` 的最新一段传入。
  - **补充 4（刚结束的段立刻出现）**：`useTeacherThread` 新增 `hasNewer` / `loadNewer`：已载入至少一段后，出现比已载入的最新段更新的段（点「换个话题」后刚结束的那段，或从历史里打开旧段后被替下的当前段）就直接载入，插在已载入的段后面、当前段上面；往上翻仍一次一段；载入失败的段不重试（避免循环）。`TeacherThreadHistory` 自动触发，并做位置补偿：贴底的人继续贴底；读当前段中间的人按增高量补偿；读着更早的段的人不动。一段都还没载入时仍是懒加载（滚到顶才载入）。
- **怎样避免把手机列表顶走（S3）**：自动恢复前 hook 先设置“静默恢复标记”（被接上的那段的 id，随 `solveRouteProps.silentResumeSessionId` 传给 `HomePage`）。`HomePage` 在 `solve.sessionId === 标记` 时，不把这段算作“进行中”（`startOpen`），也不把它作为 `sessionKey`（置空）。`TeammatesPage` 的 effect 只在 `startOpen` 从假变真或 `sessionKey` 变成新的非空值时把老师窗格带到前台，两者都没变，所以手机停在对话列表的人不会被顶进老师窗格，也没有多 push 历史记录。标记只管这一次：老师窗格换成别的会话后清掉，之后从抽屉 / 历史打开别的对话照常带到前台；恢复没接上（被拦下或失败）立刻清掉。`TeammatesPage.tsx`、`paneHistory.ts` 未改。
- **测试**：新 `test/teacher-thread-resume.test.ts` 17 条（学习日换天、候选段规则的各个否定情形、hook 的等待 / 只做一次 / 各种阻挡条件 / 换账号 / `stillValid` / 标记生命周期与失败清除、静默继续不切页不设 continuing 不报错、文案、预览、“换个话题”后刚结束的段立刻出现、一段都没载入时仍懒加载）；`test/home-page.test.ts` 新增 1 条（390 宽度：静默标记下手机仍停在列表、不 push 历史、预览照样显示；标记让位后照常进窗格；返回键回到列表），文件共 29 条通过。S3 的渲染测试放在 `home-page.test.ts`，因为那里已有 `RouteContent` + `HomePage` + `TeammatesPage` 的替身底座。`rg` 找到的相关测试文件（`home-workspace-navigation`、`history-open-recovery`、`history-metadata-patch`、`polish-2026-10-25`、`teacher-preview-text`、`working-line`、`history-continuation`、`router-host`、`learning-eval-engine`、`audit-history-images`、`notebook-picker`、`feature-runtime-ownership` 等）加 `teacher-thread`、`i18n-copy`、`i18n-cjk-ratchet`、`design-tokens`、`teammates-pane-history`、`router-navigation`、`teacher-chat-space-layout`、`break-state` 全部通过；`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。未跑 `verify`、全部测试、构建、浏览器。
- **与清单的差异**：
  - `test/polish-2026-10-25.test.ts` 有一条断言 `shellCopy.newProblem === "新对话"` 和 `newProblem: "New chat"`，改为指向新文案（“换个话题” / “New topic”），断言结构保留。
  - 自动接上只接“做题类”最新一段；旧的 `chat` 类（要切到聊天页才能打开）不自动接，避免静默地改页面。
  - 每个账号只做一次，且“条件第一次齐了”就算做过：如果那一刻用户已经在复习 / 输入，之后不会再补接。
  - S3 的渲染测试在 `home-page.test.ts`，没有放进新测试文件。
- **安卓影响**：只改网页界面与本机读取，不碰登录、存储结构、CSP、service worker；不发模型请求；随下一次打包带上。
- **三种退回方式**：未改导航与历史写入规则；手机返回键、页内返回箭头、主导航“主页”各自的行为由现有测试（`home-page.test.ts` 的返回键用例、新增的返回键断言、`teammates-pane-history`、`router-navigation`、`home-workspace-navigation`）守住。
- **风险**：
  - 静默标记期间 `startOpen` 为假：手机用户在历史页看完再回主页，会先看到对话列表而不是老师对话（有进行中的新会话时仍直接进老师对话）。
  - 自动接上后用户在窗格外（手机列表上）看不到“已接上”的提示，只有老师那一行的预览会变成上次最后一句。
  - 接上会触发 `solve.resumeHistorySession`（含 `departure.beforeLeave`、学习计时的暂停 / 恢复），需真机确认没有多余的计时或弹窗。
  - 补充 4 的位置补偿用 `getBoundingClientRect` 判断“是否已读到历史下面”，真实滚动下需看一眼。
- **需要真机看**：手机 390 宽：今天聊过 → 关掉重开，停在对话列表，点老师后看到原对话并能接着发；昨天聊的 → 重开是空白当前段，往上翻看到昨天；点「换个话题」后上面刚结束的段立刻出现且视口不跳；复习进行中、重做进行中不被打断；手机返回键 / 页内返回箭头 / 主导航“主页”仍回到列表或默认视图；换账号后对新账号再接一次。

### C3（Claude Haiku 子 agent）

- 改动：`cloudflare/api/history/index.ts` 的 `HISTORY_TOOL_RULES` 末尾加一句英文：学生看到的是一条连续对话，更早的话题在上面但不在本轮上下文里；学生提到上面说过、而这里看不到的内容时，用 `history_search` 找，不要假装记得。只改这一段字符串，没有改其他逻辑。
- 测试：`test/history-search.test.ts` 在既有「teacher gets history_search」用例里加一条断言（系统提示包含 "one continuous conversation"），原有断言未改；另跑 `test/student-plan-tools.test.ts`、`test/multiplayer-round.test.ts`、`test/teacher-durable-stream.test.ts`，共 4 个文件、85 条全部通过；`npm run typecheck:cloudflare` 通过；`git diff --check` 通过。
- 风险：只验证了系统提示里出现了这句话，没有验证真实模型是否按它去调用 `history_search`；需要在真实对话里抽查。


### S5（Claude Sonnet 子 agent）

分支 `claude/teacher-space-s5-topbar`（从 `620c29d` 开），本地提交，未推送。

做了什么（六条规则逐条）：

1. 顶栏插槽：新文件 `src/app/headerSlot.tsx`（`HeaderSlotProvider` / `HeaderSlotTarget` / `useHeaderSlot` / `useHeaderSlotState`）。`AppShell` 在 `.msc-title-row` 末尾放空的 `.msc-header-pane-slot`，并用 `HeaderSlotProvider` 把元素交给 `main` 里的页面。`App.tsx` 没动。
2. 谁放进去：`SolvePage` 在 `useHomePaneBack()` 非空（主页老师窗格）且拿到插槽时，用 `createPortal` 放入 `.msc-header-pane-slot-content`：居中的 `TeacherByline` + 复习中下面第二行小字（`ReviewChatBar part="progress"`，「先停」点击区 46px 高，用负外边距不撑高顶栏）；贴右的 `headerSessionActions`（只在会话进行中有）。`ReviewChatBar` 新增 `part: "all" | "progress" | "error"`（默认 `all`，原行为不变）；`SolvePage` 里只剩 `reviewBar()` 一处创建它。居中用绝对定位 `left: 50%` + `translate(-50%, -50%)`，`max-width: calc(100% - 200px)` 给 ☰ / + 让位，长名字由 byline 自带的省略号截断。
3. 显示条件全在 CSS（`phoneSlim.css` 第 6 节）：`@media (max-width: 1023px)` 且 `.msc-app:has(.msc-home-page[data-view="pane"][data-pane="teacher"])` 时才显示插槽、字标改为只给读屏的标题（clip，不占位）、隐藏老师窗格里的 `.msc-session-header`（`display: none`，不进无障碍树）；默认 `.msc-header-pane-slot { display: none }`，宽屏永远不显示，窗格标题行照旧。「…」在插槽和标题行各渲染一份，CSS 只留一份。
4. 去掉返回箭头：`SolvePage` 不再渲染 `HomePaneBackButton`；`homePaneBack.tsx` 只留 context（作「在主页老师窗格」的信号），按钮组件和 `phoneSlim.css` 里 `.msc-home-pane-back` 的全部规则删除。
5. 复习出错：单栏时错误与「重试」是对话区顶部一行（`ReviewChatBar part="error"`，`.is-top-error`，默认 `display: none`，只在单栏老师窗格里显示，只在出错时渲染）；宽屏照旧在标题行。
6. 横线纸铺满（`phoneSlim.css` 第 7 节）：先查了 `main` 的实际值——手机上 `.msc-page` 外边距 `max(16px, safe)`、内边距 2px（`msc-theme.css` 120 行），720–959px 一档内边距是 20px（`desktop-shell.css` 586 行）。`main` 有 `overflow: hidden`，负外边距伸不出去，所以改成：这个状态下 `.msc-page-session` 左右外边距、内边距归零，同样的宽度（`--msc-safe-bleed-l/-r`，含安全区；720–959 一档 `--msc-safe-bleed-pad: 20px`）挪到 `.paper-solve-page.is-active` 的内边距上（输入框、错误行位置不变），只有 `.msc-conversation-viewport` 用负外边距伸到屏幕边缘；`.msc-conversation-scroll` 内边距补回原位（左 `bleed-l`，右 `10px + bleed-r`），文字位置不变。变量名用 `--msc-safe-` 前缀，因为 `test/design-tokens.test.ts` 只允许这几类前缀的私有变量。
7. 没动：队友 / 群聊 / 房间顶栏、宽屏布局、C1–C3 行为。无 `box-shadow`，无新动画。

三种退回方式怎么验证的（`test/home-page.test.ts` 渲染测试，模拟 390 宽 matchMedia，业务断言没删）：
1. 手机返回键：点进老师后历史记录多一条（`seenKeys` +1），`navigate(-1)` 回到列表（新增 S5 用例；S3 已有用例同样覆盖）。
2. 页内返回按钮：单栏老师窗格不再有；断言 `.msc-home-pane-back` 数量为 0，队友 / 群聊的 `.msc-mates-back` 用例原样保留。
3. 菜单（☰）→「主页」：用 `primaryNavOptions` 发 replace 导航（即 `AppShell.navigatePrimary`），回到列表；同一网址重复点（含再进老师后）依旧有效。原来点 `.msc-home-pane-back` 的 6 处断言都改为这条路。
另外，测试里的 `SolveRoute` 桩改为读 `useHomePaneBack()` 渲染 `data-in-home-pane` 标记，不再渲染箭头。

测试：
- 改动 / 新增：`test/teacher-chat-space-layout.test.ts`（重写前三条，新增第 4 条铺满；共 8 条）、`test/home-page.test.ts`（30 条，含新增 S5 一条）、`test/review-chat-flow.test.ts`（新增 `ReviewChatBar` 三种 `part` 渲染一条）。
- 清单列出的文件加 `rg -l "msc-home-pane-back|homePaneBack|msc-mobile-brand|msc-title-row|AppShell|ReviewChatBar|HomePaneBack|phoneSlim|header-pane-slot"` 找到的，分两批共 24 个文件（`teacher-chat-space-layout`、`home-page`、`teammates-pane-history`、`home-workspace-navigation`、`router-host`、`router-navigation`、`mobile-shell-layout`、`desktop-layout`、`app-shell-nav-a11y`、`teacher-byline`、`active-session-layout`、`review-chat-flow`、`design-tokens`、`i18n-copy`、`i18n-cjk-ratchet`、`body-text-scale`、`mobile-drawer`、`nav-tabs`、`polish-2026-10-25`、`review-chat-persistence`、`subject-auto-ui`、`teacher-thread-resume`、`transcript-behavior`、`workspace-layout`）：共 210 条，209 条通过，1 条失败（`app-shell-nav-a11y.test.ts` 第 11 条「App 和导航都不再有 reviewActive」）——这条在 `620c29d` 上就失败（`src/App.tsx` 里本来就有 `reviewActive`），与本批无关，没动。
- `design-tokens` 一度失败两条（私有变量前缀、移动端点击目标需 ≥46px），已按规则改掉（变量改名、「先停」改 46px），重跑通过。
- `npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check` 通过。没跑 `npm run verify`、全部 test、构建、浏览器。i18n 基线没动，没有新增用户可见文案。

与清单的差异：
- 清单说「先停点击区不小于 44px」，设计检查要求主要点击目标 ≥46px，实际做成 46px。
- 字标没有 `display: none`，而是改成只给读屏的 1px 标题（保留页面标题）。
- 铺满做法不是直接对滚动区用负外边距（`main` 的 `overflow: hidden` 会裁掉），见上面第 6 条。
- `test/browser/` 下的驱动（`teacher-space-driver.ts`、`home-page-driver.ts`、`teammates-group-driver.ts`）里还引用已删除的 `.msc-home-pane-back`，按要求没跑也没改，浏览器复验前需要主 agent 更新这些选择器。
- 安卓影响：只改网页界面（顶栏、CSS），不碰登录、存储、CSP、service worker、第三方域名；随下一次打包带上。

风险与需要真机 / 浏览器看的点（390 / 744 / 1280 × 日 / 夜，iOS PWA 与安卓 WebView 的安全区）：
- 全部 CSS 凭读代码写成，没在浏览器看过：居中是否真在整条顶栏中点（顶栏左右内边距不等，可能差几个像素）、名字过长时的截断、「复习 1/1 · 先停」两行高度是否挤得下顶栏、「…」菜单（`ActionMenu` 走 portal）能否正常弹出。
- 横线纸铺满依赖 `.msc-conversation-viewport` 的负外边距：要看 `.msc-session-page` / `.msc-conversation-column` 之间有没有 `overflow: hidden` 把伸出去的部分裁掉；以及 `SessionEndPanel`、重做布局、旁支面板、错误行是否仍留着原来的左右边距。
- `main` 左右归零后，`:has()` 条件里依赖 `.paper-solve-page.is-active` 出现 / 消失（欢迎页 → 对话），要看切换时有没有跳动。
- 「…」菜单在插槽和标题行各挂一份 `ActiveSessionMenu`（隐藏的一份 `display: none`）；要确认两份不会同时响应全局事件（如旁支追问的 `requestSideQuestion`）。
- 以上三种退回方式在真机上的手感（尤其安卓物理返回键）仍需人工确认。

### S6 横线纸真正铺满（Claude Sonnet 子 agent）

分支 `claude/teacher-space-s6-bleed`（从 `8ce72fc` 开），本地提交，未推送。

问题：S5 让 `.msc-conversation-viewport` 用负外边距伸出去，但它的父元素 `.msc-conversation-column` 是 `overflow: hidden`，伸出的部分被裁掉。用截图驱动沿对话区中线逐像素 `elementFromPoint` 量实际画出来的范围：390 宽只有 18..372，744 宽只有 36..708，文字紧贴纸边，手机上「回到最新」圆按钮右半边也被裁。

做法（`src/app/phoneSlim.css` 第 7 节，不放开 overflow，不用负外边距）：
- `.paper-solve-page.is-active` 左右内边距为 0（`main` 已归零），对话列与视口自然是整屏宽；删掉视口的负外边距规则。
- `.msc-conversation-scroll` 左右内边距 = 原来的留白（`--msc-safe-bleed-l`；右侧 `--msc-safe-bleed-r` 再加 10px），文字位置不变。
- 纸以外的子元素各自加左右外边距（同样的变量）：对话列里除视口以外的（输入框、额度用完提示等）；`.paper-solve-page.is-active` 下除对话列、重做布局和标题行以外的直接子元素（错误行、复习出错行、总结面板、旁支入口等）；`.msc-redo-layout` 里除对话列以外的子元素。
- 调试时发现：输入框原本是 `width: min(100%, …)` + `align-self: center`，加外边距后会溢出并被居中回 0，所以对话列里这些子元素同时改成 `width: auto; align-self: stretch`。
- 「回到最新」（手机上在视口里占一行、靠右）右外边距 = `--msc-safe-bleed-r`。
- 720–959px 一档仍靠 `--msc-safe-bleed-pad: 20px` 变量；宽屏（≥1024px）规则没动。

另一处小改：`SolvePage` 的 `renderSideChatMenuAction` 按钮改为 `role="menuitem"` + `className="msc-action-menu-item"`（保留 `data-session-menu-action="side-chat"`），`ActionMenu` 的方向键能走到它。`ExplainPage` 的同类项不在本次范围，没改。

复验（`test/browser/teacher-space-driver.ts`，完整应用 + 本地合成后端，14 个场景全部通过；截图与 `results.json` 在 `/tmp/claude-0/-home-user-studywam/95c68662-32ae-5b3d-a98d-c6fab59a76b6/scratchpad/teacher-space-shots-s6/`）：

| 宽度 | 纸实际画出的范围 | 第一条消息文字左边距 | 输入框左 / 右留白 | 「回到最新」 |
|---|---|---|---|---|
| 390（日 / 夜） | 0..390（改前 18..372） | 18px | 18 / 18 | 336..372，距右边 18px |
| 744（日） | 0..744（改前 36..708） | 36px | 36 / 36 | 654..696，距右边 48px |
| 1280（日 / 夜） | 与改前一致（1280 侧栏布局，文字 320、输入框 320 / 24） | — | — | — |

驱动补充：新增文字左边距范围、输入框留白、「回到最新」完整可见（滚到顶后出现；为让它出现，390 / 744 的对话轮数增加到 7 / 13）、「旁支追问」可用 `[role="menuitem"]` 找到的断言；顺带给一个隐式 any 的回调补了类型（`typecheck:tests` 通过）。

测试：`test/teacher-chat-space-layout.test.ts`（S5 铺满一条改指向新写法：页面内边距 0、无负外边距、各子元素外边距、`width: auto`、回到最新外边距；旁支菜单项一条加 `role="menuitem"` 断言；业务断言没删）。与 `test/design-tokens.test.ts`、`mobile-shell-layout`、`desktop-layout`、`active-session-layout`、`side-chat`、`action-menu`、`conversation-scroll`、`i18n-cjk-ratchet`、`home-page` 共 10 个文件 96 条全部通过；`rg` 找到的 `body-text-scale`、`cloudflare-worker` 2 个文件 13 条通过。`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。没跑 `npm run verify`、全部 test、构建；没动 i18n 基线；无 `box-shadow`。

风险：
- 只在 390 / 744 / 1280 的合成后端里量过；真机的安全区（`--msc-safe-left/-right`）、横屏与 iOS PWA / 安卓 WebView 仍需人工看。
- 对话列里的子元素统一 `width: auto; align-self: stretch`，如果以后在老师窗格里新增依赖居中且窄于整列的子元素，需要单独处理。
- 重做布局 `.msc-redo-layout` 里的对话列、总结面板、未打开的旁支入口没有逐个截图，只靠选择器覆盖和单元测试。
- 安卓影响：只改网页样式与一个菜单项属性，不碰登录、存储、CSP、service worker；随下一次打包带上。

### #335 浏览器截图验收（2026-11-07，用户同意「先截图再合并」）

- 驱动 `test/browser/teacher-space-driver.ts` 适配 S5（去掉返回箭头，回列表改走 ☰ → 主页 / `goBack()`），新增往上翻旧段、换个话题、打开 App 接着今天对话的场景；纸面范围改为沿对话区中线逐像素 `elementFromPoint` 量实际画出来的部分（只量盒子会假通过）。主 agent 逐张看过截图。
- 第一轮 14 个场景 11 通过：顶栏「老师」居中偏差 3px、「…」右边距 12px、字标隐藏、对话区占 390 屏 83%；☰ → 主页、`goBack()` 回列表；「换个话题」后上一段立刻出现并带日期分隔线、旧段 0 个可点按钮；reload 后 390 停在列表、1280 直接显示今天的对话。失败 3 个均为横线纸被 `.msc-conversation-column { overflow: hidden }` 裁掉（390 实际只画到 18..372，文字贴纸边，「回到最新」被切一半）。
- S6 修正后第二轮 14 个场景全部通过：390 纸面 0..390、744 纸面 0..744，文字左边距 18 / 36px，输入框留白不变，「回到最新」完整；「旁支追问」可按 `[role="menuitem"]` 找到。1280 与改前一致。
- 顺带发现（不是本 PR 引入，未处理）：宽屏 1024–1599 主页收起了题目侧栏，对话里第一条「题目：……」在宽屏上看不到（旧段同样）；#334 时的 1280 截图已是如此。
- 合并前复跑：20 个相关测试文件逐个跑全部通过（含 `cloudflare-worker.test.js` 9/9）；`typecheck:app`、`typecheck:tests` 通过；与 `main e4ae92c` 无冲突。未覆盖：复习进行中的顶栏两行、名字过长截断（合成后端没有复习种子）；真机安全区、安卓返回键。

### S7（Claude Sonnet 子 agent）

分支 `claude/teacher-thread-s7-bubbles`（从 `1321dfc` 开），本地提交，未推送。

做了什么：
1. **有旧段时没有欢迎页**：`SolvePage` 新增 `bubbleView = useHomePaneBack() 非空 && 非重做`、`hasOlderSegments`（`teacherThreadSegments(teacherThread.sessions, 当前段)` 非空）。今天的对话为空、有旧段、没有待选题目时，欢迎分支前插一个新分支：不渲染问候卡、「摊在桌上的」、`HomeComposer`，渲染 `TeacherThreadHistory`（气泡）+ 末尾的复习事件行 + 底部 `ChatComposer`。输入条用 `problemText / problemImages / handleImageSelect` 和 `sendFromHome`（即原 `HomeComposer` 的提交函数），所以第一句话照常开新会话、带图照常。没有旧段的新用户、不在主页老师窗格（重做、讲题页、队友等）走原来的分支，渲染不变。
2. **到期复习**：新 `teacherThread/TeacherDueEvent.tsx`，末尾一行居中小字「今天有 N 项该复习了 · 开始复习」，文案复用 `teacherReviewCopy`（已有中英两份），按钮是 46px 高的文字链接。
3. **时间行**：`threadSegments.ts` 新增 `threadTimeLabel`（今天 / 昨天用 `Intl.RelativeTimeFormat` + 时刻，更早写月日、星期、时刻，跨年加年份，都走 `intlLocale()`）、`splitMessagesByGap`（相隔超过 1 小时切开，没有时间的消息不切）、`THREAD_TIME_GAP_MS`。`TeacherThreadHistory` 去掉 C1 的横线分隔和标题，每段按间隔切块，每块前一行 `ThreadTimeRow`；段起点用首条消息的 `at`，没有就用会话的 `createdAt / updatedAt`。今天的段（有旧段时）开头也加一行（首条消息的 `at`，没有就用页面打开的时间）。`threadDividerDate` 保留（测试仍引用，不再被界面使用）。
4. **云端旧段自动取回**：`TeacherThreadHistory` 的 effect 在载入到只有摘要的段时自动调用 `loadFull`，每段每账号只自动一次；失败显示 `loadFullFailed` +「重试」按钮（新键 `retryFull`，中英两份），点重试才再取。`useTeacherThread` 加保护：`loadFull` 占用 `busyRef`，`loadOlder / loadNewer / loadFull` 在任何一个进行中时都不再发起，保证同一时间一个请求；顶部哨兵和「更新的段」effect 的依赖加上 `fullBusy`，取回结束后会重新触发。
5. **气泡**：`ChatMessages` 新增 `bubbles`（给转录加 `is-bubbles`，并让 `expandedRecent` 很大，旧轮次不折叠）；转录里页面放的复习暂停 / 小结消息带 `data-system-event`，气泡 CSS 把它画成居中小字（复习条目 card/wrong 仍是老师气泡，评分结果在其下）。新 `teacherThread/teacherBubbles.css`（由 `TeacherThreadHistory` 引入）：居中列最大 760px；老师靠左、最宽 88%、`--vellum` 底 + `--rule` 边；学生靠右、最宽 80%、`--ink` 底 + `--paper` 字（日夜自动翻转）；圆角用 `--radius-hand / --radius-pencil`（`design-tokens` 只允许 `--radius*`，字面圆角会失败）；无 `box-shadow`；去掉这个视图的横线纸背景；宽屏上第一条「题目」也显示（覆盖 `paper-solve.css` 的 `.is-opener { display: none }`）。输入条：胶囊（`--radius-own`），左「+」（宽屏的「添加图片」去掉文字、只留图标）右麦克风 / 发送，`margin-inline: max(12px, (100% - 760px) / 2)`。
6. **S6 铺满规则**：没有删（重做错题仍用）；`phoneSlim.css` 第 7 节后追加一段，只对 `.is-teacher-bubbles` 把滚动区左右留白、输入条外边距、「回到最新」右外边距改成与气泡视图一致的 12px。纸背景由 `teacherBubbles.css` 去掉。
7. 没改存储、协议、模型请求；旧段仍只读；C1/C2 的静默接上、换个话题后刚结束的段立刻出现、S3 手机列表不被顶走的逻辑不变。

三种退回方式：未改导航与历史写入；`home-page.test.ts`（30 条，含手机返回键、☰ → 主页）原样通过。

测试（逐个文件跑，均通过）：`teacher-thread`（12，改 2 条断言指向新结构：横线分隔改为时间行、手动「载入完整对话」改为自动取回；新增自动取回只一次、失败后重试、`threadTimeLabel`、`splitMessagesByGap` 共 4 条）、`teacher-thread-resume`（17）、`teacher-chat-space-layout`（7）、`home-page`（30）、`design-tokens`（13）、`motion`（3）、`conversation-motion`（3）、`break-state`（22）、`working-line`（50）、`transcript-behavior`（11）、`body-text-scale`（4）、`paper-solve-navigation`（1）、`polish-2026-10-25`（13）、`solve-page-render`（2）、`i18n-copy`（5）、`i18n-cjk-ratchet`（3）；新 `test/teacher-bubbles.test.ts` 4 条（有旧段时无问候卡 / 大输入框、有复习事件行；新用户和窗格外不变；今天有对话时的气泡类、重做不走气泡；CSS 只用变量、无阴影、胶囊、左右宽度）。`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。没跑 `verify`、全部 test、构建、浏览器；没动 i18n 基线。

与清单的差异：
- **今天的段里同段 > 1 小时的间隔没有插时间行**：今天的段由 `ChatMessages` 一次渲染（含流式、等待、重试状态），切块会影响最后一轮的附加提示和滚动跟随；只有旧段做了切块，今天的段只在开头有一行。
- 圆角用手绘圆角变量，不是正圆弧（设计检查不允许字面圆角）。
- 系统事件只处理了页面插入的复习暂停 / 小结；「已评分」仍在复习条目的老师气泡下（`ReviewChatItemActions`），没改成居中行。
- 旧段 `opacity: 0.88` 在气泡视图里去掉了。

风险 / 需要截图看：
- CSS 全是读代码写的，没在浏览器里看过：学生气泡 `--ink` 底上的公式、图片、批注颜色（用 `color: inherit` 压了子元素，KaTeX 以外的内联色可能漏）；老师气泡里宽图表是否溢出 88%；`.msc-line-item.is-opener` 在宽屏显示后与 `PaperSolveSidebar` 的题目是否重复。
- 历史视图（无 `is-active`）里底部输入条和 `ConversationScroll` 的高度分配、手机键盘弹出时的位置；纯历史视图的「回到最新」。
- 对话很短时顶部哨兵会连续自动载入旧段（C1 就有），现在每段还会自动取云端正文，网络请求会比以前密。
- 对话中 `ChatComposer` 的「+」菜单、深度思考 / 联网开关（宽屏被隐藏了第二行 `.msc-composer-tools`）在胶囊里的可达性需真机看。
- 安卓影响：只改网页界面，不碰登录、存储、CSP、service worker；随下一次打包带上。

### S8 复习错题图片（Claude Sonnet 子 agent）

- 分支 `claude/review-image-s8`（基于 `1321dfc`）。现象：复习只有图片的错题，对话里只有「（看图里的题）」，学生看不到图，老师说「图片没有传过来」。
- **根因（代码层确定的部分）**：`src/reviewChat/useReviewChat.ts` 的 `itemContent`（原 111–118 行）在本机读不到错题图片时，`getWrongBookImage` 返回空或抛错，一律被吞成 `images = []`，没有任何标记。后面三处都顺着这个空数组走：`itemPageMessage` 没有 `imageDataUrls`（学生界面只剩占位文字，`workingLineModel` 因此也不会隐藏占位）；`reviewItemForRequest` 不带 `imageCount`；`reviewRequestBase` 没有图片块。老师只收到 `stuckPoint`（截图里的「主题」），于是说「图片没传过来」。图在内存里时整条链路是通的，已用探针和测试确认：页面消息 → `reviewRequestBase` → `requestMessagesWithAnnotations` → `planHistoryRequest` 都保留图片块。
- **最可能的触发（推断，没有线上数据可核对）**：图片在云端私有桶（Pro / Max）而这台设备还没取到。云端图片只由 `useWrongBookImageSyncController` 在打开应用 1 秒后定时下载，复习又在此之前或同时开始，且 `contentCache` 把「没图」的内容缓存了一整轮。Plus 没有云端图片，换设备时本来就取不到（计划 §R2 已记过）。另一种可能是该错题本机确实没有这张图的记录。**请用线上账号核对：该账号套餐、是否开了云备份、该错题 `imageIds` 在本机 IndexedDB 是否存在。**
- 修法（不新增协议字段）：
  1. `src/cloudWrongBookImages.ts` 新增 `restoreWrongBookEntryImages`：只下载这条错题本机缺的图，并写入同一份 manifest，周期同步不会重传。
  2. `useReviewChat.itemContent`（现导出，可注入 `loadImage` 方便测试）：读不到时，若有 `restoreEntryImages` 就立刻向云端取一次再读；仍取不到则在内容上记 `missingImages`。`App.tsx` 只在 `wrongBookImageCloudEntitled && cloudBackupOptIn && accessToken` 时传入 `restoreEntryImages`，和周期同步同一道门槛，Free / Plus 不会去取。
  3. `itemPageMessage`：有 `missingImages` 时页面消息写明「这道题的 N 张图在这台设备上还没有取到」（题目文字保留在前面）。这句话同时经 `reviewRequestBase` 发给老师，老师能如实说「这题是图，我这边也看不到」。文案在 `src/copy/reviewChat.ts`，中英两份。
  4. `reviewChatSession.contentFor`：带 `missingImages` 的内容不进缓存，刷新或下次读取会再试。
  5. 服务端规则 `cloudflare/api/studentPlan/reviewChat.ts`：题目没有文字且没有图片到达老师时，如实说看不到，不得声称图「已发送 / 已显示」，请学生把题打出来。
- 作答那一轮老师看图：沿用现有通路，图片作为这条页面题目消息的 `image` 块经 `reviewRequestBase` 发出，受 `RECENT_IMAGE_MESSAGES = 2` 和每轮图片上限约束；套餐不允许发图时服务端仍按原规则返回 `images_locked`，没有改动。
- 测试：新 `test/review-chat-images.test.ts` 7/7（图在本机时页面和老师请求都带图；本机缺图时先向云端取；取不到时页面和老师都得到「没取到」而不是裸占位；题目文字保留；没有云端取图函数时仍能打开；`restoreWrongBookEntryImages` 只取缺的图并写 manifest；规则文案与 App 接线）。新测试依赖的 `itemContent` 导出和 `restoreWrongBookEntryImages` 在 `1321dfc` 上不存在，所以在改前必然失败。`rg` 列出的相关测试文件加 `wrong-book-image-cloud.test.js`、`study-turn-matrix.test.ts` 共 48 个文件逐个跑，627 条全过；`typecheck:app` / `tests` / `cloudflare` 通过；`git diff --check` 通过。没跑 `npm run verify`、浏览器、真实模型。
- 差异与风险：没有新增协议字段，`study-turn-matrix` 不需要改。云端取图的真实网络路径只用假 `fetch` 测过，没有在线上验证。若根因是「本机根本没有这张图的记录且云端也没有」，这次只能让学生和老师都知道图缺失，修不回图，需要产品决定（例如错题详情里提示重新上传）。刷新后别的设备上的 Plus 账号仍然看不到图（按设计），现在会明确提示。安卓影响：打包进 APK 的是同一份网页代码，没有改登录、存储结构、CSP 或第三方域名；新增的是一次已有 `wrong-book-images` 端点的 `download` 调用。

### S7 / S8 主 agent 审核与截图验收（2026-11-07，用户：「做完直接截图然后合并」）

- S7 收尾（主 agent）：宽屏没有「+」面板，气泡视图只在手机上隐藏深度思考 / 联网开关行；当前段为空的视图里手机留白从 30px 改为 12px（原规则只认 `is-active`）；宽屏输入条有多行，改用 `--radius-pencil`；新话题输入条占位改短为「说点什么…」（中英两份）。
- 截图驱动 `test/browser/teacher-bubbles-driver.ts`（S7 截图子 agent 写）：第一轮 12 通过、1 失败（上面的 30px 留白）；收尾后第三轮 13 个场景全部通过：气泡贴列边、学生 ≤80%、1280 列宽 760 居中偏差 0、日夜对比度 11–14；换个话题后无「中午好」、上一段以气泡在上方并有时间行、发新话正常；reload 接着今天对话；宽屏开关可点、手机在「+」里；☰ → 主页与 goBack 回列表；新用户仍是欢迎页。未覆盖：云端只有摘要的旧段自动取回（合成后端做不出，单元测试覆盖）。主 agent 看过截图。
- 单元测试：S7 / S8 相关 85 个文件逐个跑共 1215 条全部通过；收尾后复跑相关 7 个文件通过；`typecheck:app`、`typecheck:tests` 通过（S8 子 agent 另跑 `typecheck:cloudflare` 通过）。未跑完整 verify、未真机。
- S8 仍需线上核对：用户截图那道错题的图片到底是本机没取到（本次已修为当场向云端补取）还是从未保存过（只能如实提示）。

### S9（Claude Sonnet 子 agent）

分支 `claude/home-s9-create-menu`（从 `3b98984`）。只改网页前端，没有改存储、协议、模型请求。**安卓影响**：无登录 / 会话 / CSP / 存储 / 外部脚本改动；网页 UI 随下次打包进 APK，菜单与对话框都是网页内元素，无额外权限。

做了什么
- **「+」创建菜单**：新增 `src/app/homeCreate.tsx`（小 context）。`TeammatesWorkspace`（只在主页 `home` 下）登记 `{ menuActive, items }`，`AppShell` 读它：主页 tab 且（宽屏，或手机列表视图，即 `!narrow || listOpen`）时，「+」是 `ActionMenu`（添加队友 / 新建群聊 / 新建或加入房间，图标 + 文字，`aria-label` 来自 `shellCopy.createMenu`）；手机打开了任何窗格时「+」照旧换个话题；非主页 tab 照旧。`App.tsx` 没有改。
- **换个话题进老师「…」菜单**：`AppShell` 同时提供 `NewTopicProvider`（稳定回调，转调 `onNewProblem`，所以忙碌确认、`hasFeature`、历史续接都和原来的「+」一致）；`SolvePage.renderSideChatMenuAction` 在主页气泡视图里加一项 `role="menuitem"` `msc-action-menu-item` `data-session-menu-action="new-topic"`，经 `pageActions` 传给「…」。
- **宽屏不渲染「退出」**：主页老师窗格（`bubbleView`）整个不渲染 `msc-session-back is-exit`（手机原本由 CSS 隐藏，现在统一不渲染；重做的「下一题」不受影响）。`home.css` 新增 ≥1024 的规则：标题行 `min-height: 40px; max-height: 48px`，页面顶部内边距 0、行间距 8px（标题行到对话首行不超过 12px）。放在 `The home workspace owns` 注释之前，不破坏 `home-workspace-navigation` 的泄漏检查。
- **左栏去说明**：删掉「先添加队友…」「队友是陪你练习的 AI 同学…」「还没有联机房间…」和三个大链接（新建群聊 / 添加队友 / 新建·加入房间，含锁定态）。新增 `SectionHead`（分组标题 + 右侧 44px 点击区的小「+」图标按钮，`aria-label` 复用 `copy.newGroup` / `copy.add` / `multiplayerCopy.newRoomJoin`，保留旧 class `msc-mates-new-group` / `msc-mates-new-mate` / `msc-rooms-new` 供测试选择）。
- **空组处理（自行判断）**：空组不隐藏，保留分组标题和右侧「+」，下面一行淡色小字「还没有 / None yet」（新增 copy 键 `noneYet`，宽屏与手机一致）。理由：隐藏会让新用户在列表里看不到任何入口，而小「+」正好是直达。
- **限制提示按需弹出**：新增 `LimitNotice`（复用 `msc-action-menu-layer` 的遮罩，居中小面板，`role="dialog"`、`useModalFocus`、Esc 关闭）。点添加队友：Free 且已有 `FREE_TEAMMATE_LIMIT` 位 → `moreMatesLocked`（带「查看套餐」）；名单满 → `full(max)`。点新建群聊：非 Pro → `groupsLocked`（带「查看套餐」）；没有队友 → `needMates`；群聊满 → `groupsFull`。文案全部复用旧键，新增 `limitSeePlans` / `limitClose` / `limitDialog`，中英各一份。
- **顺手修的历史缺口**：`open({ kind: "add" | "group" | "edit" })` 从手机列表打开时原来不改历史（没有 push），返回键会直接离开主页。现在 `nav.replace === false`（即从手机列表打开）时 `select()` 推一条带 `matesPane` 标记的记录；窗格之间切换仍是 replace。

三种退回方式怎么验证（`test/home-page.test.ts`，390px 下）
1. 手机返回键 / 浏览器后退：「+」→ 新建群聊 / 新建·加入房间打开窗格后 `go(-1)` 回到列表（`dataView === "list"`），证明是 push 进来的。
2. 页内返回按钮：窗格的返回箭头沿用 `backToList`（`backAction(location.state)` 为 history 时 `navigate(-1)`），本批没改；原有「页内返回按钮」「平板竖屏 744 / 820」用例全部通过。
3. ☰ → 主页：原有 `menuHome`（带 `primaryNav` 戳的 replace 跳转）用例通过；新增用例里老师窗格 → `menuHome` 后「+」重新变成创建菜单。

新增 / 改动的测试
- 新增 6 条（`test/home-page.test.ts`）：宽屏「+」弹菜单并打开添加队友；手机列表视图同样并能后退；手机老师窗格「+」仍是换个话题；左栏无说明文字且只有三个小「+」、没有大按钮；Free 一位队友时点添加 / 新建群聊才出现限制说明；「…」里有换个话题、老师窗格不渲染「退出」、标题行高度规则（源码约束）。菜单探针 `PlusProbe` 与 AppShell 做同样的事（读登记、按 `menuActive` 选菜单或换话题按钮）；`useTeammateGroupsAllowed` 的替身加了 `paid` 开关。
- 改动的断言（业务断言未删）：`home-page` / `teammates-page-no-teacher` 里「添加第一位队友」大按钮改为小「+」的 `aria-label` 并断言说明文字不在；`teacher-chat-space-layout` 里 `HeaderSlotProvider` 的正则放宽为允许内嵌新的 provider。
- 运行：`rg` 列出的相关 24 个文件 + `i18n-copy` + `i18n-cjk-ratchet` + `design-tokens` 共 27 个文件 257 条全部通过；`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。没有跑 `npm run verify`、全部测试、构建、浏览器；没有更新 i18n 基线。

需要截图 / 真机看的点：宽屏 1280 日 / 夜的「+」菜单位置（`ActionMenu` 在顶栏触发器下方）、分组标题小「+」的对齐、限制面板；手机 390 的「+」菜单底部弹层；宽屏标题行到对话首行的实际间距。

### S10（Claude Sonnet 子 agent）

分支 `claude/mate-look-s10`（基于 `3b98984`）。队友的长相可以挑，存在名单**之外**的位置；名单文档与旧版本完全一致，旧版本（已发出的安卓 APK、没刷新的网页）不受影响。

第一版把 `look` 写进名单成员，主 agent 审核指出：旧客户端校验名单是严格的，会把带 `look` 的名单判为 damaged 并报同步错误，不符合 `AGENTS.md` 对存储改动的要求。已改成下面的存法（同一分支再提交一次）。

**调查：旧客户端遇到什么（用 `3b98984` 的旧代码路径验证）**
- 旧代码快照放在 `test/legacy/teammatesCloud.ts`、`test/legacy/teammatesSync.ts`（原样复制 `shared/teammatesCloud.ts`、`src/cloud/teammatesSync.ts`，只改了 import 路径）。
- 名单文档里多一个字段（含成员上的 `look`）：旧 `validTeammateRoster` 拒绝（`hasExactKeys`），旧同步下载时抛 `invalid_teammates_document`，本机名单判为 damaged，不再上传。即第一版的问题。
- 新的文档 key `tm:looks`：旧 `parseTeammatesCloudId` 把它当成名为 `looks` 的讨论 head；`pullRoom` 在下载前先问本机有没有这个讨论（`readRoom`），本机没有（讨论 id 都是 `mates-<32 位十六进制>`，且必须是当前名单目标）就直接 return，**不下载、不校验、不报错、不写、不删**。旧客户端也不会往 `tm:looks` 上写。服务端列表接口只按 `tm:` 前缀返回行，不按种类过滤；`indexableTeammatesDocument` 对非 segment 文档返回 null，也不受影响。
- 注意：测试替身里的 `readRoom` 必须像真机一样对未知讨论返回 null（真机 `useTeammatesSync.readRoom`），否则会误报；`test/mate-look-legacy-compat.test.ts` 里已按真机语义写。

**做法**
- 名单 `tm:roster` 保持旧格式：`TeammateMember` 没有 `look`，`validTeammateRoster`、`salvageTeammateRoster`、`addRosterMember`、`updateRosterMember`、`memberProfile` 与 `3b98984` 完全一致（第一版的这些改动已撤销）。
- 本机：按账号隔离的单独 key `teammate-looks-v1`（`ACCOUNT_LOCAL_STORAGE_KEYS.teammateLooks`），内容 `{ looks: { [成员 id]: MateLook }, updatedAt }`。`src/teammates/rosterStorage.ts` 新增 `readMateLooks` / `saveMateLooks` / `saveMateLook`；`saveRoster` 时把已不在名单里的成员的长相清掉（成员删除、云端同步删成员都经过它）。
- 云端：新文档 `tm:looks`（`kind: "teammates-looks"`，`looks`、`looksUpdatedAt`），在 `shared/teammatesCloud.ts` 严格校验（键为队友 id，值为合法长相，不许多余字段）。`syncTeammates` 在名单之后同步它：与名单相同的「较新一侧获胜」，只上传当前队友的长相；本机没挑过、云端也没有时不建文档。`looksLocal` / `applyLooks` 是可选依赖，没有就跳过。**无数据库迁移**（同一张 `study_conversations` 表、同一个接口，行 id 不同）。
- 读取：`memberLook(member, looks?)` 按成员 id 合并；没有就按 id 生成；存下的发型不属于该性别时换成该性别的生成发型。`SpeakerBadge` 从登记表 `storedLooks.ts` 读（`readMateLooks` / `saveMateLooks` 时更新，`readRosterState` 会触发读取），所以 `TeammatesPage` / `TeammateChat` / `RoomsPane` / `RoomView` 里自己队友的头像不用改调用处。老师不变。
- 编辑界面：`MateLookPicker`（大头像、五项左右切换、随机，按钮 44px，文案 `src/copy/mateLook.ts` 中英两份）。`TeammateMemberEditor` 保存名单后再 `saveMateLook` 写长相（账号取最近读过名单的那个，因为 `TeammatesPage` 不传 ownerId，而本批不许改它）。

**与清单差异**：添加队友时直接挑长相未做（`AddTeammate` 在 `TeammatesPage.tsx`，S9 在改）。现在添加后队友按 id 生成长相，在「编辑」里改。S9 合并后可在 `AddTeammate` 放 `<MateLookPicker>`，创建后调用 `saveMateLook(新成员 id, look)`。联机房间里别人的队友不带长相，仍按 id 生成。

**安卓影响**：打包进 APK 的是同一份网页代码。新增一个 localStorage key（只被新代码读）和一个云端 `tm:looks` 行；名单文档、登录、CSP、cookie、service worker、第三方域名都没动。旧 APK / 旧网页：不读不写 `tm:looks`，名单同步照旧（已用旧代码路径测试证明）。发布前仍需在网页和安卓两边各验证一次名单与长相同步。

**测试**
- `test/mate-look-legacy-compat.test.ts` 4 条（旧代码路径）：旧同步对 `tm:looks` 不下载、不写、不报错；新版写的名单文档能通过旧校验且不含 `look`；旧版改名单后重传，不动 `tm:looks`，新版仍保留长相、新设备仍能取到；旧版名单到新版不产生长相上传。
- `test/mate-look-stored.test.ts` 10 条：长相校验、名单不含长相、`memberLook` 合并与性别修正、长相表校验与清理、切换与随机、头像读存下的长相、picker 的 aria-label 与按钮回调、编辑器渲染、本机存储（按账号、保存、成员删除时清掉、损坏时当作没有）、`tm:looks` 文档校验。
- `test/teammates-cloud-sync.test.ts` 新增 1 条（长相走自己的文档，较新者获胜，非队友长相不上传，没挑过不建文档）。
- 相关 26 个文件逐个通过；`typecheck:app` / `tests` / `cloudflare` 通过；`git diff --check` 通过。未跑 `npm run verify`、全部测试、构建、浏览器；未更新 i18n 基线。需要真机 / 截图看的点：编辑页 390px 下 picker 排版、日 / 夜配色。

### S11 添加时挑长相（Claude Sonnet 子 agent）

分支 `claude/mate-look-s11`（基于 `72e6a88`）。只改网页前端；名单格式、`tm:looks` 云端协议、存储 key 都没动。**安卓影响**：无登录 / 会话 / CSP / 存储结构 / 外部脚本改动，网页 UI 随下次打包进 APK。

做了什么
- `AddTeammate`（现在 `export`）里放了 `MateLookPicker`。新成员的 id 在保存前不存在，所以用临时种子（`newMateId([])`）按当前性别算出默认长相；「随机」性别在表单打开时就先掷定（`randomGender()`），预览与创建出的队友性别一致。性别切换时用 `resolveMateLook(种子, 性别, 已挑长相)`，不属于该性别的发型自动换成该性别的生成发型，其余部分保留。
- 创建时 `onAdd(name, 实际性别, 长相)`；新增 `rosterStorage.addTeammateWithLook(ownerId, name, gender, look)`：加成员、存名单、再用真实 id `saveMateLook`。没动长相也保存当前预览那张，所以添加前后看到的一样。
- 去掉隐式账号：`saveMateLook(memberId, look, ownerId)` 的 `ownerId` 改为必传，删除 `currentOwner`（「最近读过名单的账号」）。`TeammateMemberEditor` 新增必传 `ownerId`，`TeammatesPage` 传入已有的 `ownerId`。

测试
- `test/mate-look-stored.test.ts` 新增 2 条：添加时挑的长相创建后就是该队友的长相、两个账号互不串、名单文档不含 `look`、性别切换修正发型；添加表单渲染了长相选择器。编辑器用例补 `ownerId`。
- 逐个运行：mate-look-stored 12、mate-look-legacy-compat 4、teammates-cloud-sync 6、home-page 36、teammates-page-no-teacher 5、i18n-copy 5、i18n-cjk-ratchet 3、design-tokens 13，全部通过；`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。未跑 `npm run verify`、全部测试、构建、浏览器；未更新 i18n 基线。
- 风险 / 需看的点：添加页 390px 下选择器排版（复用编辑页样式，页面有 `margin-top: 8vh`）、日 / 夜配色；添加表单没有新增文案键（复用 `mateLookCopy`）。

### S9–S11 主 agent 审核与截图验收（2026-11-07，用户：截图后直接合并）

- S10 第一版把 `look` 放进名单成员，旧版本（含已发出的安卓 APK）校验名单会失败、名单同步报错；主 agent 退回重做为长相单独存（本机 `teammate-looks-v1`、云端 `tm:looks`），名单格式不变。主 agent 核对旧版 `syncTeammates`：`tm:looks` 被当成名为 looks 的讨论，本机没有就直接返回，不下载、不写、不报错；`test/mate-look-legacy-compat.test.ts` 用旧代码快照覆盖。S11 把挑长相接进添加队友表单，长相保存改为必传账号。
- 主 agent 收尾：`ActionMenu` 新增 `align="start"`，宽屏「+」菜单左缘对齐按钮（原来右对齐，左偏 56px 盖住老师行）；气泡视图滚动区顶部内边距 14px → 4px，宽屏老师标题行到第一条气泡 12px。
- 截图驱动 `test/browser/home-create-driver.ts`：最终 12 个场景全部通过——宽屏无「退出」、标题行 44px、左栏无说明段、小「+」44px 并与标题对齐；「+」菜单三项、添加队友（含长相选择）；手机底部菜单、goBack 回列表（push）；手机老师窗格「+」仍换话题、「…」有换个话题；免费账号达上限点添加才弹「更多队友需要 Pro」、群聊弹「群聊需要 Pro」。主 agent 看过截图（含添加队友页日 / 夜）。
- 单元测试：S9 27 个文件 257 条、S10 / S11 相关文件全部通过；合并后复跑 `home-page`(36)、`mate-look-stored`(12)、`mate-look-legacy-compat`、`teammates-cloud-sync`、`action-menu`、`teacher-bubbles`、`design-tokens`、`app-shell-nav-a11y`、i18n 两项通过；`typecheck:app`、`typecheck:cloudflare` 通过。未跑完整 verify、未真机。
- 发布前需真机：安卓 APK（旧版）与新网页之间的名单同步、长相同步；手机「+」底部菜单与限制弹窗。
