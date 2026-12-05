# 一个老师：讲题、聊天、复习都并进老师（ROADMAP F18）

> 2026-10-24 用户：
>
> - 讲题检查功能闲置很久，前端堆在一起、用起来不方便。
> - 讲题检查**移出侧栏一级导航**：同意。
> - 第二步要「融合」：做题页是老师，队友页里的老师也是老师，但两处显示不一样，要想办法合并。
> - **三步都写进清单，按批做**。Claude 额度用完后由 grokbot 或 Codex 接着做。他们可能写废话、写术语，计划要防住（见 §0）。
>
> - **10-24 晚改计划**：用户验收 U1–U3、U8 后指出，想要的是「讲题检查变成老师自己会用的技能」，不是把功能挪进做题页。第二步因此改写：原 U5（一排四种方式）、U6（讲题结果放进对话）作废，换成新的 U5（讲题技能·服务端）、U6（讲题技能·前端）；见 D-2、D-10、D-11。
>
> 基线 `main ee4442ab`。本计划只改前端；服务端、计费、数据格式都不改（U10 例外，只加一种按钮类型，见 U10）。
> 与「老师工具化（轨 B）」（`docs/TEACHER_TOOLS_PLAN.md`，随轨 B 第 1 个 PR 合进 `main`）是两件事。依赖关系见 §4。

## 0. 先读：给执行者的写作规则

Claude、Codex、grokbot 都按这一节写。审核时，不符合这一节的改动会被退回。

### 0.1 界面上的字

- 写学生能听懂的话：短、具体、口语。按钮最多 6 个字，提示最多 20 个字。
- 叫法固定，不换说法：

  | 用这个 | 不用 |
  |---|---|
  | 老师 | AI、AI 助手、模型、机器人 |
  | 队友 | 同学 AI、智能体、bot |
  | 引导做题、我来讲、查找错题、聊天 | guide、explain、讲题检查、批改模式 |
  | 复习、书架、存进书本、错题 | 回顾、知识库、收藏 |
  | 使用额度 | 点数、积分、token、配额 |

- 不新造这类词：赋能、闭环、抓手、链路、心智、沉浸式、一站式、无缝、全方位、体验升级、智能分析。已有的功能名（如「深度思考」）照用。
- 不把内部名字给学生看：mode、session、token、tool、prompt、JSON、错误代码、英文字段名。
- 例子：
  - 好：「老师看了你的讲解，第 2 句符号写反了。」
  - 坏：「AI 已完成对您讲解内容的智能分析，请查看详细反馈。」
- 中英两份，规则见 `AGENTS.md`「界面文案」。英文也一样短，不写营销腔。

### 0.2 文档、实施记录、提交信息、PR 描述

- 只写事实：做了什么、改了哪些文件、跑了哪条命令、结果数字、和计划哪里不一样、还剩什么风险。
- 不写评价词：显著、全面、完美、极大提升、优雅、彻底。不写过程感想，不把计划原文抄一遍。
- 一条一行。每批实施记录不超过 15 行。
- 文件、函数、命令用反引号。内部名字第一次出现时，后面用括号写一句人话。
- 没做的、没验证的要直说「没做」「没验证」，不能写成「已完成」。
- 提交信息格式：`老师合一 U2：讲题结果只显示一次结论，追问框常驻`。中文，不加署名行。
- 实施记录的例子：
  - 好：「`ExplainPage.tsx` 去掉『结论』块，得分和结论只在顶部显示一次。`test/explain-page.test.tsx` 12/12。」
  - 坏：「全面优化了讲题反馈的信息架构，显著提升了用户体验。」

### 0.3 代码

- 先读 `AGENTS.md`。新代码用 TypeScript；文案进 `src/copy/`；不往 `src/App.tsx` 里堆。
- 只跑本批点名的测试和类型检查，不跑 `npm run verify`、不跑全部 `test/*`、不构建。
- 截图要先问用户，用户同意一次只管一次（见 §5 截图）。
- 只做本批写的事。发现别的问题，在实施记录里写一行「另发现：…」，不顺手改。
- 推送非 `main` 分支，不推 `main`，不合并 PR。

## 1. 现在是什么样（2026-10-24 截图核实）

截图用 1280 / 390 × 日 / 夜，假账号、假数据，没调真模型，页面无报错、无外部请求。截图脚本见 §5。

### 1.1 同一个老师，五个地方，三种样子

| 地方 | 样子 | 老师头像和名字 |
|---|---|---|
| 做题（`/`） | 纸面样式（`WorkingLineTranscript`，没有气泡的一条对话线） | 没有 |
| 聊天（`/chat`） | 纸面样式 | 没有 |
| 讲题检查（`/explain`） | 表单 + 批注 + 四个折叠块 | 没有 |
| 队友页的「老师」 | 聊天气泡（`TeammateChat`），一条长对话，走队友的后台通道 | 有 |
| 做题页的「队友」频道、队友群、联机房间 | 聊天气泡 | 有 |

老师的人设（名字、性格）只有一份（`src/teammates/teacherProfile.ts`），四处请求都带上了；只是显示不一样。

### 1.2 讲题检查

- 侧栏一级导航第 2 位。只开放给 Pro，Free 看到的是一个锁。
- 入口有 6 处：侧栏、复习页顶部（打开空白题）、复习列表的「…」、复习播放器、做完题的结束页、书架错题卡。
- 结束页的按钮叫「讲给我听」，意思反了：点进去是学生讲给老师听。
- 出结果后：
  - 最重要的结论（得分、哪里错了）默认收在「查看完整反馈」里；
  - 展开后，结论显示两遍：得分那一行一次，「结论」块又一次；
  - 追问输入框收在「继续追问」里；
  - 展开后主区域有 28 个能点的东西，同时有两个黑色主按钮；
  - 「接着说」有四种：补充讲解、重讲这一段、就这点追问、继续追问。
- 没出结果前的输入页还算干净，问题集中在出结果之后。

### 1.3 复习

- 点「开始今天的 5 项」，错题会跳到做题页，**侧栏高亮从「复习」变成「做题」**。
- 做题页顶上先叠了四层：保存提示、「第 1/5 项」和两个按钮、一个单独的「检查我的讲解」，然后才是题目。
- 复习页顶部的「讲题检查」打开的是空白题，和复习无关。
- 「已掌握」列表全部展开，越积越长。

## 2. 要做成什么样

### 2.1 一个老师

- 侧栏第一项是老师。学生在这里做题、聊天；讲题检查、分析薄弱点、生成卡片和练习、提复习，都是老师在辅导中自己调用的技能，学生不用找按钮。
- 老师在哪里说话，都是同一个头像、同一个名字、同一个颜色。
- 版式按「几个人在说话」分：
  - **只有我和老师**：纸面样式。对话顶部显示老师头像和名字，老师每段回复开头有一个小头像和名字。
  - **有队友或别的同学**（队友群、联机房间、做题页的队友频道）：聊天气泡，因为要分清是谁在说。老师在气泡里也用同一个头像和颜色。
- 队友页只放队友，不再有和老师的单独对话；和老师单独说话就去老师页。队友群里照样可以加老师、@老师（D-5）。

### 2.2 讲题检查是老师的技能

- 学生在引导做题或聊天里讲了自己的思路，老师判断值得细看，就自己做一次讲题检查。学生不用找按钮，也不用知道有这个功能。
- 老师也可以主动说「你把思路讲一遍给我听」，学生讲完，老师自己检查。
- 检查结果直接画在学生那条消息上（波浪线和编号），旁边列出每条批注；老师接着用人话说哪一步错了、下一步怎么想。
- 首页的「我来讲」按钮保留，变成快捷方式：点了以后输入框提示「把你的思路讲给老师听…」，发出去的消息会让老师一定做一次检查。不再跳到单独的讲题页。
- 单独的讲题页 `/explain` 暂时保留，旧链接和历史记录照常能打开；技能稳定后再决定是否下线。

