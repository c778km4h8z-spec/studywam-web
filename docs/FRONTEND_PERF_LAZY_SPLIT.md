# 前端轻量性能清单（2026-10-24）

依据 `/workspace/studywam-lag-report.md` §3/§7，用户授权本批独立维护优化；不变更路线图其他功能顺序。

| 批次 | 执行者 | 分支 | 状态 |
| --- | --- | --- | --- |
| 首包与通用动效 | Codex 子 agent 实现，主 agent 审核 | codex/frontend-perf-lazy-split | 实现与主 agent 审核完成，本地提交交付 |

## 调查与决定

- `App.tsx` 静态导入 OnboardingInterview 与 KaTeX CSS；MyPage 静态导入 StudentProfilePage。改为 lazy/Suspense，轻量 feature 常量保持同步。不得改变旗标默认值、服务端或公式渲染结果。
- App 的启动 hooks/providers 保留。只拆可挂起的低频表面，逐个独立 Suspense，避免拖住主界面。HistorySessionList 在 App 只剩未使用导入，可删除；HelpOnboardingSurface 与 provider 同模块，provider 已经静态使用时仅 lazy 别名没有收益，本批不强拆。
- KaTeX CSS 在 mathText 实际遇到公式的路径幂等动态加载；普通文本和 SSR 不加载；失败应被处理并允许后续重试，保持现有同步渲染 API。
- `theme.css` 仅缩短通用 surface 淡入，不改封面产品动效；补齐系统/应用减少运动设置的 animation、transition 及 view transition 覆盖，保留 Presence 生命周期。

## 文件、规则、验收

1. `src/App.tsx`、`src/account/MyPage.tsx`：OnboardingInterview、StudentProfilePage lazy，App 低频可挂起表面选取 NewDeviceImportPrompt / HistoryPruneNotice / LearningStageSettings；MyPage 的 LearningStageSettings 同样 lazy 防止共享静态依赖。保留原 props、key、门槛，独立 fallback，不添加用户文案。确认 studentPlan 页面无其他 App 静态路径。AddToHomeScreenPrompt 在挂载时监听一次性 `beforeinstallprompt`，保留同步导入，避免慢加载漏掉安装事件。
2. `src/ui/mathText.ts`、必要的 `src/ui/katexCss.ts` 与小测：真正公式渲染触发 CSS 动态加载，幂等且 Node 可测试；不改公式计算和 HTML。
3. `src/theme.css`：通用 surface 减负，reduced-motion 覆盖装饰动画，保留必要交互反馈和退出不可交互语义。
4. 本文件记录实施结果；`docs/ROADMAP.md` 现在在哪追加本批状态；交接文件由主 agent 写 `/workspace/frontend-perf-codex-done.md`。

## 本 PR 验证范围

Node 22：`test/design-tokens.test.ts`、`test/student-onboarding.test.ts`、`test/student-plan-api.test.ts`、`test/lazy-visual-math-editor.test.ts`（存在才运行），以及新增 CSS 加载测试。
补充 `test/student-plan-render.test.ts`、`test/conversation-motion.test.ts`、`test/math-text.test.js`、`test/latex-rendering.test.ts`、`test/math-power-display.test.ts`、`test/learning-stage-refresh.test.ts`；若旧导入路径断言受影响，保留业务断言并修正定位。
`npm run typecheck:app` 与 `git diff --check`。禁止完整 verify、全量测试、构建、浏览器、推送、开 PR、合并、部署。安卓影响：共享 UI/CSS 会随下一次 APK 打包生效；本批不改 PWA 行为、加载边界与存储，真机动效与首次公式 CSS 体验待人工验收。

## 实施记录

2026-10-24，`codex/frontend-perf-lazy-split`，Codex 子 agent 实现、主 agent 审核通过：

- App 的 OnboardingInterview、LearningStageSettings、NewDeviceImportPrompt、HistoryPruneNotice 与 MyPage 的 StudentProfilePage、LearningStageSettings 改为各自 lazy/Suspense；props、key、旗标与提示组件的 Presence 生命周期保持。移除 App 中未用的 HistorySessionList 导入。AddToHomeScreenPrompt 保持静态以接收一次性安装事件；HelpOnboardingSurface 因 provider 已静态使用不强拆。
- 公式实际渲染后才请求 KaTeX CSS；无 `document` 时不请求，同一次会话只加载一次，失败被处理且下次渲染可重试，HTML 渲染逻辑不变。通用 surface 淡入由 320ms 缩为 120ms，内层纸面进场缩为 200ms；系统与应用减少运动设置均关闭 page View Transition 伪元素动画，保留退场不可交互规则。
- 主 agent 用 Babel 静态遍历 App 运行时导入图，确认 OnboardingInterview / StudentProfilePage / KaTeX CSS 无静态可达路径。此项是源码核对，未做生产构建或真实体积测量。
- Node 22：点名四份测试及新增 `test/katex-css.test.ts` 36/36；补充十份相关测试 77/77。另跑 `test/motion.test.ts` 1/2：旧 `LoadingShimmer.css` 的 1.8s 循环动画未进入该测试允许名单，`bd42b93` 基线的 CSS 与测试已有此不匹配，本批不改无关文件。`npm run typecheck:app`、`git diff --check` 通过；未跑完整 verify、构建、浏览器或全量测试。
- 安卓影响：共享 UI/CSS 会在下一次 APK 打包后生效；PWA 逻辑与存储未改。网页和安卓真机的动效及首个公式样式加载体验待人工验收。
