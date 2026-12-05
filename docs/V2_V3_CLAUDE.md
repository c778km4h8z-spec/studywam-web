# V2 剩余基础件与 V3 样式分层：Claude 执行清单

2026-11-15 用户决定：按顺序做 V2（底部抽屉 → 弹窗外框 → 列表行），再做 V3；同意每个 PR 拍对比截图。
总要求见 [`SMOOTHNESS_CODEX_HANDOFF.md`](SMOOTHNESS_CODEX_HANDOFF.md) §2、§6。本文件只写本轮的具体决定、范围和验收。分工表登记为 V2b / V2c / V2d / V3b，执行者 Claude，分支 `claude/modern-web-guidance-pn3w2z`（每个 PR 合并后从 `main` 重新开始）。

## 0. 通用

- **截图**：每个 PR 都要拍两套。
  1. 标准 60 张：`test/browser/smooth-shots-driver.ts`。
  2. 弹层打开状态：`test/browser/overlay-shots-driver.ts`（V2-0 新增）。
  - 「改前」从该 PR 的基线提交构建，「改后」从分支头构建，两者都用 `smooth-app-server.ts build` + `preview`。
  - 截图由主 agent 在审核时拍，子 agent 只跑单元测试。
- **两步走**：
  1. 第一个提交只引入令牌或共用类，每处取原值，两套截图必须逐像素相同。
  2. 第二个提交才统一数值，PR 里列出每张有差异的图和原因。
- **不改 JS 行为**：本轮只动 CSS 和令牌，不给组件新接 `Presence` / `useModalFocus`，不改关闭、Esc、焦点、历史记录（「每个点进去的界面都必须能退回」规则不受影响）。
- **测试范围**：用 `rg` 在 `test/` 里搜本 PR 动到的每个 CSS 文件名和选择器，命中的测试文件全部跑；另跑全部棘轮与令牌测试（`ls test | grep -E "ratchet|baseline|tokens|breakpoint"`）、`test/scroll-region.test.ts`、`npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check`。
  - 已知失败只有 `design-tokens` 里的 U1 焦点框。
- **颜色令牌只能写在 `src/theme.css`**（`test/design-tokens.test.ts`），日间和夜间两处都要定义。

## V2b 底部抽屉与侧抽屉

### 遮罩现状

| 位置 | 现值 |
|---|---|
| `src/app/navDrawer.css` `.msc-nav-backdrop` | ink 30% |
| `src/multiplayer/multiplayer.css` `.msc-room-scrim` | ink 30% |
| `src/ui/actionMenu.css`（≤640） | ink 28% |
| `src/teammates/teammatesPage.css` `.msc-mates-limit-layer .msc-action-menu-backdrop` | ink 28% |

### 进入动效现状

| 位置 | 现值 |
|---|---|
| `msc-action-menu-rise` | 弹簧 settle |
| `msc-side-chat-sheet-in` | translateY 24px，弹簧 settle |
| `.msc-room-panel`、手机上的 `.msc-notebook-modal` | 无动效 |
| 导航抽屉 | 侧滑，保留 |

### 决定

1. `theme.css` 新增 `--scrim: color-mix(in oklab, var(--ink) 30%, transparent)`。
   - 日 / 夜共用这一个写法：夜间 ink 是浅色，遮罩会变成浅色薄雾，这是现有多数遮罩的观感，保持一致。
   - 上表四处都改用 `var(--scrim)`；28% → 30% 属于第二步的统一数值。
2. 新增共用关键帧 `msc-sheet-rise`：`from { opacity: 0; transform: translateY(24px); }`，配 `var(--spring-settle-dur) var(--spring-settle)`，写在 `theme.css` 的关键帧区。
   - 手机上的 action menu、旁支面板、联机成员面板（<768）、书本弹窗（≤760）都用它，`prefers-reduced-motion` 下关闭。
   - 删除被取代的 `msc-action-menu-rise`、`msc-side-chat-sheet-in`。
3. 底部面板的底边安全区统一为 `max(<原基础留白>, var(--msc-safe-bottom))`，替换 `calc(x + env(safe-area-inset-bottom))` 的写法；基础留白各自保留原值。
4. 不改圆角、边线、背景色和宽高。

### 验收

- 第一步截图两套都相同。
- 第二步：action menu、mates-limit 遮罩深浅的差异，以及动效在 `motion: reduce` 下不应出现差异，都要在 PR 里逐张说明。

