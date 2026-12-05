# 手感与视觉统一：没做完的部分（交给 Codex）

> 2026-11-12，Claude 主 agent 写。用户要求把没做到的写清楚，交 Codex 继续。
> 先读 `AGENTS.md`，再读 `docs/SMOOTHNESS_PLAN.md`（已做的清单、实测数字、每批的实施记录都在那里）。本文件只写**还没做的**。

## 0. 现状一句话

`main` 上已合并 #580、#581、#583、#584、#585、#582、#586，以及 2026-11-14 的 #588（D4）、#589（D6）、#590（登录页角色）、#591（D1）、#592（C4）、#593（D2），均已上线。C1 已完成（待合并），C5 已完成（待合并），均未开 PR。**没有真机和安卓验证，没跑过完整 verify。**

## 1. 分工表

开工前在「执行者」「分支」填上自己，一项只由一个执行者做（`AGENTS.md`「执行者」）。

| 编号 | 内容 | 类型 | 执行者 | 分支 | 状态 |
|---|---|---|---|---|---|
| C1 | 全量单元测试摸底并归零 | 验证 | grokbot | grokbot/c1-full-test-zero | 已合并 #595（已上线） |
| C2 | #585 四处样式在浏览器里看实物 | 验证 | grokbot | grokbot/c2-style-browser-review | 已合并 #599（已上线） |
| C3 | 去掉假粗体后没看过的页面 | 验证 | grokbot | grokbot/c3-action-settle-screenshots | 已合并 #600（已上线） |
| C4 | 夹具里没再跑过的子命令 | 验证 | grokbot | grokbot/c4-smooth-driver-subcommands | 已合并 #592（已上线） |
| C5 | E2 在数据多的账号上有没有用 | 验证 | grokbot | grokbot/c5-e2-heavy-account | 已合并 #596（已上线）；建议考虑 revert `ac435f9b`，未自行回退 |
| D1 | 做题页历史行在流式期间仍重渲染 | 工程 | grokbot | grokbot/d1-solve-history-memo | 已合并 #591（已上线） |
| D2 | 同学聊天、联机房间没有行级 memo | 工程 | grokbot | grokbot/d2-row-memo | 已合并 #593（已上线） |
| D3 | 滚动跟随并成一套（群聊、同学页、老师历史） | 工程 | grokbot | grokbot/d3-follow-unify | 已合并 #597（已上线） |
| D4 | 讲题页反馈区加「回到最新」 | 工程 | grokbot | `grokbot/d4-explain-jump-to-latest` | 已合并 #588（已上线） |
| D5 | 删掉被 CSS 藏起来的旧节点组件（原 D1-6） | 工程 | grokbot | `grokbot/d5-remove-hidden-nodes` | 已合并 #598（已上线） |
| D6 | 长行内公式后面的标点仍可能掉行 | 工程 | grokbot | `grokbot/d6-math-keep-punctuation` | 已合并 #589（已上线） |
| V1 | 令牌：断点、层级、按压、字号 | 视觉 | grokbot | grokbot/v1a-press-z-tokens、grokbot/v1b-breakpoint-type-tokens | 已合并 #601 / #602（已上线） |
| V2 | 基础件：滚动区、底部抽屉、弹窗、列表行 | 视觉 | grokbot | grokbot/v2-tokens | 已合并 #604（已上线；本批仅滚动区，抽屉/弹窗/列表行未做） |
| V3 | 全局样式并进 `@layer` | 视觉 | grokbot | grokbot/v3-css-layers | 已合并 #605（已上线；本批仅 index.css / app-base.css） |
| V2b | 底部抽屉与侧抽屉：遮罩、进入动效、安全区 | 视觉 | Claude | claude/modern-web-guidance-pn3w2z | 已合并 #611 |
| V2c | 弹窗外框：遮罩、边线 | 视觉 | Claude | claude/modern-web-guidance-pn3w2z | 已合并 #612 |
| V2d | 列表行：按压与悬停反馈（行高、分隔线留给 V4） | 视觉 | Claude | claude/modern-web-guidance-pn3w2z | 已合并 #613 |
| V3b | `theme.css` 并进 `@layer`（其余文件逐个往后做） | 视觉 | Claude | claude/modern-web-guidance-pn3w2z | 已合并 #614；下一个是 `msc-theme.css` |
| V4 | 加载骨架、空状态、按钮主次 | 视觉 | | | 未开工，先出设计稿给用户看 |
| U1–U5 | 等用户先决定 / 需要设备 | — | 用户 | — | 见 §5 |
| H1 | 做题页手写答题纸 | 功能 | grokbot | grokbot/h1-ink-pad | 已合并 #606（已上线）；未做 MCP 评分桥 |
| M1 | modern-web-guidance 扫描后的三处小修（公式编辑器输入法回车、答题纸增量绘制、iOS 长按） | 工程 | Claude | claude/modern-web-guidance-pn3w2z | 已合并 #608（main `38016a9f`；Worker 版本未核验） |

## 2. 所有项通用的规矩

- 一项一个分支、一个 PR；中文提交信息，不加署名行；推非 `main` 分支，不合并（`AGENTS.md`「多 agent 工作流」）。
- 只跑点名的测试：`node --experimental-strip-types --no-warnings --test --test-concurrency=1 test/<文件>`，加 `npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check`。**本机内存紧，一次只跑一个文件。**
- `npm run verify`、全量 `npm test`、浏览器驱动、截图：先问用户，同意一次只管一次。
- 实施记录写在本文件 §8 自己那一小节下面，不要写进别人的小节。
- 样式改动必须过三个棘轮：`test/css-root-has-ratchet.test.ts`（根级 `:has()` 为 0）、`test/css-touch-baseline.test.ts`（裸 `:hover` 为 0）、`test/design-tokens.test.ts`（不许 box-shadow、颜色 token 只在 `theme.css`、圆角只用 token）。不得为了通过而放宽规则或加豁免。
- 改了对话、滚动、消息渲染的 PR，合并前跑一次入库的夹具（见 §3 C4 的命令），`follow` 必须全过。
- 新文案放 `src/copy/`，中英两份。新文件用 TypeScript。
- 有 CSS 改动时用 `smooth-shots-driver.ts` 拍改动前后各 60 张并 `compare`，把「相同多少张、不同的是哪几张、为什么」写进 PR。

## 3. 验证欠账

### C1 全量单元测试摸底并归零

- 为什么：2026-11-08 归零后，打磨循环 #363–#579 没有 CI，弄红了一批。#585 只查了引用到本轮改动文件的 152 个测试文件，修了其中 16 项。**这 152 个文件之外有没有红的，不知道。**
- 做法：
  1. 问用户能否跑一次全量 `npm test`。同意后跑，把失败的「文件 :: 测试名」列进本文件 §8。本机内存紧，若被内核杀进程，改成逐个文件跑并记录。
  2. 每一项按 #585 的办法处理：先用 `git log -S` 找出让它变红的提交，再分三类——产品回归（改产品代码）、测试过时（改测试，保留业务断言）、拿不准（不动，写下来给用户）。
- 已知仍然失败的 1 项不要动：`test/design-tokens.test.ts ::「键盘焦点：focus-visible 块不得取消 outline」`，等用户决定（§5 U1）。
- 验收：全量 `npm test` 只剩 U1 这一项失败；四套 `npm run typecheck` 通过。
- 注意：仓库是浅克隆，历史只到 2026-10-27 左右，查不到就写「历史不足」。

### C2 #585 四处样式在浏览器里看实物

#585 把违反设计规范的 `box-shadow` 换成了等价写法，但下面这些状态不在 60 张截图里，只核对了写法，**没看到实物**：

| 位置 | 文件 | 现在的写法 | 要看什么 |
|---|---|---|---|
| 主按钮按下 | `src/msc-theme.css` `.msc-btn-primary:not(:disabled):active` | `outline` 向内 2px | 按住时有向内的环；和键盘焦点环同时出现时不打架 |
| 输入法组字底线 | `src/msc-theme.css`、`src/teammates/teammates.css` `.is-ime-composing` | 背景渐变 2px 贴底 | 中文输入法组字时底线在；多行 textarea 滚动时线不跟着内容跑 |
| 书架搜索聚焦 | `src/notebooks/notebooks.css` `.msc-shelf-search:focus-within` | 背景渐变 2px 贴底 | 需要先有书本才出现搜索框 |
| 已保存按钮青条 | `src/theme.css` `.msc-btn-saved` | 背景渐变 3px 贴左 | 日 / 夜、hover（鼠标设备）、圆角处 |
| 复习保存状态浮层 | `src/reviewChat/reviewChat.css` | 去掉了模糊投影 | 压在内容上时还分得开 |
| 老师 / 学生气泡 | `src/teacherThread/teacherBubbles.css` | 去掉了 `1px 2px 0` 淡影 | 已看过 390 / 1280 日夜，几乎无差别；夜间再确认一次 |

- 做法：用 `test/browser/smooth-app-server.ts dev` 起夹具，写一个只在本地跑的小驱动把这些状态摆出来截图（合成数据即可）。发现和原来观感明显不同的，在同一个 PR 里修，保持「不用 box-shadow」。
- 验收：每一处有改动前后两张截图（改动前用 `git show e38c572e^:<文件>` 的样式临时还原），差异写进 PR。

### C3 去掉假粗体后没看过的页面

- 背景：#583 在 `src/index.css` 的 `html` 加了 `font-synthesis-weight: none`。ZCOOL KuaiLe 只有一个字重，样式里 135 处 600 / 700 以前靠浏览器描粗冒充粗体，现在按字体本来的粗细显示。拉丁字母和数字照常用 Kalam 的真粗体。
- 已看过：390 / 1280 × 日 / 夜的老师对话；390 日间的主页、讲题、书架、历史、报告、我的、聊天、订阅。
- **没看过**：
  1. 英文界面（`localStorage` 的 `studywam-locale` 设为 `en`）。重点：中文不再加粗、英文仍是 Kalam 粗体，同一行里中英混排是否别扭。
  2. 平板宽度 768–1023。
  3. 联机房间（`src/multiplayer/`）、同学聊天与群聊（`src/teammates/`）。
  4. 支付页、订阅页夜间、设置页、记忆页、管理员页。
  5. 靠粗细区分层次的地方：135 处里如果有「同字号、同颜色、只靠粗体区分标题和正文」的，现在中文会分不开。
- 做法：`rg -n "font-weight:\s*(600|700|bold)" src --glob "*.css"` 逐条过一遍，找出只靠粗细区分层次的规则（同一组件里标题和正文字号相同、颜色相同）。对这些改用字号或颜色区分，不要重新打开合成粗体。
- 验收：列出检查过的规则数、改了哪几处；上面 1–4 各有截图。

### C4 夹具里没再跑过的子命令

入库的 `test/browser/smooth-*.ts`，主 agent 实际跑过的只有 `smooth-app-server.ts` 的 `dev` / `build` / `preview`、`smooth-driver.ts follow`、`smooth-shots-driver.ts shoot` 和 `compare`。**`smooth-driver.ts` 的 `perf`、`profile`、`presend`、`all` 入库后没跑过**，逻辑照搬调查时的临时脚本。

```
node --experimental-strip-types test/browser/smooth-app-server.ts build
node --experimental-strip-types test/browser/smooth-app-server.ts preview &
node --experimental-strip-types test/browser/smooth-driver.ts all
```

- 验收：四个子命令都能跑完并输出 JSON；数字与 `smooth-driver.ts` 文件头注释里的参考值同一量级（降速 4 倍：出完约 5.4 秒、长任务合计约 0.9 秒）。跑不通就修驱动。把这次的数字写进 §8。
- 顺带：`SMOOTHNESS_PLAN.md` S2 的验收「3 轮历史与 10 轮历史每次刷新耗时相差不超过 20%」没测过。给 `perf` 加一个历史轮数参数，测 3 轮和 10 轮。

### C5 E2 在数据多的账号上有没有用

- 背景：#582 把发送前的「云同步排队、`refreshLocalStudyData()`、批改学习同步」挪到主线程空闲时做。在空账号夹具里「点发送 → 请求发出」合并前后中位数 547 / 549 毫秒（CPU 降速 4 倍），**量不出收益**。
- 做法：在 `smooth-app-bootstrap.ts` 里加一个可选的造数开关：往本地存储里放几百条错题、几百张卡片、几十条历史会话，并把云备份开关设为开（云端接口返回合成成功）。先读 `src/localStudyStorage.ts` 和 `src/cloudStudySync.ts` 弄清存储结构，用它们自己的写入函数造数，不要手写 IndexedDB 结构。然后用 `smooth-driver.ts presend` 对比 `ac435f9b^` 和 `ac435f9b` 两个构建。
- 验收：给出两组数字。
  - 有明显收益：记下来，结束。
  - 仍无收益：向用户报告，建议 revert `ac435f9b`（它动了云同步排队时机，没收益就不值得留）。**不要自己 revert。**
- 另需确认（造数后在夹具里做）：发送后立刻刷新，待发消息可恢复；后台收尾执行后云同步请求确实发出且只发一次。

## 4. 工程欠账

### D1 做题页历史行在流式期间仍重渲染

- 现状：#581 把转录的每一轮做成了 `memo` 过的 `TurnItem`（`src/ui/WorkingLineTranscript.tsx`、`src/ui/turnRowEquality.ts`）。但 `src/solve/SolvePage.tsx:346` 的 `reviewAccessory` 是每次渲染新建的内联函数，传给 `assistantMessageAccessory`（第 863、931 行），按引用比较必然不等，**做题页的历史行 memo 实际不生效**。公式因为 `MathText` 自己有 memo 和缓存，不会重排，所以目前只是多做了 React 的对比工作。
- 要改：`src/solve/SolvePage.tsx`（以及同样传内联 `studentMessageAccessory`、`renderImages` 的调用方，`rg -n "MessageAccessory=|renderImages=" src --glob "*.tsx"`）。
- 规则：让这些渲染回调引用稳定（`useCallback`，依赖写全）。它们读实时状态（`aiBusy`、最后一条回复的 id 等），**依赖变了就必须换引用**，不能用 ref 转发来骗过比较，否则历史行会显示旧状态。
- 验收：加一个渲染计数测试——5 轮历史加最后一轮，只改最后一条消息文本时，历史行的渲染次数为 0。`smooth-driver.ts profile` 里 `react-dom` 自耗时不高于现在（约 70 毫秒）。相关测试：`test/stream-render.test.ts`、`test/working-line.test.ts`、`test/solve-page-render.test.js`。

### D2 同学聊天、联机房间没有行级 memo

- 现状：`src/teammates/TeammateChat.tsx`、`src/multiplayer/RoomView.tsx` 不走 `WorkingLineTranscript`，每来一条消息或每次出字，全部消息行重渲染。它们只吃到了 `MathText` 的缓存。
- 规则：消息行抽成 `memo` 组件，props 稳定；显示结果逐字不变。
- 验收：仿照 D1 的渲染计数测试，各一条。相关测试：`rg -l "TeammateChat|RoomView" test --glob "*.test.*"`。
- 这两页没有在夹具里测过耗时。要测就给 `smooth-app-bootstrap.ts` 加房间和同学的合成数据（参照 `test/browser/teammates-app-bootstrap.ts`、`dev/room-mock/`）。

### D3 滚动跟随并成一套

- 现状：四套实现，三种判定。
  - `src/ui/ConversationScroll.tsx`（做题、聊天、演示）：#580 重写，只认读者自己的滚动。
  - `src/ui/followScroll.ts` + `useFollowScroll.ts`（讲题页）：#584 新增，判定与上面一致。
  - `src/ui/useFollowLog.ts`（`RoomView.tsx:73`、`TeammateChat.tsx:225`）：旧判定——按「离底 80 像素」和前后几何对比来猜是不是读者滚的，**没有用户意图判断**，流式中途内容变高时有可能误判成读者离开（做题页修掉的正是这类竞态）。
  - `src/teacherThread/TeacherThreadHistory.tsx:63–92`：自己记 `scrollTop` 和高度差。
- 规则（四处统一，`SMOOTHNESS_PLAN.md` S3）：自己发消息一定跟到最新；读历史时不被拽走并出现「回到最新」；长回复停在回复开头；容器尺寸变化时保持原状态。
- 做法：`useFollowLog` 保留对外接口（`atBottom`、`jumpToLatest`、`setFollowing`、`onScroll`），内部改用 `followScroll.ts` 的状态机；需要的话给状态机补「停在某条消息开头」的能力。`TeacherThreadHistory` 往上加载更早内容时的位置补偿是另一件事，保留，只把「是否在底部」的判断换成共用函数。**不要改 `ConversationScroll.tsx` 的行为**，它在线上验证过。
- 验收：`test/follow-log.test.ts` 原断言保留；新增「程序自己设置的位置、没有读者意图的 scroll 事件不改变跟随状态」。群聊和同学页在夹具里各做一次「出字时往上翻不被拽」（需要 D2 提到的合成数据）。

### D4 讲题页反馈区加「回到最新」

- 现状：`src/explain/ExplainPage.tsx` 的 `.msc-feedback-scroll` 在读者往上翻后不再跟随（对的），但没有「回到最新」按钮，要自己滚回底部或再发一条追问。
- 规则：复用现有按钮的样式和文案（`.msc-jump-to-latest`、`uiCopy.jumpToLatest`），`useFollowScroll` 返回「是否有更多在下面」和「跳到最新」。
- 验收：单元测试一条；夹具里往上翻后按钮出现，点了回到底部并恢复跟随。

### D5 删掉被 CSS 藏起来的旧节点组件（原 D1-6）

- 现状：2026-11-01 用户决定对话里去掉左侧竖线、节点圈、序号、节点标签、老师的节点批注。目前只是 `src/ui/workingLineFlat.css` 用 `display: none` 藏起来，组件还在渲染：`src/ui/NodeMark.tsx`、`src/ui/NodeAnnotationControl.tsx`，以及 `src/ui/WorkingLineTranscript.tsx` 里的 `.msc-line-margin`、`.msc-line-ordinal`、`.paper-pencil-spine` 等。
- 先读 `docs/HANDOFF_2026-11-01.md` §5、§7 和 `docs/POLISH_2026-10-31_PLAN.md` 的 D1-6：原计划是和「打开批改前端开关」一起做，**开关本身需要用户授权，不在本项范围**。本项只删不再显示的渲染和样式。
- 规则：节点状态、卡点、复习等学习记录照常在后台记，数据格式不动；只删显示层。`workingLineFlat.css` 里对应的隐藏规则一并删掉。
- 验收：`rg` 确认被删类名在 `src` 里不再出现；`test/break-state.test.ts` 等检查节点样式的测试同步调整，保留业务断言；60 张截图前后逐像素相同（本来就看不见）。

### D6 长行内公式后面的标点仍可能掉行

- 现状：`src/ui/mathText.ts` 只把「源码不超过 28 个字符的行内公式 + 紧跟的标点」包进 `.msc-math-keep`（不换行）。长公式不包，是为了保留 KaTeX 自己在运算符处的断行，所以长公式后面的句号仍可能单独掉到下一行。
- 做法：对长公式，只把 KaTeX 输出的**最后一个** `.base` 和标点绑在一起，而不是整条公式。KaTeX 行内输出是 `.katex-html > .base` 序列，断行机会在 `.base` 之间。
- 验收：`test/rich-text-typography.test.ts` 加用例；390 宽下一条长公式加句号的截图。块级公式、公式编辑器（`annotateMath`）仍然不包。

## 5. 等用户先决定，或需要设备（Codex 不要自己定）

