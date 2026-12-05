# StudyWAM 原创便条角色

2026-11-14 用户指定任务；仅在 `grokbot/mascot-character` 实施、提交并推送，不开 PR、不合并、不部署。

| 批次 | 执行者 | 分支 | 状态 |
|---|---|---|---|
| 1 原创角色与登录页接入 | Codex | grokbot/mascot-character | 已完成代码及定向验证；仅分支交付 |

## 实施清单

- `src/mascot/engine.ts`：独立、可确定性测试的有限状态机（idle / curious / thinking）；1200ms 一步，以 idle 为主；弹簧积分限制时间步，长帧稳定；减运动立即归静态 idle、清速度、不再轮换。
- `src/mascot/StudyMascot.tsx`、`src/mascot/mascot.css`、`src/mascot/animation.ts`：原创 SVG 小便条，圆润不规则纸边、卷角、墨线眼睛；默认 64px；颜色仅用现有纸色与铅笔 token，无阴影、无第三方资源或依赖。小尺寸不跟指针。独立动画控制器管理 RAF、媒体查询切换、隐藏页暂停和卸载清理；SVG 初始即有静态图形。
- `src/copy/mascot.ts`：静态角色无障碍名称，中英两份；不播报姿势轮换。
- `src/auth/AuthScreen.tsx`：只在品牌区域引入视觉组件，品牌保留，鉴权及所有事件处理保持原样。不改 App.tsx、Turnstile、CSP、service worker、存储。
- `test/mascot.test.ts`、`test/mascot-lifecycle.test.ts`：状态轮换、时间边界、spring 收敛与长帧、减运动静止与恢复、动画生命周期；`test/support-surface-render.test.ts` 在已有登录首屏测试内断言实际渲染角色及其双语模块提供的名称。

## 验收与测试范围

所有测试和 typecheck 命令加 `flock /tmp/studywam-heavy.lock`，逐个文件运行：`test/mascot.test.ts`、`test/mascot-lifecycle.test.ts`、`test/css-root-has-ratchet.test.ts`、`test/css-touch-baseline.test.ts`、`test/design-tokens.test.ts`、`test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts`、`test/paper-auth-placeholder.test.ts`、`test/paper-auth-android-active.test.ts`、`test/support-surface-render.test.ts`；运行 `npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check`。禁止完整 verify、全量测试、构建、浏览器驱动或截图、安装依赖。共用 node_modules 不动。

## 决定与限制

- 原创形状直接用 SVG 编写，不访问、复制或改写 Grok 或其他第三方几何、配色、图标。没有黑色 blob、多边形眼睛或商标。
- 安卓影响：登录页会打进 APK；仅视觉组件，不改登录协议。需下次 APK 在真机上看尺寸、日夜与减运动表现；本次不宣称已做真机验收。
- 改动前 `design-tokens.test.ts` 为 12 通过 / 1 失败，失败来自已有 `focus.css` 触屏移除焦点环，与 ROADMAP 已记载的问题一致。用户明确决定保持范围，U1 焦点环另由用户决定，本批不改 `focus.css`，保留并报告失败，不放宽测试。

## 实施记录

2026-11-14（Codex）：完成上述 11 文件改动，SVG 为直接编写的原创不规则便条轮廓，带卷角、两道轻铅笔痕、弯墨线双眼和小笑脸。复用 `--notebook` / `--vellum` / `--pencil` / `--ink`，不增加配色或依赖。每 1200ms 进入下一姿势槽，8 槽中 6 槽为 idle，其余为 curious / thinking。spring 采用最多 64ms、每子步最多 8ms 的积分。RAF 只更新角色 SVG 属性，不触发表单 React 重渲染；后台暂停、减运动即时静止，卸载移除帧和监听器。

所有测试及类型检查均持有 `/tmp/studywam-heavy.lock`，各测试文件单独运行。定向共 **46 项：45 通过 / 1 项既有 U1 失败**：

| 文件 | 通过 / 失败 |
|---|---|
| `test/mascot.test.ts` | 7 / 0 |
| `test/mascot-lifecycle.test.ts` | 6 / 0 |
| `test/css-root-has-ratchet.test.ts` | 2 / 0 |
| `test/css-touch-baseline.test.ts` | 3 / 0 |
| `test/design-tokens.test.ts` | 12 / 1（改动前后相同，`src/focus.css:45`） |
| `test/i18n-copy.test.ts` | 5 / 0 |
| `test/i18n-cjk-ratchet.test.ts` | 3 / 0 |
| `test/paper-auth-placeholder.test.ts` | 1 / 0 |
| `test/paper-auth-android-active.test.ts` | 1 / 0 |
| `test/support-surface-render.test.ts` | 5 / 0 |

`npm run typecheck:app`、`npm run typecheck:tests` 与 `git diff --check` 通过。首屏 SSR 测试验证实际接入的 64px SVG 和角色名称；既有 Router / MyPage 的服务端 `useLayoutEffect` 警告不影响断言。未跑完整 verify、全量测试、构建、浏览器驱动或截图；未安装依赖，未改共用 node_modules。

差异与风险：按用户明确决定保留 U1 焦点环失败，不改 `focus.css` 或测试规则。角色摆放在品牌字标上方，避免小屏一行拥挤；没有指针跟随和登录状态绑定。日夜主题使用 token，但视觉观感及安卓真机未验收。安卓影响为下次 APK 包含该视觉组件，不改登录协议。无迁移、生产开关或部署动作；仅推送当前非 main 分支，不开 PR、不合并，Worker 版本号不适用。