## V2c 弹窗外框（居中对话框）

### 遮罩现状

| 位置 | 现值 |
|---|---|
| `src/msc-theme.css` `.msc-confirm-backdrop` | ink 28% |
| `.msc-history-prune-layer` | ink 26% |
| `src/help/onboarding.css` | ink 35%（srgb） |
| `src/notebooks/notebooks.css` `.msc-notebook-modal-backdrop` | ink 48%（srgb） |
| `src/review/reviewCardSource.css` | 黑 45% |
| `src/replyQuote/replyQuote.css` | 黑 15% |
| `src/explain/paperExplain.css` `::backdrop` | 黑 35% |
| `.msc-image-lightbox-backdrop` | ink 72% |

### 决定

1. 以上全部改用 `var(--scrim)`，只有图片查看器例外：它新增 `--scrim-viewer: color-mix(in oklab, var(--ink) 72%, transparent)`，保持原值。
   - 黑色的三处在夜间会从变暗改为浅色薄雾，截图里重点看夜间。
2. 对话框外框统一 `border: 1px solid var(--edge)`、`border-radius: var(--radius)`；背景保留各自现有的 `--paper` / `--notebook`，不统一。
3. 不改宽度、内边距、动效（V2b 已处理底部面板）。

### 验收

同 V2b。夜间遮罩的变化必须在 PR 里配图说明。

## V2d 列表行

### 调查结论（2026-11-15）

四类行的结构本来就不同，这是有意的设计：

| 行 | 结构 |
|---|---|
| 主页 / 同学 `.msc-mates-row` | 无边框圆角行，56px，悬停和选中用 `--notebook` 底色，按压用 ink 8% 混 notebook |
| 我的 `.my-settings-group .my-link-row` | 设置组里的分隔线行，56px，`1px --rule` 分隔线；悬停用 `--notebook`，按压只有缩放，没有底色 |
| 历史 `.msc-history-item` | 卡片（vellum 底、`--rule` 边、圆角）；按钮 `.msc-history-summary` 按压时没有底色反馈 |
| 书架 `.msc-notebook-entry` | 纸面横线行，没有底色 |
| 抽屉最近对话 `.msc-recent-item` | 34 / 44px，按压用 ink 10% 透明 |

把行高、留白、分隔线统一成一种，会改变页面的信息层次，属于 V4「先出设计稿」的范围，**本项不做**。
本项只统一按压和悬停反馈，并把相同的数值收成令牌。

### 决定

1. **提交 1（等值）**：`src/theme.css` 新增三个令牌，日 / 夜四个块与 `--scrim` 同处：
   - `--row-h: 56px`
   - `--row-hover-bg: var(--notebook)`
   - `--row-press-bg: color-mix(in oklab, var(--ink) 8%, var(--notebook))`

   以下几处改用这些令牌，数值不变：
   - `.msc-mates-row` 的 `min-height`、悬停、选中、按压；
   - `.msc-app .my-settings-group .my-link-row` 的 `min-height` 和悬停。
2. **提交 2（统一）**：
   - `.msc-app .my-settings-group .my-link-row:active:not(:disabled)` 加 `background: var(--row-press-bg)`，保留原有缩放。
   - `.msc-history-item .msc-history-summary:active:not(:disabled)` 加 `background: var(--row-press-bg)`，并加 `transition: background-color var(--dur-fast) var(--ease)`。
   - `.msc-recent-item:active:not(:disabled)` 的底色从 ink 10% 透明改为 `var(--row-press-bg)`。
   - 书架行不加底色，保持纸面。
   - `:hover` 必须包在 `@media (hover: hover)` 里（`test/css-touch-baseline.test.ts`）。

### 验收

- 截图不拍按压状态，两套截图应全部相同；有任何差异都要先查清原因。
- 按压手感留给真机验收。

## V3b `theme.css` 并进 `@layer`

### 调查结论（2026-11-15）

- **现有层序**：#605 在 `src/index.css` 第 2 行声明 `@layer reset, app-base;`，`index.css` 的重置规则在 `reset` 层，`app-base.css` 整份包在 `app-base` 层。其余全局文件都还没分层。
- **`main.tsx` 的引入顺序**：`community.css`、`fonts.css` → `index.css` → `app-base.css` → `theme.css` → `msc-theme.css`（4505 行）→ `desktop-shell.css` → …… → `ui/workingLineFlat.css`。
- **分层的副作用**：一个文件进了层以后，所有不在层里的规则都会盖过它，与选择器优先级无关。
  - 只有排在它前面、原本输给它的未分层规则会因此翻转，也就是 `community.css`、`fonts.css`、`index.css` 里不在层中的部分。
  - 排在后面的文件本来就盖过它，不受影响。
  - 所以只能按引入顺序从前往后一个文件一个 PR 地做。
