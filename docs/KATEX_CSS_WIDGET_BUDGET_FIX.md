# KaTeX CSS widget 预算修复（2026-10-24）

| 批次 | 执行者 | 分支 | 状态 |
| --- | --- | --- | --- |
| 样式依赖隔离 | Codex 子 agent 实现，主 agent 审核 | fix/katex-css-widget-budget | 已完成验证与审核，本地提交交付 |

## 调查与决定

#183 让共享 `mathText.ts` 引入 `katexCss.ts`，widget 的全资源内联构建因此纳入 KaTeX CSS 和字体并超过 512KB。widget 已用原生 MathML，无需这些资源。

## 修改清单与验收

1. `src/ui/mathText.ts` 移除 CSS loader 导入与调用，保留公式和富文本渲染行为。
2. `src/ui/MathText.tsx`、`src/ui/VisualMathEditor.tsx` 在主站公式展示/编辑时触发现有幂等 loader。普通文本与 SSR 不加载，失败可在后续公式渲染时重试；编辑器初始值、外部更新和编辑应用均覆盖。
3. `test/katex-css.test.ts` 保留幂等、失败重试测试，补充同步异常及主站/共享/widget 依赖边界回归。不得更改 widget 预算、内联配置、lazy/Presence 或服务端。
4. 更新本实施记录和 ROADMAP。仅一次中文本地提交，不推送、不开 PR、不合并、不部署。

## 本批测试范围

Node 22：`npm run mcp:widgets` 并读取生成 HTML 字节数（≤524288），`test/katex-css.test.ts`、`test/design-tokens.test.ts`、`test/mcp-widget-ui.test.ts`、`test/math-text.test.js`、`test/math-power-display.test.ts`、`test/lazy-visual-math-editor.test.ts`、`test/latex-rendering.test.ts`、`test/annotation-math-render.test.ts`；`npm run typecheck:app`、`git diff --check`。

因移动 loader 调用，按 AGENTS 规则用 `rg` 搜索旧模块/函数引用，补跑 `test/annotation-math.test.ts`、`test/diagram-scene.test.ts`、`test/study-streaming.test.ts`、`test/review-queue-view-model.test.ts`、`test/teaching-reply-chat-equivalence.test.ts`、`test/explain-format-recovery.test.ts`、`test/explain-initial-diagrams.test.ts`。

禁止完整 verify、全量测试、生产构建、浏览器及真机驱动。安卓影响：共享公式 UI 会随下次 APK 打包生效，仍使用 Vite 本地 CSS/font 资源；首个公式的样式体验待网页/安卓人工验收。

## 实施记录

2026-10-24，Codex 编写并审核：

- 共享 `mathText.ts` 不再导入/调用 CSS loader，widget 继续只依赖纯渲染逻辑和自己的 MathML 样式；主站 `MathText.tsx` 在遇到公式时加载，`VisualMathEditor.tsx` 在初始、外部更新、编辑应用的实际公式 HTML 生成后加载。未改 lazy/Presence、512KB 限制或资源内联配置，未新增文案或外部资源。
- 现有 loader 的 document 检查、并发幂等与失败重试保持；新增同步异常重试及主站/共享/widget 入口边界测试。边界检查为源码断言，真实字体解析未由单测模拟。
- `npm run mcp:widgets` 通过，生成 HTML **473936 字节 / 462.828125 KiB**，预算 524288 字节；额外断言无 `@font-face`、`KaTeX_Main` 或 `data:font/`。重新生成并提交 `cloudflare/api/mcp/widgets.generated.ts`。
- 上述 15 份定向测试 **218/218** 通过；最终小修后重跑 CSS 小测 **5/5**、design tokens **13/13**，app 类型及 diff 检查通过。未跑完整 verify、全量测试、生产构建、浏览器或真机。
- 与清单的差异：无行为差异；选择主站组件隔离方案，不复制 public 字体。主站仍由 Vite 的本地动态 CSS chunk 加载，资源路径处理方式未变。安卓首个公式样式体验待下次打包后的人工验收。
- 仅本地提交，未 push、未开 PR、未合并、未部署；无数据库迁移依赖。
