# 动效统一计划

> 2026-09-28 用户提出：加一些动效，让使用起来更丝滑、连贯、一致。用户确认按四批执行，本文件为计划。
> 排序：不阻塞 ROADMAP 里已排定的产品项；每批结束停下汇报，确认后再做下一批。

## 1. 目标与原则

目标不是「多动」，而是**一致、跟手、有衔接**：同类变化用同样的节奏，状态之间有过渡，不再一会儿动、一会儿突然跳。

原则（每批都适用，检查时逐条核对）：

1. 所有时长和缓动只用 §3 的变量，不再在组件里写死 `ease`、`linear`（等待类循环动画除外）或临时的贝塞尔曲线。
2. `prefers-reduced-motion: reduce` 时关闭位移、缩放和循环动画，只保留必要的淡入淡出（不超过 120ms）或直接切换。
3. 关键路径上（发送、切页、打开弹窗）的动画不超过 320ms；任何动画都不得拖慢操作，用户可以在动画中途继续操作。
4. 除等待状态（三色小球、骨架屏）外，不做循环动画。
5. 不做会引起布局跳动的动画：只动 `transform` 和 `opacity`，不动 `width`、`height`、`top` 等（进度条宽度除外，它本身就是内容）。
6. 手写纸感是产品风格：动效要「像纸和铅笔」，轻、短、带一点回弹，不做玻璃、模糊、大幅弹簧。
7. 移动端底栏（Dock）、安全区、standalone 相关改动必须留给真机验收（AGENTS.md 约束）。

## 2. 现状（2026-09-28 盘点）

- `@keyframes` 18 个，分散在 `msc-theme.css`、`auth/cover.css`、`account/maxGift.css`、`ui/actionMenu.css` 等 13 个样式文件。
- 缓动：`ease` 23 处、`linear` 19 处，另有 6 种不同的 `cubic-bezier`；`theme.css` 已有 `--ease: cubic-bezier(.2, 0, 0, 1)`，但几乎没有被使用。
- 时长：80ms、140ms、160ms、0.2s、0.25s、0.4s 等各写各的。
- `theme.css` 给 `.msc-app *` 全部元素挂了 0.4s 的背景色、边框色、文字色过渡（为日夜切换）。副作用：所有悬停、按下的变色都被拖成 0.4s，显得发黏；元素多时有性能开销。
- 没有页面切换过渡；弹窗（`AppShell`、`ImageViewer`、`NotebookEditor`、`NotebookPicker`、`HistoryPruneNotice`、`AddToHomeScreenPrompt`、免费 Max 礼物卡）和操作菜单只有进场或完全没有，关闭时都是瞬间消失。
- 对话：学生消息、AI 回答、节点状态变化都是直接出现；三色小球等待行到回答是一次性替换。

## 3. 动效变量（第 1 批定义在 `src/theme.css`）

| 变量 | 值 | 用途 |
|---|---|---|
| `--dur-fast` | 120ms | 悬停、按下、颜色变化、小图标切换 |
| `--dur` | 200ms | 菜单、提示、单条内容进出 |
| `--dur-slow` | 320ms | 弹窗、页面切换、较大的区块 |
| `--ease-out` | `cubic-bezier(.2, .7, .2, 1)` | 进场：快起慢停 |
| `--ease-in` | `cubic-bezier(.4, 0, 1, 1)` | 退场：慢起快走（退场时长取进场的 2/3） |
| `--ease-soft` | `cubic-bezier(.3, 1.3, .5, 1)` | 需要一点纸感回弹的地方（节点、按下释放、礼物盒） |
| `--rise` | 6px | 进场的上浮距离 |

保留 `--ease`，作为 `--ease-out` 的别名，兼容现有引用。

## 4. 分批

### 第 1 批：变量与统一现有动效（画面基本不变）

- 在 `theme.css` 定义 §3 的变量；减少动态效果时把 `--dur*` 缩到 1ms、`--rise` 置 0。
- 把现有 `transition` 和非等待类 `animation` 全部换成变量（13 个样式文件）。
- 全局颜色过渡只保留给日夜切换：切换主题时在根节点临时加一个类名，挂 `--dur-slow` 的颜色过渡，结束后移除；平时按钮的悬停、按下走 `--dur-fast`。
- 按钮和可点的纸面卡片统一按下反馈：`transform: translateY(1px)`，`--dur-fast`。
- 测试：新增样式检查——样式文件里除等待类动画白名单外，不得出现写死的时长和 `ease` / `linear` / 临时贝塞尔曲线；减少动态效果时变量归零。
- 验收：1280 / 390 × 日 / 夜；日夜切换仍然平滑；悬停、按下明显更跟手。

