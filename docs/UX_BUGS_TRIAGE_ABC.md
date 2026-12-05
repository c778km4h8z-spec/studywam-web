# Albert UX 三项修复清单

2026-10-25，基线 `46a825d`，一个 PR、一批、一次本地提交。按 A → B → C 执行；不推送、不开 PR、不部署。

| 批次 | 执行者 | 分支 | 状态 |
| --- | --- | --- | --- |
| A/B/C | Codex（codex exec） | `fix/ux-bugs-triage-a-b-c` | 实现及审核完成，待合 |

## A 思考黑条

- 文件：`src/ui/WorkingLineTranscript.tsx`、`test/working-line.test.ts`。
- 调查：等待路径在 BounceDots 与 pendingIndicator 之外另挂 tools LoadingShimmer；tools 底色使用 `var(--edge)`。
- 行为：移除思考路径的 shimmer 和无用 import，保留圆点和状态文案；不改共享 shimmer/CSS 或其他页面。
- 验收：等待态仍有状态提示，但不渲染 shimmer；相关等待渲染测试通过。

## B 老师身份

- 文件：`cloudflare/compat/_lib/study-prompts.js`、`test/app-note.test.ts`、`scripts/prompt-eval/scenarios.ts`、`src/copy/demo.ts`、`docs/PROMPT_PLAN.md`。
- 行为：只将身份学习助手改为老师，英文 demo 对应 Teacher，保密与行为规则原样保留；历史评测可保留，现行身份规范更新。
- 验收：对话提示词要求 StudyWAM 的老师，JSON 提示词不注入该身份，产品代码无旧身份要求。

## C 退出复习

- 文件：`src/copy/review.ts`、`src/review/ReviewSessionBar.tsx`、`src/review/useReviewRuntime.ts`、相关复习测试。
- 行为：条上用新键 barExit「退出复习」/ Exit review；保留列表 pause；重做 onPause 暂停队列后回 chat。保留 onPause 类型名，避免扩大改动。
- 讲题桥来自复习列表且显式 origin=review，可保留退出回 review，源码核对原路径；不重做 U9 或对话内复习流程。
- 验收：实际点击重做条退出后队列 paused、回 chat、当前项不被跳过或评分；原评分/跳过继续流程不变。

## 本 PR 验证范围

必须：`test/app-note.test.ts`、`test/review-queue-explain-entry.test.ts`、`test/review-redo-no-jump.test.ts`、`test/working-line.test.ts`、`test/teacher-due-review.test.ts`、`test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts`；必要时补充直接受影响的测试。

命令：PATH 优先 node v22，`node --experimental-strip-types --no-warnings --test <上述文件>`；`npm run typecheck:app`、`git diff --check`。提示词仅文本修改，不动类型边界，以 app-note 验证。不跑 verify、完整 test/typecheck、构建、浏览器或截图。不重装依赖、不调用付费模型、不改密钥/生产配置。

实施记录追加到 `docs/TEACHER_UNIFY_PLAN.md`，ROADMAP 只记待合；外部 done 文件记录最终 SHA、逐项变化、命令/通过数/真实退出码、差异和风险。