| 编号 | 事项 | 现状 |
|---|---|---|
| U1 | 触屏上要不要焦点环 | `src/focus.css` 里 `@media not (any-pointer: fine) { :focus-visible { outline: none } }`（#462）和设计规范「focus-visible 块不得取消 outline」冲突，是唯一还红着的测试。二选一：删掉这段；或在 `test/design-tokens.test.ts` 正式登记触屏例外。 |
| U2 | 假粗体要不要改回去 | 回退只需删掉 `src/index.css` 里 `font-synthesis-weight: none` 那一行。老师回复的小标题、荧光笔样式不依赖它。 |
| U3 | 首屏骨架屏 | 没做。要在 `index.html` 放随主题的骨架，涉及启动流程、CSP（内联内容要进 hash 清单）和 PWA 预缓存，按 `AGENTS.md`「Clients」必须网页和安卓两边验证后才能发。 |
| U4 | 真机与安卓 | 本轮所有改动都没有真机、安卓验证。要看的点：手机上流式出字时滑动是否顺、发消息后是否跟随、点按钮后颜色是否不粘、低分辨率屏上去掉假粗体后正文是否够清楚、日间模式状态栏颜色、登录页与加载页的底色和安全区。安卓 0.8.0 发版走 `docs/RELEASE_CHECKLIST.md`。 |
| U5 | 旧 PR #261、#321 | #261（云端对话向前兼容）与 `main` 冲突于 `src/solve/SolvePage.tsx`、`src/solve/conversationParts.tsx`；#321（群聊排队插话恢复）还能干净合并。标题都写着等安卓验收。要合的话先把 `main` 合进分支解决冲突，再在网页和安卓上验。 |

另外两件要用户本人做的：停掉 Codex 那边的打磨循环（只在路线图里写了「暂停」）；到 Cloudflare Version History 补记 #580–#586 的 Worker 版本号（本轮没有凭证，路线图里写的是「未核验」）。

## 6. 视觉统一（保留纸感和铅笔线条，只做统一和精修）

当前数字（2026-11-12，`rg` 统计 `src/**/*.css`）：断点 31 种、`z-index` 19 种、「按下缩小」63 处 5 种值、`overscroll-behavior` 47 处、字号 31 种、`main.tsx` 里 20 个全局样式文件、`msc-theme.css` 4565 行。

### V1 令牌

- 断点：定 4 个（建议 480 / 720 / 1024 / 1440；1024 必须与 `src/app/workspaceLayout.ts` 的 `WORKSPACE_WIDE`、`src/teammates/paneHistory.ts` 的 `HOME_SINGLE_COLUMN_QUERY` 一致）。媒体查询里不能用 CSS 变量，所以做法是：写进 `docs/studywam-v2/DESIGN_SYSTEM.md`，加棘轮测试「不在名单里的断点只减不增」，再分批把相近的并过去（例如 760 / 767 / 768 → 720 或 768 要逐条看布局，**不要批量替换**）。
- 层级：`theme.css` 定义一条阶梯（如 `--z-raised`、`--z-sticky`、`--z-drawer`、`--z-overlay`、`--z-dialog`、`--z-toast`），现有 19 个值映射上去，保持相对顺序。棘轮：裸数字 `z-index` 只减不增（1、2 这类局部叠放可登记豁免）。
- 按压：一个 `--press-scale`，63 处改引用。现有 5 种值里 `0.97` 占绝大多数，用它；`0.94`、`0.99` 那几处逐个看是不是有意。
- 字号：31 种收成 8 级左右的阶梯（`--fs-…`），`12.5px`、`13.5px`、`14.5px` 这类半像素值并到相邻级。会有 0.5 像素级的观感变化，分页面做，每批对比截图。
- 每一类一个 PR。先加令牌和棘轮，再迁移。

### V2 基础件

- 滚动区：把「滚动链不外传 + 细滚动条 + 安全区留白」做成一个类或组件，47 处 `overscroll-behavior` 改用它。
- 底部抽屉、弹窗：现在各页面各写一套，统一遮罩、圆角、进出动效（复用 `src/ui/Presence.tsx`）、焦点管理（`src/ui/useModalFocus.ts`）、安全区。
- 列表行：主页、我的、历史、书架的行，统一高度、左右留白、分隔线、按压反馈。
- 规则：类名尽量不变（浏览器驱动和大量测试按类名找元素）；一类一个 PR；每个 PR 对比截图。

### V3 全局样式并进 `@layer`

- 现状：`main.tsx` 依次引入 `index.css`、`app-base.css`、`theme.css`、`msc-theme.css`、`desktop-shell.css`、`paper.css`、`paper-shell.css`、`paper-solve.css`、`paper-polish.css`、`layout-refresh.css`、`app/phoneSlim.css`、`ui/workingLineFlat.css` 等，后面的靠覆盖前面的生效。
- 做法：用 `@layer` 声明固定顺序，把「后加载覆盖」变成显式的层；再逐步把覆盖规则合回它覆盖的那条。**风险最高的一项**：有上百个测试读 CSS 源码按文件和正则断言，移动规则会成片变红。按 `AGENTS.md`「移动代码」的要求，移动前先 `rg` 找出引用该文件和选择器的测试，一起改。
- 放在 V1、V2 之后。每个 PR 只动一个文件对，60 张截图必须逐像素相同。

### V4 加载骨架、空状态、按钮主次（先出设计稿）

- 加载：`shellCopy.loadingShort`（「加载中…」）有 2 处直接当占位；各页面还有自己的加载文字。统一成随内容形状的骨架（已有 `src/ui/LoadingShimmer.tsx`）。
- 空状态：390 宽主页的「群聊 / 队友 / 联机」三段，各占约 120 像素只显示「还没有」，标签约 11 像素。改成紧凑的一行提示加行内的添加入口。书架空状态同理。
- 按钮主次：`.msc-btn-primary` / `-secondary` / `-ghost` / `-text` 已有，但很多页面并排两个同等权重的描边按钮（例如书架页「开始复习」和「+ 新书本」）。每个页面定一个主操作。
- 这三项改的是观感和信息层次，**先出设计稿（前后对比图）给用户看，用户点头再动代码**。

### M1 modern-web-guidance 扫描后的三处小修（2026-11-15 用户决定，一个 PR）

来源：`npx modern-web-guidance@latest legacy-scan .` 只命中 `src/ui/InlineRename.tsx:139`，核对后是误报（上一行已有 `isImeComposingKey`）。人工复查同类代码和 #606 答题纸后，用户决定修下面三处。

1. **公式编辑器输入法回车**：`src/ui/VisualMathEditor.tsx` 的 `handleKeyDown` 在判断 Enter 之前先 `if (isImeComposingKey(event)) return;`（复用 `src/ui/imeKeyboard.ts`，不另写判断）。
   验收：拼字中（`isComposing` 为 true 或 `keyCode === 229`）按回车，不打开公式、不 `preventDefault`；拼字结束后的普通回车行为不变。
2. **答题纸增量绘制**：`src/solve/InkPad.tsx` 的 `move` 目前每次都 `replayPaper` 整页重画。改成只画新增线段：在 `src/solve/ink/paper-export.ts` 加纯函数 `drawSegment(target, stroke, from, to)`（与 `drawStroke` 同色、同线宽、round cap/join，橡皮照样画白色）；`down` 只画新笔画的起点圆点（`drawStroke` 处理单点）。整页重放只保留在打开、撤销、清空时。导出 PNG 仍从笔画列表重放，不改。
   验收：笔画列表与导出结果不变；`move` 期间不再调用整页重放；达到点数上限的提示照旧。
3. **iOS 长按**：`src/solve/ink/ink-pad.css` 的画布加 `-webkit-touch-callout: none;`。
   验收：三个 CSS 棘轮照常通过。

安卓影响：答题纸随下次 APK 打包；只改绘制方式与一条 CSS，不涉及登录、存储、CSP。真机手感留给用户。

测试范围：`test/ime-keyboard.test.ts`、`test/lazy-visual-math-editor.test.ts`、新增 `test/visual-math-editor-ime.test.ts`、`test/ink-paper-export.test.ts`、`test/ink-pad.test.ts`、`test/ink-paper-input.test.ts`、`test/css-root-has-ratchet.test.ts`、`test/css-touch-baseline.test.ts`、`test/design-tokens.test.ts`（其中焦点框 U1 那一项已知失败，不处理）、`npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check`。

## 7. 先后与并行

- 可立即并行（文件不重叠）：C1、C4、C5、D4、D6。
- C2、C3 都要截图，可以合成一次浏览器会话，但分两个 PR。
- D1 → D2 → D3 按顺序（D2、D3 都动 `TeammateChat.tsx`、`RoomView.tsx`）。
- D5 单独做，动 `WorkingLineTranscript.tsx`，和 D1 错开。
- V1 → V2 → V3 按顺序；V4 等设计稿。
- 所有 V 项都在 C1 之后：先知道测试基线是干净的，再大面积动样式。

## 8. 实施记录

（各项完成后在这里各开一小节：做了什么、测试数、与本文件的差异、风险、安卓影响。）

### D4

- 实施（2026-11-14，Codex，分支 `grokbot/d4-explain-jump-to-latest`）：`useFollowScroll` 返回 `showJumpToLatest`、`jumpToLatest`；状态机只新增显式跳底入口，沿用原有读者意图判断。讲题反馈区复用 `.msc-conversation-viewport`、`.msc-jump-to-latest`、`uiCopy.jumpToLatest` 与 `Presence` / `MotionButton`，按钮位于滚动区外、输入区上方；无新增 CSS 或文案。首次反馈也计入有内容，不必先发追问才启用跟随。
- 验证：加锁、逐文件执行 `test/explain-follow-scroll.test.ts` 8/8（新增 1 条 DOM 单元测试：无读者意图不显示按钮，上翻显示且新内容不抢位置，点击跳底并恢复跟随，自行回到底部或发追问隐藏按钮）；`test/explain-followup-focus-scroll.test.ts` 1/1；`test/paper-explain.test.ts` 5/5。共 14/14。`typecheck:app`、`typecheck:tests` 与 `git diff --check` 均通过。未跑完整 verify、全量 npm test、浏览器驱动或截图。
- 与清单的差异：代码按 D4 完成；夹具验收「往上翻后按钮出现，点了回到底部并恢复跟随」本轮未做，按用户要求留给后续获得浏览器运行同意后执行。
- 风险：自动测试不证明真实布局、日夜主题、手机滚动及按钮占位的观感；后续需在带侧栏 / 底栏的完整应用中验收。无迁移、付费调用或生产开关变更。仅推非 main 分支，不发布，因此没有 Worker 版本号。
- 安卓影响：讲题页会打进 APK，下次打包带入此 UI 按钮；不改登录、存储或 CSP，本轮未做安卓真机验收。

- 审核修正（2026-11-14）：在 `replyQuote.css` 原有 `max-width: 319px` 且 `max-height: 520px` 媒体查询内，为 `.msc-explain-page > .msc-explain-feedback-stage > .msc-conversation-viewport` 补 `flex: 0 0 auto; overflow: visible;`，避免新增包装层裁掉整页滚动模式的反馈；`rg "feedback-stage" src test` 及反馈滚动区 CSS 排查未发现其他受影响的直接子元素规则（输入区仍为直接子元素，其余为后代匹配）。新增 1 条 CSS 回归断言；加锁逐文件复跑 explain-follow-scroll 8/8、paper-explain 5/5、css-root-has-ratchet 2/2、css-touch-baseline 3/3、reply-quote-paper-touch 2/2、reply-quote-text-overscroll 1/1、reply-quote-sentences-overscroll 1/1；design-tokens 12/13，仅既有 U1（`src/focus.css:45` 取消焦点 outline）失败，未改动或豁免。合计 34/35；`typecheck:app` 与 `git diff --check` 均通过。浏览器、截图、完整 verify 与安卓真机仍未跑，安卓影响同上。

### D6

- 实施（2026-11-14，Codex 执行，沿用已认领分支）：长行内公式按 span 层级识别 `.katex-html` 的最后一个直接子 `.base`，只将这段和紧随的标点放入 `.msc-math-keep`；前面的 `.base` 保留原有断行机会。短公式仍整条绑定，块级公式、`annotateMath` 编辑器不绑定。
- 结构：完整 MathML 保留一份；末段视觉输出放入单独的 `aria-hidden` KaTeX 容器，标点仍在正文中，保留正文字体与读屏可访问性。没有有效 KaTeX base 时保留原错误输出与标点。
- 测试：所有测试与类型检查均通过 `flock /tmp/studywam-heavy.lock` 串行执行。`rich-text-typography.test.ts` 8/8、`math-text.test.js` 11/11、`stream-render.test.ts` 7/7，共 26/26；`npm run typecheck:app`、`npm run typecheck:tests` 与 `git diff --check` 通过。新增覆盖两种行内定界符、末段分式、前段断行结构与 MathML 不变、连续标点、单 base 长源码、缓存标点隔离、错误输出及编辑器 / 块级排除。
- 与清单的差异：实现范围无变化；按本轮用户要求，390 宽截图本轮未做，没有运行浏览器、全量 `npm test` 或完整 `npm run verify`。
- 风险：DOM 结构与内容已验证，实际窄屏换行、字体观感及读屏效果仍待浏览器 / 设备验收；识别逻辑依赖当前 KaTeX span 输出结构，升级 KaTeX 时需回归上述用例。
- 安卓影响：公式渲染会在下次打包时进入 APK；不改登录、存储、CSP，没有迁移或生产开关依赖。本轮未做安卓真机验证。
- 交付范围：仅当前非 main 分支，不开 PR、不合并、不部署；D4 与其他编号未改。

### d1

- 执行者：grokbot；分支：`grokbot/d1-solve-history-memo`；基线：`87345844`（认领提交 `b257f215`）。
- 做了什么：`SolvePage` 的 `reviewAccessory` 与它依赖的 `chooseChoice` 使用 `useCallback`，显式列全依赖；`rg -n "MessageAccessory=|renderImages=" src --glob "*.tsx"` 找到的聊天页学生消息附件、复习来源弹窗图片渲染也改为 `useCallback`。图片回调捕获既有的打开时账号值，Hook 放在账号不匹配的提前返回之前。其余位置只是传递已有回调，没有新增包装。
- 渲染计数：新增 `test/solve-history-memo.test.ts`，真实挂载做题页与 `WorkingLineTranscript`，用不带 memo 的文本探针统计实际历史行；5 轮历史加最后一轮，连续 3 次仅追加最后一条回复文本，5 个历史行各渲染 0 次，最后一轮渲染 3 次。另外逐项验证回调依赖失效、选项忙闲与点击，以及聊天附件的书本 / 图片来源更新。新增测试 3/3 通过。
- 验证结果：30 个单元测试文件共 350 项，349 通过、1 失败；新增测试 3/3、`stream-render` 7/7、`working-line` 50/50，`solve-page-render.test.js` 1/2。失败为「首次提问前后都能完成真实 React 渲染，不出现白屏级异常」第 205 行「等待行没有渲染出来」；独立基线源码（`git archive b257f215`，产品代码等于 `87345844`）上同一命令同样 1/2、同一断言失败，新增单元测试失败 0，未扩大做 C1 修复。`typecheck:app`、`typecheck:tests` 与 `git diff --check` 通过。未跑完整 verify；没有样式改动，因此未跑三个 CSS 棘轮或 60 张截图。
- 浏览器：本次用户明确授权，所有重命令均持有 `/tmp/studywam-heavy.lock`；生产夹具输出 `/tmp/studywam-smooth-dist-d1`，preview 使用 5520。`profile` 的 `react-dom` 自耗时修改前 41 ms、修改后 40 ms（未降速，同一共享主机，数量级无上升；交接参考约 70 ms）。首次 `follow`（4 倍降速、每场景 3 次）8/12，4 次失败均为 1.5 秒取样时自己的消息不可见；9/9 的回复开头定位、3/3 的读历史位置保持、12/12 的长回复未截断都通过。独立修改前基线同命令 11/12（run 1 `bottomMinus150` 的自己的消息不可见）；恢复修改后产物复跑 11/12（run 2 `restingAtReplyStart` 的同一可见性检查失败），其余定位、保持历史位置、未截断检查通过。未缩减次数、放宽断言或改滚动行为。全部 preview 已关闭。
- 主 agent 复核（2026-11-14）：`follow` 改前 11/12、改后 11/12，失败均为 1.5 秒取样时「自己的消息可见」检查，基线同样出现；`solve-page-render.test.js`「等待行没有渲染出来」基线同样失败，归入 C1。两项失败与基线一致，按用户「全部都做」批准合并。
- **合并门槛尚未满足**：分工表的「已完成（待合并）」仅表示本项代码实现已交付；`follow` 尚未全过，且存在上述已在基线复现的单元测试失败。不能据此声明可合并；主 agent 需复核这些失败（尚未区分夹具取样时序与既有产品问题），本分支未修其他编号。
- 与清单的差异与风险：新增独立 TS 渲染测试文件，避免与纯函数测试的 DOM 环境相互干扰。严格保留依赖变化就换引用的语义；上游 `reviewChat`、处理函数或聊天页 `thread.conversation` 换引用时仍会触发更新，本项未用 ref 转发掩盖这些变化，也未扩展重写上游会话 Hook。没有改 `ConversationScroll` 行为、NodeMark / NodeAnnotationControl、导航、数据格式或数据库；不涉及迁移、付费模型或生产配置。
- 安卓影响：同一份 React 渲染代码随下次 APK 打包带入；未改登录、存储、CSP、service worker 或外部脚本。仅本地网页夹具与组件测试，未做安卓真机 / 模拟器验证；流式与触摸体验仍需按发布清单验收。

本批逐个文件执行，命令为 `flock /tmp/studywam-heavy.lock node --experimental-strip-types --no-warnings --test --test-concurrency=1 test/<文件>`；类型检查同样加锁。具体结果（不重复计入基线对照运行）：

| 测试文件 | 通过 / 总数 |
|---|---|
| `test/solve-history-memo.test.ts` | 3 / 3 |
| `test/active-session-layout.test.ts` | 5 / 5 |
| `test/body-text-scale.test.ts` | 4 / 4 |
| `test/bounce-learning-path.test.ts` | 13 / 13 |
| `test/break-state.test.ts` | 22 / 22 |
| `test/composer-autosize.test.ts` | 6 / 6 |
| `test/feature-runtime-ownership.test.ts` | 6 / 6 |
| `test/home-page.test.ts` | 39 / 39 |
| `test/homework-check-ui.test.ts` | 27 / 27 |
| `test/latex-rendering.test.ts` | 10 / 10 |
| `test/nav-tabs.test.js` | 4 / 4 |
| `test/notebook-picker.test.ts` | 7 / 7 |
| `test/notebook-study-ui.test.ts` | 12 / 12 |
| `test/page-split-interactions.test.ts` | 5 / 5 |
| `test/polish-2026-10-25.test.ts` | 13 / 13 |
| `test/question-discovery-ui.test.ts` | 6 / 6 |
| `test/review-card-source-dialog.test.ts` | 5 / 5 |
| `test/review-chat-entry.test.ts` | 12 / 12 |
| `test/review-chat-flow.test.ts` | 14 / 14 |
| `test/router-host.test.js` | 13 / 13 |
| `test/side-chat-client.test.ts` | 11 / 11 |
| `test/solve-page-render.test.js` | 1 / 2 |
| `test/stream-render.test.ts` | 7 / 7 |
| `test/stuck-point.test.ts` | 14 / 14 |
| `test/teacher-bubbles.test.ts` | 4 / 4 |
| `test/teacher-byline.test.ts` | 6 / 6 |
| `test/teacher-chat-space-layout.test.ts` | 7 / 7 |
| `test/teacher-due-review.test.ts` | 5 / 5 |
| `test/teacher-explain-skill-client.test.ts` | 18 / 18 |
| `test/working-line.test.ts` | 50 / 50 |

