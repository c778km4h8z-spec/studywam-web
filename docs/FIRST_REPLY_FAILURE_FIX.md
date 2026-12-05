# 老师首次回答确定性兜底（2026-10-30）

## 事实与决定

- 线上日志显示空 number_line 被拒绝，alt 为占位符 x；第二次 flow 成功。判断：首次输出缺少合法图数据，需校验后自动修复一次。
- 正文出现畸形 `<present_choices">`（另覆盖含反斜杠的 `<present_choices\">`），现有投影只识别 DSML / invoke。判断：需要共享流式扫描器剥离已知工具标签，并把有效选项送入原工具执行与存储链路。
- 老师列表预览直接截取原文，需先去工具标签及 LaTeX 再截断。
- 不提交、不推送、不部署；不接触密钥或 .env；仅用桩测试模型调用。本次按简报执行 verify:deploy，不跑完整 verify 或浏览器。

## 分工与验收清单

| 批次 | 执行者 / 工作区 | 文件责任 | 行为与验收 |
| --- | --- | --- | --- |
| A | Codex 子 agent + 主 agent 补齐 / /tmp/studywam-choices | shared/teacherToolText.ts、shared/studyAnswerText.ts、cloudflare/api/ai/toolLoop.ts、studentPlan/choiceTool.ts（复用原 studyTools.ts 事件链路）、对应测试 | 任意切分下隐藏已知工具块；有效 present_choices 使用原 session，最多一张卡并结束；失败仅审计；历史投影同样隐藏 |
| B | Codex 子 agent + 主 agent 补齐 / /tmp/studywam-diagrams | shared/diagramMessage.ts、src/ui/DiagramCard.tsx、对应测试 | 可注入异步修复一次，8 秒兜底；保持原同步调用方；修复合法图保留位置；无意义 alt 清空且图卡不显示文字版前缀 |
| C | Codex 子 agent + 主 agent 补齐 / /tmp/studywam-integration | cloudflare/api/ai/study-answer.js、新增 TS provider 修复模块、src/home/teacherPreview.ts、对应测试 | 现有 DeepSeek + Gateway 调用；流式与非流式均接修复；累计 usage；预览无工具 / LaTeX 原文 |

新逻辑使用 TypeScript。B 对外契约：diagramProviderStream 的第 4 参数为 `{ repair?, repairTimeoutMs? }`；repair 接收 `{ json, errors, before, after, signal }`，返回 Promise<string>；新增 sanitizeDiagramReplyAsync(text, ctx, audit?, options?)。无 repair 时行为保持原状（仅修正占位 alt）。A 导出 sanitizeTeacherToolText(text) 给其他路径去标签使用。

## 每批测试范围

- A：teacher-choice-tool、web-search-tool-loop、teacher-tool-intent、teacher-homework-tool、teacher-durable-stream、teaching-reply-boundary / equivalence / isolation 及新增流式工具测试；typecheck:cloudflare / app。
- B：rg 找到 diagramMessage / DiagramCard 引用的 diagram-*、on-demand-diagrams-*、quoted-reply-diagram 等测试及新增修复测试；typecheck:app / cloudflare。
- C：home-page、on-demand-diagrams-api、teacher-durable-stream、study-image-stream、explain-first-stream 及新增 provider / preview 测试；typecheck:app / cloudflare。
- 主 agent 汇总：用 rg 收齐旧模块引用测试，运行相关单元测试、i18n 约束、npm run verify:deploy、git diff --check；不运行 npm test、完整 verify 或浏览器驱动。

## 实施记录