### 2.3 复习

- 复习时侧栏一直高亮「复习」。
- 错题重做和「我来讲」都在老师页里进行，顶部只有一行：「复习 2/5 · 暂停 · 跳过」。
- 卡片在复习页里直接翻，不跳页（现状如此，保持）。
- 有到期复习时，老师页的空白状态里，老师先说一句「今天有 5 项该复习了」，下面放一个「开始复习」按钮。这一句由页面直接显示，不调模型、不扣额度。

## 3. 决定

| 编号 | 问题 | 决定 | 状态 |
|---|---|---|---|
| D-1 | 讲题检查移出侧栏一级导航 | 移出，`/explain` 地址保留 | 用户已同意（10-24） |
| D-2 | 讲题怎么并进老师 | 讲题检查做成老师的技能（轨 B 的工具之一），在引导做题和聊天里由老师自己调用，见 §2.2。原「一排四种方式」作废 | 用户 10-24 晚明确：要做成老师会调用的技能 |
| D-3 | 侧栏最终样子 | **老师 / 队友 / 复习 / 书架 / 我的**（5 项，队友在老师下面、复习上面）。「做题」改名「老师」，「聊天」并进老师页，`/chat` 地址保留 | 用户已确认（10-24，并定了顺序） |
| D-4 | 各入口的叫法 | 统一叫「我来讲」，包括结束页（现在的「讲给我听」）、复习页、书架错题卡 | 主 agent 定 |
| D-5 | 队友页的「老师」 | 队友页列表里去掉「老师」这一项，只保留队友。其他都不变：建群时仍可勾选加入老师，群里仍可 @老师，队友和老师的两人对话、联机房间里的老师都照旧。以前和老师的那条单独对话不删、不搬，队友页不留任何入口（队友页的对话不进「全部记录」，所以学生之后看不到这条对话，数据仍在） | 用户已确认（10-24，选了不留入口） |
| D-6 | 显示规则 | 见 §2.1：只有我和老师用纸面样式，多人用气泡；老师头像、名字、颜色处处一样 | 主 agent 定 |
| D-7 | Free 账号的「我来讲」 | 按钮照常能用：Free 发出的讲解是一条普通消息，老师照常听、照常回应，只是没有逐句批注。按钮下面那行「逐句批注是 Pro 功能」保留（U1 已做）。不弹窗，不报错，不卡住 | 主 agent 定，用户 10-24 同意 |
| D-8 | 服务端 | 第一步（U1–U4、U7、U8）不改服务端。讲题技能（U5）在服务端新加一个老师工具，复用现有讲题提示词和反馈格式；独立讲题页的回合与计费不变 | 主 agent 定 |
| D-9 | 历史记录 | 保留。每道题、每次聊天仍是单独一条记录；「老师长期记得你」靠记忆和学习档案，不靠一条无限长的对话 | 主 agent 建议，用户 10-24 同意 |
| D-10 | 讲题技能要不要先问学生 | **不问，直接做**。它在看学生刚说的话，先问会打断；按实际字数扣使用额度，和现在讲题一样。每次回答最多做 1 次 | 用户 10-24 同意 |
| D-11 | Free 账号 | 不提供讲题技能。老师照常听、照常回应；只有学生主动问起逐句批注时，才说一句「这是 Pro 功能」，整段对话最多一次 | 用户 10-24 同意 |

## 4. 分批与分工

执行者开工前，在下表填上自己的名字和分支，和代码放在同一个 PR 里。一批只由一个执行者做。

| 批 | 内容 | 依赖 | 能否并行 | 执行者 | 分支 |
|---|---|---|---|---|---|
| U1 | 讲题移出一级导航，入口统一叫「我来讲」 | — | 可与 U2、U3、U8 并行 | grokbot | `cursor/f18-u1-wo-lai-jiang-f932` |
| U2 | 讲题结果页整理 | — | 可与 U1、U3、U8 并行 | grokbot | `cursor/f18-u2-explain-result` |
| U3 | 复习页整理，复习时侧栏保持「复习」 | — | 可与 U1、U2、U8 并行 | grokbot | `cursor/f18-u3-review-nav` |
| U4 | 老师头像、名字处处一样 | 轨 B 第 4 批（前端）已合 | — | grokbot | `cursor/teacher-unify-u4-byline-7baa` |
| U5 | 讲题技能·服务端 | 轨 B（#190）已合 | 可与 U4、U7 并行 | Claude（sonnet 子 agent） | `claude/teacher-unify-u5-explain-skill` |
| U6 | 讲题技能·前端 | U5 | — | Claude（sonnet 子 agent） | `claude/teacher-unify-u6-explain-client` |
| U7 | 聊天并进老师页，侧栏变 5 项 | U1 | 可与 U4、U5 并行 | Claude（sonnet 子 agent） | `claude/teacher-unify-u7-nav` |
| U8 | 队友页去掉「老师」这一项 | — | 可与 U1、U2、U3 并行 | grokbot | `cursor/f18-u8-teammates-no-teacher` |
| U9 | 复习不跳页 | U3、U6、轨 B 第 2 批已合 | — | grokbot | `cursor/teacher-unify-u9-review-no-jump-19ab` |
| U10 | 老师开场提复习 | U9 | — | grokbot | `cursor/teacher-unify-u10-open-review-81e3` |

- 并行的批改的是不同文件。三批都可能碰 `test/fixtures/cjk-literal-baseline.json`（i18n 基线）：只有删掉代码里的中文时才更新它；后合并的那批在合并前重跑一次 `npm run i18n:baseline`，并在 PR 里写明。
- 每批完成后：在 §7 对应位置写实施记录；更新 `docs/ROADMAP.md` 的 F18 状态。

## 5. 每批的内容

每批都写了：做什么、改哪些文件（预期，先 `rg` 核对）、规则、怎样算做完、测试命令。

**截图**：`test/browser/teacher-ui-audit-driver.ts`（本计划一起提交）。截图前先问用户；同意后运行：

```bash
node --experimental-strip-types test/browser/teacher-ui-audit-driver.ts
# 截图在 /tmp/studywam-teacher-ui/，可用 STUDYWAM_TEACHER_UI_OUTPUT 改目录
```

它起一个只在本机的完整应用（端口 5231，假账号、假数据、假回复），截 1280 / 390 × 日 / 夜的：侧栏、讲题输入、讲题结果（展开后逐屏）、复习页、开始复习后的页面。每批改了哪个页面，就在 PR 里附对应截图的说明（截图文件不提交）。

### U1 讲题移出一级导航，入口统一叫「我来讲」

做什么：
1. `src/app/routeConfig.ts`：`explain` 的 `navigation` 改成 `"hidden"`。`/explain` 照常能打开，打开时侧栏高亮第一项（`primaryTabForRoute` 对隐藏路由已返回默认项，核对即可）。
2. 做题页首页的方式按钮（`src/solve/HomeComposer.tsx` 的 `askModes`，现在是「引导做题 / 查找错题」）加第三个「我来讲」：
   - 有权益：跳到 `/explain`，带上当前科目；输入框里已经写的题目文字放进讲题的题目栏。
   - Free：按 D-7，不跳转，在按钮下方显示一行说明和「看看方案」链接。
