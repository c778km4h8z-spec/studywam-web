# 设置 · 外观（主题 / 正文字号 / 减少动效）

> 2026-10-18 用户提出：在设置里加入「外观」，参考 Claude 的 Appearance 设置。
> 分支 `feat/appearance-settings`（基于 `main 2ee142f`），一个 PR，无迁移、无配置变更。

## 1. 用户决定（2026-10-18）

- 做三项：**主题** 自动 / 日间 / 夜间；**正文字号** 小 / 中 / 大；**动效** 跟随系统 / 减少。
- 不做：正文字体切换、栏宽。
- 主题「自动」= **按本机时间**（保持现状：19:00–06:00 夜间，`src/theme.ts` 的 `themeForDate`），不读系统深浅色。

## 2. 主 agent 的判断（计划外，写明假设）

- **本机设置，不绑账号**：与界面语言（`src/i18n/locale.ts` 的 `studywam-locale`）一样，登录页也要生效，存 `localStorage`，不上云。AGENTS.md 的账号隔离约束针对学习数据，不含外观。
- 默认值 = 现状：`theme: "auto"`、`textSize: "medium"`、`motion: "system"`。没选过的用户看到的界面完全不变。
- 存储异常（隐私模式、被禁用、值被篡改）一律回退默认值，不能抛错白屏。
- 选项改动立即生效，不整页刷新（与语言不同）。

## 3. 要改的文件与行为规则

### 3.1 新建 `src/appearance/appearance.ts`（纯逻辑 + 小 store）

- 类型：`ThemePreference = "auto" | "day" | "night"`、`TextSize = "small" | "medium" | "large"`、`MotionPreference = "system" | "reduce"`、`Appearance = { theme; textSize; motion }`。
- `APPEARANCE_STORAGE_KEY = "studywam-appearance"`，值为 JSON。
- `parseAppearance(raw: unknown): Appearance`：逐字段校验，非法字段单独回退默认值。
- `readAppearance()` / `writeAppearance(next)`：读写都包 `try/catch`。
- 订阅：`subscribeAppearance(listener)` + `getAppearance()`，供 `useSyncExternalStore`；写入后通知所有订阅者；监听 `storage` 事件，让同一浏览器其他标签页同步。
- `applyAppearanceToDocument(appearance, root = document.documentElement)`：在根元素上设置 `data-text-size`（`medium` 时移除属性）和 `data-motion`（`system` 时移除属性）。主题**不**写到根元素，仍由各外壳的 `data-theme` 承担。
- 模块加载时（有 `window` 时）先调用一次 `applyAppearanceToDocument`，避免首屏闪动；`src/main.tsx` 在渲染前 `import` 这个模块即可（只加一行 import）。

### 3.2 `src/theme.ts`

- 新增 `useAppTheme(): ThemeName`：`theme === "auto"` 时返回 `useTimeTheme()`，否则返回选定值。
- 用户手动切换时调用已有的 `beginThemeTransition(document.documentElement)`，与按时间自动切换的过渡一致。
- `useTimeTheme` 保留导出。

### 3.3 调用点替换（只换 hook，不加别的逻辑）

- `src/App.tsx:207`：`useTimeTheme()` → `useAppTheme()`（同时改 import）。**不得在 App.tsx 加其他代码。**
- `src/auth/AuthScreen.tsx:111`、`src/community/RestrictedAccountPage.tsx:29`：同样替换。

### 3.4 `src/ui/motion.ts`

- `prefersReducedMotion()`：根元素 `data-motion="reduce"` 时也返回 `true`（先查属性，再查 `matchMedia`）。

### 3.5 CSS（`src/theme.css`）

- 字号：正文已统一用 `var(--body-min)`（默认 15px）。新增
  `:root[data-text-size="small"] { --body-min: 14px; }`、`:root[data-text-size="large"] { --body-min: 17px; }`。
  若 `.msc-app[data-theme=…]` 里有重新定义 `--body-min`，需要相应调整选择器，保证覆盖生效。
- `src/teammates/teammates.css:41` `.msc-teammates-message { font-size: 15px; }` 改为 `var(--body-min)`，让队友 / 联机消息也跟着变。其他字面量字号不动。
- 动效：在现有 `@media (prefers-reduced-motion: reduce)` 块（`src/theme.css` 约 194 行）旁边，加一份同内容的 `:root[data-motion="reduce"]` 版本（token 归 1ms、`--rise: 0px`、`*` 去掉 animation / transition / scroll-behavior、按下位移取消）。其他文件里分散的 reduced-motion 媒体查询不复制——全局 `*` 规则已覆盖它们的效果。
- 遵守 `test/design-tokens.test.ts`：不用废弃 token、不写 box-shadow、圆角只用 `--radius*`、字号不低于 12px、所有 `var()` 都有定义。

### 3.6 设置页 UI