### c4

- 执行者：grokbot；分支：`grokbot/c4-smooth-driver-subcommands`；2026-11-14。仅改本地夹具、驱动和本节，不修改产品代码、样式或 ROADMAP。
- 新增 `SMOOTH_HISTORY_TURNS`（默认 3，校验非负安全整数），只控制 `perf` 历史轮数；`profile` 仍固定 3 轮。可选「暂不导入」按钮等待从默认 30 秒改为 800ms，避免按钮不存在时每个上下文空等。
- 新增 `historyTurns`、`refreshes`、`mainThreadMs`、`perRefreshMs`：MutationObserver 统计回复文本变化，以 CDP `TaskDuration` 差值除以刷新数。口径包含发送、React、脚本、样式、布局、绘制与收尾任务，不含空闲等待；这是平均主线程成本，不是单个 React commit 的纯耗时，观察器本身也有开销。各组使用同一构建与测量口径。
- 修复两处驱动竞态，保留断言：
  - 首次 `all` 退出 1、跟随 9/12。诊断 `follow` 为 3/4：`exactBottom` 刚发送时自己的消息可见、距顶 622px，1500ms 后为 -41px，最终回复开头仍正确为 8px。固定在 1500ms 采样混淆了「发送后看到自己消息」与「长回复停在回复开头」。改为发送后在原有 1500ms 窗口内以 rAF 观察实际可见性；超时仍失败，最终回复定位、读历史不被拽与不截断断言全部保留。
  - 第二次 `all` 仍为 9/12：自己的消息全部可见，但 3 项过早读到最终回复开头 428px。原 `idle()` 会把「上一轮完成、本轮流尚未开始」当成完成。夹具在两种模拟流发出 done 后递增 `completedReplies`；`send` 等待本次请求数增加，`idle` 等待已接收请求对应的回复全部完成。重新构建并重跑后，下表及后续数字均为修复后的最终结果，早期结果仅保留作诊断。

| perf 历史轮数 | CPU 降速 | 窗口秒数 | 刷新数 | 每次刷新 ms | 长任务数 / 合计 ms | 帧 p95 ms | 截断 |
|---|---|---|---|---|---|---|---|
| 3 | 1× | 4.1 | 55 | 10.99 | 0 / 0 | 17 | 否 |
| 10 | 1× | 4.2 | 55 | 14.00 | 0 / 0 | 17 | 否 |
| 3 | 4× | 5.0 | 55 | 42.83 | 1 / 68 | 17 | 否 |
| 10 | 4× | 5.7 | 55 | 56.74 | 1 / 64 | 33 | 否 |

- **S2 历史轮数验收未通过**：按 `(10 轮 / 3 轮 - 1) × 100%`，不降速增加 27.39%，4× 增加 32.48%，均超过 20%。本项完成测量，不将 S2 标为通过，不越界修改 D1 等产品逻辑。共享云主机单次采样只能看量级，不能据此断言具体瓶颈或真机表现。
- 对照文件头参考：4× 窗口 5.0 / 5.7 秒与约 5.4 秒同量级（本窗口含发送与 500ms 收尾等待）；长任务合计 68 / 64ms，比参考约 900ms 少一个数量级。最终 `all` 的 4× 为 5.5 秒、4 个长任务 / 287ms、帧 p95 33ms，体现共享主机波动，不将较低长任务数解读为真机无卡顿。
- `profile`（独立命令，不降速）：React DOM 自耗时 91ms（计划参考约 70ms）、MathText 40ms；UpdateLayoutTree 151ms（文件头参考约 107ms）、Layout 132ms、Paint 400ms。`all` 中对应 React DOM 47ms、UpdateLayoutTree 67ms、Layout 82ms、Paint 450ms。采样/trace 项可能重叠，不能直接相加。
- `presend`（独立命令，4×，6 次）：247 / 241 / 405 / 279 / 387 / 335ms，中位数 335ms（文件头参考约 549ms），刷新恢复为 true。`all` 中 6 次为 230 / 226 / 183 / 236 / 311 / 305ms，中位数 236ms，刷新恢复同样为 true。只测现有空账号，不涉及 C5 数据多账号或 E2 前后对照。
- **验证与测试数**：带锁构建成功（仅既有 chunk >500kB 提醒）；最终独立 `perf` 3 / 10 轮共 4 组 CPU 场景、`profile`、`presend`、`all` 全部退出 0 并输出有效 JSON，均无 pageErrors / failures。`all` 跟随 **12/12**（4 类 × 3 次），长回复均无截断；两次 presend 共 12 次发送计时、2 次刷新恢复均成功。`typecheck:app`、`typecheck:tests`、`git diff --check` 通过（初次测试类型检查漏声明 observer 已修复）。未运行单元测试文件（C4 未点名，无样式改动）；未跑完整 verify、全量测试或 CSS 棘轮，也未修改 U1。
- 运行环境：`STUDYWAM_PLAYWRIGHT_PATH=/home/box/work/studywam-1114/pw/node_modules/playwright/index.mjs`，独立构建目录 `/tmp/studywam-smooth-dist-c4`，preview `http://127.0.0.1:5291`。构建、浏览器与类型检查均以 `/tmp/studywam-heavy.lock` 串行运行；本项 preview 已关闭。
- 原始 JSON 均在 `/home/box/work/studywam-1114/logs/`，未入库：最终 `c4-perf-3.json`、`c4-perf-10.json`、`c4-profile.json`、`c4-presend.json`、`c4-all.json`；首次各结果为 `c4-*-initial.json`，另保留 `c4-all-idle-race.json`、`c4-follow-diagnostic.json`。早期性能数字受 idle 竞态影响，不用于最终验收。
- 与清单差异与风险：除历史参数外修复了可选按钮空等、可见性采样和 idle 竞态，均局限于 `test/browser/smooth-*.ts`；四个子命令已能正常跑完，S2 的 ≤20% 标准仍未满足，留给主 agent 后续安排。不访问线上服务，无迁移、生产开关或付费调用。
- 安卓影响：只改本地合成数据和验收驱动，不进入网页或 APK 产品包；未做安卓真机/模拟器验证，不据本次云主机结果宣称安卓性能通过。


### d2

- 执行者：grokbot（Codex 编码执行）；分支 `grokbot/d2-row-memo`；2026-11-14。基线 `184446f0`，首个认领提交 `40b7f3c3`。只实现 D2，未改 ROADMAP、D3 滚动跟随、导航或其他编号。
- 实施：同学聊天的消息 article 与正文抽为 `TeammateMessageRow`，时间、私聊转接与事件提示保持原顺序；联机房间既有 `Message` 包为 memo。保留原 DOM、类名、文案、图片和引用入口。共用 `messageRowPropsEqual`，复用 D1 的 `sameValue` 比较快照消息内容，其余 props（包括回调）按引用比较，不通过 ref 隐藏真实变化。
- props：同学行只接收自己的姓名、性别、色位、只读和新消息标志等显示值；`TeammatesPage` 的纯 `renderText` 提到模块作用域，避免上层会话列表刷新破坏 memo。联机页 `redraw` 使用 `useCallback`，显式保留输入、房间信息和写入状态依赖；行内部按 speaker 绑定重画，不再在 map 中为每条 AI 消息新建回调。
- 新增 `test/chat-row-memo.test.ts`，5/5：两页各挂载 5 条历史行与末行，连续 3 次重建消息对象且只更新末行文本，历史行渲染均为 0，末行各渲染 3 次。另验证嵌套消息内容及回调失效、姓名/引用/只读气泡/折叠阈值更新、重画读取最新 speaker 和回调且可禁用。
- 验证：按要求加锁逐文件跑下表 18 个文件，共 **222 项，205 通过、17 失败**。失败均为既有 `VoiceInputButton` DOM 测试环境缺少 `window.matchMedia`：`multiplayer-client` 3 项、`room-ai-push` 2 项、`teammate-image-queue-ui` 12 项。独立 `git archive 184446f0` 基线用相同逐文件命令复现全部 17 项；前两个文件断言执行完后不退出，改后终止挂起 worker，基线分别以 45 / 30 秒超时退出。没有改产品语音组件、测试底座或业务断言。临时 preload 补 matchMedia 的额外诊断仍遇到缺少 MutationObserver，且提前加载 DOM 影响了纯函数测试环境，未作为验收结果、未入库、未计入 222 项。
- `npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check` 均通过；未跑完整 verify、全量测试。没有 CSS / 新文案，因此未跑三个 CSS 棘轮或截图，未动 U1。
- 浏览器：带锁生产构建到 `/tmp/studywam-smooth-dist-d2`（只有既有 chunk 大小提醒），preview 端口 5307；使用用户指定 Playwright。`smooth-driver.ts follow` 默认 4× CPU、每场景 3 次，**12/12 通过**：发送后自己的消息可见、长回复停在开头、阅读历史位置保持、长回复无截断。JSON 在 `/tmp/d2-follow.json`，未入库。前两次启动尝试因后台 preview 生命周期导致连接拒绝，未进入场景；改用常驻 preview 后完整通过，未修改驱动、缩减次数或放宽断言。自己的 preview 已关闭。
- 与清单的差异：增加了上层 `TeammatesPage` 一处纯渲染函数引用稳定化和共用比较模块，均为使 D2 生效所必需；可选的同学/房间合成数据与耗时测量未做。现有 follow 夹具覆盖老师对话，不能据此声称同学和联机页面的实际性能或触摸体验已测量。
- 风险：原命令仍有上述 17 项基线环境失败，留给 C1 / 主 agent 处理；行内容比较复用 D1 的有深度上限实现，超限时保守重渲染。实际姓名、权限、图片缓存或回调依赖变化仍会正常重渲染。无迁移、付费调用、生产开关、线上服务访问。
- 安卓影响：同一份 React 消息渲染代码在下次 APK 打包时带入；不改登录、存储、CSP、service worker、外部脚本或安全区。未做安卓真机/模拟器验证，不宣称安卓性能已验收。仅交付非 main 分支，不开 PR、不合并、不部署，因此无 Worker 版本号。

| 测试文件 | 通过 / 总数 |
|---|---|
| `test/chat-row-memo.test.ts` | 5 / 5 |
| `test/body-text-scale.test.ts` | 4 / 4 |
| `test/home-page.test.ts` | 39 / 39 |
| `test/message-fold.test.ts` | 17 / 17 |
| `test/multiplayer-client.test.ts` | 30 / 33 |
| `test/polish-2026-10-25.test.ts` | 13 / 13 |
| `test/room-ai-push.test.ts` | 25 / 27 |
| `test/room-compose-ime-composing.test.ts` | 1 / 1 |
| `test/room-mock.test.ts` | 11 / 11 |
| `test/stream-render.test.ts` | 7 / 7 |
| `test/teammate-image-queue-ui.test.ts` | 0 / 12 |
| `test/teammate-round.test.ts` | 14 / 14 |
| `test/teammates-composer-ime.test.ts` | 1 / 1 |
| `test/teammates-page-no-teacher.test.ts` | 5 / 5 |
| `test/teammates-preview-scroll.test.ts` | 1 / 1 |
| `test/mate-look-stored.test.ts` | 12 / 12 |
| `test/teacher-chat-space-layout.test.ts` | 7 / 7 |
| `test/router-host.test.js` | 13 / 13 |

### c1

- 执行者：grokbot；分支：`grokbot/c1-full-test-zero`；基线：`9b657dff`；认领提交：`478391ae`。仅执行 C1，ROADMAP 与 U1–U5、V4 不改。
- 排查联机挂住：按要求先加锁运行 `timeout 600 node --experimental-strip-types --test --test-concurrency=1 test/multiplayer-client.test.ts`，33 项执行结束，其中 3 项因 `window.matchMedia is not a function` 失败后不退出；本测试子进程仍监听 Vite WebSocket 端口 `24678`。`4176` 是其他进程，未停止或占用。确认原因后只终止自己启动的测试子进程，未等满 600 秒。RoomView 的挂载发生在原有 `try/finally` 之前，抛错时 Vite 无法关闭；为测试夹具补齐媒体查询和 MutationObserver（结束时恢复），并注册 Vite 的兜底关闭钩子。修复后独立测试 33/33，约 4.6 秒正常退出。
- 已发现失败（包括用户提供的第一轮结果、独立复现及本轮全量；下表不重复列同一失败）：

| 文件 :: 测试名 | `git log -S` 溯源与分类 | 处理 |
|---|---|---|
| `test/design-tokens.test.ts` :: 键盘焦点：focus-visible 块不得取消 outline | `aa836346`（#462）；U1，按用户决定保留 | 不改产品、不改断言、不加豁免 |
| `test/mcp-widgets-build.test.ts` :: portable widget resource is reproducible, self-contained and within the mobile payload budget | `d4115af0`（#581）引入 `RootShellMarker` 与主题根属性规则，`e38c572e`（#585）继续修改打包进小部件的主题样式，未同步生成产物；生成产物回归 | 重新生成两份产物；保留字节一致、自包含与 512 KiB 预算断言。生产 prebuild 本已重建，未改发布流程 |
| `test/memory-settings.test.ts` :: 开关：保存失败恢复原值并显示错误；再次成功后错误消失 | `316df467`（#463）将错误提示从 `alert` 改为 `status` / `polite`；测试过时 | 同步选择器，保留保存失败回滚、错误文案、再次成功错误消失断言 |
| `test/multiplayer-client.test.ts` :: The room composer preuploads on selection, allows editing while preparing, and keeps failed drafts until an explicit retry | `5bb5b703`（#388）语音按钮新增媒体查询订阅，旧 JSDOM 夹具未补 API；测试过时 | 补夹具浏览器边界与 Vite 关闭保障，业务断言不变 |
| `test/multiplayer-client.test.ts` :: room diagrams render and failed cards prepare an addressed draft only while writable | 同上 | 同上，保留图卡、附件、草稿、可写状态及长度校验断言 |
| `test/multiplayer-client.test.ts` :: RoomView exposes only the current member's cap controls and shows owner-cap notices in the message log | 同上 | 同上，保留成员权限、通知及断连禁用断言 |
| `test/solve-page-render.test.js` :: 首次提问前后都能完成真实 React 渲染，不出现白屏级异常 | `36b1c09b`（#378）将 pending 类从 li 移到 MotionRow 内部；测试过时 | 更新等待行结构定位，禁止跨 li 匹配；保留等待行存在、无老师署名、老师名字仅出现一次等原有业务断言 |

| `test/history-continuation.test.ts` :: a leftover open-failure message is cleared by opening another conversation | `git log -S` 找到用例引入于 `e4ae92cb`（#334），本轮在 Vite `fetchModule` 阶段 60 秒超时，未执行业务断言；原因拿不准 | 不改断言或产品；独立复跑 15/15，该用例约 370 ms 通过，待最终全量核对 |
| `test/redo-images.test.ts` :: redo preparation shows restored image and missing-image warning without entering edit mode | `316df467`（#463）；测试过时 | 更新 status / polite 定位，保留缺图警告内容和已恢复图片断言 |
| `test/review-card-ui.test.ts` :: failed and rejected saves keep the card revealed and permit another student attempt | `316df467`（#463）；测试过时 | 更新 status / polite 定位，保留重试、答案显示与评分次数断言 |
| `test/review-chat-persistence.test.ts` :: real review hook recovers start, next item, pause and final summary saves with one grade per item | `316df467`（#463）；测试过时 | 更新 status / polite 定位，保留保存恢复、每项只评分一次断言 |
| `test/review-chat-persistence.test.ts` :: deleting the sole remaining item shows recovery without an impossible progress count | 同上 | 保留错误可见、不出现 1/0、0/0 与无额外评分断言 |
| `test/room-ai-push.test.ts` :: notification-to-visible latency compares the legacy 2-second phase with real room frames and DOM | `5bb5b703`（#388）；测试过时，同联机夹具缺媒体查询 / MutationObserver | 补浏览器边界与 Vite 兜底关闭，保留真实通知到 DOM 的延迟比较 |
| `test/room-ai-push.test.ts` :: exhausted unknown notice and dismiss control disappear through real late terminal frames and hello replay | 同上 | 保留真实终态消息与重放清理提示 / 关闭按钮的断言 |

- 2026-11-14 变基后续跑（Codex 编码执行）：当前基线 `51c00ee0`，保留已有 `201519ac`，继续在原分支完成 C1。`git log -S 'matchMedia' -- src/VoiceInputButton.tsx` 定位 `5bb5b703`（#388）：真实语音按钮新增媒体查询订阅和根属性 MutationObserver，旧 JSDOM 夹具没有这些 API，分类为「测试过时」。仅在 `test/teammate-image-queue-ui.test.ts` 补媒体查询与 MutationObserver，结束时恢复原属性描述符；沿用现有 `test.after` 的 Vite 关闭兜底，全部图片排队、停止、恢复、容量和引用断言原样保留。加锁独立验证 **12/12**，正常退出。
- 变基后失败清单补充：下列每项均来自 `test/teammate-image-queue-ui.test.ts`，溯源与处理同上一条（测试过时，补本地浏览器边界）：

| 文件 :: 测试名 | 分类与处理 |
|---|---|
| `test/teammate-image-queue-ui.test.ts` :: real composer queues an image-only payload; next browser turn and server handoff carry its pictures once | `5bb5b703`；测试过时；仅补夹具 |
| `test/teammate-image-queue-ui.test.ts` :: initial asynchronous save consumes only its frozen picture and text | `5bb5b703`；测试过时；仅补夹具 |
| `test/teammate-image-queue-ui.test.ts` :: stop restores the queue alongside new draft even beyond the send limit, then blocks a new history write | `5bb5b703`；测试过时；仅补夹具 |
| `test/teammate-image-queue-ui.test.ts` :: a consumed queue failing before delivery returns its images once, keeping newer input | `5bb5b703`；测试过时；仅补夹具 |
| `test/teammate-image-queue-ui.test.ts` :: taking back a queue and unmounting before the delayed dispatch cannot send the old payload | `5bb5b703`；测试过时；仅补夹具 |
| `test/teammate-image-queue-ui.test.ts` :: a queued image reaches the successful server path without replaying it in the browser | `5bb5b703`；测试过时；仅补夹具 |
| `test/teammate-image-queue-ui.test.ts` :: server failure restores the waiting queue while keeping the already delivered message | `5bb5b703`；测试过时；仅补夹具 |
| `test/teammate-image-queue-ui.test.ts` :: a server cut acknowledgement keeps the real composer queued until GET confirms stopped | `5bb5b703`；测试过时；仅补夹具 |
| `test/teammate-image-queue-ui.test.ts` :: taking back a server-side queued correction restores the draft and sends nothing after the cut | `5bb5b703`；测试过时；仅补夹具 |
| `test/teammate-image-queue-ui.test.ts` :: stop after the queue timer starts but before picture storage completes restores once and never writes the queued message | `5bb5b703`；测试过时；仅补夹具 |
| `test/teammate-image-queue-ui.test.ts` :: queue capacity rejection leaves both queue and later draft intact | `5bb5b703`；测试过时；仅补夹具 |
| `test/teammate-image-queue-ui.test.ts` :: the queued quote is frozen while a newly selected lesson quote remains in the later draft | `5bb5b703`；测试过时；仅补夹具 |