- 三个独立副本的改动已整合进 `fix/choices-diagram-robust`。子 agent 因额度限制中断，主 agent 接手完成扫描器、接线、回归和审核；没有提交 / 推送。`.git` 只读，未建立 worktree，使用 `/tmp` 独立共享对象副本隔离实现。
- A：新增有大小上限的增量工具扫描器。覆盖确切截图串、额外引号 / 属性 / 空格 / 全角符号、自闭合和未闭合标签、DSML / invoke，以及 shared 注册的全部老师工具名和记忆 / 搜索 / 计划工具。历史显示同样过滤。严格选项解析移入 shared，原服务端导出保持兼容；文本选项合成为同一 session 调用，沿原 choices 事件与客户端存储链路交付。最多一张卡，成功后等待学生；模型流继续读到用量结束标志，避免漏账。失败只输出固定审计码，不含原文。没有 choices session 的路径仅删除标签（不执行其他文本工具）。
- B：共用原 diagram 边界扫描器，异步校验失败后在原位置修复一次；相同 ctx 再校验，8 秒超时 / 中止 / 仍无效时降级，持久 rejected 哨兵不再修。占位 alt 在服务端和图卡中归空。保留有意义的多词英文描述（例如 A straight line），把“只有字母 / 符号”解释为无语义 token，避免误删英文文案。流式修复的 after 仅为当前已到达分片中的后文，可能为空；前后片段均有长度上限。
- C：接入原 callDeepSeek / AI Gateway，同一模型、关闭思考 / 空响应重试、最多 2048 输出 token，预算不超过本轮剩余时间。窄范围给现有 provider 协议补 signal 透传；修复用量合并到原结算，失败流也先发布完整用量快照。JSON、SSE、后台任务收集及回执都覆盖。侧栏在截断前删除公式、截断公式、工具标签与原始命令。
- 原 on-demand 回归更新为“一次回答 + 一次失败修复”的两次 provider 调用与累计用量；durable 回执改为验证工具原文已剥离，节点证据、业务结果、一次结算与重连不重跑的断言均保留。
- 新增测试：`teacher-tool-text.test.ts`、`diagram-repair.test.ts`、`diagram-repair-provider.test.ts`、`diagram-card-fallback.test.ts`、`teacher-preview-text.test.ts`；durable 原文件补确切截图串的真实后台 SSE 回归。覆盖全部单切点、逐字符和固定种子的随机切分；图卡测试是 Vite SSR 渲染，未跑浏览器。
- 验证：相关文件由 `rg -l 'studyAnswerText|diagramMessage|choiceTool|teacherPreview|DiagramCard|toolLoop|studyTools|deepseek-billing|callDeepSeek|createAskClaudeHandler|collectStudyStream' test -g '*.test.ts'` 收集，再补 i18n 和 teacher-tool-events。使用 `node --experimental-strip-types --test --test-concurrency=4 <94 个相关文件>`，最终 **1432/1432 通过**（94 个文件）；最后六个回归文件单跑 33/33。`git diff --check` 通过。
- `npm run verify:deploy`：四套类型检查通过。首次构建因环境缺少 VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY 被 guard 拒绝；随后以命令行离线占位配置 `VITE_SUPABASE_URL=https://offline.invalid VITE_SUPABASE_PUBLISHABLE_KEY=offline-build-validation npm run verify:deploy` 通过。产物仅供验证，不可用于上线；只保留已有大 chunk 提示。未修改 .env / 密钥，未跑完整 verify / npm test、真实付费模型、浏览器或部署。
- 无数据库迁移。安卓影响：服务端修复对已有客户端生效；图卡与预览投影随下次 APK 打包生效；不改登录、存储协议、外部域名或安全响应头。真实模型效果及安卓 / 网页真机视觉尚未验收。

## 改动文件清单

- shared：`teacherToolText.ts`（新增）、`studyAnswerText.ts`、`diagramAlt.ts`（新增）、`diagramMessage.ts`。
- 服务端：`cloudflare/api/ai/toolLoop.ts`、`diagramRepair.ts`（新增）、`study-answer.js`、`deepseek-billing.js`；`cloudflare/api/studentPlan/choiceTool.ts`。
- 界面：`src/home/teacherPreview.ts`、`src/ui/DiagramCard.tsx`。
- 测试：上述五个新文件；`test/on-demand-diagrams-api.test.ts`、`test/teacher-durable-stream.test.ts`。
- 文档：本文件、`docs/ROADMAP.md`。

最终相关测试命令（参数去重后执行）：

```sh
node --experimental-strip-types --test --test-concurrency=4 \
  $(rg -l 'studyAnswerText|diagramMessage|choiceTool|teacherPreview|DiagramCard|toolLoop|studyTools|deepseek-billing|callDeepSeek|createAskClaudeHandler|collectStudyStream' test -g '*.test.ts') \
  test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts test/teacher-tool-events.test.ts
```