- **`theme.css` 的 `!important`**：共 16 条，都是减少动效时关掉动画和过渡（`animation: none`、`transition: none`、`scroll-behavior: auto`，均带 `!important`），以及退场中元素的 `pointer-events: none !important`。
  - 进层后，层内的 `!important` 反而**胜过**层外的 `!important`。
  - 层外与之冲突的 `!important` 有：
    - `src/auth/auth.css:418-421`：减少动效时把 `animation-duration` / `transition-duration` 改成很短；
    - `src/msc-theme.css` 若干 `animation: none !important`。
  - 两者方向一致（都是关动效）。`theme.css` 的 `animation: none` 已把动画名清空，`transition: none` 已把过渡属性清空，所以 auth.css 的时长胜负不改变结果。

### 决定

1. `src/index.css` 第 2 行改为 `@layer reset, app-base, theme;`，上面的注释同步说明。
2. `src/theme.css` 整份包进 `@layer theme { … }`：
   - 首行加 `@layer theme {`，末行加 `}`；
   - **不重新缩进**，以免读源码的正则测试成片变红；
   - 文件里的 `@keyframes`、`@media` 留在层内。
3. 新增 `test/css-layer-order.test.ts`，守住三件事：
   - `index.css` 的层序声明是 `reset, app-base, theme`；
   - `app-base.css` 和 `theme.css` 的第一条非注释语句是对应的 `@layer` 块；
   - 除这三个文件外，没有其他文件声明这三层（防止被意外插队）。

### 验收

- 两套截图（标准 60 张 + 弹层 22 张）必须逐像素相同。有任何差异就不合并，先查原因。
- 测试范围：所有读 `theme.css` 的测试（`rg -l 'theme\.css' test`，当前 49 个文件），加三个 CSS 棘轮、`design-tokens`（除 U1）、新测试、`npm run typecheck:app` / `typecheck:tests`、`git diff --check`。

### 后续（不在本 PR）

下一个是 `msc-theme.css`，体量最大，单独一个 PR，按同样方法做。

## 实施记录

（每个 PR 在下面各写一小节。）

### V2b

执行者 Claude，分支 `claude/modern-web-guidance-pn3w2z`。只改 CSS 与一处测试断言，没有改 TSX / JS。

**提交 1（等值）**
- `src/theme.css`：新增 `--scrim: color-mix(in oklab, var(--ink) 30%, transparent)`。
  - `--ink` 在四个块里各自重定义（`:root` 日间、`[data-root-theme="night"]`、`.msc-app[data-theme="day"]`、`.msc-app[data-theme="night"]`）。自定义属性里的 `var()` 在声明处解析再继承，只写一处会让 `.msc-app` 内取到根上的 ink，所以四处各写一次。
  - 新增共用关键帧 `msc-sheet-rise`（translateY 24px，与旧 `msc-side-chat-sheet-in` 等值）。
- `.msc-nav-backdrop`、`.msc-room-scrim` 改用 `var(--scrim)`；旁支面板改用 `msc-sheet-rise` 并删除旧关键帧。
- 测试断言：`test/spring.test.ts` 第 76 行关键帧名 `msc-side-chat-sheet-in` 改为 `msc-sheet-rise`（只是改名，仍断言弹簧 settle 的时长与曲线）。