- 新建 `src/appearance/AppearanceSettings.tsx`：三行，每行「标题 + 一句说明 + 分段按钮」。分段按钮复用 `src/i18n/languageSwitch.css` 的 `paper-language-switch` / `paper-language-option` 样式（`role="group"`、`aria-pressed`），import 该 CSS；需要的少量布局样式放 `src/appearance/appearance.css`。
- `src/account/MyPage.tsx` 设置视图（约 393 行起）：在「通用」组之后新增 `SettingsGroup label={appearanceCopy.group}`，放 `<AppearanceSettings />`。行的外观沿用 `my-link-row my-settings-static`（与语言那一行一样）。
- 390px 宽度下三个分段按钮放不下一行时，按钮组换到标题下方，不得横向溢出。

### 3.7 文案 `src/copy/appearance.ts`（zh + en，`pickCopy("appearance", …)`）

| 键 | 中文 | English |
| --- | --- | --- |
| group | 外观 | Appearance |
| theme | 主题 | Theme |
| themeHint | 自动：19:00–06:00 用夜间 | Auto: night from 19:00 to 06:00 |
| themeAuto / themeDay / themeNight | 自动 / 日间 / 夜间 | Auto / Day / Night |
| textSize | 正文字号 | Text size |
| textSizeHint | 对话和讲题正文的大小 | Size of conversation and explanation text |
| small / medium / large | 小 / 中 / 大 | Small / Medium / Large |
| motion | 动效 | Motion |
| motionHint | 减少界面动画与过渡 | Reduce animations and transitions |
| motionSystem / motionReduce | 跟随系统 / 减少 | System / Reduced |

组件里不得出现中文字面量（`test/i18n-cjk-ratchet.test.ts`，新文件必须为 0）；**不得更新 i18n 基线**。

## 4. 验收标准

1. 没有任何存储时，界面与现在完全一致（主题按时间、15px、跟随系统动效）。
2. 选「夜间」后白天也是夜间，刷新后保持；选回「自动」恢复按时间。登录页同样生效。
3. 字号小 / 大时，做题、聊天、讲题、队友消息正文变为 14px / 17px，其余界面不变。
4. 动效「减少」时，系统没开 reduced-motion 也不再有过渡和动画；`prefersReducedMotion()` 返回 true。
5. 存储值非法或读写抛错时回退默认，不报错。
6. 中英文案齐全；键盘可操作，焦点环可见，`aria-pressed` 正确。

## 5. 测试范围（本 PR）

- 新增 `test/appearance.test.ts`：`parseAppearance` 合法 / 非法 / 部分非法；读写在 `localStorage` 抛错时回退；`applyAppearanceToDocument` 对属性的设置与移除；订阅在写入后被通知；`prefersReducedMotion()` 在 `data-motion="reduce"` 时为 true。用 node:test，参照现有测试里对 `window` / `localStorage` / `document` 的最小桩写法。
- 要跑：
  `node --experimental-strip-types --test test/appearance.test.ts test/design-tokens.test.ts test/motion.test.ts test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts`
  和 `npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check`。
- 不跑：`npm run verify`、全部 `test/*`、`npm run typecheck`（四套合跑）、构建、浏览器与截图。
- 需要真机 / 人眼看：1280 / 390 × 日 / 夜下设置页布局；大字号下对话页排版；iOS 上减少动效。

## 6. 实施记录

2026-10-18 完成，按 §3 全部实现。

- 做了什么：新增 `src/appearance/{appearance.ts,AppearanceSettings.tsx,appearance.css}`、`src/copy/appearance.ts`；`src/theme.ts` 加 `useAppTheme`；`prefersReducedMotion()` 先查根元素 `data-motion`；`src/theme.css` 加字号 token 与 `:root[data-motion="reduce"]` 块；`teammates.css` 消息字号改 `var(--body-min)`；`MyPage` 设置视图在「通用」后加「外观」组；`main.tsx` 加一行 import；`App.tsx` / `AuthScreen.tsx` / `RestrictedAccountPage.tsx` 只换 hook。
- 新增测试：`test/appearance.test.ts` 7 项。命令结果：5 个测试文件共 28 项通过、0 失败；`typecheck:app`、`typecheck:tests` 通过；`git diff --check` 无输出。未跑 verify、未跑浏览器、未动 i18n 基线。
- 差异与假设：
  - `useAppTheme` 的手动切换过渡放在 effect 里，主题值变化（含按时间自动切换）都会重启一次过渡，与 `useTimeTheme` 自带的过渡合并为同一次（`beginThemeTransition` 会先结束上一次）。
  - 分段按钮外层 `.paper-language-switch` 额外加了 `msc-appearance-options`（允许换行）；行结构为标题 + 说明在左、按钮组在右，窄屏换行到下方，靠 `flex-wrap`，未真机验证。
  - `--body-min` 只在 `:root` 定义（没有 `.msc-app` 重定义），故 `:root[data-text-size]` 直接覆盖。
  - 已知：teammates 里只有 `.msc-teammates-message` 改了字号，`.msc-teammates-preview` 仍是 15px（计划未列）。
- 需要真机 / 人眼看：1280 / 390 × 日 / 夜设置页布局；大字号下对话页排版；iOS 上减少动效。