- `rg` 检查所有引用 TeammateChat / RoomView / VoiceInputButton 的测试：`multiplayer-client`、`room-ai-push` 已有浏览器边界；`chat-row-memo` / `message-fold` 只挂载消息行或正文，不挂语音按钮；其余为源码 / SSR 检查或明确替换语音按钮 / TeammateChat 的夹具，未发现其他需要补媒体查询的实际挂载点。第四轮全量负责最终核对。

- 第二轮全量：资源密集批 12/12；普通批输出到第 3971 项，以上 9 项失败（含 U1），`room-ai-push.test.ts` 因同类挂载前异常残留 Vite 监听，被 runner 的 480 秒无输出 watchdog 终止，未产出完整总数。日志 `/home/box/work/studywam-1114/logs/c1-fulltest-2.tap`。未放宽超时或断言，未 skip。
- 定向验证：所有命令持有 `/tmp/studywam-heavy.lock`，一次一个文件。`history-continuation.test.ts` 15/15、`memory-settings.test.ts` 8/8、`multiplayer-client.test.ts` 33/33、`redo-images.test.ts` 4/4、`review-card-ui.test.ts` 5/5、`review-chat-persistence.test.ts` 11/11、`room-ai-push.test.ts` 27/27、`solve-page-render.test.js` 2/2、`mcp-widgets-build.test.ts` 2/2，共 107/107（不重复计入最初的联机复跑）。`flock /tmp/studywam-heavy.lock npm run typecheck` 四套（app / tests / cloudflare / symphony）全部通过。重建 HTML 为 479,883 字节，小于 512 KiB，重建摘要与第一轮日志的实际值一致。
- 第三轮历史状态：变基前因额度中断未跑完，`/home/box/work/studywam-1114/logs/c1-fulltest-3.tap` 为空，不作为验收结果。
- **最后全量（第四轮，变基后基线 `51c00ee0`）**：`flock /tmp/studywam-heavy.lock npm test > /home/box/work/studywam-1114/logs/c1-fulltest-4.tap 2>&1` 完整结束，802 个文件，合计 **6142 项：6141 通过、1 失败、0 取消、0 skip、0 todo**。其中资源密集批 12/12；普通批 6130 项，6129 通过、1 失败。唯一失败为 `test/design-tokens.test.ts :: 键盘焦点：focus-visible 块不得取消 outline`（`src/focus.css:45`，U1）；退出码 1 符合 C1 的保留 U1 验收要求。未被 watchdog / 内核终止，无需逐文件全量回退。此前超时的 history-continuation 本轮通过，新增修复的图片排队 12 项全部通过。小部件构建测试 2/2，继续保留字节一致、自包含、SHA-256 与 512 KiB 预算断言；变基后无需再次同步产物。
- **本轮最终检查**：`flock /tmp/studywam-heavy.lock npm run typecheck` 四套（app / tests / cloudflare / symphony）全部通过；`git diff --check` 通过。未运行完整 verify、浏览器驱动、截图或生产构建。C1 完成，等待主 agent 审核合并；仅推送本分支，不开 PR、不合并。
- 与清单差异：沿用既有 JS 测试入口，仅修正结构断言（无新增 JS 业务逻辑）；无人值守授权下运行全量测试与四套 typecheck，不运行完整 verify、浏览器、生产构建或截图。首轮挂住在确认残留监听后提前终止自有子进程，未触碰常驻 room-mock。
- 风险与安卓影响：测试修复不改变应用运行逻辑；小部件产物同步当前已入 main 的源码与主题，主网页 / 安卓登录、会话、存储、CSP、service worker、外部脚本均未修改。不涉及迁移、付费模型调用、生产开关或密钥；未做安卓真机验证。仅推非 main 分支，不发布，无 Worker 版本号。


### c5

- 执行者：Codex；分支 `grokbot/c5-e2-heavy-account`；2026-11-14。当前分支基线 `34f0ce94`，沿用已有夹具提交 `858d8836`；只执行 C5，不改产品代码、ROADMAP、U1–U5 或 V4。
- 对照提交严格为 `ac435f9b^` = `e38c572e8e80383c6c143113579a42761a37891f` 与 `ac435f9bc834e26daebaa272bf0506721e6dfe28`，使用两个 detached worktree，并复制同一套 `test/browser/smooth-*.ts`。依赖链接到 `/home/box/work/studywam-d4/node_modules`，未运行 npm ci。
- heavy 默认关闭，显式 `SMOOTH_HEAVY=1` / `?smoothHeavy=1` 时，用 `persistStudyBackupLocalData` 配合账号 storage adapter 写 400 错题 / 400 卡片，用 `saveHistorySession` 写 40 会话；开启合成账号云备份。seed marker 保证刷新不覆盖待发会话；云端收据、内容哈希、索引和版本均由本地合成接口返回，不访问线上服务或密钥。
- 修正夹具：重账号会自动恢复最近会话，因此入口同时等待主页和对话输入框；heavy 回复带轮次以覆盖变化的结论，合成完整对话索引返回已保存的行。固定 35 秒采样曾漏报同步：完整对话收据会更新本地状态并重置摘要防抖，部分请求到 60 秒前台轮询才发出；改为等待真实 push（最多 90 秒），再观察 2 秒并严格检查一轮一次 push、一条唯一记录。未缩短产品防抖或手动触发 flush。
- 实测环境：生产构建、390 × 844、CPU 4×，每组连续 6 次。before 使用 `/tmp/c5-dist-before`、5524；after 使用 `/tmp/c5-dist-after`、5525。构建、presend、测试与类型检查持有 `/tmp/studywam-heavy.lock` 串行执行；preview 启动持锁，启动后释放锁供驱动执行。Playwright 使用用户指定的 `/home/box/work/studywam-1114/pw/node_modules/playwright/index.mjs`。

| 对照 | 每次点击 → 请求发出（ms） | 中位数（ms） |
|---|---|---|
| E2 前 `e38c572e` | 334 / 324 / 360 / 268 / 337 / 438 | 335.5 |
| E2 后 `ac435f9b` | 336 / 327 / 386 / 352 / 297 / 454 | 344 |