### 第 2 批：页面切换与弹窗、菜单的进出场

- 页面切换：侧栏和底栏切换一级页面时，用 View Transitions API（同文档）做 `--dur` 的淡入加 `--rise` 上浮；不支持的浏览器直接切换。侧栏、底栏和页头不参与过渡，保持不动。
- 通用的「延迟卸载」小工具（`src/ui/usePresence.ts`）：关闭时先播放退场动画，再卸载；退场期间不拦截点击和焦点归还。
- 接入：`AppShell` 的确认框、`ImageViewer`、书本编辑与选择弹窗、历史清理提示、添加到主屏提示、免费 Max 礼物卡、`ActionMenu`。进场：遮罩淡入，卡片上浮加淡入（`--dur-slow` / `--ease-out`）；退场：`--dur` / `--ease-in`。
- 焦点管理（`useModalFocus`）行为不变；Esc、点遮罩关闭都走退场。
- 测试：延迟卸载工具的单元测试（关闭后按时卸载、动画中再打开会取消卸载、减少动态效果时立即卸载）；已有弹窗的焦点测试保持通过。

### 第 3 批：对话里的衔接

- 学生消息：发出后从输入框方向上浮进入转录（`--dur`）。
- 等待行到回答的交接：第一个字到达时，三色小球收拢淡出，回答区域淡入；「思考了 N 秒」随回答一起淡入。
- AI 回答：流式输出不逐字动画（会拖慢阅读），只给这一轮整体一次淡入。
- 节点状态变化（待答 → 想通了 / 卡过）：复用 `msc-confirm-pop`，改用 `--ease-soft`。
- 折叠 / 展开旧轮次：高度不做动画（避免布局跳动），展开的内容淡入。
- 「回到最新」按钮出现和消失走进出场。
- 测试：已有转录、滚动锚点、聚焦测试保持通过；新增「减少动态效果时不挂动画类名」的渲染测试。
- 验收：长对话滚动不掉帧；流式输出时不抖动；滚动锚点不跑偏。

### 第 4 批：复习与列表的小交互

- 复习播放器：评分后当前卡片向左滑出，下一项从右侧滑入（`--dur-slow`）；揭晓答案时答案区淡入。
- 进度条（复习进度、已掌握比例、额度）：宽度变化走 `--dur-slow` / `--ease-out`。
- 书架、错题、卡片列表：删除时条目淡出并收起（这里允许高度收起，时长 `--dur`，因为是用户主动操作的反馈）；新建的条目淡入。
- 「我自己想出来了」、复习评分按钮：按下时 `--ease-soft` 的轻微回弹。
- 验收：完整跑一轮复习（错题 + 卡片）；删除、撤销不丢数据。

### 第 5 批：慢一点、带弹性的弹簧（2026-11-07 用户：「能不能加一些弹性动效，缓慢的那种？去看看 dsbot.app」）

**用户新决定覆盖 §1 第 3、6 条的一部分**：进场可以用带一点回弹的慢弹簧（约 0.4–0.6 秒）；但仍不挡操作（动画期间照常可点、可打字），退场仍然快，不做模糊、玻璃，不加平滑滚动库。

dsbot.app 的做法（主 agent 2026-11-07 读其页面样式与脚本）：

- 弹簧按「刚度 / 阻尼」算出位移曲线，取 25 个点写成 CSS `linear(…)` 缓动，时长取曲线稳定的时刻；几套参数分别用于布局 / 侧栏（400 / 31.2，约 0.42s、过冲 2%）、按下（900 / 48，约 0.29s）、列表重排（484 / 35.2）、弹出小图标（500 / 22，过冲 17%；320 / 20，过冲 12%）。
- 消息出现：淡入 + 模糊消失（我们不用模糊）；弹窗 / 卡片：`translateY(10px) scale(.97)` 回到原位；翻页：`translateX(18px)` 回到原位。
- 平滑滚动用 Lenis（我们不用：手机自带惯性已够，且会和对话区「跟到最新」冲突）。