3. 所有入口改叫「我来讲」：结束页（`src/copy/paperCompletion.ts` 的 `explain`，现在是「讲给我听」）、书架错题卡（`rg -n "讲题检查" src/copy` 找）。讲题页自己的标题在 U2 改（同一个文件 `paperExplain.ts`，避免冲突），复习页的入口在 U3 改。
4. 文案放进对应的 `src/copy/*.ts`，中英两份。

规则：不删 `/explain` 路由，不改讲题页内部，不改服务端。

做完的标准：
- 侧栏只剩 6 项，没有「讲题检查」；
- `/explain` 能打开；
- 首页有「我来讲」，Pro 能跳过去，Free 留在原页、看到一行说明；
- 全站搜不到「讲题检查」和「讲给我听」这两个界面文字（`rg "讲题检查|讲给我听" src/copy`，管理员页面和注释除外）。

测试：`rg -l "routeConfig|HomeComposer|paperCompletion|paperExplain|shellCopy" test` 找到的文件，加 `test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts`；`npm run typecheck:app`、`npm run typecheck:tests`；`git diff --check`。

### U2 讲题结果页整理

只改 `src/explain/ExplainPage.tsx`、`src/explain/ExplainFeedbackParts.tsx`、`src/explain/ExplainAnnotationPanel.tsx`（如需要）、`src/copy/paperExplain.ts` 和对应 CSS。

做什么：
1. 得分和结论放在批注上方，默认显示，只显示一次。删掉「结论」块（现在和得分行重复）。
2. 「讲对的」「漏掉的」「下一步」放在同一张卡里，是普通列表，不再是四个能收起的块，也不再有「查看完整反馈」。
3. 漏掉的每一条：后面一个小文字按钮「问这一点」（填进追问框，不自动发送）；「存进书本」收进这一条的「…」菜单（用现有 `src/ui/ActionMenu.tsx`）。
4. 「补充讲解」和「重讲这一段」合成一个按钮「再讲一遍」，打开现有的补充输入框。
5. 追问输入框一直显示在底部，不放在「继续追问」里。「标记本题完成」放进页头的「…」菜单（`sessionActions`）。
6. 页面上同时最多一个黑色主按钮：结果页里是「发送」；「存进书本」改成次要样式。
7. 讲题页标题改成「我来讲」：`paperExplainCopy.title`、`pageTitle`（如「数学 · 我来讲」），中英两份。

规则：
- 引用回复、批注、补充记录、复习评分条（`ReviewExplainControls`）都保留，行为不变。
- 存储的反馈格式不变，旧记录打开后按新版式显示。
- `test/browser/selected-reply-driver.ts` 里的 `composer()` 会去点「继续追问」，改完要同步改这个辅助函数（只改定位，不改断言）。

做完的标准：
- 结果页默认能看到得分和结论；结论文字在页面上只出现一次；
- 追问框不用点就在底部；
- 主区域能点的东西从 28 个降到 15 个以内（截图脚本的 `explainExpandedControls` 会数）。

测试：`rg -l "ExplainPage|ExplainFeedbackParts|ExplainAnnotationPanel|paperExplain|explain/feedback" test` 找到的文件，加 i18n 两项；`npm run typecheck:app`、`npm run typecheck:tests`；`git diff --check`。

### U3 复习页整理，复习时侧栏保持「复习」

做什么：
1. 复习进行中（`reviewQueue` 的状态是 active 或 paused），不管当前在哪个页面，侧栏都高亮「复习」。在 `src/app/AppShell.tsx` 的 `PrimaryNavigation` 加一个「复习进行中」参数，从现有复习状态传进来；不要改 `routeConfig.ts` 的路由表。
2. 复习时的重做准备页（`src/solve/RedoPreparation.tsx` 和它上方的复习条 `src/review/ReviewSessionBar.tsx`）：
   - 顶部只留一行：「第 1/5 项」+「暂停」+「跳过」；「本轮已保存到此设备」改成这一行里的小字，或在保存失败时才显示。
   - 单独一行的「检查我的讲解」去掉，改成「开始重做」旁边的次要按钮「我来讲」。
3. 复习页（`src/review/ReviewQueuePage.tsx`）：
   - 顶部去掉「讲题检查」（它打开的是空白题）；保留「书架」「查看报告」。
   - 列表「…」菜单和播放器里的「讲题检查」改叫「我来讲」（`src/copy/review.ts`、`src/copy/paperLibrary.ts`）。
   - 「已掌握」默认收起，只显示「已掌握 2 项」，点开再看。

规则：评分、暂停、跳过、保存成功才往下走的逻辑都不改。

做完的标准：
- 点「开始今天的 N 项」后，侧栏仍高亮「复习」；
- 重做页题目上方只有一行复习条；
- 复习页顶部没有「讲题检查」；
- 「已掌握」默认收起。

测试：`rg -l "ReviewQueuePage|ReviewSessionBar|RedoPreparation|PrimaryNavigation|AppShell|reviewController" test` 找到的文件，加 i18n 两项；`npm run typecheck:app`、`npm run typecheck:tests`；`git diff --check`。

### U4 老师头像、名字处处一样

依赖：轨 B 第 4 批（前端，改 `src/solve/conversationParts.tsx`）已合，避免冲突。

做什么：
1. 新的小组件 `src/teacher/TeacherByline.tsx`：老师头像（`SpeakerBadge`，`id="teacher"`）+ 名字（`useTeacherProfile`）。
2. 放在三处：
   - 做题、聊天、讲题三个页面的对话顶部（科目旁边）；
   - 纸面样式里老师每段回复的开头（`src/ui/WorkingLineTranscript.tsx`），小号；
   - 等待时的状态行：「{名字} 正在想…」，替换现在不带名字的说法（只改老师；队友的照旧）。
3. 老师的颜色：纸面样式里老师回复的强调色，用队友页里 `data-speaker="teacher"` 的同一个颜色变量（`src/teammates/speaker.css`），不新加颜色。

规则：气泡样式（队友页、队友群、联机）不动。名字随人设实时更新。

做完的标准：五个地方截图里，老师的头像、名字、颜色都一样。

测试：`rg -l "WorkingLineTranscript|conversationParts|SpeakerBadge|teacherProfile|statusPhrases" test` 找到的文件，加新组件的测试和 i18n 两项；`npm run typecheck:app`、`npm run typecheck:tests`；`git diff --check`。

### U5 讲题技能·服务端

依赖：轨 B（#190）已合。中等任务，改服务端，PR 里要写清计费怎么算，合并前请用户用 Pro 和 Free 账号各试一遍。

先读：`docs/TEACHER_TOOLS_PLAN.md`（轨 B 的门控、Free 规则、事件）、`cloudflare/api/studentPlan/teacherTools.ts`、`insightTools.ts`、`teacherToolRules.ts`、`cloudflare/api/ai/studyTools.ts`、`toolLoop.ts`、`shared/teacherTools.ts`、`cloudflare/compat/_lib/study-prompts.js`（讲题提示词 `explainPromptFor`）、`src/explain/prompts.ts`（反馈格式 `explainFeedbackInstructionFor`）、`src/explain/feedback.ts`（解析）、`src/explain/annotationModel.ts`（批注校验）。

做什么：
1. 新老师工具 `check_explanation`（学生看不到这个名字）：
   - 参数：可选 `focus`（老师想重点看哪一步，一句话）。检查的对象固定是学生最后一条消息的文字，加上本题题目；不让模型自己传学生原文。
   - 执行：用现有讲题提示词（按科目）+ 现有反馈格式，调一次模型，得到和讲题页一样的 JSON（结论、讲对的、漏掉的、下一步、得分、批注、要记住的一句）。
   - 反馈格式字符串从 `src/explain/prompts.ts` 搬到 `shared/explainFeedbackFormat.ts`，**一个字都不改**，讲题页改成从新位置引入；`src/explain/feedback.ts` 的解析如需服务端用，同样搬进 `shared/` 并保留原导出。
   - 给模型的结果（forModel）只给精简版：结论、漏掉的（最多 3 条）、下一步、得分。