**提交 2（统一数值）**
- `actionMenu.css`（≤640）与 `teammatesPage.css` mates-limit 遮罩：28% → `var(--scrim)`（30%）。
- `msc-action-menu-rise`（18px）改为 `msc-sheet-rise`（24px），删除旧关键帧；时长曲线不变。
- `.msc-room-panel`（<768）与 `.msc-notebook-modal`（≤760）新增 `animation: msc-sheet-rise var(--spring-settle-dur) var(--spring-settle) both`；两处都补 `prefers-reduced-motion: reduce` 下 `animation: none`（theme.css 的全局 reduce 规则本来也会关闭）。
- 底边安全区统一为 `max(基础留白, var(--msc-safe-bottom, env(safe-area-inset-bottom, 0px)))`：`.msc-room-panel`（含 `.msc-rooms` 后面的覆盖行）、`.msc-notebook-modal`、`.msc-notebook-picker .msc-notebook-modal-actions`、`.msc-reply-quote-sentence-layer`。
  - `--msc-safe-bottom` 只在 `.msc-app`（msc-theme.css）和 actionMenu 的局部作用域定义；书本弹窗与回复引用弹层是 portal 出去的，可能在 `.msc-app` 之外，所以都带 `env()` 回退，否则变量未定义会让整条声明失效。
  - picker 的底部操作条负外边距相应改为 `calc(-1 * max(20px, …))`，仍与弹窗底部内边距抵消。

**测试**：清单内 37 个文件加 `home-page`、`keyboard-viewport` 逐个串行跑，全部通过，只有 `design-tokens` 的 U1（focus-visible 不得取消 outline）是已知失败。`typecheck:app`、`typecheck:tests`、`git diff --check` 见回报。未跑完整 verify、浏览器、截图。

**与清单的差异 / 风险**
- `.msc-room-panel` 末尾的覆盖行（`padding: 14px 18px calc(18px + env(...))`）不在媒体查询内，所以也盖过了 ≥768 的 `padding-bottom: 16px`。改成 `max(18px, …)` 后 ≥768 的抽屉在有底部安全区的设备上少了「18px + 安全区」里叠加的部分，无安全区时不变。截图重点看 iPad 横屏。
- `.msc-reply-quote-sentence-layer` 在 ≤640 的 `padding` 被后面第 81 行的 `padding: 24px` 盖掉，原本的安全区写法一直没生效；本次只改了写法，仍然不生效，所以这一项没有视觉变化。要让它真正生效是数值改变，没有顺手做。
- action menu 的进入位移从 18px 变 24px、遮罩 28% → 30%，截图会有细微差异。

### V2c

执行者 Claude，分支 `claude/modern-web-guidance-pn3w2z`。只改 CSS，没有改 TSX / JS、没有改测试断言。

**提交 1（等值）**
- `src/theme.css`：在 `--scrim` 的四处旁各加 `--scrim-viewer: color-mix(in oklab, var(--ink) 72%, transparent)`（理由同 V2b：`--ink` 四处各自重定义）。
- `.msc-image-lightbox-backdrop` 改用 `var(--scrim-viewer)`，像素等值。

**提交 2（统一数值）**
- 遮罩改为 `var(--scrim)`：`.msc-confirm-backdrop`（28%）、`.msc-history-prune-layer`（26%）、`.help-onboarding-layer`（35%；保留 `background: var(--vellum)` 回退行，只改第二行）、`.msc-notebook-modal-backdrop`（48%）、`.msc-review-source-backdrop`（黑 45%）、`.msc-reply-quote-sentence-backdrop`（黑 15%）。
  - 夜间：黑色的两处（review-source、reply-quote）从变暗改为浅色薄雾；notebook 由 48% 降到 30%，onboarding 35% → 30%。
- 外框边线统一 `1px solid var(--edge)`：`.msc-confirm-dialog`（--rule）、`.msc-history-prune-card`（--rule）、`.msc-review-source-dialog`（--pencil）。其余已是 --edge；图片查看器不动。
- **未改：`.paper-explain-history::backdrop`（黑 35%，≤719px 媒体查询内）。** `::backdrop` 是否继承原始元素的自定义属性取决于浏览器（Chrome 122+、Firefox 120+ 已按规范继承；Safari / iOS 的对应版本无法确认，而本项目手机端以 iOS Safari 为主）。不支持时 `var(--scrim)` 无效，遮罩会整个消失，风险大于收益，所以保留原值。等确认目标浏览器最低版本都继承后再改。
- 不改宽度、内边距、圆角、背景、动效。

**风险**：见上面夜间遮罩的变化，截图重点看夜间的 review-source、reply-quote、notebook 弹窗；`.msc-review-source-dialog` 日间边线由 pencil 变 edge，颜色会略有差异。

### V2d

执行者 Claude，分支 `claude/modern-web-guidance-pn3w2z`。只改 CSS 与一处测试断言，没有改 TSX / JS。