本批做法：

1. **弹簧变量**（`src/theme.css`）：新文件 `src/motion/spring.ts` 按刚度 / 阻尼生成 `linear(…)` 和稳定时长（稳定时刻 = 此后与终点的差一直小于 0.005，20px 位移下不到 0.1px；不要用「第一次接近 1」，有回弹时会截早）；生成结果**写死进 `theme.css`**，测试用同一函数重算、必须完全一致，防止手改漂移。注明思路参考 DS-Bot（Apache-2.0），代码自写。
   | 变量 | 刚度 / 阻尼 | 大约 | 用途 |
   |---|---|---|---|
   | `--spring-soft` / `--spring-soft-dur` | 170 / 18 | 约 0.53s，过冲 5% | 慢而轻的进场：消息、卡片、面板、窗格切换 |
   | `--spring-settle` / `--spring-settle-dur` | 400 / 31.2 | 约 0.36s，过冲 2% | 抽屉、底部面板、菜单、弹窗 |
   | `--spring-pop` / `--spring-pop-dur` | 320 / 20 | 约 0.52s，过冲 12% | 小东西：选中的选项、对勾、「回到最新」、按钮松开 |
   - 不支持 `linear()` 的浏览器（`@supports not (animation-timing-function: linear(0, 1))`）回落到现有 `--ease-soft` / `--ease-out` 和现有时长。
   - 减少动态效果（`prefers-reduced-motion` 与 `:root[data-motion="reduce"]`）时三个时长都为 1ms，和现有变量一致。
2. **接到哪里**（只改进场；退场照旧用 `--ease-in` 快走）：
   - 学生消息、老师回答首次出现（`.msc-student-enter`、`.msc-answer-enter`）：`--spring-soft`，学生消息从 `translateY(10px) scale(.98)` 回位，回答淡入加 6px 上浮。只在第一次出现时动，流式追加文字不重复动。
   - 弹窗、菜单、提示（`[data-presence="enter"]` 那几条、`msc-paper-in` 的面板类）：`--spring-settle`，加 `scale(.97)` 起步。
   - 抽屉（`src/app/navDrawer.css`）：`--spring-settle` 滑入。
   - 手机上列表 ↔ 对话窗格切换（`src/teammates/teammatesPage.css`，只在 ≤1023px 单栏）：显示出来的那一栏用 `--spring-soft` 从 `translateX(18px)`（回列表时 `-18px`）滑入；靠「从 display:none 变为显示时动画会重播」实现，不加 JS。
   - 按钮按下缩到 `.97`，松开用 `--spring-pop` 弹回（`theme.css` 现有按下规则）。
   - 选中的选项（老师选项、复习评分）和「回到最新」出现：`--spring-pop`。
   - 新的底部面板（旁支追问，S1 加的 `.msc-side-chat-entry.is-open`）进场：`--spring-settle` 从下方滑入。
3. **不动**：颜色 / 悬停过渡（仍用 `--dur-fast`）、等待动画（三色球）、进度条、复习卡片切换的现有节奏（第 4 批）、`JS` 里按 `motionDuration()` 计算的退场卸载时间（退场没变）。

改哪些文件：`src/motion/spring.ts`（新）、`src/theme.css`、`src/app/navDrawer.css`、`src/ui/actionMenu.css`、`src/teammates/teammatesPage.css`、`src/sideChat/sideChat.css`（只加进场动画一行）、确有需要的其它样式文件里把进场动画换成新变量；`test/spring.test.ts`（新）、`test/motion.test.ts`。**不改** `src/home/HomePage.tsx`、`src/teammates/TeammatesPage.tsx`（S3 在改）。

验收：所有新动画只用变量（`test/motion.test.ts` 的「不许写死时长 / 缓动」照旧通过）；`theme.css` 里的 `linear(…)` 与生成函数输出一致；回落与减少动态效果规则存在；动画期间元素可点（不加 `pointer-events: none`）；只动 `transform` 和 `opacity`。