- **结论：本次未量到明显收益。** 中位数 335.5 → 344ms，增加 8.5ms（约 2.53%）；共享云主机单组 6 次只能看量级，不能据此断言真实回归。重账号也未显示 E2 的发送前收益，**建议向用户报告并考虑 revert ac435f9b**。本项没有执行 revert。
- **恢复与同步**：两组 seedCounts 都为 400 / 400 / 40；请求发出后立即刷新，两组待发消息均恢复。两组各 6 轮的摘要备份都是恰好 1 次 push、1 条记录、1 条唯一记录，共 12/12；无 pageErrors、failures 或 unmocked API。每轮等待真实 push 后再观察 2 秒，结论限于本次观察窗口。完整对话接口会正常上传待发/流式/最终版本，不把这些不同版本的 put 解释成摘要通道的重复排队。
- **后台收尾单独检查**：本地慢回复脚本 `/tmp/c5-maintenance-check.ts` 在 E2 后构建发一条消息，chunkMs=120000，使回复保持未完成；等待实际同步后再观察 5 秒，结果 requests=1、completedReplies=0、pushes=1、recordTypes=[history]，无页面异常或未模拟 API。证明未等最终回复保存，后台收尾已实际触发摘要云请求。原有单测同时验证后台排队一次、旧后台不覆盖新完整保存。
- **默认关闭回归**：在 E2 后构建不启用 heavy 跑完整 presend：heavy=false、seedCounts=null；6 次 267 / 164 / 207 / 339 / 347 / 336ms，中位数 301.5ms，刷新恢复成功，无 pageErrors / failures；这是空账号兼容检查，不混入重账号前后对照。
- **最终验证**：带锁、逐文件串行执行 `node --experimental-strip-types --test --test-concurrency=1 test/presend-save-deferred.test.ts test/presend-save-solve.test.ts test/history-persistence-order.test.ts test/local-study-backup.test.ts test/study-backup.test.js test/local-account-storage.test.js`，**19/19 通过**；`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。两个指定提交的生产夹具构建成功（只有既有大 chunk 提醒）。未跑完整 verify、全量测试、截图或真机测试。
- **原始证据**：均在 `/home/box/work/studywam-1114/logs/`，不入库：最终 `c5-before.json`、`c5-after.json` 及各自 stderr（空）、`c5-maintenance.json`、`c5-empty.json` 及 stderr；`c5-build-before.log`、`c5-build-after.log`、`c5-tests.tap`、`c5-typecheck-app.log`、`c5-typecheck-tests.log`。早期 `c5-before-identical-replies.json`、`c5-before-fixed-window.json` 仅作夹具诊断，不用于结论。
- 与清单差异与风险：修了重账号入口及同步观察窗口，另补合成索引、不同轮次答案、慢回复和空账号兼容检查；没有产品改动、迁移、付费模型调用或生产开关变更。正式对照的每组发送次数仍为 6，CPU 仍为 4×。两个自有 preview 已关闭，两个临时 worktree 已删除；没有停止其他进程。
- 安卓影响：仅修改本地测试夹具与记录，不进入网页 / APK 产品包；未做安卓真机或模拟器验证，不宣称安卓性能通过。仅快进推送本分支，不开 PR、不合并、不部署，无 Worker 版本号。


### d3

- 执行者：grokbot；分支 `grokbot/d3-follow-unify`；基线 `7b65ca7b`；认领提交 `3a97239f`。仅执行 D3，ROADMAP、U1–U5、V4、旧 PR 与 E2 提交均未改动。
- 实施：`useFollowLog` 保留 `atBottom`、`jumpToLatest`、`setFollowing`、`onScroll` 四个接口，内部使用 `followScroll` 状态机。hook 自行绑定/清理滚轮、触摸移动、翻页键和鼠标滚动条事件；只有读者意图伴随位置变化才改变跟随。程序设置的位置、同位置迟到事件和无读者意图的滚动不再关闭跟随；ResizeObserver 先处理尚未派发 scroll 的读者移动，再按当前状态跟随，保留容器和子内容观察。重挂滚动区清除旧坐标与手势，显式停止同时清除旧意图窗口。
- 长回复：共用状态机增加 `follow(el, replyTop)`，复用 `conversationFollowTop`，长回复停在开头并显示现有「回到最新」。hook 从现有消息行/出字预览识别最新回复；有更新的自己消息时贴底，`setFollowing(true)` 和按钮都立即恢复跟随并跳底。没有修改 TeammateChat / RoomView 的调用接口或 `ConversationScroll.tsx`。
- 老师历史核对：当前基线的 `TeacherThreadHistory.tsx` 已经调用 `isConversationAtBottom`，因此无需重复改动；上插更早/更新历史的高度补偿、pinBottom 分支全部保留，相关两份 DOM 测试通过。
- 单元测试：所有命令使用 `/tmp/studywam-heavy.lock`，一次一个文件，按指定 strip-types / no-warnings / test-concurrency=1 运行。共 **64/64**：`follow-log.test.ts` **18/18**（原 13 条业务断言保留，仅把真实上翻夹具补为先发手势，布局产生的 scroll 不伪装成手势；新增 5 条覆盖程序位置/无意图事件、长回复/发送、触摸/键盘/滚动条及监听清理）；`explain-follow-scroll.test.ts` **8/8**；`teacher-thread.test.ts` **12/12**；`teacher-thread-resume.test.ts` **17/17**；`conversation-scroll.test.js` **5/5**；`conversation-history-follow.test.ts` **3/3**；`explain-followup-focus-scroll.test.ts` **1/1**。`rg -l 'useFollowLog|followScroll|TeacherThreadHistory' test --glob '*.test.*'` 找到的四份测试均已覆盖，其余三份来自 S3 原计划。状态机收尾后复跑 follow-log / explain-follow-scroll，仍全过。
- 类型与构建：加锁 `npm run typecheck:app`、`npm run typecheck:tests` 均通过；`git diff --check` 通过。夹具生产构建输出 `/tmp/studywam-smooth-dist-d3`，只有既有大 chunk 提醒；preview 使用 5423，Playwright 使用用户指定路径。没有 CSS 或用户文案改动，未跑三个 CSS 棘轮或截图，未碰 U1。未跑完整 verify、全量测试。
- 浏览器：`smooth-driver.ts follow` 默认 **4× CPU、每类 3 次，12/12 通过**（自己的消息可见、长回复停在开头、历史位置保持、无截断）。新增 `smooth-teammate-follow.ts`，配合 `?smoothTeammates=1` 可选造数，走真实完整应用的同学私聊和群聊，**2/2 通过**：390×844、4× CPU，出字时真实鼠标滚轮上翻，私聊位置 `2010 → 2010 → 2010`、群聊 `2036 → 2036 → 2036`（上翻后/继续出字/整轮完成）；按钮出现，点击后两页离底均为 0，无 pageErrors 或 unmocked API。名单/历史通过应用自己的 roster、conversation 和 classroom 写入函数建立；关闭云备份，服务端轮次模拟 503 后使用已有浏览器执行回退及本地合成流，不调用付费模型或线上服务。默认不开造数，原老师夹具保留。
- 原始证据：`/tmp/studywam-d3-logs/` 下的逐文件测试日志、`typecheck-app.log`、`typecheck-tests.log`、`build.log`、`follow.json`、`teammate-follow.json` 与 stderr，均不入库。第一次后台 preview 随 shell 退出，浏览器连接拒绝，未进入场景；改为自己持有的常驻 preview 后通过。最终群聊/私聊驱动额外要求整轮 aria-busy=false、所有合成回复完成及零未模拟 API，未缩减 follow 次数或放宽断言。自有 preview 在收尾关闭。
- 与清单差异：老师历史已符合共用判定，故不修改该文件；保留旧 log 的 80px 回底容差，状态机以可选阈值接入同一 `isConversationAtBottom`，讲题页默认阈值不变。读者事件在 hook 内原生绑定，两个调用方无需增加 props。补了可重复运行的同学/群聊专用驱动，没有扩展默认 follow 场景或修改其他编号。
- 风险：最新回复识别依赖现有消息类名，今后重命名需同步本 hook 和浏览器夹具；联机房间使用同一 hook，但本轮未另造 RoomView 的 WebSocket 场景，不能据群聊私聊结果声称联机传输或安卓触摸已验收。无迁移、生产开关、密钥或付费调用。
- 安卓影响：共享 React 滚动逻辑会在下次 APK 打包带入；不改登录、会话、存储协议、CSP、service worker、外部域名或安全区。未做安卓真机/模拟器验收，触摸与键盘体验仍留真机验证。本轮仅推送非 main 分支，不开 PR、不合并、不部署，无 Worker 版本号。

### d5

- 执行者：grokbot；分支 `grokbot/d5-remove-hidden-nodes`；2026-11-14。基线 `cc4a984a`（开工时 `origin/main`），认领提交 `12166460`。只执行 D5，未改 ROADMAP、U1–U5、V4、批改开关或 SolvePage 的回调稳定化逻辑。
- 实施：删除 WorkingLineTranscript 展开 / 折叠轮次的 NodeMark、页边容器、卡点小字和 NodeAnnotationControl 渲染；删除无调用方的批注编辑器及其 CSS。清理 msc-theme、paper-solve、teacherBubbles、demo 与 workingLineFlat 中对应的脊线、序号、页边、折叠节点和隐藏规则，保留原正文缩进。`rg` 确认 `msc-line-margin|msc-line-ordinal|paper-pencil-spine|paper-slip-note|msc-node-annotation` 在 src 中零命中。
- 学习数据：节点判定、卡点、复习、历史保存 / 恢复、请求证据和存储格式没有变动。将 EditNodeAnnotation 类型移到已有的 `src/study/nodeAnnotation.ts`，三个页面 / 编排调用方只更换 type import，原回调接线保留。
- 测试调整：把旧的「渲染 / 定位隐藏节点」断言改成「不创建旧节点」；保留状态变化、原评价不变、失败提示 / 退款、原文、折叠、历史恢复和存储不变断言。退役编辑器的 DOM 操作改为通过既有 withNodeAnnotation 验证 open / stuck / 恢复及只读 / busy 下不触发编辑保存；原失败保存编辑器已不存在，不再要求它显示错误草稿。批注数学测试仍检查上下标、分数、根号、恶意 HTML、残缺公式及 120 字截断，但直接验证保留的格式化模块与 MathText，并同时断言转录不渲染旧批注。演示页测试保留可见完成插图断言，两个既有浏览器驱动同步改为旧节点数量为零。
- 与清单差异：NodeMark 本体仍供 DemoPage 完成面板的**可见**复习插图使用，因此保留本体、PencilNode 与共用样式，以及其无障碍 / reduced-motion 测试；只删除转录里的隐藏用法。截图驱动原本在发送后 700ms 抓取不定长的流式正文，改为在等待截图前将合成夹具 chunkChars 设为 0，截图后恢复；前后构建使用同一驱动，仍保留全部 60 张与等待 / 完成状态，不调整应用计时或产品逻辑。
- 安卓影响：共享转录显示层的删除随下一次 APK 打包带入；不改登录、会话、存储格式、CSP、service worker、外部域名或安全区。未做安卓真机 / 模拟器验证，不宣称安卓已验收。无迁移、生产开关、密钥或付费调用；只推非 main 分支，不开 PR、不合并、不部署，无 Worker 版本号。
- 定向验证：全部持有 `/tmp/studywam-heavy.lock`，按指定命令一次一个文件执行。共 **204 项：203 通过、1 失败**；唯一失败是既有 U1 `design-tokens.test.ts :: 键盘焦点：focus-visible 块不得取消 outline`（`src/focus.css:45`），原样保留。逐文件结果：`break-state.test.ts` 22/22、`working-line.test.ts` 49/49、`desktop-layout.test.ts` 17/17、`node-annotation-ui.test.ts` 2/2、`annotation-math-render.test.ts` 5/5、`self-claim.test.ts` 6/6、`body-text-scale.test.ts` 4/4、`conversation-motion.test.ts` 3/3、`node-annotation.test.ts` 5/5、`study-image-stream-hooks.test.ts` 40/40、`demo-replay.test.ts` 8/8、`help-onboarding-ui.test.ts` 15/15、`annotation-math.test.ts` 7/7、`solve-history-memo.test.ts` 3/3、`css-root-has-ratchet.test.ts` 2/2、`css-touch-baseline.test.ts` 3/3、`design-tokens.test.ts` 12/13。旧组件 / 路径 / 类名及 EditNodeAnnotation / annotationMath 引用的源码、测试已用 rg 检索；相关业务断言均保留或按已退役的显示契约调整，不放宽棘轮或新增豁免。
- 加锁 `npm run typecheck:app`、`npm run typecheck:tests` 均通过，`git diff --check` 通过。前后夹具生产构建均成功，输出 `/tmp/studywam-smooth-dist-d5`，只有既有大 chunk 提醒。未跑完整 verify、全量测试或产品生产部署；未访问线上服务。
- **最终截图验收：60/60 逐像素相同，different=0，onlyInA=[]，onlyInB=[]。** 使用 `smooth-shots-driver.ts shoot` 在 `cc4a984a` 原始应用构建与 D5 改后构建各拍 60 张，再运行原有逐像素 `compare`；覆盖完整应用 12 个入口及老师对话 empty / waiting / reply，390×844、1280×860，日 / 夜。最终目录 `/tmp/studywam-d5-shots-before-no-partial`、`/tmp/studywam-d5-shots-after-no-partial`，结果 `/tmp/studywam-d5-logs/compare-no-partial.json`。没有修改比较算法、添加阈值、遮罩、过滤像素或改图片。
- 截图夹具排查与差异：最初的 preview 曾随父 shell 退出，连接拒绝；改为由本轮会话持有启动外壳，启动持锁后释放锁，供截图 / follow 串行取得。固定合成增量后首轮为 58/60，两张桌面 waiting 各差 7 / 17 像素；仅关闭 GPU / 截图动画后为 56/60；补齐合成阶段与线程设置后为 57/60，残留 history、chat、waiting 三图各差 8–9 个边缘像素，没有正文或布局位移。初步怀疑为绘制 / 局部重绘精度差异，不能单凭这些差异断言产品回归或忽略验收。另做空聊天页前后各 3 次探针，三组逐像素相同。最终截图统一固定 sRGB、关闭 GPU、线程动画 / 滚动、局部栅格化和 Skia 运行时优化，并等待全部合成阶段；在相同设置下**重新拍完整前后两套 60 张**才得到零差异。截图设置只作用于测试浏览器，应用 CSS、铅笔滤镜、布局及正常浏览器行为未为截图作补偿。没有缩减矩阵或挑选替换单张图片。
- **消息 / 滚动验收：`smooth-driver.ts follow` 12/12 通过**，保留默认 4× CPU、每类 3 次；自己的消息可见、长回复停在开头、历史阅读位置保持（3 次均 1050→1050）、没有截断，pageErrors / failures 均为空。此驱动使用正常浏览器配置，没有沿用截图专用的栅格化设置。截图驱动最后调整后再次加锁 `typecheck:tests` 通过。
- 原始证据全部在 `/tmp/studywam-d5-logs/`：逐文件 `.tap`、两套 typecheck 日志、构建日志、各轮 shoot / compare JSON 与 stderr、`follow.json` / `follow.err`；最终截图如上一条。早期 58 / 56 / 57 的结果保留供核对，不当成通过。`cc4a984a` 的复拍使用 detached 临时 worktree `/tmp/studywam-d5-baseline` 和独立构建目录 `/tmp/studywam-smooth-dist-d5-before`；node_modules 仅链接共用依赖，没有安装 / 删除依赖。
- 风险与收尾：NodeMark 留给演示页可见插图，不应在后续清理中误删；此次截图零差异只对应固定的合成账号矩阵，不代替安卓真机验收。两个已有专用浏览器驱动的选择器已同步，未另跑整套演示 / 同学群聊驱动；本项要求的完整应用截图与 follow 已通过。自建 preview 全部关闭，临时 baseline worktree 已删除；保留日志、两份构建和截图供审阅。仅推送指定分支，未开 PR、未合并、未触碰 main 或线上服务。

### c2

- 执行者：grokbot；分支 `grokbot/c2-style-browser-review`；2026-11-14。开工基线 `333da162`，认领提交 `920ff260`。仅执行 C2，不改 ROADMAP、C3、U1–U5、V4，不操作旧 PR 或 E2 提交。
- 新增本地驱动 `test/browser/c2-states-driver.ts`：在完整应用壳内，390×844 / 1280×860 × 日 / 夜，摆出六类状态。搜索框先从真实书架 UI 创建书本；主页输入框、发送后的追问框和老师气泡走真实应用与合成回复；主按钮、队友组字框、已保存按钮和复习浮层使用产品类名、层级及 CSS 的合成 DOM 样本。组字类直接模拟，不声称已验收原生输入法；保存浮层是视觉样本，不触发真实评分保存。
- 历史对照严格读取 `git show e38c572e^:<文件>` 的六份 CSS，在 Playwright 拦截的 Vite 模块响应中替换 `__vite__css`，保留各文件原本的插入位置；每组断言六份均已替换。源码没有临时还原或提交历史 CSS。新样式不使用 box-shadow，不放宽三个 CSS 棘轮或新增豁免。

| C2 位置 | 前后截图后结论与处理 |
|---|---|
| 主按钮按下 / 同时键盘焦点 | 发现明显回归：#585 的内侧 outline 被全局鼠标焦点 / 键盘焦点规则覆盖，原内环消失。改成 `:active::before` 的 2px 描边，使用 `--radius-hand`，保留外侧键盘 outline 和既有手绘外框。复拍同时断言 `:active`、`:focus-visible`、外侧 solid outline 与内侧 2px solid border。 |
| 组字底线 / 多行滚动 | 发现明显回归：真实主页的渐变被后加载的纸面 / 桌面背景简写清除（修复前计算值为 background-image:none）；老师追问框也有更具体的背景重置。增加应用内纸面 textarea 组字状态选择器，真实主页 / 追问框在日夜、两种宽度都保留渐变，滚动后线仍贴框底。队友样本前后只有绘制方式变化，无明显观感差异，不修改 teammates.css。 |
| 书架搜索聚焦 | 先造书本后聚焦实际搜索框。前后均是贴底墨线，线宽 / 位置没有明显差异；不修改 notebooks.css。 |
| 已保存按钮青条 | 日 / 夜、普通 / 鼠标 hover 下均可见青条，圆角附近仅有细微绘制差别，hover 未清掉渐变；不修改 theme.css。 |
| 复习保存状态浮层 | 去掉阴影后，日间浮层与下面同色内容的分界明显变弱。将浮层原 1px 边框从 `--rule` 改为已有 `--edge`，保持覆盖定位、背景与圆角，日夜均能看清边界；没有恢复模糊阴影。 |
| 老师 / 学生夜间气泡 | 合成短气泡与真实回复均核对；旧淡影仅影响边缘，夜间没有明显的正文、布局或可读性差异，保留去阴影结果，不修改 teacherBubbles.css。 |

- 夹具修正：共用 node_modules 是指向其他工作区的符号链接，原 Vite dev 的 allow list 拒绝本地字体。`smooth-app-server.ts` 仅把共用依赖的真实目录加入本地 dev allow list；最终定向驱动要求字体 / CSS 响应无失败、pageErrors / 未模拟 API 均为空。没有安装或删除依赖，没有访问线上服务。
- 定向验证：全部持 `/tmp/studywam-heavy.lock`，逐文件执行指定 strip-types / no-warnings / test-concurrency=1 命令。共 **23 项：22 通过、1 失败**：`css-root-has-ratchet.test.ts` 2/2、`css-touch-baseline.test.ts` 3/3、`design-tokens.test.ts` 12/13、`button-press-feedback.test.ts` 2/2、`composer-ime-visual.test.ts` 1/1、`teammates-composer-ime.test.ts` 1/1、`review-chat-item-status-overlay.test.ts` 1/1。唯一失败是原有 U1 `focus.css:45` 的 focus-visible outline 检查，未修改。按压测试保留原缩放、快速按下 / 回弹、reduced-motion 断言，内环断言改查独立描边。实现初稿使用 inherit 圆角被棘轮拒绝，已改用原按钮的圆角令牌，最终只剩 U1。
- 加锁 `npm run typecheck:app`、`npm run typecheck:tests` 均通过；未跑完整 verify、全量测试或生产构建。使用本地 dev 夹具，SMOOTH_PORT=5894、SMOOTH_BASE=http://127.0.0.1:5894、SMOOTH_DIST=/tmp/studywam-smooth-dist-c2（dev 无构建产物）；Playwright 使用用户指定路径。
- **定向截图最终结果：104 张，52 对；2 对逐像素相同、50 对不同，无缺图。** 每组 13 张，分别为 shelf-focus、primary-active-focus、primary-active、ime-top、ime-scrolled、saved、saved-hover、review-overlay、bubbles、actual-ime-top、actual-ime-scrolled、actual-bubbles、actual-followup-ime-scrolled。前后目录均在 `/home/box/work/studywam-1114/logs/c2-shots/` 的 `before/` / `after/`；`results.json` 保存状态断言与计算样式，`c2-states-compare.json` 保存逐图差异范围。组字 / 焦点断言全部通过；最终字体 / CSS 失败、pageErrors、未模拟 API 均为零。
- 定向像素差异不作为「必须相同」的门槛：样本同屏包含内环、浮层、青条和气泡，完整帧会累计这些变化。390 的两张 shelf-focus 完全相同，其余 24 张移动端帧与 26 张桌面帧均有差异，六类观感结论见上表。**历史全文件还原的额外差异**：#585 同批把 `--msc-shell-divider` 从 desktop-shell.css 移进 theme.css；本轮按指定提交还原 theme.css，而保留当前 desktop-shell.css，因此历史组缺该令牌，桌面分隔线与几何有约 1px 差别，不能把它归为这次修复的回归，也没有为此改产品样式或遮罩截图。真实回复截图还包含去掉淡影与旧 CSS 规则的差别；没有据像素数量宣称夜间气泡完全相同。
- **完整应用补充对照：修复前后各 60 张，60/60 逐像素相同，different=0，onlyInA=[]，onlyInB=[]。** 基线使用本分支开工代码 `333da162`，仅在 Vite 模块响应中恢复两份本次产品 CSS 的原文；与最终 CSS 对照，隔离历史全文件还原带来的额外变化。沿用 `smooth-shots-driver.ts` 原来的 12 个入口 + 老师 empty / waiting / reply × 两种宽度 × 日夜矩阵、完整截图和逐像素比较，无阈值 / 遮罩 / 过滤。临时包装脚本仅加本地来源拦截与原 CSS 响应替换，已移至截图证据目录，不入库。结果见 `shell-before/`、`shell-after/`、`c2-shell-compare.json`。
- **跟随滚动：`smooth-driver.ts follow` 12/12 通过**，默认 4× CPU、每类 3 次；自己的消息可见、长回复停在开头、无截断，读历史三次均保持 1010→1010。没有修改 follow 驱动或缩减次数。最后 `git diff --check` 通过；自建 dev 已关闭，没有停止其他执行者进程。
- 原始证据：全部保存在 `/home/box/work/studywam-1114/logs/c2-shots/`，共 224 张 PNG；另外包含最终定向驱动日志、results.json、两组 compare JSON、完整应用截图包装脚本、follow JSON / 空 stderr、逐文件单测和两套 typecheck 日志。不入库；初次字体失败的截图已由字体正常的完整两组重新拍摄覆盖，未将初次结果当作验收。
- 与清单差异：额外补了真实主页与老师追问输入框，以免脱离页面上下文的样本漏掉 CSS 覆盖；除了三处实际视觉修复，仅修本地字体访问与增加验收驱动。旧 CSS 通过模块响应临时还原，避免写回工作区；不改产品数据协议、文案或存储。
- 风险与安卓影响：两份产品 CSS 会随下一次 APK 打包带入；没有改登录 / 会话、CSP、cookie / localStorage / IndexedDB 协议、service worker、外部脚本或安全区。仅本地 Chromium 验证，未做原生输入法、安卓真机 / 模拟器或触屏 hover 验收；合成浮层不能证明真实保存链路。无迁移、付费调用、生产开关或密钥变更。本轮仅推指定非 main 分支，不开 PR、不合并、不部署，无 Worker 版本号。


### c3

- 执行者：grokbot；分支 `grokbot/c3-action-settle-screenshots`；2026-11-14。开工基线 `ea3dbb69`（当时 `origin/main`），认领提交 `359e2b34`。只做 C3；不改 ROADMAP、C2、U1–U5、V4，不操作旧 PR 或 E2 提交。
- 字重审计：按指定 `rg -n "font-weight:\s*(600|700|bold)" src --glob "*.css"` 逐条查看 **135 处声明、35 份 CSS**，核对选择器、字号、颜色、相关组件的标题 / 正文及后加载覆盖。按目录：根目录 CSS 49、account 6、app 2、auth 15、backup 3、explain 6、help 1、i18n 1、mcp-widgets 3、memory 5、multiplayer 2、notebooks 2、notion 1、payment 14、pwa 3、review 4、search 1、solve 3、subscription 9、teammates 4、ui 1（合计 135）。逐条规则原文和行号留在证据目录 `weight-audit.json`；没有把字重声明全局替换。
- 最终修改 **4 个选择器、3 份 CSS**：

| 位置 | 原层次问题 | 最终处理 |
|---|---|---|
| `msc-theme.css` `.msc-batch-check-title` | 通用批量结果标题与 remainder 都是 13px / ink；paper-batch-result 下另有独立的大标题覆盖，但未覆盖通用 pending / stalled 等状态 | 通用标题设为 15px；保留纸面结果 22px / embedded 18px 的既有覆盖 |
| `msc-theme.css` `.msc-generated-shelf > summary` | 生成内容收纳栏标题与普通内容均继承 16px / ink | 标题设为 18px，保留披露箭头和正文 |
| `teammates/botProfiles.css` `.msc-bot-profile-group legend` | 同学学习水平分组标题与选项标签同为继承的 14px / ink | 分组标题设为 16px，字段标签保持 14px |
| `teammates/teammatesPage.css` `.msc-mates-group-members legend` | 群成员分组标题与成员标签同字号、同为 ink | 分组标题使用已有 `--ink-soft`，成员保持 ink |

- 未修改的规则：页面 / 卡片大标题、数值与角标已有字号差异；状态、选中入口已有颜色、边框、底色或下划线；列表标题与摘要、记忆块名与摘要已有 ink / ink-soft / ink-faint 区别；讲题引用 / 数学预览的 summary 与正文已有颜色差异；老师正文的小标题与 strong 已有字号 / 朱色短线 / 荧光底。初稿曾给选题标题与批改进度标题加字号，浏览器计算样式与源码后段覆盖确认它们的说明已为 12px / ink-soft，因此撤掉这两处额外调整。`font-synthesis-weight: none` 原样保留；保留 Kalam 的真实粗体。
- 本地夹具：`smooth-app-bootstrap.ts` 尊重驱动预先写入的 `studywam-locale`，缺省仍为 zh；仅 `?smoothVisuals=1` 导入 `c3-visual-fixture.ts`。此夹具给出有中英混排的人类 / 老师房间消息、成员与记忆条目；房间 fetch 和 WebSocket 均为内存静态协议，拒绝未知 socket / 写操作，记忆只接受 list；记忆建议返回空清单。私聊 / 群聊复用既有 `?smoothTeammates=1` 造数。产品代码没有新增数据或存储协议，没有线上服务、密钥或付费模型调用。
- 验证：所有单测、typecheck、夹具构建和浏览器驱动均使用 `/tmp/studywam-heavy.lock`，逐文件运行。三个 CSS 棘轮共 **18 项：17 通过、1 已知失败**：`css-root-has-ratchet.test.ts` 2/2、`css-touch-baseline.test.ts` 3/3、`design-tokens.test.ts` 12/13。唯一失败是既有 U1「键盘焦点：focus-visible 块不得取消 outline」（`src/focus.css:45`），未放宽规则、未加豁免。`typecheck:app`、`typecheck:tests` 通过；夹具 build 成功，仅既有大 chunk 提醒；`git diff --check` 通过。未跑完整 verify、全量测试或产品生产部署。
- **C3 补充截图：16/16 组、208 张完成**。`c3-shots-driver.ts` 在完整应用中覆盖 zh / en × 390 / 768 / 1000 / 1280（高度 900）× 日 / 夜；每组 13 张：home、teacher、private、group、group-settings、room、room-members、subscription、payment-topup、settings、teacher-settings、memory、hierarchy。老师对话走真实发送和本地合成回复；英文 UI 的老师回复仍沿用夹具中文数学内容，房间另有明确的英文 / 中文混排消息。记忆页展开真实条目。支付图通过点击补充包显示现有 PaymentGate，只读查询本地假订单，不点击付款 / 上传 / 建单 / 激活。管理员内容未拍，原因见下。
- 补充矩阵最终检查：**pageErrors=0、字体 / CSS 失败=0、unmocked=0、横向溢出=0**；16 组中四个修改标题与正文的计算字号 / 颜色区别 **64/64**。hierarchy 是挂在应用壳中的合成 DOM 诊断样本，暂时隐藏主列原内容，不能代替真实业务交互验收。除该诊断样本外其余截图均为现有真实页面。另用证据目录内的 `member-settings.ts` 走真实同学编辑页，在相同 16 组环境下补拍 **16 张**；标题 / 选项字号为 16px / 14px，**16/16** 通过。老师设置页本身没有 legend，未用它冒充同学学习水平分组验证。
- **完整应用最终对照：前后各 60 张，60/60 逐像素相同，different=0，onlyInA=[]，onlyInB=[]。** 使用原 `smooth-shots-driver.ts shoot` 和原 `compare`，未改比较算法、阈值、遮罩、过滤或图片。基线在仅有认领文档改动时，从与 `origin/main`（`ea3dbb69`）相同的应用 / 夹具构建；最终构建包含本轮四处样式和夹具修正。覆盖默认 12 个入口 + 老师 empty / waiting / reply × 390×844、1280×860 × 日夜。四个修改标题不在空账号默认矩阵的可见状态里，零差异表示既有入口未受影响，不能代替上面的定向截图 / 计算样式验证。
- 原始证据均在 `/home/box/work/studywam-1114/logs/c3-shots/`，不入库：`before/`、`after/` 各 60 张，`targeted/` 208 张与 results.json，`member-settings/` 16 张与 results.json，最终 `compare.json`、各驱动 stdout / stderr、逐文件 TAP、两套 typecheck 与两次构建日志，以及基线 135 条规则原文的 `weight-audit.json`。最终验收使用 **344 张**（120 + 208 + 16）；初稿补充截图保存在 `targeted-initial/`，初稿比较在 `compare-initial.json`，不计入最终验收。初稿因记忆建议接口未模拟而出现错误面板，补齐只读 list 后重拍完整 16 组；没有拿初稿当通过。追加同学编辑截图先只滚到 legend、选项可能贴近屏底，改为滚到整个 fieldset 后完整重拍 16 组。
- 收尾：已审阅最终 diff；自建 5458 preview 已关闭，未启动其他 dev / preview 或停止其他执行者进程。使用 `/tmp/studywam-smooth-dist-c3` 的本地夹具构建；没有安装 / 删除共用 node_modules。
- 与清单差异：增加可重复运行的 `c3-shots-driver.ts` 和本地显式启用的视觉数据模块；没有修改消息渲染 / 导航 / 滚动逻辑，未运行 C2 状态对照或扩大到其他编号。管理员内容未验：合成身份的 `isAdmin=false`，没有伪造管理员授权或访问真实管理员服务。支付覆盖实际充值支付区域的只读展示，不覆盖建单、凭证提交、到账或激活。
- 风险与安卓影响：三份共享 CSS 会随下次 APK 打包带入；只以本机 Chromium 证明此合成账号矩阵的视觉结果，没有安卓真机 / 模拟器验收，不能据此承诺原生字体栅格化、低分辨率设备和实际触摸体验。没有改登录、会话、CSP、cookie / localStorage / IndexedDB 产品协议、service worker、第三方域名或安全区；夹具语言设置只作用于本地测试入口。无迁移、生产开关或密钥变更。仅推指定非 main 分支，不开 PR、不合并、不部署，无 Worker 版本号。

### v1a

- 实施：V1 第一部分，仅按压与层级；执行者 grokbot，分支 `grokbot/v1a-press-z-tokens`。新增 4 个按压令牌，57 处按压引用；新增 17 个层级令牌，替换 26 处全局层级。原有 21 处局部 -1/1/2 保留，测试逐文件、选择器、值限制数量。
- 层级盘点（origin/main `d4524c34`；47 处数字声明、20 种数字值，另有 1 处 `auto`；下表列出全部选择器，同值不拆级，各值完全不变）：

| 原值 | 令牌 / 保留原因 | 文件与选择器（重复声明分别列出） |
|---|---|---|
| auto | 保留：单栏时回到文档流，不设层级 | `src/app/phoneSlim.css` `:root[data-home-view="pane"] .msc-app .msc-conversation-viewport > .msc-jump-to-latest` |
| -1 | 保留：装饰在内容后 | `src/msc-theme.css` `.msc-bounce-trace`<br>`src/teacherThread/teacherBubbles.css` `.msc-conversation-column.is-teacher-bubbles > .msc-chat-composer.msc-composer::before` |
| 1 | 保留：局部兄弟顺序 | `src/auth/cover.css` `.swam-cover__inner`<br>`src/memory/memory.css` `.msc-memory-switch input`<br>`src/msc-theme.css` `.msc-header`<br>`src/msc-theme.css` `.msc-page`<br>`src/msc-theme.css` `.msc-image-viewer-trigger:focus-visible`<br>`src/msc-theme.css` `.msc-image-lightbox-dialog`<br>`src/msc-theme.css` `.msc-confirm-dialog`<br>`src/msc-theme.css` `.msc-bounce[data-motion="open"] .msc-bounce-ball:nth-child(2)`<br>`src/msc-theme.css` `.msc-bounce[data-motion="swap"] .msc-bounce-ball:nth-child(1)`<br>`src/multiplayer/multiplayer.css` `.msc-room-panel-head`<br>`src/notebookStudy/notebookMaterials.css` `.msc-material-remove`<br>`src/pwa/pwa.css` `.pwa-install-guide`<br>`src/teammates/teammatesPage.css` `.msc-mates-limit`<br>`src/ui/actionMenu.css` `.msc-action-menu` |
| 2 | 保留：局部兄弟顺序 | `src/app/phoneSlim.css` `.msc-app .paper-solve-page .paper-home-sheet > .msc-home-composer`<br>`src/desktop-shell.css` `.msc-desktop-sidebar`<br>`src/notebooks/notebooks.css` `.msc-notebook-spine`<br>`src/reviewChat/reviewChat.css` `.msc-review-chat-rate > .msc-review-chat-buttons ~ .msc-review-chat-hint, .msc-review-chat-rate > .msc-review-chat-buttons ~ .msc-review-chat-error`<br>`src/teacherThread/teacherThread.css` `.teacher-thread > .teacher-thread-status` |
| 3 | `--z-raised` | `src/msc-theme.css` `.msc-jump-to-latest`<br>`src/msc-theme.css` `.msc-generated-replace-menu` |
| 5 | `--z-sticky` | `src/desktop-shell.css` `.msc-header`<br>`src/msc-theme.css` `.msc-session-footer`<br>`src/teammates/teammates.css` `.msc-mention-picker` |
| 6 | `--z-sticky-front` | `src/desktop-shell.css` `.msc-workspace-resize`<br>`src/msc-theme.css` `.msc-session-header` |
| 30 | `--z-floating` | `src/notebooks/notebooks.css` `.msc-notebook-selection-bar` |
| 40 | `--z-panel` | `src/msc-theme.css` `.msc-history-prune-layer`<br>`src/sideChat/sideChat.css` `.msc-side-chat-entry.is-open` |
| 55 | `--z-room-drawer` | `src/multiplayer/multiplayer.css` `.msc-room-drawer` |
| 60 | `--z-drawer` | `src/annotation/marks.css` `.msc-mark-actions`<br>`src/app/navDrawer.css` `.msc-nav-layer` |
| 70 | `--z-overlay` | `src/msc-theme.css` `.msc-confirm-layer` |
| 79 | `--z-selection` | `src/replyQuote/replyQuote.css` `.msc-reply-quote-selection-button` |
| 80 | `--z-dialog` | `src/review/reviewCardSource.css` `.msc-review-source-layer`<br>`src/ui/actionMenu.css` `.msc-action-menu-layer` |
| 81 | `--z-dialog-front` | `src/replyQuote/replyQuote.css` `.msc-reply-quote-sentence-layer` |
| 90 | `--z-image-viewer` | `src/msc-theme.css` `.msc-image-lightbox` |
| 219 | `--z-onboarding-notice` | `src/help/onboarding.css` `.help-onboarding-notice` |
| 220 | `--z-onboarding` | `src/help/onboarding.css` `.help-onboarding-layer` |
| 1000 | `--z-modal` | `src/notebooks/notebooks.css` `.msc-notebook-modal-layer`<br>`src/pwa/pwa.css` `.pwa-update-banner` |
| 1100 | `--z-toast` | `src/notebooks/notebooks.css` `.msc-notebook-saved-notice` |
| 1200 | `--z-priority` | `src/account/maxGift.css` `.max-gift-overlay`<br>`src/pwa/pwa.css` `.pwa-install-guide-layer` |

- 按压盘点：

| 原值 | 令牌 | 数量 | 判断 |
|---|---|---|---|
| 0.96 | `--press-scale-strong` | 1 | 主按钮更明确的反馈，保留 C2 已验收幅度 |
| 0.97 | `--press-scale` | 47 | 默认按压 |
| 0.98 | `--press-scale-soft` | 7 | 小控件、封面、菜单和标签轻按，保持原反馈 |
| 0.99 | `--press-scale-gentle` | 2 | 学习模式标签与记忆宽行，避免整行明显缩小 |

- `.94` 为选中态关键帧，`.99` 的 student-in 为入场关键帧；其余 sheet/pop/pending 与加载图形的缩放均非按压，不替换。按压无裸数字豁免。
- 非默认按压逐项保留：0.96 为 `.msc-btn-primary`；0.98 为联机页按钮组、年级标签、引用句子操作、说话人 / 同学头像、书架封面、标注徽标、操作菜单；0.99 为 `.msc-notebook-study-modes label` 与 `.msc-memory-block-head`。令牌化不调整选择器、过渡、reduced-motion 或内描边。
- 与交接清单的差异：本批按用户拆分要求只处理按压与层级；断点和字号留待后续。当前基线实数是 57 条按压声明、20 种层级值（交接文档统计为较早版本的 63 处 / 19 种）。为确保逐像素一致，对 0.96/0.98/0.99 保留命名令牌，没有统一改值；17 级阶梯完全保留原数值，不压缩层级。
- 风险与安卓影响：网页和 APK 共用这些 CSS；下一次安卓打包带入，未跑安卓真机 / 模拟器。纯结构令牌替换，不涉及登录、存储、CSP、外部脚本、数据库迁移、付费调用或生产开关。全局顺序已按原值保留，但截图矩阵不覆盖全部叠层同时打开的状态。仅推非 main 分支，不发布；无 Worker 版本号。U1 已知焦点失败原样保留，未触碰 U1–U5、V4，未改 ROADMAP。
- 验证（所有重命令加 `flock /tmp/studywam-heavy.lock`，逐文件、并发 1）：159 个相关测试文件，406 项，405 通过、1 失败、0 跳过；唯一失败是既知 U1 `design-tokens.test.ts :: 键盘焦点：focus-visible 块不得取消 outline`（未修改该文件）。新棘轮 `press-z-tokens.test.ts` 4/4；`css-root-has-ratchet.test.ts` 2/2；`css-touch-baseline.test.ts` 3/3；`design-tokens.test.ts` 12/13。53 个既有测试文件仅将按压字面值断言替换为对应令牌，保留原行为断言。`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。未跑完整 verify 或全量 npm test。
- 浏览器：由 `git archive origin/main`（`d4524c34`）构建改动前产物，当前分支构建改动后产物；使用入库 `smooth-shots-driver.ts shoot`，完整应用 390×844 / 1280×860 × 日 / 夜，每组 60 张；`compare` 结果 **identical 60、different 0、onlyInA/B 均为空**。两次 preview 使用 5800，已关闭。截图在 `/tmp/studywam-v1a-shots-before`、`/tmp/studywam-v1a-shots-after`，比较 JSON 为 `/tmp/v1a-compare.json`，构建输出分别为 `/tmp/studywam-smooth-dist-v1a-before`、`/tmp/studywam-smooth-dist-v1a`。额外将令牌展开后对照 origin/main，47 个改动 CSS 文件的全部选择器、声明顺序和值等价（`/tmp/v1a-css-equivalence.log`）。

