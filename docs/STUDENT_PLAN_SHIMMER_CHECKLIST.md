# S4 同 PR 加载 shimmer 清单

认领：Codex 子任务执行，主 agent 审核；分支 `codex/f16-s4-student-context`，在现有两个提交后追加一次本地提交，不新建分支、不推送、不开 PR。

| 批次 | 执行者 | 分支 |
|---|---|---|
| S4 加载 shimmer | Codex 子 agent 实现，主 agent 审核 | `codex/f16-s4-student-context` |

## 调查与决定

- 学生计划读取态位于 `StudentProfilePage.tsx`、`OnboardingInterview.tsx` 的无 data 分支；错误分支仍显示原有提示与重试。
- 上下文和工具没有独立可见面板，复用 `WorkingLineTranscript.tsx` 的 pending 等待区接紧凑 tools 占位，保留 BounceDots 与状态短语。context 作为可复用变体，不另造页面。
- 新组件自带 CSS 导入，使用设计令牌和纯 CSS 左至右扫光，减少动画偏好时静止；不改服务端、开关、已有 entitlement skeleton。

## 文件、行为与验收

1. 新增 `src/ui/LoadingShimmer.tsx`、对应 CSS：profile 为标题、字段及大块，context 为短条，tools 为紧凑 2–3 行。可传已有双语 loading 标签；装饰模式 aria-hidden，避免聊天重复播报。只用令牌圆角。
2. 修改两个学生计划组件：`!plan.data && !plan.error` 渲染 profile shimmer，保留无障碍 loading 文案；有数据后消失，错误时无 shimmer，开关关时不渲染。
3. 修改 WorkingLineTranscript：仅可见等待回复时附加 tools shimmer，完成后消失，保留主状态。
4. 扩展 `test/student-plan-render.test.ts` 与 `test/working-line.test.ts` / `test/transcript-behavior.test.ts` 中合适的测试，覆盖读取至完成、错误、开关关闭以及聊天等待/完成；用定向静态断言覆盖 reduced motion 与样式加载。
5. 在 `docs/STUDENT_ECOSYSTEM_PLAN.md` §8 S4 Codex 复核后追加「加载 shimmer（同 PR）」实施记录，含文件、覆盖态、测试数、差异、安卓影响和未进行视觉/真机验收；ROADMAP 一行更新。

## 本批测试范围

Node 22.20.0：`student-plan-render.test.ts`、`design-tokens.test.ts`、`i18n-cjk-ratchet.test.ts`、`working-line.test.ts`、`transcript-behavior.test.ts`，另跑直接覆盖 pending 状态生命周期的 `conversation-motion.test.ts`、`bounce-learning-path.test.ts`、`session-stop-behavior.test.ts`；`npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check`。禁止完整 verify、全量 test、总 typecheck、构建和浏览器。主 agent 审核 diff 与 merge-tree 后统一一次中文本地提交。