测试范围：新 `test/spring.test.ts`；`rg -l "theme.css|--ease|--dur|Presence|MotionButton|msc-paper-in|msc-student-enter|msc-answer-enter|navDrawer|actionMenu|teammatesPage.css|sideChat.css" test --glob '!*.json' --glob '!test/browser/**'`；`typecheck:app`、`typecheck:tests`。浏览器 / 真机观感需要先问用户。

## 5. 不做

- 不引入动画库（framer-motion 等），只用 CSS 和原生 View Transitions API。
- 不给正文逐字、逐行做动画。
- 不改三色小球和礼物盒已有的节奏（只把它们的时长、曲线接到变量上）。

## 6. 实施记录

### 独立发布组合复验（2026-10-03，Mac，本地）

用户明确授权从核实的 GitHub main `2827654` 只组合原有节点/回复修复、批注公式与四批动效，保留完整 main `e2a5345`，暂不推送。独立分支 `release/annotation-motion-2026-10-03` 排除新学习写回代码与本次 SQL/OAuth/技能扩展；四批动效生产代码完整保留，仅排除不属于本分支的云端历史进展文案。

本轮新证据：主题、弹窗/导航与对话各 8 组中英日夜宽窄完整应用；英文复习/列表各 4 组；减少动态效果、焦点/退出/重开、存储失败重试、评分只写一次与连续卡片、即时删除/新建、移动评分区以及阅读锚点 0px 通过。批注及原有节点/切换另外各 8 组通过，12 张代表截图已抽查。最终 verify 1640 项、四套类型与合成公开配置构建、旧 MCP 22 项和 diffcheck通过。无产品范围扩展，无数据库变更、付费调用、推送或部署。详细范围、环境失败与重试、测试限制、独立发布流程见 `ANNOTATION_MOTION_RELEASE_2026-10-03.md`；本轮证据单独保存，不复用下列旧批次截图。
### 第 1 批（2026-10-02，云端本地完成）

- 定义 120/200/320ms、三种缓动与 6px 上浮变量；`--ease` 兼容别名。现有非等待动效统一消费变量，按钮及书本纸面按下反馈统一，减少动态效果时禁用动画、过渡与按下位移。
- 全局颜色过渡只在实际日夜变化期间启用，结束/卸载会移除，连续切换可取消旧定时器；正常按钮反馈为 120ms，不再继承 400ms 全局过渡。
- 保留三色球等待循环节奏；礼物庆祝保持 1100ms，以 `calc(var(--dur) * 5.5)` 接到变量，非关键路径庆祝不延迟领取结果。旧登录封面多秒排队入场缩为 320ms 同时进场。
- 验证：新增样式约束与主题生命周期测试；完整 `npm run verify` 退出 0，1610 测试、四套类型检查和合成配置构建通过，`git diff --check` 通过。完整应用 1280/390 × 日/夜 Chromium 验收确认焦点、无横向溢出、侧栏/底栏保留、主题 320ms 与按钮 120ms；减少动态效果时零运行动画。截图与检查结果在 `docs/verification/motion-batch1/`，驱动 `test/browser/motion-driver.ts` 使用云端 Chromium，仅本地合成账号/API。
- 未改 Dock 布局、安全区、standalone 判断；真机验收不由桌面模拟替代。未推送/部署。用户本次连续批次授权覆盖逐批等待确认要求。

### 第 2 批（2026-10-02，云端本地完成）

- 新增 Presence/usePresence：保留退出画面，关闭立即 inert、隐藏辅助技术并释放焦点；重开取消旧卸载定时器并保留草稿，减少动态效果立即卸载。八类弹窗/提示及菜单已接入，门户保持上下文，不增加布局包裹。书本编辑移除抢先 autoFocus，由统一焦点管理负责初始焦点与返回。
- 一级导航采用原生同文档 View Transitions，只命名主内容；侧栏、底栏和页头保持原位。不可用或减少动态效果直接切换，快速连续导航取消旧过渡且最后一次选择生效。
- 验证：完整 verify 退出 0，1613 项测试、四套类型检查与合成配置构建通过；既有弹窗/菜单及新建 Presence 专项通过。完整应用 1280/390 × 日/夜检查编辑框关闭/重开/焦点、Esc/遮罩、菜单、礼物卡及一级导航；截图与结果 `docs/verification/motion-batch2/`，驱动 `test/browser/motion-presence-driver.ts`。四张截图均人工审阅。`git diff --check` 通过。
- 未改变 Dock/standalone/UA 条件；添加到主屏提示的真实设备验收仍由用户执行。无真实接口调用、无推送部署。