<details>
<summary>本批逐个运行的相关测试文件（159 个）</summary>

通过 `rg -l -F` 搜索所有改动 CSS 的完整路径及文件名，结合迁移断言文件、新棘轮和三个必跑棘轮确定范围；每个文件独立执行 `flock /tmp/studywam-heavy.lock node --experimental-strip-types --no-warnings --test --test-concurrency=1 test/<文件>`。以下文件除 design-tokens 的 U1 外全部通过：

```text
test/account-sections-paper-touch.test.ts
test/action-menu-item-active.test.ts
test/action-menu-overscroll.test.ts
test/action-menu.test.ts
test/active-session-layout.test.ts
test/annotation-marks-paper-touch.test.ts
test/appearance-paper-touch.test.ts
test/appearance.test.ts
test/auth-cover-paper-touch.test.ts
test/auth-form-paper-touch.test.ts
test/auth-loading-dvh.test.ts
test/backup-paper-touch.test.ts
test/body-text-scale.test.ts
test/break-state.test.ts
test/button-press-feedback.test.ts
test/chat-send-layout.test.ts
test/chat-starter-tap.test.ts
test/community-paper-touch.test.ts
test/composer-add-image-item-active.test.ts
test/composer-autosize.test.ts
test/composer-height-transition.test.ts
test/composer-ime-visual.test.ts
test/composer-placeholder-token.test.ts
test/composer-safe-area-stack.test.ts
test/composer-textarea-cap.test.ts
test/composer-tool-press.test.ts
test/cover-focus-ring.test.ts
test/cover-otp-active.test.ts
test/css-root-has-ratchet.test.ts
test/css-touch-baseline.test.ts
test/design-tokens.test.ts
test/desktop-layout.test.ts
test/desktop-main-column-pad.test.ts
test/desktop-sidebar-ipad-spacing.test.ts
test/desktop-sidebar-scrollbar.test.ts
test/error-msg-paper-reserve.test.ts
test/explain-annotation-card-active.test.ts
test/explain-annotation-marker-sup.test.ts
test/explain-checked-card-active.test.ts
test/explain-draft-paper-touch.test.ts
test/explain-scroll-contain.test.ts
test/explain-streaming-paper-touch.test.ts
test/explain-summary-tap-active.test.ts
test/flashcards-paper-touch.test.ts
test/follow-log.test.ts
test/fonts-fout-fallback.test.ts
test/header-sidebar-junction.test.ts
test/header-title-cls.test.ts
test/help-link-active.test.ts
test/help-page-focus-ring.test.ts
test/help-scroll-margin.test.ts
test/help-sidebar-nav.test.ts
test/history-view-tab-active.test.ts
test/home-composer-toolbar.test.ts
test/home-empty-welcome-height.test.ts
test/home-page.test.ts
test/home-tool-button-active.test.ts
test/home-welcome-paper-touch.test.ts
test/home-workspace-navigation.test.ts
test/image-add-placeholder-active.test.ts
test/image-lightbox-content-overscroll.test.ts
test/image-lightbox-motion.test.ts
test/image-strip-cls.test.ts
test/ink-selection-theme.test.ts
test/input-focus-transition.test.ts
test/ipad-back-arrow-breakpoints.test.ts
test/katex-cls.test.ts
test/keyboard-shell-inset.test.ts
test/language-switch-paper-touch.test.ts
test/learning-stage-chip.test.ts
test/main-column-single-scroll.test.ts
test/mate-look-picker-paper-touch.test.ts
test/material-recognition-paper-touch.test.ts
test/max-gift-dialog-overscroll.test.ts
test/max-gift-later-active.test.ts
test/max-gift-section-height.test.ts
test/memory-paper-touch.test.ts
test/mention-picker-active.test.ts
test/mention-picker-overscroll.test.ts
test/motion.test.ts
test/multiplayer-paper-touch.test.ts
test/my-settings-back-active.test.ts
test/new-device-prompt-paper-touch.test.ts
test/night-ink-faint-contrast.test.ts
test/notebook-finishing.test.ts
test/notebook-modal-dvh.test.ts
test/notebook-modal-overscroll.test.ts
test/notebook-study-paper-touch.test.ts
test/notebooks-shelf-empty-cls.test.ts
test/notebooks-shelf-paper-touch.test.ts
test/notion-card-press.test.ts
test/onboarding-paper-touch.test.ts
test/opener-visible-when-sidebar-hidden.test.ts
test/pagination-tabular.test.ts
test/pane-breakpoint-alignment.test.ts
test/paper-account-paper-touch.test.ts
test/paper-auth-android-active.test.ts
test/paper-auth-placeholder.test.ts
test/paper-explain-history-overscroll.test.ts
test/paper-explain-history-safe-area.test.ts
test/paper-scrollbar-theme.test.ts
test/paper-solve-sidebar-overscroll.test.ts
test/phone-slim-composer-align.test.ts
test/phone-slim-jump-back.test.ts
test/polish-2026-10-25.test.ts
test/presence.test.ts
test/press-z-tokens.test.ts
test/product-mode.test.js
test/pwa-install-close-tap-target.test.ts
test/pwa-install-guide-overscroll.test.ts
test/pwa-install-paper-touch.test.ts
test/qing-not-button-affordance.test.ts
test/recent-history-press.test.ts
test/recent-overscroll.test.ts
test/recognition-pages-overscroll.test.ts
test/redo-problem-desktop-overscroll.test.ts
test/reply-incomplete-slot.test.ts
test/reply-quote-paper-touch.test.ts
test/reply-quote-sentences-overscroll.test.ts
test/reply-quote-text-overscroll.test.ts
test/restricted-shell-app-height.test.ts
test/review-queue-paper-touch.test.ts
test/review-recall-paper-touch.test.ts
test/review-source-dialog-dvh.test.ts
test/review-source-dialog-overscroll.test.ts
test/rich-text-typography.test.ts
test/room-panel-overscroll.test.ts
test/search-paper-touch.test.ts
test/session-divider-contrast.test.ts
test/shelf-search-focus-ring.test.ts
test/side-chat-overscroll.test.ts
test/side-chat-textarea-focus.test.ts
test/side-chat-wide-overscroll.test.ts
test/side-chat-width-transition.test.ts
test/sidebar-item-active.test.ts
test/speaker-paper-touch.test.ts
test/spring.test.ts
test/student-plan-paper-touch.test.ts
test/study-image-label-padding.test.ts
test/study-image-retry-active.test.ts
test/teacher-byline-cls.test.ts
test/teacher-byline.test.ts
test/teacher-chat-space-layout.test.ts
test/teacher-reply-scroll-motion.test.ts
test/teammates-composer-border-transition.test.ts
test/teammates-composer-ime.test.ts
test/teammates-foot-keyboard-pad.test.ts
test/teammates-memory-summary-tap.test.ts
test/teammates-more-panel-overscroll.test.ts
test/teammates-relay-active.test.ts
test/teammates-starter-active.test.ts
test/teammates-voice-error-flow.test.ts
test/theme-transition-paper.test.ts
test/voice-listening-motion.test.ts
test/working-line-motion-row.test.ts
test/working-line.test.ts
test/workspace-resize-select.test.ts
test/wrong-book-route-render.test.ts
test/wrongbook-empty-actions-tap.test.ts
```

</details>


### v1b

- 执行者：grokbot（Codex 编码执行）；分支 `grokbot/v1b-breakpoint-type-tokens`；2026-11-14。基线 `origin/main` / `8a5d9ef5`，首个提交 `78d88fc9` 仅认领。本批只做 V1 第二部分，不改 ROADMAP、U1–U5、V4，不开 PR、不合并、不部署。
- 断点：在 DESIGN_SYSTEM §2.5b 固定 480 / 720 / 1024 / 1440px，新增查询使用 min-width B / max-width B−1；1024 与 WORKSPACE_WIDE、HOME_SINGLE_COLUMN_QUERY 的 1023 上界由测试固定。其余历史断点保留，未动单栏导航或返回按钮阈值。
- 两处安全合并逐条决定：① `memory.css` 的 `.msc-memory-header` 只控制标题 / 计数的横排或竖排，760 → 719，720–760 恢复横排；② 同文件 `.msc-memory-block-head` / `.msc-memory-block-summary` 只控制名字、摘要、日期从两行到一行的网格布局，760 → 719，摘要继续使用原有省略规则。未改点击、展开、导航、存储或业务数据，未批量替换其他媒体查询。完整应用的中英文边界检查见下文。
- 字号：`theme.css :root` 新增 8 级 --fs-xs / sm / md / body / lg / xl / 2xl / 3xl，值为 12 / 13 / 14 / 15 / 16 / 18 / 24 / 32px。仅迁移 `report/report.css` 的 8 条 font-size 声明，7 条等值替换，报告信条目 / 行动 / 变化说明共用的一条辅助文字规则从 12.5 → 13px（+0.5px）。20px 信件标题、rem、流体标题及用户字号缩放保持既有行为。未迁移其他页面。
- 棘轮：新增 `test/breakpoint-type-tokens.test.ts` 与 TS 存量表 `test/fixtures/breakpointTypeBaseline.ts`。扫描 `src/**/*.css`，名单外宽度按「文件 + 完整条件」限次数；字号扫描 font-size 和 font 简写，包含 calc / clamp 中的 px、排除简写行高与注释，按「文件 + 数值」限次数，种类与用量只能减少。不能跨文件或条件挪用预算，八级令牌只能在 theme.css :root 定义，未知 --fs- 令牌也失败。存量表是本批迁移后的剩余量：名单外宽度 **85 次 / 69 个文件条件键**，裸 px 字号 **521 次 / 286 个文件数值键 / 38 种值**；比交接文档旧统计更大，原因是扫描范围和版本不同，本批不以批量改值凑到旧数字。
- 验证：全部单元测试、typecheck、夹具构建与浏览器命令均加 `flock /tmp/studywam-heavy.lock`，单元测试逐文件运行；54 个文件共 **231 项，230 通过，1 项已知 U1 失败**。其中新棘轮 6/6、css-root-has 2/2、css-touch 3/3、design-tokens 12/13；唯一失败仍是 `src/focus.css:45` 在 focus-visible 里取消 outline，没有修改或豁免。`npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check` 通过。没有跑完整 verify、全量 npm test、总 typecheck 或生产应用构建；只构建了用户授权的本地截图夹具，出现既有 chunk 大小提醒。
- 源码正则测试：用 `rg -l 'theme\.css|memory\.css|flashcards\.css' test --glob '*test*'` 找到关联测试，最终改为报告页后再用 `rg -l 'report\.css' test --glob '*test*'` 补齐报告测试，逐个运行。除新测试外，现有断言全部原样通过，无需放宽或修改。最初检查过闪卡，但 `/cards` 已进入书架，最终撤回闪卡试改，仅报告页进入最终 diff；额外跑过的 flashcards-paper-touch 也列入下表。
- 标准截图：改前由 `git archive origin/main`（`8a5d9ef5`）独立目录构建，改后由当前分支构建。入库 `smooth-shots-driver.ts shoot` 在完整应用 390×844 / 1280×860 × 日 / 夜各拍 **60 张**；`compare` 为 **identical 60、different 0、onlyInA/B 均为空**，无不同文件。截图在 `/tmp/studywam-v1b-shots-before` / `-after`，对比 `/tmp/v1b-compare.json`；构建在 `/tmp/studywam-smooth-dist-v1b-before` / `/tmp/studywam-smooth-dist-v1b`，改前源码 `/tmp/studywam-v1b-before-src`。这些路径是本机证据，没有入库。
- 标准截图覆盖限制：390 / 1280 不在本次移动的 720–760 区间，默认夹具又没有有数据的报告信，因此 60 张相同不能证明这两种变化本身没问题。补用 `/tmp/v1b-boundaries.ts`，在完整应用中启用已有 smoothVisuals 合成记忆数据，对 390 / 719 / 720 / 740 / 760 / 761 / 1023 / 1024 / 1280 × 中 / 英 × 日 / 夜各验证一次：改前、改后各 **36/36**，标题横竖排和网格列数符合对应阈值，横向溢出 **0**、标题计数重叠 **0**、pageErrors **0**；实际查看了 720 英文日间记忆页。每边另在实际报告页壳中插入明确标记的 CSS 诊断 DOM，4/4 确认辅助文字改前 12.5px、改后 13px；它不是报告业务数据或生成流程的验收。
- 补充截图每边 **40 张**，对比 **24 相同、16 不同**：`{zh,en}-{day,night}-{720,740,760}-memory.png` 共 12 张因标题计数恢复横排、网格摘要恢复同排而变化；`{zh,en}-{day,night}-report-diagnostic.png` 共 4 张因辅助文字增加 0.5px 而变化。其余 390 / 719 / 761 / 1023 / 1024 / 1280 记忆页均逐像素相同。证据在 `/tmp/studywam-v1b-targeted-before` / `-after`，结果 `/tmp/v1b-targeted-compare.json`。所有请求限本机，未访问线上服务；preview 仅用 5867，均已关闭。
- 与清单差异与风险：按最小改动只合并记忆页两处断点、迁移报告页一组字号，其余全部保留基线；新增按文件次数限制比“种类不增”更严格。标准截图外补了上述边界 / CSS 诊断。较长实际记忆摘要仍按既有规则省略；不声称已验收有数据报告信的完整业务流程、所有历史断点或系统 200% 字号。无数据库迁移、生产开关、密钥、付费调用依赖。
- 安卓影响：CSS 随下次 APK 打包进入 WebView，720–760 CSS px 的平板 / 横屏记忆页和报告辅助文字会跟随上述变化；未改登录、存储、CSP、PWA、安全区、外部脚本或导航协议。仅做本机 Chromium，未做安卓真机 / 模拟器验收，不据此宣称安卓发布门槛通过。非 main 分支交付，无 Worker 版本号。