2. 门控：只在 `teacherToolsApplyToMode` 允许的回合（引导做题、聊天）、单人老师回合、账号 `features.explain === true` 时提供；全免费模式照现有规则。Free 不提供（D-11），已有的 locked 规则里加一句关于逐句批注的说法。
3. 不问直接做（D-10），每次回答最多 1 次。和轨 B 的「每答最多 1 次扣点」共用 `createChargeBudget()`。
4. 计费：这次模型调用的用量**并进本轮回答的用量一起结算**，不另开扣费通道；本轮预留的额度要留出这次调用的空间（看 `deepseek-billing.js`、`idempotentTokenBillingRpc.ts` 现在怎么预留和结算）。失败或超时：不扣这一次，返回 `rejected: "unavailable"`，老师照常讲。
5. 「我来讲」快捷方式：学习回合请求新加可选字段 `explainRequested: true`（`shared/studyTurn.ts` 登记，并加进 `test/study-turn-matrix.test.ts` 的字段清单）。有权益时，服务端在第一次调模型前先执行一次检查（照 #190 的「预执行」做法），再让老师接着讲；没权益时忽略这个字段。
6. 事件：
   - 状态：`teacherTool` 加一种 `kind: "explain"`，学生看到「老师在看你的思路…」；
   - 结果：新事件 `explainCheck`，内容是完整反馈 JSON，对应学生最后一条消息。和其他老师事件一样，格式不对就跳过，不让回答失败。
7. 规则（英文提示词，放进 `teacherToolRules.ts`）：学生讲了自己的解题思路、而且不是一句话时才用；不要对「我不会」这类话用；拿到结果后用人话讲最早出错的那一步，不要把整份反馈念一遍；不提工具名和错误代码。

不改：独立讲题页的回合、提示词、计费；额度数字和价格。

做完的标准：
- Pro 账号在引导做题里讲一段带错的思路，老师自己做检查，`explainCheck` 事件发出，老师接着讲错在哪；
- 带 `explainRequested` 时一定检查一次；
- Free 账号没有这个工具，带 `explainRequested` 也不检查，回答正常；
- 讲题回合不提供；
- 检查失败时回答照常完成，不扣这一次；
- 用量并进本轮结算，有测试证明没有被扣两次。

测试：新 `test/teacher-explain-skill.test.ts`；轨 B 的 `test/teacher-insight-tools.test.ts`、`teacher-offer.test.ts`、`teacher-tool-events.test.ts`、`study-stream-wire.test.ts`、`study-turn-matrix.test.ts`；`rg -l "explain/prompts|explain/feedback|annotationModel|deepseek-billing|tokenBilling" test` 找到的文件；`npm run typecheck:cloudflare`、`npm run typecheck:app`、`npm run typecheck:tests`；`git diff --check`。

### U6 讲题技能·前端

依赖 U5。

做什么：
1. 收到 `explainCheck` 事件后，把结果挂到学生最后一条消息上：
   - 批注直接画在这条消息的文字上（波浪线、编号），批注列表电脑上放右边、手机上放在消息下面。复用 `src/explain/ExplainAnnotationPanel.tsx` 的标注部分和 `annotationModel.ts` 的校验；位置对不上的批注照现有规则丢掉，不显示半截。
   - 得分和一句结论用小字显示在批注列表顶上。
2. 等待时显示「老师在看你的思路…」（`src/copy/teacherTools.ts`，中英两份）。
3. 存储：结果作为学生消息上的一个可选字段（如 `explainCheck`）存进本机历史；云端对话的字段白名单 `shared/conversationCloud.ts` 同步加上，否则换设备会丢。旧记录没有这个字段，照常显示。
4. 首页「我来讲」按钮（U1 做的）改成快捷方式：不再跳到 `/explain`，而是留在当前页，输入框提示变成「把你的思路讲给老师听…」，发出的那一条带 `explainRequested: true`。Free 也能发，按 D-7。
5. 结束页、复习页、书架错题卡上的「我来讲」：本批不改，仍然打开讲题页。等技能稳定后另开一批再决定。

做完的标准：Pro 账号在引导做题里讲一段思路，看到「老师在看你的思路…」，然后这条消息上出现批注，老师接着讲；刷新页面、换设备后批注还在；Free 账号点「我来讲」能发消息，没有批注，不报错。

测试：新 `test/teacher-explain-skill-client.test.ts`；`rg -l "ExplainAnnotationPanel|annotationModel|WorkingLineTranscript|conversationCloud|HomeComposer|teacherTurn" test` 找到的文件；i18n 两项；`npm run typecheck:app`、`npm run typecheck:tests`；`git diff --check`。截图先问用户。

### U7 聊天并进老师页，侧栏变 5 项

依赖 U1。D-3 用户已确认。

做什么：
1. 侧栏去掉「聊天」，「做题」改名「老师」（图标可用老师头像）。侧栏变成：**老师 / 队友 / 复习 / 书架 / 我的**（顺序是用户定的，`src/app/routeConfig.ts` 里按这个顺序排）。
2. `/chat` 地址保留，聊天页照常打开，侧栏高亮「老师」。从老师页去聊天，用做题页现有的「聊天」按钮。
3. 书架里的书本学习（从书架打开、带书本的聊天）入口和行为不变。
4. 「最近」列表和「全部记录」里的聊天记录照常能打开。

规则：聊天记录格式不变；安卓 App 打包进去的是同一份网页，要写「安卓影响」（只改导航，不涉及登录和存储）。

做完的标准：侧栏 5 项；旧的 `/chat` 链接、历史里的聊天、书本学习聊天都能打开。

测试：`rg -l "routeConfig|AppShell|ChatPage|ChatRoute|RouteContent|navigation" test` 找到的文件，加 i18n 两项；`npm run typecheck:app`、`npm run typecheck:tests`；`git diff --check`。

### U8 队友页去掉「老师」这一项

D-5 用户已确认。不依赖其他批。只改 `src/teammates/TeammatesPage.tsx`（必要时加 `src/teammates/teammateConversation.ts`）和对应 copy。

做什么：
1. 队友页左边列表里去掉「老师」这一行（现在是第一行，`ConversationRow` 的 `target: "teacher"`）。
2. 打开队友页时，默认打开第一个队友群或第一个队友；一个队友都没有时，显示现有的「还没有队友」空状态和「添加队友」按钮。现在「找不到对象就回到老师」的地方（`TeammatesPage.tsx` 里 `setPane({ kind: "chat", target: "teacher" })` 和初始值），改成同样的规则。
3. 旧链接 `/teammates?with=teacher`：按第 2 条打开，不报错。
4. 页面说明文字里如果写了「老师一直在」之类的话，改掉（`src/copy/teammatesPage.ts`，中英两份）。

不变的（用户原话：「仅仅只是从队友中移除，其他没有任何变化」）：
- 建群、改群时「加入老师」的勾选；
- 群里 @老师、老师在群里发言；
- 队友和老师的两人对话（列表里「他们私下聊的」）；
- 联机房间里的老师；
- 老师的人设设置（在设置页 `#teacher`）；
- 以前和老师的单独对话记录不删、不搬，`teammateConversation.ts` 的存储不改。