### 第 3 批（2026-10-02，云端本地完成）

- 学生消息 200ms 上浮；回答首次可见文字时整体淡入，后续 delta 保留元素和动画类，思考时长在同一区域内。等待行退场立即移出布局并 inert，三色球收拢淡出，不增加滚动高度。
- 节点完成/卡过切换使用纸感回弹；旧轮次展开仅淡入、不动画高度；回到最新按钮使用延迟卸载。减少动态效果不渲染消息/节点动画类，等待立即卸载。
- 完整 verify 退出 0：1616 项测试、四套类型检查、合成配置构建通过；专项覆盖 first token、持续流式元素身份、退出不可交互、减少动态效果和节点无障碍。完整应用四象限合成文本流检查与截图通过（聊天原本不传思考时长，未擅自新增；时长随回答的行为由转录测试覆盖）。
- 既有长对话真实 Chromium 阅读位置驱动通过：追加、展开、收起、底部跟随与向上阅读，实测锚点漂移 0px。驱动需要中文 localStorage，与英文默认浏览器的文案选择器差异已在验收前置条件设置，未改产品逻辑。证据在 `docs/verification/motion-batch3/`。
- Mac 衔接：本批修改 `WorkingLineTranscript.tsx` 的类名/Presence 包装与动画开关，未改 MathText 调用、slip 文案渲染或任何数学归一化；与 `d4f1f43` 同文件，需要保留双方变更后合并。未进行图片延迟工作或付费模型实验。

### 第 4 批（2026-10-02，云端本地完成）

- 复习播放器按题目身份切换：旧项立即 inert/aria-hidden，保留 320ms 左退场画面；下一项立即可用并从右淡入。揭晓只动画答案区，不重播整张卡片；不延迟评分、修改 SM-2 或触发额外写入。进度条宽度与额度条使用慢速变量，评分/自我认领按下使用柔和回弹。
- 书架、错题（含章节页）、卡片列表增加视觉快照：删除源记录立即生效，旧行淡出并收起 200ms；新建淡入。快速重插同 ID 取消退出、保留组件，不重复条目；最后一项也有退场。筛选、翻页、书本与章节范围变化立即丢弃旧范围快照；账号依旧由入口按账号 key 完整卸载隔离。嵌套 Presence 继承关闭父级，门户不能残留交互或焦点。
- 现有产品没有删除撤销按钮，本批未新增产品规则；真实界面验收取消删除保留数据、确认后存储立即删除，底层视觉测试覆盖快速恢复条目。已有 selfClaim/记忆撤销与删除业务测试在全量检查中继续通过。
- 完整 `npm run verify` **真实退出 0**：1620 测试通过、四套类型检查和合成配置构建通过。修复了验证发现的行高 CSS 变量缺少默认定义；嵌套焦点测试补齐实际触发按钮前置条件后通过。`git diff --check` 通过。
- 完整应用 1280/390 × 日/夜：混合错题/卡片整轮、暂停恢复、存储失败重试、重复评分只写一次；两张连续卡片旧项不可交互、新项未被提前揭晓；减少动态效果立即卸载且答案无动画。书架新建/删除、错题取消/删除、删除最后一张卡均通过；移动端实际滚动后评分区在 Dock 上方可见。截图与 JSON 证据 `docs/verification/motion-batch4/`，云端驱动 `motion-review-driver.ts`、`motion-list-driver.ts`；仅本地合成数据，无付费模型请求。
- 四批本地工作完成；未推送/部署。桌面模拟不替代真实 iOS/Android/PWA 验收，未修改 Dock、安全区、standalone 或 UA 判断。

### 第 5 批（2026-11-07，Claude Sonnet 子 agent）