以下是本批逐文件最终结果（重复运行不重复计数）：

| 测试文件 | 通过 / 总数 |
|---|---|
| `test/action-menu.test.ts` | 4 / 4 |
| `test/active-session-layout.test.ts` | 5 / 5 |
| `test/appearance.test.ts` | 7 / 7 |
| `test/body-text-scale.test.ts` | 4 / 4 |
| `test/break-state.test.ts` | 22 / 22 |
| `test/breakpoint-type-tokens.test.ts` | 6 / 6 |
| `test/button-press-feedback.test.ts` | 2 / 2 |
| `test/chat-send-layout.test.ts` | 2 / 2 |
| `test/composer-autosize.test.ts` | 6 / 6 |
| `test/composer-height-transition.test.ts` | 1 / 1 |
| `test/composer-ime-visual.test.ts` | 1 / 1 |
| `test/composer-safe-area-stack.test.ts` | 1 / 1 |
| `test/css-root-has-ratchet.test.ts` | 2 / 2 |
| `test/css-touch-baseline.test.ts` | 3 / 3 |
| `test/design-tokens.test.ts` | 12 / 13 |
| `test/desktop-layout.test.ts` | 17 / 17 |
| `test/error-msg-paper-reserve.test.ts` | 1 / 1 |
| `test/flashcards-paper-touch.test.ts` | 1 / 1 |
| `test/fonts-fout-fallback.test.ts` | 1 / 1 |
| `test/header-sidebar-junction.test.ts` | 1 / 1 |
| `test/history-view-tab-active.test.ts` | 1 / 1 |
| `test/home-tool-button-active.test.ts` | 1 / 1 |
| `test/image-add-placeholder-active.test.ts` | 1 / 1 |
| `test/image-lightbox-content-overscroll.test.ts` | 1 / 1 |
| `test/image-lightbox-motion.test.ts` | 2 / 2 |
| `test/image-strip-cls.test.ts` | 1 / 1 |
| `test/ink-selection-theme.test.ts` | 1 / 1 |
| `test/input-focus-transition.test.ts` | 2 / 2 |
| `test/katex-cls.test.ts` | 1 / 1 |
| `test/keyboard-shell-inset.test.ts` | 1 / 1 |
| `test/main-column-single-scroll.test.ts` | 1 / 1 |
| `test/max-insights-entry-list-overscroll.test.ts` | 1 / 1 |
| `test/memory-paper-touch.test.ts` | 1 / 1 |
| `test/motion.test.ts` | 4 / 4 |
| `test/night-ink-faint-contrast.test.ts` | 1 / 1 |
| `test/pagination-tabular.test.ts` | 1 / 1 |
| `test/paper-scrollbar-theme.test.ts` | 1 / 1 |
| `test/polish-2026-10-25.test.ts` | 13 / 13 |
| `test/presence.test.ts` | 6 / 6 |
| `test/press-z-tokens.test.ts` | 4 / 4 |
| `test/product-mode.test.js` | 7 / 7 |
| `test/qing-not-button-affordance.test.ts` | 1 / 1 |
| `test/redo-problem-desktop-overscroll.test.ts` | 1 / 1 |
| `test/reply-incomplete-slot.test.ts` | 1 / 1 |
| `test/report-chart-min-height.test.ts` | 1 / 1 |
| `test/rich-text-typography.test.ts` | 8 / 8 |
| `test/session-divider-contrast.test.ts` | 1 / 1 |
| `test/spring.test.ts` | 4 / 4 |
| `test/teacher-byline.test.ts` | 6 / 6 |
| `test/teacher-reply-scroll-motion.test.ts` | 3 / 3 |
| `test/theme-transition-paper.test.ts` | 1 / 1 |
| `test/voice-listening-motion.test.ts` | 1 / 1 |
| `test/working-line-motion-row.test.ts` | 2 / 2 |
| `test/working-line.test.ts` | 49 / 49 |


### v2

- 执行者：Codex，沿用 `grokbot/v2-tokens`；基线 `7eb77a05`，接续已提交的产品 WIP `30e84817`。2026-11-14 本轮只完成滚动区验收与记录，没有重做或追加产品样式；分工表的「已完成（待合并）」只指本批滚动区，底部抽屉、弹窗基础件、列表行仍留待后续，不表示整个 V2 已完成。未改 ROADMAP、V3、V4、U1–U5，未合并 #261 / #321，未回退 `ac435f9b`。
- 做了什么：WIP 在 `msc-theme.css` 用一条低优先级 `:where(...)` 汇集 24 个历史滚动区选择器及新 `.msc-scroll-region` 的 `overscroll-behavior: contain`；原类名、局部布局、overflow、跟随行为均保留。完整共用类提供标准 thin / WebKit 6px 细滚动条及 `max(基础留白, 安全区)`；回合结束页追加该类，桌面基础留白 24px、窄屏 16px。规范写在 `docs/studywam-v2/DESIGN_SYSTEM.md`，测试通过 `test/fixtures/scrollContainment.ts` 沿原选择器核对局部规则及共用隔离规则。
- 映射与保留差异：历史滚动区仅迁移隔离声明，原隐藏滚动条、页面 padding、安全区所有权保持不变；完整细条 / 安全区类仅由回合结束页显式使用。固定根壳的 none、横向 / inline 轴、媒体查询内覆盖、抽屉和弹窗外壳继续留在原处；已有弹层内部内容滚动区仅共享隔离，不改其外壳或交互。当前声明总数 26，由新棘轮按文件及总量限制只减不增，未为通过检查增加豁免或放宽基线。与原清单「47 处全改用它」有此有意保留差异，避免统一样式改变既有隐藏条、横向滚动与安全区分工。
- 测试：用 `rg` 按 WIP 修改的 CSS / TSX 文件名搜索源码断言测试，并补齐 WIP 已改 overscroll 测试、三个 CSS 棘轮与新滚动区棘轮。逐文件加锁执行 **85 个文件，314 项，313 通过、1 项已知 U1 失败，无跳过**。`css-root-has-ratchet` 2/2、`css-touch-baseline` 3/3、`design-tokens` 12/13、新 `scroll-region` 3/3；唯一失败为 `design-tokens :: 键盘焦点：focus-visible 块不得取消 outline`（`src/focus.css:45`），未修改或豁免。两套 `npm run typecheck:app` / `npm run typecheck:tests` 和 `git diff --check` 通过。未跑完整 verify、全量 npm test 或总 typecheck。
- 标准截图：使用当前分支最终 CSS 加锁构建生产夹具 `/tmp/studywam-smooth-dist-v2`，本机 preview 5725。完整应用（带应用导航）390×844 / 1280×860 × 日 / 夜，整组重拍改后 **60 张**，最终目录 `/tmp/studywam-v2-shots-after`；与用户交接保留的 `/tmp/studywam-v2-shots-before` 60 张比较：**identical 60、different 0、onlyInA / onlyInB 均为空**，不同文件：无。原因是历史区域仅汇集等值隔离规则，本矩阵未触发回合结束页细条与安全区差异；不能据此宣称这部分在非零设备安全区上已验收。首轮本机 preview 生命周期导致连接拒绝、中断于 12 张，已重新启动并完整重拍，未计入最终证据；旧不完整目录保存在 `/tmp/studywam-v2-shots-after-incomplete-previous`。
- 截图证据：前后各 60 张复制到 `/home/box/work/studywam-1114/logs/v2-shots/before/`、`after/`；`compare.json` 为完整比较结果。该目录还含构建、截图、follow、类型检查日志，`tests/results.json` 及每个测试文件日志。图片与临时证据均不提交。
- follow：同一生产夹具下加锁运行入库 `test/browser/smooth-driver.ts follow`，保持默认每场景 3 次、CPU 4 倍降速，**12/12 全过**。停在回复开头 / 最底 / 距底 150px 发消息时，9/9 自己的消息可见、9/9 回复开头偏移 8px；流式中上翻读历史 3/3 保持位置（mid / end 均为 1050px）；12/12 长回复无截断，错误输出为空，结果见 `follow.json`。没有缩减次数、修改驱动或放宽断言。
- 范围与风险：产品改动沿用 WIP，本轮仅补交接文档。所有测试、构建、浏览器重任务通过 `/tmp/studywam-heavy.lock` 串行执行；本轮自行启动的 preview 已关闭，未停止其他执行者进程，未访问线上服务或密钥。构建仅有既有 chunk 大小提醒。未验证所有嵌套滚动区的触摸手势；标准截图不覆盖回合结束页和非零 safe-area，需真机确认细条、底部留白与滚动链手感。无迁移、生产开关或付费调用依赖。
- 安卓影响：共用 CSS 与回合结束页类名随下一次 APK 打包进入 WebView；窄屏结束页底部由 16px 改为 `max(16px, safe-area)`、细滚动条生效。不改登录、存储、CSP、PWA、第三方脚本或导航协议；本轮只有本机 Chromium，未做安卓真机 / 模拟器验证，不代表安卓发布门槛通过。仅推 `grokbot/v2-tokens`，不开 PR、不合并、不部署，无 Worker 版本号。

本批逐文件结果如下（重复运行不重复计数）：

| 测试文件 | 通过 / 总数 |
|---|---|
| `test/action-menu.test.ts` | 4 / 4 |
| `test/active-session-layout.test.ts` | 5 / 5 |
| `test/body-text-scale.test.ts` | 4 / 4 |
| `test/break-state.test.ts` | 22 / 22 |
| `test/breakpoint-type-tokens.test.ts` | 6 / 6 |
| `test/button-press-feedback.test.ts` | 2 / 2 |
| `test/chat-send-layout.test.ts` | 2 / 2 |
| `test/composer-autosize.test.ts` | 6 / 6 |
| `test/composer-height-transition.test.ts` | 1 / 1 |
| `test/composer-ime-visual.test.ts` | 1 / 1 |
| `test/composer-safe-area-stack.test.ts` | 1 / 1 |
| `test/css-root-has-ratchet.test.ts` | 2 / 2 |
| `test/css-touch-baseline.test.ts` | 3 / 3 |
| `test/design-tokens.test.ts` | 12 / 13 |
| `test/desktop-layout.test.ts` | 17 / 17 |
| `test/diagram-card-cls.test.ts` | 1 / 1 |
| `test/diagram-modal-overscroll.test.ts` | 1 / 1 |
| `test/error-msg-paper-reserve.test.ts` | 1 / 1 |
| `test/explain-annotation-card-active.test.ts` | 1 / 1 |
| `test/explain-annotation-marker-sup.test.ts` | 1 / 1 |
| `test/explain-scroll-contain.test.ts` | 1 / 1 |
| `test/explain-summary-tap-active.test.ts` | 1 / 1 |
| `test/follow-log.test.ts` | 18 / 18 |
| `test/history-view-tab-active.test.ts` | 1 / 1 |
| `test/home-page.test.ts` | 39 / 39 |
| `test/home-tool-button-active.test.ts` | 1 / 1 |
| `test/image-add-placeholder-active.test.ts` | 1 / 1 |
| `test/image-lightbox-content-overscroll.test.ts` | 1 / 1 |
| `test/image-lightbox-motion.test.ts` | 2 / 2 |
| `test/image-strip-cls.test.ts` | 1 / 1 |
| `test/input-focus-transition.test.ts` | 2 / 2 |
| `test/katex-cls.test.ts` | 1 / 1 |
| `test/keyboard-shell-inset.test.ts` | 1 / 1 |
| `test/main-column-single-scroll.test.ts` | 1 / 1 |
| `test/material-page-min-height.test.ts` | 1 / 1 |
| `test/material-recognition-paper-touch.test.ts` | 1 / 1 |
| `test/material-remove-layout.test.ts` | 1 / 1 |
| `test/material-viewer-overscroll.test.ts` | 1 / 1 |
| `test/mates-empty-meta-height.test.ts` | 1 / 1 |
| `test/mates-faces-overflow.test.ts` | 1 / 1 |
| `test/mates-list-momentum.test.ts` | 1 / 1 |
| `test/mates-page-overscroll.test.ts` | 1 / 1 |
| `test/mates-preview-clamp.test.ts` | 1 / 1 |
| `test/mates-row-active-hover.test.ts` | 1 / 1 |
| `test/mates-row-align.test.ts` | 1 / 1 |
| `test/mates-row-press.test.ts` | 2 / 2 |
| `test/mates-row-touch-gap.test.ts` | 1 / 1 |
| `test/max-insights-entry-list-overscroll.test.ts` | 1 / 1 |
| `test/mention-picker-active.test.ts` | 1 / 1 |
| `test/mention-picker-overscroll.test.ts` | 1 / 1 |
| `test/motion.test.ts` | 4 / 4 |
| `test/pagination-tabular.test.ts` | 1 / 1 |
| `test/pane-breakpoint-alignment.test.ts` | 1 / 1 |
| `test/paper-scrollbar-theme.test.ts` | 1 / 1 |
| `test/polish-2026-10-25.test.ts` | 13 / 13 |
| `test/press-z-tokens.test.ts` | 4 / 4 |
| `test/product-mode.test.js` | 7 / 7 |
| `test/recognition-pages-overscroll.test.ts` | 1 / 1 |
| `test/redo-problem-desktop-overscroll.test.ts` | 1 / 1 |
| `test/reply-incomplete-slot.test.ts` | 1 / 1 |
| `test/reply-quote-paper-touch.test.ts` | 2 / 2 |
| `test/reply-quote-sentences-overscroll.test.ts` | 1 / 1 |
| `test/reply-quote-text-overscroll.test.ts` | 1 / 1 |
| `test/report-chart-min-height.test.ts` | 1 / 1 |
| `test/review-source-dialog-dvh.test.ts` | 1 / 1 |
| `test/review-source-dialog-overscroll.test.ts` | 1 / 1 |
| `test/rich-text-typography.test.ts` | 8 / 8 |
| `test/scroll-region.test.ts` | 3 / 3 |
| `test/self-claim.test.ts` | 6 / 6 |
| `test/session-divider-contrast.test.ts` | 1 / 1 |
| `test/session-end-enter.test.ts` | 1 / 1 |
| `test/session-end-scroll-overscroll.test.ts` | 1 / 1 |
| `test/spring.test.ts` | 4 / 4 |
| `test/teacher-byline.test.ts` | 6 / 6 |
| `test/teacher-reply-scroll-motion.test.ts` | 3 / 3 |
| `test/teammates-composer-border-transition.test.ts` | 1 / 1 |
| `test/teammates-composer-ime.test.ts` | 1 / 1 |
| `test/teammates-foot-keyboard-pad.test.ts` | 1 / 1 |
| `test/teammates-memory-summary-tap.test.ts` | 1 / 1 |
| `test/teammates-more-panel-overscroll.test.ts` | 1 / 1 |
| `test/teammates-relay-active.test.ts` | 1 / 1 |
| `test/teammates-starter-active.test.ts` | 1 / 1 |
| `test/teammates-voice-error-flow.test.ts` | 1 / 1 |
| `test/voice-listening-motion.test.ts` | 1 / 1 |
| `test/working-line.test.ts` | 49 / 49 |


### v3