做完的标准：队友页列表里没有「老师」；有队友的账号打开队友页看到第一个队友或群；没有队友的账号看到空状态；建群时仍能勾「加入老师」，群里仍能 @老师。

测试：`rg -l "TeammatesPage|teammateConversation|rosterTargets|teammatesPage" test` 找到的文件，加 i18n 两项；`npm run typecheck:app`、`npm run typecheck:tests`；`git diff --check`。

### U9 复习不跳页

依赖 U3、U6、轨 B 第 2 批已合。

做什么：
1. 复习中的错题重做在老师页里进行，顶部是同一行复习条（U3 已做）：「复习 2/5 · 暂停 · 跳过」。学生在重做里讲思路时，由讲题技能（U5、U6）检查，不再跳到讲题页。
2. 评分后直接出下一项：下一项是错题就留在老师页，是卡片就回复习页翻卡。
3. 本轮结束后回到复习页的完成状态（现有）。

规则：复习的评分、记录、恢复逻辑（`src/review/reviewController.ts`、`useReviewExplainBridge.ts`）不改，只改页面怎么显示和跳转。

做完的标准：做完一轮 5 项（3 道错题 + 2 张卡片），全程侧栏高亮「复习」，错题之间不经过复习列表页。

测试：`rg -l "reviewController|useReviewExplainBridge|ReviewExplainControls|ReviewQueuePage|RedoPreparation" test` 找到的文件；`npm run typecheck:app`、`npm run typecheck:tests`；`git diff --check`。

### U10 老师开场提复习

依赖 U9。

做什么：
1. 老师页还没开始对话时，如果有到期复习（侧栏红点的同一个数），老师先说一句「今天有 5 项该复习了」，下面一个按钮「开始复习」。这是页面直接显示的，不调模型、不扣额度。
2. 对话里，老师用轨 B 的「到期复习」查询提到复习时，回复下面出现「开始复习」按钮：在轨 B 的后续按钮里加一种 `open_review`（服务端 `cloudflare/api/ai/studyTools.ts` 发，前端由轨 B 第 4 批写的按钮组件显示，先 `rg -n "open_shelf" src` 找到它）。

规则：复习被锁（套餐不含）时两处都不显示。Free 能复习的照常显示。老师规则（`teacherToolRules.ts`）里加一句：查到有到期复习、而且和当前内容相关时，可以问学生要不要现在复习几道；学生没回应就不再提。

做完的标准：有到期复习的账号打开老师页能看到这句话和按钮，点了开始复习；没有到期的不显示。

测试：轨 B 的 `test/teacher-insight-tools.test.ts` 与前端按钮测试，加 `rg -l "reviewDueCount|ChatPage|SolvePage" test` 找到的文件；`npm run typecheck:app`、`npm run typecheck:cloudflare`、`npm run typecheck:tests`；`git diff --check`。

## 6. 不做

- 不改服务端的讲题回合、计费、额度、价格。
- 不改历史记录、错题、卡片、讲题记录的存储格式，不做数据迁移。
- 不改队友群、联机房间的样子。
- 不删 `/explain`、`/chat` 地址。
- 不下线做题页的「队友」频道。

## 7. 发布与安卓

- 每批都是前端改动，合并即上线（推 `main` 自动部署）。U7（侧栏）、U8（队友页）改导航，合并前请用户在网页上看一遍。
- 安卓：网页代码打包进 APK，要等下一次打包。本计划不涉及登录、存储、CSP、第三方域名，各批 PR 里写一行「安卓影响：只改页面，下次打包生效」即可。
- 真机要看：390 宽度下的输入框位置、消息上的批注会不会挤、侧栏 5 项的抽屉。

## 8. 实施记录

### U1 实施记录

- 执行者 grokbot，分支 `cursor/f18-u1-wo-lai-jiang-f932`。
- `routeConfig.ts`：`explain.navigation` 改为 `"hidden"`。`/explain` 仍在路由表。`primaryTabForRoute("explain")` 回到默认项「做题」。
- `HomeComposer.tsx` 加「我来讲」。有权益时 `openExplainFromHome` 打开 `/explain`，输入框文字写入讲题题目栏（`setProblem`）；科目沿用当前选择，不写进地址。Free 不跳转，按钮带锁，点后显示「逐句批注是 Pro 功能」和「看看方案」。
- 入口文案改为「我来讲」：`paperCompletion.ts` 的 `explain`（原「讲给我听」）和介绍条标题；`notebooks.ts` 错题卡按钮；`shell.ts` 的 `routes.explain`（桌面标题）。
- 本批未改 `ExplainPage`、`paperExplain.ts`（U2）和服务端。没把首页图片带进讲题页。复习页文案来自已合并的 U3。
- `rg "讲题检查|讲给我听" src/copy` 仍命中 `paperExplain.ts`（U2），以及 `help.ts`、`subscription.ts`、`history.ts` 的说明句。`status.ts` 只有注释。`review.ts`、`paperLibrary.ts` 已由 U3 改成「我来讲」。
- 合入当前 main 后点名单元测试 93/93。`npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check` 通过。未跑 `test/browser/help-driver.ts` 和 `test/browser/paper-explain.tsx`（会开浏览器）。未跑完整 verify。未截图。
- 安卓影响：只改页面，下次打包生效。未做安卓真机。
- 2026-10-24 合入当前 main（#191 U3、#190 老师工具、#195 无限云端历史）。复习页不再调用 `openExplainBlank`（U3）；首页「我来讲」仍走 `openExplainFromHome`。

### U2 实施记录