- **生成与参数**：`src/motion/spring.ts`（`springEasing(k, c)` 返回 `{ durationMs, easing, overshoot }`，稳定阈值 0.005、1ms 步长扫 0–3s、25 点 4 位小数）；`scripts/print-springs.ts` 打印可贴进 `theme.css` 的声明。结果写死在 `theme.css` 的 `@supports (animation-timing-function: linear(0, 1))` 块里。
  | 变量 | 刚度 / 阻尼 | 时长 | 过冲 |
  |---|---|---|---|
  | `--spring-soft` | 170 / 18 | 532ms | 5.0% |
  | `--spring-settle` | 400 / 31.2 | 361ms | 2.0% |
  | `--spring-pop` | 320 / 20 | 515ms | 12.0% |
  回落值放在 `:root`（soft = `--ease-out` + `--dur-slow`，settle = `--ease-out` + `--dur`，pop = `--ease-soft` + `--dur`）；`prefers-reduced-motion` 与 `:root[data-motion="reduce"]` 两处把三个 `-dur` 设为 1ms。
- **接线**：
  - `.msc-student-enter`：`msc-spring-student-in`（`translateY(10px) scale(.98)`），soft；`.msc-answer-enter`：`msc-spring-answer-in`（淡入 + `--rise` 上浮），soft。
  - `[data-presence="enter"] > dialog/alertdialog/menu/.msc-history-prune-card`：`msc-spring-sheet-in`（`translateY(10px) scale(.97)`），settle。退场与 `msc-paper-in`（视图过渡）未动。
  - `src/app/navDrawer.css`：抽屉滑入 settle；退场仍 `--dur-slow` + `--ease-in`。弹簧过冲 2% 会让抽屉右移约 6px 露出左缝，所以抽屉改为 `left: -8px; padding-left: 8px; width: calc(min(318px, 84vw) + 8px)`，可见宽度不变。
  - `src/ui/actionMenu.css`：手机底部菜单 `msc-action-menu-rise` 用 settle。
  - `src/sideChat/sideChat.css`：≤767px 旁支面板 `.is-open` 加 `msc-side-chat-sheet-in`（从下方 24px 滑入），settle。
  - `src/teammates/teammatesPage.css`：单栏下 `data-view="pane"` 的窗格从 `translateX(18px)`、`data-view="list"` 的列表从 `translateX(-18px)` 用 soft 滑入，靠 display:none → 显示时动画重播，无 JS。
  - 按钮：`src/msc-theme.css` 的 `.msc-btn` 松开用 pop，按下（`:active`）改为 `scale(.97)` 并用快速过渡；复习评分 / 卡片按钮松开用 pop。
  - `.msc-jump-to-latest[data-presence="enter"]`：`msc-spring-pop-in`（`scale(.8)` 回位），pop。
  - 选项选中：`.msc-question-choice-item.is-selected` 播 `msc-spring-select`（`scale(.94)` 回位），pop。
- **测试**：新 `test/spring.test.ts` 4 条（含与 `theme.css` 写死值逐字一致）；`test/motion.test.ts` 3 条未改，通过。按计划 rg 范围共 27 个文件 / 285 条运行；`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。改了两处断言指向新值：`test/appearance.test.ts` 的 reduce 规则多了三个 `-dur`；`test/mobile-shell-layout.test.ts` 的抽屉宽度断言改为 `calc(min(318px, 84vw) + 8px)`。
- **与清单差异**：（1）手机单栏断点是现有的 ≤767px（不是 1023），按现有布局的 `display:none` 断点接线。（2）老师选项 `.is-chosen` 是重开对话时的已存状态，没加动画（会在每次重开时重播）；只对选项选中那一刻（`.is-selected`）加了 pop。（3）`msc-confirm-pop` 等旧弹出动画、`msc-paper-in`（视图过渡）保持不动。（4）未处理“弹出小图标 / 对勾”等未点名位置。
- **已知既有失败，非本批引入**：`test/design-tokens.test.ts` 的“只允许非装饰性阴影”因 `src/sideChat/sideChat.css` 既有的 `box-shadow`（基线提交即有）失败。
- **风险**：抽屉左侧衬底改动与 clip-path 百分比联动，需看实机抽屉边缘；列表首次进入页面也会播一次 `-18px` 滑入；`.msc-btn` 按下 `scale(.97)` 取代原 `translateY(1px)`，全站按钮观感变化；pop 过冲 12% 对窄按钮会略超出布局框（只是视觉）。
- **需要真机看**：手机抽屉开合边缘有无缝隙；老师 / 同学列表 ↔ 窗格滑入手感；底部菜单、旁支面板进场；按钮按下松开；系统“减少动态效果”下全部静止。未跑浏览器 / 完整 verify。