- 执行者：grokbot（Codex 编码执行）；分支 `grokbot/v3-css-layers`；2026-11-14。基线 `origin/main` / `907244cb`，首个提交 `e01596e6` 仅认领。本轮完成 V3 **第一部分的一对文件**，分工表状态仅指此范围，其余全局样式分层及规则合并仍未做。没有改 ROADMAP、U1–U5、V4，没有切分支、开 PR、合并、部署或回退 `ac435f9b`。
- 做了什么：仅在 `index.css` 开头声明 `@layer reset, app-base;`，将该文件原规则完整包入 `reset`，将 `app-base.css` 原规则完整包入 `app-base`。保留 `main.tsx` 的所有导入、原文件位置、选择器、声明、媒体查询及 keyframes；没有合并规则。PostCSS AST 对照独立基线确认内部节点内容与顺序一致：index **16 条规则 / 47 条声明**，app-base **97 条规则 / 378 条声明**，两者均无 `!important`。
- 层叠调查：普通声明顺序为 reset < app-base < 其余未分层样式；未分层规则仍可覆盖两层，不声称已将全应用覆盖关系显式分层。本轮没有引入重要声明反向层序问题。检索并检查了全局 html / body / #root、表单字体、box-sizing，以及 msc-theme / paper-shell / theme 中按钮尺寸、焦点、active / disabled、气泡、到期条目、搜索与保存状态的对应覆盖；后续覆盖规则均保留原处。实际标准矩阵的像素结果见下文。
- 源码测试调查：移动前先用 `rg` 检索 `index.css` / `app-base.css`，再从去注释的 CSS 提取 `.msc-*` 类名并用 `rg -F` 补查，同时加入 `data-root-shell` / `#root`；得到 84 个关联文件，加 design-tokens 共 85 个。现有正则仍能读到原规则，无需改测试路径或断言；没有新增豁免、放宽棘轮或更新基线。
- 测试：按下表逐文件运行 `flock /tmp/studywam-heavy.lock node --experimental-strip-types --no-warnings --test --test-concurrency=1 test/<文件>`，**433 项，432 通过、1 项已知 U1 失败，0 跳过**。三个 CSS 棘轮分别为 css-root-has **2/2**、css-touch-baseline **3/3**、design-tokens **12/13**；唯一失败仍为「键盘焦点：focus-visible 块不得取消 outline」（`src/focus.css:45`），未修改。`flock /tmp/studywam-heavy.lock npm run typecheck:app`、`flock /tmp/studywam-heavy.lock npm run typecheck:tests` 和 `git diff --check` 通过。没有跑完整 verify、全量 npm test、总 typecheck 或产品生产构建；仅构建用户授权的截图夹具，构建只有既有 chunk 大小提醒。
- 标准截图：改前从 `git archive origin/main` 独立源码 `/tmp/studywam-v3-before-src` 构建到 `/tmp/studywam-smooth-dist-v3-before`，改后构建到 `/tmp/studywam-smooth-dist-v3`。入库 `test/browser/smooth-shots-driver.ts shoot` 在完整应用（带应用导航）390×844 / 1280×860 × 日 / 夜拍前后各 **60 张**；原版 `compare` 返回 **identical 60、different 0、diffs 为空、onlyInA / onlyInB 均为空**。没有修改驱动、缩减矩阵或容许像素阈值。截图在 `/tmp/studywam-v3-shots-before`、`/tmp/studywam-v3-shots-after`，对比 `/tmp/studywam-v3-logs/compare.json`；逐文件日志、`results.json`、构建及类型检查日志也在该日志目录，均为本机证据、不入库。
- 与清单差异与风险：按用户指定只分层这一对文件，未合并规则；没有实现其余 V3。60 张标准矩阵逐像素相同，仍不覆盖所有有数据详情、焦点 / 按压组合、弹层及第三方独立入口；后续每对文件仍需独立调查层优先级和复拍，不能据此直接批量分层。所有重任务通过共享锁串行执行；preview 仅用 5729，自行启动的进程已关闭。未访问线上服务或密钥，无数据库迁移、生产开关或付费调用依赖。
- 安卓影响：这两个 CSS 文件随下次 APK 打包进入 WebView；此次只改 CSS 层组织，标准 Chromium 矩阵没有视觉差异。没有改登录、存储、CSP、PWA、安全区、外部脚本或导航；未做安卓真机 / 模拟器与旧 WebView 验收，不据此宣称安卓发布门槛通过。仅交付非 main 分支，没有 Worker 版本号。

逐文件结果（重复运行不重复计数）：

| 测试文件 | 通过 / 总数 |
|---|---|
| `test/action-menu.test.ts` | 4 / 4 |
| `test/active-session-layout.test.ts` | 5 / 5 |
| `test/app-base-btn-font.test.ts` | 1 / 1 |
| `test/appearance-paper-touch.test.ts` | 1 / 1 |
| `test/backup-paper-touch.test.ts` | 1 / 1 |
| `test/body-text-scale.test.ts` | 4 / 4 |
| `test/bounce-learning-path.test.ts` | 13 / 13 |
| `test/button-press-feedback.test.ts` | 2 / 2 |
| `test/chat-send-layout.test.ts` | 2 / 2 |
| `test/chat-starter-tap.test.ts` | 1 / 1 |
| `test/community-paper-touch.test.ts` | 1 / 1 |
| `test/composer-add-image-item-active.test.ts` | 1 / 1 |
| `test/composer-autosize.test.ts` | 6 / 6 |
| `test/composer-safe-area-stack.test.ts` | 1 / 1 |
| `test/composer-tool-press.test.ts` | 2 / 2 |
| `test/css-root-has-ratchet.test.ts` | 2 / 2 |
| `test/css-touch-baseline.test.ts` | 3 / 3 |
| `test/design-tokens.test.ts` | 12 / 13 |
| `test/desktop-layout.test.ts` | 17 / 17 |
| `test/desktop-main-column-pad.test.ts` | 1 / 1 |
| `test/disabled-send-night.test.ts` | 1 / 1 |
| `test/error-msg-paper-reserve.test.ts` | 1 / 1 |
| `test/explain-feedback-actions.test.ts` | 1 / 1 |
| `test/explain-format-recovery.test.ts` | 21 / 21 |
| `test/explain-initial-diagrams.test.ts` | 6 / 6 |
| `test/explain-streaming-paper-touch.test.ts` | 1 / 1 |
| `test/flashcards-paper-touch.test.ts` | 1 / 1 |
| `test/header-sidebar-junction.test.ts` | 1 / 1 |
| `test/header-title-cls.test.ts` | 1 / 1 |
| `test/help-onboarding-ui.test.ts` | 15 / 15 |
| `test/home-composer-toolbar.test.ts` | 1 / 1 |
| `test/home-page.test.ts` | 39 / 39 |
| `test/home-workspace-navigation.test.ts` | 5 / 5 |
| `test/i18n-stored-values.test.ts` | 4 / 4 |
| `test/image-lightbox-motion.test.ts` | 2 / 2 |
| `test/index-body-dvh.test.ts` | 1 / 1 |
| `test/index-msc-app-shell.test.ts` | 1 / 1 |
| `test/input-focus-transition.test.ts` | 2 / 2 |
| `test/keyboard-viewport.test.ts` | 14 / 14 |
| `test/live-status.test.ts` | 20 / 20 |
| `test/main-column-single-scroll.test.ts` | 1 / 1 |
| `test/mates-empty-meta-height.test.ts` | 1 / 1 |
| `test/memory-page.test.ts` | 12 / 12 |
| `test/memory-paper-touch.test.ts` | 1 / 1 |
| `test/motion.test.ts` | 4 / 4 |
| `test/multiplayer-client.test.ts` | 33 / 33 |
| `test/new-device-prompt-paper-touch.test.ts` | 1 / 1 |
| `test/night-ink-faint-contrast.test.ts` | 1 / 1 |
| `test/node-evaluation-hooks.test.ts` | 11 / 11 |
| `test/notebook-finishing.test.ts` | 2 / 2 |
| `test/notebook-materials-route.test.ts` | 2 / 2 |
| `test/notebook-picker.test.ts` | 7 / 7 |
| `test/notebook-study-paper-touch.test.ts` | 1 / 1 |
| `test/notebook-study-practice.test.ts` | 10 / 10 |
| `test/notebook-study-ui.test.ts` | 12 / 12 |
| `test/notion-card-press.test.ts` | 1 / 1 |
| `test/notion-owner-boundary.test.ts` | 16 / 16 |
| `test/onboarding-paper-touch.test.ts` | 1 / 1 |
| `test/opener-visible-when-sidebar-hidden.test.ts` | 3 / 3 |
| `test/overscroll-paper-shell.test.ts` | 1 / 1 |
| `test/page-split-interactions.test.ts` | 5 / 5 |
| `test/paper-explain.test.ts` | 5 / 5 |
| `test/paper-shell-header-gap.test.ts` | 1 / 1 |
| `test/phone-slim-composer-align.test.ts` | 1 / 1 |
| `test/phone-slim-jump-back.test.ts` | 1 / 1 |
| `test/polish-2026-10-25.test.ts` | 13 / 13 |
| `test/press-z-tokens.test.ts` | 4 / 4 |
| `test/qing-not-button-affordance.test.ts` | 1 / 1 |
| `test/review-chat-bar-inline-error.test.ts` | 1 / 1 |
| `test/rich-text-typography.test.ts` | 8 / 8 |
| `test/root-flags.test.ts` | 5 / 5 |
| `test/router-navigation.test.ts` | 3 / 3 |
| `test/scroll-region.test.ts` | 3 / 3 |
| `test/search-paper-touch.test.ts` | 1 / 1 |
| `test/spring.test.ts` | 4 / 4 |
| `test/subject-auto-ui.test.ts` | 9 / 9 |
| `test/teacher-bubbles-composer-shadow.test.ts` | 1 / 1 |
| `test/teacher-bubbles.test.ts` | 4 / 4 |
| `test/teacher-byline-cls.test.ts` | 1 / 1 |
| `test/teacher-chat-space-layout.test.ts` | 7 / 7 |
| `test/teacher-tool-actions.test.ts` | 11 / 11 |
| `test/teammates-composer-ime.test.ts` | 1 / 1 |
| `test/theme-transition-paper.test.ts` | 1 / 1 |
| `test/workspace-resize-select.test.ts` | 1 / 1 |
| `test/wrongbook-empty-actions-tap.test.ts` | 1 / 1 |

### h1

- 执行者：grokbot（Codex 编码执行）；分支 `grokbot/h1-ink-pad`，基线 `de3c9aa9`；首个提交 `b10150e7` 仅认领。只实现用户 2026-11-14 新增的 H1；不改 ROADMAP、U1–U5、V4，不合并 #261 / #321，不回退 `ac435f9b`，不开 PR、不合并、不部署。
- 做了什么：新增 TypeScript React `InkPad`，在重做准备页「上传手写过程」旁内嵌展开；笔、白色橡皮、撤销、清空、完成和收起均有中英及无障碍文案。指针捕获支持手指 / 手写笔 / 鼠标，单个指针拥有笔画，其他指针不能抢写，取消 / 丢失捕获释放所有权；`touch-action: none` 防止绘制带动页面滚动。忙碌、图片满额、没有选图回调或没有图片权益时保持原权限和上限；账号 / 错题变化通过准备页 key 清掉未完成的板内笔画。
- 图片链路：完成时新建离屏 canvas，按笔画列表顺序重放（包括白色橡皮），裁掉上下空白，长边上限 `EXPORT_MAX_EDGE = 1568`，编码 PNG File，交给原 `onSelectRecallImages` → `handleChatImageSelect` → `useImageDraftPreparation` → `chatImages` / `PreviewImage` → `useSolveSession` 的 `recallImages`；原有压缩仍会将 PNG 转为 JPEG。未新增上传接口、grading endpoint、数据表或模型调用。导出 / 回调抛错保留笔画可重试；图片压缩的失败预览及重试继续由既有链路处理。
- 来源与差异：从本机 `/tmp/answer-paper-mcp` 移植 `ink.ts`、`paper-input.ts`、`paper-geometry.ts`，保留 PassPaper、Petroglyphs、noteful-mcp 的 MIT 归属注释，并带上来源 MIT LICENSE。不移植 MCP 服务和 `STUDYWAM_GRADE_URL` 桥。按本项明确要求把默认手指浏览改为手指绘制，输入模块保留可选的源浏览模式以保留全部原断言；本次是固定 800 × 1000 逻辑纸张，响应式显示，不做源小组件的无限纸张 / 平移缩放 / 拉长窗口。笔画 400、单笔 8000 点上限保留，达到上限有提示，不静默截断。
- 单元测试（逐文件加锁，最终轮不重复计数）：**13 文件、53 项，52 通过、1 项已知 U1 失败、0 跳过**。`ink-paper-input` 5/5、`ink-paper-geometry` 8/8、`ink-paper-export` 3/3、`ink-pad` 1/1；原重做 `redo-preparation-file-input` 1/1、`redo-images` 4/4、`redo-context` 3/3、`solve-page-render.test.js` 2/2；CSS 棘轮 `css-root-has-ratchet` 2/2、`css-touch-baseline` 3/3、`design-tokens` 12/13；`i18n-copy` 5/5、`i18n-cjk-ratchet` 3/3。唯一失败为 `design-tokens :: 键盘焦点：focus-visible 块不得取消 outline`（`src/focus.css:45`），未修改 / 放宽 / 豁免。保留源输入与几何全部断言，另测笔画点 / 路径 / 白色橡皮、裁剪与 1568 上限、空笔画及编码失败、完成交付 PNG 文件、撤销清空、三种指针、权限 / 忙碌 / 数量上限、失败保留笔画。
- 浏览器夹具：新增 `test/browser/ink-pad-driver.ts`，在完整应用内从书架未归档错题的「去重做」进入；`smoothInk=1` 只在本地假身份夹具提供无签名归属声明，并用原 405 回退模拟图片内联，不访问线上、不改变产品鉴权 / 上传协议。旧 `/review` 已改为老师复习，故未复用过时的 `redo-images-driver` 入口。
- 浏览器验收（2026-11-15 收尾）：加锁构建最终生产夹具 `/tmp/studywam-smooth-dist-h1`，preview 仅用 5612。完整应用 **390 / 1280 × 日 / 夜 4/4 通过**：真实 Chromium touch / mouse、橡皮 / 撤销、书写前后全部滚动位置不变、画布像素非空、截图纸内有可见笔迹、完成后现有预览可解码、原重做请求包含 image 内容；390 导出预览为 1568 × 676，1280 为 1568 × 257。手写笔由组件指针事件和输入单测覆盖，未宣称真笔验收。早期默认 GPU 路径曾截出白板，最终改用软件绘制参数、等待两帧、额外检查截图纸内深色像素后完整重跑，最终 4 张可见笔迹；未改产品绘制逻辑来迎合截图。`browser-ink.log` 为最后一轮结果。
- 标准截图：改前来自 `git archive de3c9aa9` 的独立源码构建，改后为最终代码构建。原 `smooth-shots-driver.ts shoot` 前后各 **60 张**，`compare` 为 **identical 60、different 0、diffs / onlyInA / onlyInB 均为空**；新增样式只作用于重做准备页画板，标准矩阵没有进入它，因此另有上面 4 个 H1 场景。截图目录 `/tmp/studywam-h1-shots-before`、`/tmp/studywam-h1-shots-after`、H1 `/tmp/studywam-h1-shots`；逐文件日志、构建日志、`compare.json`、浏览器结果在 `/tmp/studywam-h1-logs`，临时证据不入库。两套 `npm run typecheck:app` / `npm run typecheck:tests` 及 `git diff --check` 通过；夹具构建只有既有 chunk 大小提醒。自行启动的改前 / 改后 preview 均已关闭。
- 风险与安卓影响：画板随下次 APK 打包进入 WebView；需安卓真机确认笔 / 掌触、长时间书写与滚动手感。本轮仅本机 Chromium 与合成指针，不能代替真手写笔、真机或安卓发布验收。笔画只在当前组件内存，收起保留、完成 / 切题 / 离开页面时丢弃，不提供草稿持久化；大笔画量的真机性能尚未测。无迁移、生产开关、密钥、付费调用依赖。所有重任务使用 `/tmp/studywam-heavy.lock`；未跑完整 verify、全量 npm test 或总 typecheck，交主 agent 开 PR 前处理。

### m1

- 做了什么（2026-11-14，Claude 子 agent）：
  1. `VisualMathEditor.tsx` 的 `handleKeyDown` 最前加 `isImeComposingKey(event)` 守卫（复用 `imeKeyboard.ts`）。新增 `test/visual-math-editor-ime.test.ts`：真实挂载编辑器，光标放在公式后，`isComposing` / `keyCode 229` 的回车不 `preventDefault`、不打开公式编辑区；普通回车仍 `preventDefault` 并打开。已验证去掉守卫后该测试失败。
  2. `paper-export.ts` 新增 `drawSegment`；`InkPad.tsx` 的 `move` 每个新点只画上一点到新点一段，`down` 用 `drawStroke` 画起点圆点，不再整页 `redraw()`；整页重放只留在打开、撤销、清空。导出逻辑、点数上限提示不变。`ink-paper-export.test.ts` 新增 `drawSegment` 测试；`ink-pad.test.ts` 新增断言：打开时有整页 `fillRect`，一次 down→move 期间没有，清空后又有。
  3. `ink-pad.css` 画布加 `-webkit-touch-callout: none;`。
- 测试（逐个文件、串行）：ime-keyboard 6/6、lazy-visual-math-editor 5/5、visual-math-editor-ime 1/1、ink-paper-export 4/4、ink-pad 1/1、ink-paper-input 5/5、css-root-has-ratchet 2/2、css-touch-baseline 3/3、design-tokens 12/13（仅已知 U1「键盘焦点：focus-visible 块不得取消 outline」失败，未改未豁免）。`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。未跑完整 verify、全量测试、总 typecheck、构建、浏览器。沙箱原无 `node_modules`，为跑测试执行了 `npm ci`（不入库）。
- 与清单的差异：无。
- 风险：真机手感未测（手写笔 / 触控下增量线段的连贯度、iOS 长按菜单是否消失、输入法选字回车）；`drawSegment` 逐段描边在半透明场景下会有接头叠加，当前颜色不透明，不影响。安卓影响如清单：随下次 APK 打包。

### v2-shots

- 做了什么（2026-11-15，Claude 子 agent）：新增 `test/browser/overlay-shots-driver.ts`，在完整应用（假身份夹具）里逐个打开弹层并截图，补上 `smooth-shots-driver.ts` 的 60 张标准图从不打开抽屉 / 弹窗的缺口。文件名 `<宽>-<日夜>-<名字>.png`，390×844 与 1280×860 × day / night。每个弹层用独立 context 重新进入，等 `ready` 选择器可见后再等 900ms，外观 `motion: reduce` 加 `animations: "disabled"`。`smooth-shots-driver.ts` 只加了 `export`（`loadChromium`、`SCREENSHOT_ARGS`、`compare`）并把入口包进 `if (import.meta.main)`，命令行行为和输出不变；未改产品代码，也未改夹具层（`smooth-app-bootstrap.ts` 等），故不需要重拍 60 张。
- 拍到的弹层（共 22 张）：`nav-drawer` 4（1280 的侧栏同样是抽屉，所以两个宽度都拍）、`composer-tools-sheet` 2（仅 390，「+」只在手机出现）、`action-menu` 4（主页「新建」）、`notebook-modal` 4（书架「+ 新书本」）、`mates-limit` 4（主页「新建群聊」，无队友时的提示）、`image-lightbox` 4（老师对话里挂一张脚本用 zlib 生成的 320×240 渐变 PNG，点准备发送的图片预览）。
- 跳过及原因：`confirm-dialog`（夹具账号点停止直接执行，不出现付费账号的停止确认）；`reply-quote-sheet`（引用追问是构建期开关 `selectedReplyEnabled(import.meta.env)`，共享夹具构建里关着）；`review-source-dialog`（要 `VITE_REVIEW_CARDS_ENABLED` 构建开关加带来源的复习卡）；`marked-sheet`（要服务端批注结果）；`notebook-study-modal`、`material-modal`（要有条目 / 资料的书本和服务端回答）；`room-drawer`（要联机房间，服务端）；`history-prune`（`?smoothHeavy=1` 的 40 条历史没有触发超上限提示）；`onboarding`（夹具里引导已标记完成）。清单同时写在脚本顶部注释和 `shoot` 输出的 `skipped` 字段。
- 验证：同一构建（`/tmp/.../dist-main`，端口 5701）`shoot` 两遍，`compare` 为 **identical 22、different 0、onlyInA / onlyInB 为空**。抽看 390 夜间「新建」菜单、1280 夜间图片大图、1280 日间新书本弹窗、390 的「更多选项」抽屉，弹层均已打开。`npm run typecheck:tests`、`git diff --check` 通过；未跑完整 verify、全量测试或总 typecheck。
- 命令：`SMOOTH_BASE=http://127.0.0.1:5701 node --experimental-strip-types --no-warnings test/browser/overlay-shots-driver.ts shoot <dir>`；`... compare <dirA> <dirB>`；调试单个弹层 `... try <名字> [宽度]`（截图写到系统临时目录）。
- 风险：`image-lightbox` 依赖预上传失败后预览按钮仍在（用脚本点击，不经 Playwright 可点击性检查）；若以后预览改成失败时隐藏，这张会拍不到，`shoot` 会在 `failed` 里列出。逐张拍摄较慢（每遍约 3–4 分钟）。