- 执行者 grokbot，分支 `cursor/f18-u2-explain-result`。
- `ExplainPage.tsx`：得分和结论文字在批注上方只渲染一次；讲对的、漏掉的、下一步合成一张卡；追问框移到结果区底部。
- 「问这一点」只填追问框。「存进书本」放进该条的 `ActionMenu`。「补充讲解」和「重讲这一段」合成「再讲一遍」，仍打开补充输入框。
- 「标记本题完成」放进页头「…」。`ActiveSessionMenu` 新增 `pageActions` 才接得进去；做题页的 `renderExtraActions` 仍不转发。
- 结果区黑色主按钮只留追问「发送」；整份讲解的「存进书本」和「再讲一遍」改为 `msc-btn-secondary`。
- `paperExplain.ts`：`title` / `pageTitle` 改为「我来讲」。
- 存储格式未改。批注、引用回复、补充记录、`ReviewExplainControls` 未改行为。
- 另发现：`combined-driver`、`teaching-reply-5b/5cd`、`a4-app-driver`、`background-recovery-driver` 仍会点已删除的 `details`。本批只改了 `selected-reply-driver.ts` 的 `composer()`，并让初次反馈在没有「查看完整反馈」时跳过展开。
- 另发现：复习评分条的「记录并继续」，以及展开题目后的「按新题重新检查」，仍是黑色主按钮。不在本批文件里，没改。
- 变基到当前 main 后，计划里的 `rg` 单元测试（不含浏览器脚本）加 `test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts`，21 个文件 184/184。`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。没跑截图，主区域可点数量没在浏览器里数。没跑 `npm run verify`。安卓影响：只改页面，下次打包生效。
- 2026-10-24 变基到当前 main（含已合并的 #192 U1、#191 U3、#190 老师工具、#195 无限云端历史）。结果页改动与这几批代码不重叠。首页「我来讲」和复习条保持 main 的行为。

### U3 实施记录

- 执行者 grokbot，分支 `cursor/f18-u3-review-nav`。
- `PrimaryNavigation` 增加 `reviewActive`。`reviewQueue.snapshot.phase` 为 active 或 paused 时，侧栏和抽屉高亮「复习」。`routeConfig.ts` 未改。
- `ReviewSessionBar` 按钮改为「暂停」「跳过」。保存成功或保存中的字放进这一行（`msc-review-session-note`）。保存失败仍用 `ReviewStorageNotice`，重试还在。
- `RedoPreparation`：复习中「开始重做」旁边加次要按钮「我来讲」。`SolvePage` 去掉单独一行的「检查我的讲解」。
- `ReviewQueuePage` 顶部去掉空白讲题入口。列表「…」和播放器改叫「我来讲」（`paperLibrary.ts` 的 `explain`，`review.ts` 的 `explainCheck` / `checkAttempt`）。「已掌握」默认收起，标题是「已掌握 N 项」。
- 评分、暂停、跳过、保存成功才往下走的逻辑未改。
- 测试：点名范围内 12 个 `*.test.ts`（浏览器脚本未跑）加 `test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts`，80/80。`npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check` 通过。未跑 `npm run verify`，未截图。
- 安卓影响：只改页面，下次打包生效。未做真机。
- 与计划的差异：保存成功放进复习条，失败才单独显示（计划允许二选一）。`openExplainBlank` 仍留在 `useExplainNavigation`，复习页不再调用。

### U4 实施记录

- 执行者 grokbot，分支 `cursor/teacher-unify-u4-byline-7baa`。基线 main `4c195c3a`（#198 已合入）。
- `TeacherByline`：`SpeakerBadge`（id 为 teacher）加上 `useTeacherProfile` 的名字。做题、聊天、讲题页头，科目标题旁边；纸面样式里老师每段已经写出的回复开头用小号。
- 学生消息上的讲题批注（U6）未改。还没写出字的占位回复不放署名。
- 普通等待是「{名字} 正在想…」。画图、识题、查资料、翻记忆、老师工具（含「老师在看你的思路…」）仍用原来的句子。「思考了 N 秒」保留。队友气泡、群聊、联机未改。
- 颜色用 `speaker.css` 里 `[data-speaker="teacher"]` 的 `--speaker`，没有新颜色。改人设后名字跟着变。
- 测试：计划点名的相关测试（不含浏览器脚本）加新组件测试、`solve-page-render`、`question-discovery-ui`、i18n 两项，584/584。`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。未跑 `npm run verify`，未截图。
- 与计划的差异：普通等待不再轮换不带名字的短句，也不再显示「思考中 · N 秒」。批量找错的等待未改。页头署名不放进窄屏会藏起的科目标题里。讲题页最初的结论卡不是对话里的一条回复，由页头署名盖住；追问回复带小号署名。
- 安卓影响：只改页面，下次打包生效。未做真机。

### U5 实施记录