**提交 1（等值）**
- `src/theme.css`：在 `--scrim-viewer` 之后、四个块（`:root` 日间、`[data-root-theme="night"]`、`.msc-app[data-theme="day"]`、`.payment-admin-page[data-theme="night"]` 一组）各写一次 `--row-h: 56px`、`--row-hover-bg: var(--notebook)`、`--row-press-bg: color-mix(in oklab, var(--ink) 8%, var(--notebook))`。`--notebook` 与 `--ink` 在每个块里都已先定义，所以令牌在声明处解析到各块自己的值。
- `.msc-mates-row`（min-height、hover、is-active、active、is-active:active）与 `.msc-app .my-settings-group .my-link-row`（min-height、hover）改用令牌，数值不变。

**提交 2（统一）**
- 设置行 `:active:not(:disabled)` 加 `background: var(--row-press-bg)`，缩放保留；因该规则会盖掉 `transition`（原来只有 transform），同条规则里把 `transition` 写成 transform + background-color，底色才有过渡。
- 历史卡片 `.msc-history-item .msc-history-summary` 加 `transition: background-color`；`:active:not(:disabled)` 加底色。
  - 圆角：按钮本身没有圆角。`border-radius: inherit` 被 `design-tokens` 的圆角检查拒绝（只许 `--radius` / `--radius-own`），所以改为在这条 `:active` 规则里写 `border-radius: var(--radius)`，与卡片外框相同（卡片有 1px 边线，内侧圆角差 1px，肉眼不可见）。
- `.msc-recent-item:active:not(:disabled)` 底色由 ink 10% 透明改为 `var(--row-press-bg)`。
- 所有 `:hover` 本来就在 `@media (hover: hover)` 内，没有新增 hover。书架行不动。

**测试**
- `test/mates-row-press.test.ts`：原断言 `:active` 规则里要有字面 `color-mix(…8%…)`。改为断言规则用 `var(--row-press-bg)`，并另外断言 `theme.css` 里该令牌的值仍是 ink 8% 混 notebook；保留「无裸 hex」「无 transform」。业务意图（有按压底色、值不变）没有放宽。
- 清单内 29 个文件逐个串行跑全部通过，仅 `design-tokens` 的 U1（focus-visible 不得取消 outline）是已知失败；另补跑命中源码断言的 `working-line-motion-row`。`typecheck:app`、`typecheck:tests`、`git diff --check` 通过。未跑完整 verify、浏览器、截图。

**风险**：历史卡片与最近对话的按压底色是新增 / 变色，夜间 ink 混 notebook 的深浅留给真机看；`.msc-recent-item` 由透明叠加改为不透明底色，在抽屉不同背景上色差略有不同。

### V3b

- 执行：子 agent（Haiku）改代码并跑测试；它的提交被权限拦下，由主 agent 核对后提交。
- 做了什么：
  - `src/index.css` 层序改为 `@layer reset, app-base, theme;`。
  - `src/theme.css` 首尾加 `@layer theme {` / `}`，中间一行未改、未缩进，花括号 110/110 → 111/111。
  - 新增 `test/css-layer-order.test.ts`，守住层序声明、两个文件首尾的包裹，以及其他 CSS 不得声明这三层。
- 顺带修复：#611（V2b）给联机面板新开了一个 `@media (max-width: 767px)`，使 `test/breakpoint-type-tokens.test.ts` 的「名单外宽度断点只减不增」在 `main` 上失败（2 > 1）。V2b 当时没把这个测试列进范围，是清单遗漏。现在把动效并进文件里已有的 767px 块，减少动效的规则跟在后面；单独一个提交。
- 测试：
  - 读 `theme.css` 的 50 个文件和新测试逐个串行跑，除 `design-tokens` 的 U1 外全过（`breakpoint-type-tokens` 在修复后 6/6）。
  - 另跑全部 CSS 棘轮与令牌测试（`breakpoint-type-tokens`、`css-root-has-ratchet`、`css-touch-baseline`、`design-tokens`、`i18n-cjk-ratchet`、`ipad-back-arrow-breakpoints`、`pane-breakpoint-alignment`、`press-z-tokens`），以及读 `multiplayer.css` 的 5 个文件，除 U1 外全过。
  - `npm run typecheck:tests`、`git diff --check` 通过。没跑完整 verify。
- 清单补充：以后每个 CSS PR 的测试范围都要加上全部棘轮和令牌测试（`ls test | grep -E 'ratchet|baseline|tokens|breakpoint'`），不只三个 CSS 棘轮。