- 执行者 Claude（sonnet 子 agent），分支 `claude/teacher-unify-u5-explain-skill`。
- 新工具 `check_explanation`（`cloudflare/api/studentPlan/explainTool.ts`），参数只有可选 `focus`。检查对象由服务端定：学生最后一条消息（最多 4000 字）；题目取第一条学生消息（做题）或老师上一条回复（聊天），最多 2000 字，去掉应用附注。
- 调用一次模型，系统提示用 `getStudySystemPrompt(科目, "explain")` 加回复语言规则，消息按讲题页的排法。关思考、最多输出 3000 token、不重试（讲题页是开思考）。解析失败、超时、出错都返回 `unavailable`，回答照常完成。
- 搬迁：反馈格式搬到 `shared/explainFeedbackFormat.ts`（字符串与原文逐字相同，已比对），解析搬到 `shared/explainFeedbackParse.ts`；`src/explain/prompts.ts`、`feedback.ts`、`annotationModel.ts`、`src/solve/generalConversation.ts` 保留原导出名。
- 门控：`teacherToolsApplyToMode` 允许的回合、单人老师回合、`features.explain === true`（全免费模式不看权益）。`TEACHER_GATED_FEATURES` 没加 `explain`：旧版 Plus 有讲题、没有分析，锁定规则仍按分析能力判断；`TEACHER_TOOLS_LOCKED_RULE` 里加了逐句批注那一句（`teacherToolsLockedRule({ explain })`），只在账号也没有讲题时出现。
- 事件：`teacherTool` 的 kind 加 `explain`；新事件 `explainCheck`（`verdict, correct, missed, next, score?, annotations, takeaway?, sourceText`），批注已按原文定位，对不上的丢掉；格式不对解码为 `unknown`。给模型的只有 `verdict`、`missed` 前 3 条、`next`、`score`。
- `explainRequested`（`shared/studyTurn.ts`，只认 `true`，放在 `timeZone` 前）：有权益时第一次调模型前检查一次，结果写进系统提示末尾；没权益、讲题页回合、队友回合、非流式都忽略。
- 计费：工具结果带 `providerUsage`，`streamWithTools` 在工具执行后并进本轮累计用量（`initialUsage` 接预执行的用量），本轮只结算一次。检查不走任何 RPC。失败、超时、解析失败不并用量。预执行后回答失败，检查的用量仍随错误进结算。每答最多 1 次扣点，与洞察共用 `createChargeBudget()`。
- 预留：提供该工具时多留 `explainCheckReserveChars(费率) + 3000` 个字符的输入量。默认费率下是输入 10200 字符加输出 3000 token，再加 3000 字符的结果说明，共 16200，约 0.68 额度。输出 token 按预留用的“输出与思考费率较高者”折成输入字符，费率越贵留得越多。对回答本身的输出上限没有影响。
- 另改：`study-jobs.ts` 提交时多存 `explainRequested`（一行，持久任务回放要用）；`src/copy/teacherTools.ts` 加 `status.explain`，`src/ai/studyApi.ts` 读到 `explainCheck` 先丢弃（U6 接手）。
- 测试：新 `test/teacher-explain-skill.test.ts` 28/28；计划点名的 12 个文件（含新测试、i18n 两项）216/216；`rg` 找到的 30 个相关文件另跑 354 条，只有基线上就失败的 4 条不过（`ask-claude.test.js` 2 条、`free-batch-check-entitlement.test.ts` 2 条）。`typecheck:cloudflare`、`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。没跑 `npm run verify`，没调真模型，没截图。
- 另发现：`test/free-batch-check-entitlement.test.ts` 2 条、`test/study-api-reply.test.ts` 1 条在基线上也失败，与本批无关。
- 安卓影响：只改服务端和一条状态文案，下次打包生效。合并前请用 Pro 和 Free 账号各试一遍（Pro 讲一段带错的思路；Free 点“我来讲”发消息）。

### U6 实施记录

- 执行者 Claude（sonnet 子 agent），分支 `claude/teacher-unify-u6-explain-client`（在 U5、U7、文案收尾之上）。
- 读流：`studyApi.ts` 新增 `onExplainCheck`（收到 `explainCheck` 事件时调用，乱序则忽略）和 `explainRequested` 选项（只在回答回合带，识题、批量检查、讲题页不带，并强制走流式）。`useSolveSession.ts`、`useChatThread.ts` 把结果挂到本轮学生最后一条消息上，并同步改本轮的 `base`，所以重试、中断保存的版本里也有。
- 存储字段：学生消息上的可选字段 `explainCheck`，内容就是事件本身：`{ verdict, correct[], missed[], next, score?{earned,total}, annotations[{quote,start,end,comment,kind?}], takeaway?, sourceText }`，不加别的字段。本机历史：`historyPersistence.ts`、`historyRestoration.ts` 存取，读回时用 `explainCheckFrom` 再校验。云端：`conversationCloud.ts` 白名单加该字段，只允许学生消息，校验用 `explainCheckFrom`（批注最多 12 条，各段文字有长度上限，`sourceText` 最多 4000 字；多出的字段、超限都拒绝 `invalid_explain_check`）。
- 显示：新 `ExplainCheckedMessage.tsx`（宽度按消息所在栏判断：600px 以上批注列表在右，窄屏在下）；`AnnotationParts.tsx` 从 `ExplainAnnotationPanel.tsx` 抽出标注和列表，讲题页用原来的类名和结构。`teacherTools/explainOnMessage.ts` 把批注位置按显示的文字（可能带「题目：」前缀）移位后，用 `annotationModel` 的 `validateAnnotationCandidates` 再校验，对不上的丢掉，按位置排序编号。列表顶上一行：得分（如 2/4）和结论；不显示讲对的 / 漏掉的 / 下一步。只在做题、聊天的转录里画，`mode="explain"` 不画。文案 `src/copy/explainCheck.ts`；等待区「老师在看你的思路…」是 U5 已加的 `status.explain`，测试确认能显示。
- 首页「我来讲」：`HomeComposer.tsx` 改成开关（`explainActive` / `onToggleExplain`，`aria-pressed`），不再跳 `/explain`；输入框提示换成「把你的思路讲给老师听…」（`paperSolve.ts` 中英）。`SolvePage.tsx` 持有状态，发送时 `runTurn(null, true, undefined, { explainRequested: true })`，发送后或再点一次恢复；在「查找错题」下点它会回到引导做题。Free 同样发出，按钮下「逐句批注是 Pro 功能」保留。删掉没人用的 `openExplainFromHome`（`SolveRoute`、`routes/solve.ts`、`App.tsx`、`useExplainNavigation.ts` 各去一处）。
- 与计划的差异：首页带图片的第一条消息先走识题，不带 `explainRequested`；文字里拆出多道题时也不带。结束页、复习页、书架错题卡的「我来讲」没改。
- 测试：新 `test/teacher-explain-skill-client.test.ts` 18/18；改 `test/page-split-interactions.test.ts`（「我来讲」那条）；`rg` 找到的相关文件加 i18n 两项、`teacher-tool-*`、`teacher-explain-skill`、`study-stream-wire`、`solve-route-render`、历史存取相关测试等，合计 1082 条，只有基线上就失败的 `study-api-reply.test.ts` 1 条不过。`typecheck:app`、`typecheck:tests`、`typecheck:cloudflare`、`git diff --check` 通过。没跑 `npm run verify`，没开浏览器，没截图，i18n 基线没动，没调真模型。
- 安卓影响：网页代码随下次打包进 APK；没动登录、CSP、存储 key。本机历史和云端对话多一个可选字段。旧版客户端（未更新的 PWA、旧 APK）下载带批注的云端对话时，`validateConversation` 会因多出的字段报 `unexpected_history_fields`，那条对话在旧版上同步失败；新版不受影响。
- 需要真机或浏览器看：窄屏批注列表在消息下面、宽屏在右边；波浪线和编号的位置、夜间配色；含公式的学生消息上编号按钮不挤字；点编号和点列表互相滚动到位；Pro 账号在引导做题里讲一段带错的思路，看到「老师在看你的思路…」、批注、再看老师接着讲，刷新和换设备后批注还在；Free 账号点「我来讲」发消息，没有批注、不报错。

### U7 实施记录

- 执行者 Claude（sonnet 子 agent），分支 `claude/teacher-unify-u7-nav`。
- `routeConfig.ts`：`PRIMARY_NAV_ITEMS` 顺序改为 solve / teammates / review / notebooks / mine；`chat.navigation` 改为 `"hidden"`，`/chat` 路径不变。
- `shell.ts`：`routes.solve` 由「做题」改为「老师」（英文 `Teacher`）。图标沿用 `solve`，没加图片。
- `/chat` 时高亮「老师」：`primaryTabForRoute("chat")` 对 hidden 项回到默认项 `solve`，没改函数。复习红点按 `item.badge` 取数，跟着「复习」项走。
- 与计划的差异：做题页当时没有可见的「聊天」按钮（`onOpenChat` 已接线但没人用，`SolveModeTools` 无引用）。侧栏去掉后会进不了聊天页，所以在首页提问框模式行末尾加了「聊天」按钮（`HomeComposer.tsx` 的 `onOpenChat`，`SolvePage.tsx` 两处传入，`paperSolve.ts` 的 `askModes` 加 `chat` 中英文案）。
- 书架书本学习、「最近」、「全部记录」仍走 `handleTabChange("chat")` 和 `useHistoryActions`，没改。
- 测试：改 `test/app-shell-nav-a11y.test.ts`（5 项顺序、`/chat` 高亮老师、聊天不在侧栏、红点跟「复习」）、`test/nav-tabs.test.js`、`test/router-navigation.test.ts`、`test/solve-route-render.test.ts`；`test/page-split-interactions.test.ts` 加「聊天」按钮用例。
- 点名测试加 `test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts`，共 31 个文件 253/253。`npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check` 通过。
- 没跑完整 verify，没开浏览器，没截图，i18n 基线没动。
- 安卓影响：只改导航，下次打包生效。

### U8 实施记录

- 执行者 grokbot，分支 `cursor/f18-u8-teammates-no-teacher`。
- `TeammatesPage.tsx`：列表去掉老师行。打开页面、`/teammates?with=teacher`、对象被删、取消新建群，改为第一个群，没有群则第一个队友，都没有则现有空状态（`emptyMates` 和「添加第一位队友」）。
- 建群「加入老师」、群聊把老师传给 `TeammateChat`、私信、联机 `RoomsPane` 的 `teacher`、设置页 `#teacher` 分支未改。
- `teammateConversation.ts` 未改。已存的老师单独对话不删。`teammatesPage.ts` 没有「老师一直在」这类句子，文案未改。`teammatesPage.css` 只改了一句注释。
- 另发现：`test/browser/teammates-page-driver.ts` 仍断言老师是列表第一行（约 71 行，以及删人后 `1 + 3 + 3`）。本批不跑截图，没改该脚本。
- 测试：`test/teammates-page-no-teacher.test.ts` 5/5；§5 点名 6 个文件加 `test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts`，合计 63/63。`npm run typecheck:app`、`npm run typecheck:tests` 通过。`git diff --check` 通过。没跑 `npm run verify`，没截图，没浏览器。
- 安卓影响：只改页面，下次打包生效。
- 2026-10-24 变基到当前 main（含已合并的 #192 U1、#194 U2、#191 U3、#190 老师工具、#195 无限云端历史）。队友页改动与这几批代码不重叠。

### U9 实施记录

- 执行者 grokbot，分支 `cursor/teacher-unify-u9-review-no-jump-19ab`。基线 main `dbdf1cb8`（#198、#199、#200 已在 tip）。
- 错题重做仍在老师页，顶部沿用 U3 的复习条（第 N/M 项、暂停、跳过）。`reviewController.ts`、`useReviewExplainBridge.ts` 未改。
- 复习中点「我来讲」不再打开讲题页。准备页直接开始，这条带 `explainRequested`；对话里再点一次，下一条追问也带。不在复习里的重做没有这个按钮。复习进行中的结束页也不再打开讲题页。
- 评分或跳过之后：下一项是错题就留在老师页打开；是卡片、锁住，或本轮结束，才回复习页。暂停仍回复习页。
- 复习列表、播放器、书架，以及不在本轮里的结束页，「我来讲」仍打开讲题页。讲题页上的复习条未改。中断恢复仍先回到复习页，再打开当前错题。
- 测试：计划点名的单元测试（浏览器脚本未跑）加 `test/review-round-surface.test.ts`、`test/review-redo-no-jump.test.ts`、`test/teacher-explain-skill-client.test.ts`，55/55。`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。没跑 `npm run verify`，没截图。
- 安卓影响：只改页面，下次打包生效。未做真机。

### U10 实施记录

- 执行者 grokbot，分支 `cursor/teacher-unify-u10-open-review-81e3`。基线 main `b59fe18d`（#201 U9、#200、#199、#198 已在 tip）。
- 空白老师页（`/`，还没开始对话、不在重做、复习没在进行、记录没在恢复）有到期项时，显示「今天有 N 项该复习了」和「开始复习」。数字是侧栏红点同一个数。页面自己画，不调模型、不扣额度。聊天欢迎页没有这句。
- 点「开始复习」走现有复习队列：错题留在老师页，卡片或锁住才去复习页。套餐不含复习时，开场句和对话按钮都不显示；能复习的账号照常显示。
- 对话里：`due_reviews`（到期复习查询）返回非空列表时，服务端在回复下发 `open_review`。前端用轨 B 的按钮组件显示「开始复习」。空列表、失败、别的工具不发。复习被锁时，前端把这一颗藏掉。
- `teacherToolRules.ts` 加一句：查到的到期项和当前内容相关时，可以问一次要不要现在复习几道；学生没回应就不再提。这句只给能用洞察工具的账号。
- 另发现：空白页仍有旧的书桌提示「今天要复习 / N 道该复习了 / 去复习 →」，本批没删。
- 另发现：回复下面的按钮仍最多 4 个，已经有 4 个时「开始复习」会被丢掉。
- 另发现：旧版 Plus 能复习、也能查到期，但拿不到上面那句规则；模型若调用了查询，按钮仍会出现。
- 测试：计划点名的单元测试（浏览器脚本未跑）加 `test/teacher-due-review.test.ts`、`test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts`，265/265。`typecheck:app`、`typecheck:cloudflare`、`typecheck:tests`、`git diff --check` 通过。没跑 `npm run verify`，没截图，没浏览器。i18n 基线没动。
- 安卓影响：开场句和按钮是页面，下次打包生效。服务端多了一种按钮类型 `open_review`，合进 main 后才会发出；旧版 App 不认识，会跳过。登录、存储、CSP、第三方域名未改。未做真机。

### 打磨 2026-10-25 实施记录（线上 v221 截图 12 条）

- 执行者 Claude，分支 `claude/polish-2026-10-25`，基线 main `acb2865d`。
- 历史标题：`HISTORY_TITLE_INSTRUCTION` 和 `study-prompts.js` 的标题句加一条：概括学生想学或想问的内容，不写回答的结果、状态、报错。旧句子留作 `PREVIOUS_HISTORY_TITLE_INSTRUCTION`，旧会话里重发的旧句子仍被补包成应用附注。提示词只有一份中文，标题语言由 `replyLanguage.ts` 决定，没有单独的英文提示词。聊天 `useChatThread.ts` 改为只有第一条学生消息才用回复里的标题（和 `useSolveSession.ts` 一致）。
- 侧栏第一项用新图标 `teacher`（戴眼镜的人头，`handIconPaths.ts`）；`newProblem` 改「新对话」/ New chat，`newProblemFailed` 同步。
- 有队友时 `SolvePage` 不再画 `TeacherByline`，老师头像放进 `SolveChannelSwitch` 的老师按钮；没有队友照旧。
- 新回复对齐开头：最后一轮老师回复的外层加 `data-reply-start`，`ConversationScroll` 自动跟随时，回复比可视区高就停在回复开头（留 8px），否则仍贴底；「回到最新」仍去真正的底部。
- 聊天页顺序：`TurnBody` 在聊天模式先画学生、再画老师（原来所有模式都是老师在前，聊天配对是学生在前）。做题、讲题顺序不变。
- 输入框上方：`notSaved` 改「还没存进书本」/ Not in your notebooks yet。标题「做题助手」改「老师」；标题下的轮数用时、侧栏的轮数用时去掉（侧栏只留「第 X／Y 题」和「待你作答」）；「不足 1 分钟」改「不到 1 分钟」，`sessionMeta` 去掉「约」。
- 「已回答 N 轮」是已答完的轮数；右侧「这道题走过的几步」还包含老师刚问、学生没答的那一步，所以有待答的一步时会多 1。没改。
- 两个开关：`search.css` 改成和「深度思考」一致（无边框、`--radius-hand`、打开时墨色框）。手机「回到最新」不再浮在正文上，显示时在滚动区下占一行。
- 首页：老师的复习句出现时，桌上不再放「今天要复习」卡（`deskLayout`）。学习计划读取失败：全局位置不画框，档案页一行「学习计划暂时没读到」，不显示服务器原话。批注：编号改上标式贴在句末，下划线连到句末标点（`text-decoration-skip-ink: none`）。
- 测试：点名范围 99 个文件，1244 通过、6 失败，失败项与 main 相同（`ask-claude` 2、`design-tokens`、`help-route`、`motion`、`product-mode` 各 1）。新增 `test/polish-2026-10-25.test.ts` 11 条。`typecheck:app`、`typecheck:cloudflare`、`typecheck:tests`、`git diff --check` 通过。没跑 `npm run verify`、没截图。
- 安卓影响：只改页面和提示词，下次打包生效。


### A/B/C UX 修复实施记录（2026-10-25）

- 执行者：Codex（codex exec），分支 `fix/ux-bugs-triage-a-b-c`，基线 `46a825d`。清单见 `docs/UX_BUGS_TRIAGE_ABC.md`；实现及主 agent 审核完成，一次本地提交交付。
- A：只移除 WorkingLineTranscript 等待区的 tools shimmer 和 import，圆点、状态文案保留，共享 LoadingShimmer 与其他调用点未改；新增真实 SSR 等待渲染断言。
- B：对话提示词、身份测评目标与 demo 统一叫「老师」/ Teacher；保密与教学规则未改。JSON 提示词仍断言不注入新身份，对话同时断言不含旧身份。PROMPT_PLAN 现行决定跟随 F18，历史测评原文保留。
- C：复习条新文案「退出复习」/ Exit review；列表「暂停」保留。重做条仍用 onPause 合约，暂停队列后回 chat；实际点击按钮测试确认 currentItem、队列与索引保持，未跳过、未评分。U9 原「评分或跳过后下一道错题留老师页、卡片回复习页」断言保留。
- 差异与保留：讲题桥从复习列表进入时显式 `origin: "review"`，其退出仍回 review，未扩大到该历史路径；未改 U9 的对话内检查思路流程。
- 验证：`PATH=/tmp/node-v22.20.0-linux-x64/bin:$PATH node --experimental-strip-types --no-warnings --test test/app-note.test.ts test/review-queue-explain-entry.test.ts test/review-redo-no-jump.test.ts test/working-line.test.ts test/teacher-due-review.test.ts test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts`，80/80，通过，退出码 0；`PATH=/tmp/node-v22.20.0-linux-x64/bin:$PATH npm run typecheck:app` 通过，退出码 0；`git diff --check` 通过。日志分别为 `/tmp/ux-abc-tests.log`、`/tmp/ux-abc-typecheck.log`。未跑完整 verify、构建、浏览器或截图。
- 安卓影响：同一页面等待态、demo 和退出复习交互需下次 APK 打包生效；服务端身份规则上线后影响网页及安卓。未改登录、存储、安全策略或外部脚本；网页与安卓实际交互和真机未验证。本轮无迁移、未调用付费模型、未推送、未开 PR、未合并、未部署。
