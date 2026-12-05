# 练习题答案接入做题 · 计划（DIAGRAM_PLAN §5.3 防泄露的数据来源）

> 2026-10-09 · Claude Code · 来源：`verification/handoff-r1/ACCEPTANCE_REVIEW.md` §0 对 P0-1 的更正；用户决定另开一批。
> 状态：§3 已由用户确认（2026-10-09）；本地实施完成，用户本地验收通过（2026-10-09，台北），尚未发布。

## 1. 现状（已核实）

**练习题本身有答案**
- `GeneratedQuestion` 带 `answer` 和 `explanation`（`shared/practiceGeneration.ts:64-79`）。
- 练习页「做这道」把整个题目对象交给 `onStartQuestion`（`src/wrongBook/PracticeGenerator.tsx:296-299`）。

**答案在哪里丢掉**
- 「做这道」入口：`src/App.tsx:679-684` 的 `openGeneratedPractice` 只清空做题、切到做题页、把题干填进输入框，`answer` 在这里丢掉。学生发送前还可以修改题干。
- 存进错题本：`src/wrongBook/useWrongBookActions.ts:262-287` 只存题干和 `generatedQuestionId` / `generatedFromJobId` / `generatedSourceId`，不存答案。从错题本重做时拿不到答案。

**下游没有相应字段**
- 做题会话、历史和云同步都没有答案或禁用标签字段（`shared/conversationCloud.ts:30` 的 `sessionFields`）。
- 请求体：`src/ai/studyApi.ts` 的 `askClaude` 只发 subject / mode / messages / modelKey / phase / thinking；服务端 `cloudflare/compat/ask-claude.js:175-183` 只解构白名单字段。

**过滤器的现状**
- 图描述过滤：服务端 `diagramProviderStream`（`ask-claude.js:378`）和 `sanitizeDiagramReply`（`:526`）的上下文只有 `student`。
- `validateSpec` 的去标签（`shared/diagramSpec.ts` 的 `scrub`）对所有标签执行"包含即删"。
- 节点判定只有 `got_it` / `stuck`，由模型写在回答里（`shared/solveReply.ts:28`），所以服务端边流式边过滤图时**还不知道本轮判定**。§5.3 写的 "open" 并不存在。

## 2. 方案

### A. 把答案带进做题

- `openGeneratedPractice` 把 `{ stem, answer }` 交给新的 `solve.startPractice`。
- 第一轮发送时，只有题干仍等于 `stem` 才把禁用标签绑到会话；学生改过题干就丢弃，以免拿别的题的答案去删标签。
- 会话 `source` 记为 `generated_practice`。

### B. 由答案推出禁用标签

新增纯函数 `shared/practiceForbid.ts`，粒度见 Q1。

### C. 请求与服务端

- `askClaude` 新增可选的 `diagramForbid: string[]`。
- 服务端只接受字符串数组：最多 12 项，每项去空白后 1–40 字；不合规时整项忽略并记日志，不让请求失败。
- 校验通过后传给 `diagramProviderStream` / `sanitizeDiagramReply` 作为 `forbid`。
- 只影响图里的标签：**不进提示词、不发给模型、不改计费**。
- 前端保存时的 `projectDiagramMessage` 也带上同一份 `forbid`，与服务端结果一致。

### D. 何时生效

见 Q2。

### E. 持久化

见 Q3。存的是推出来的禁用标签，不是答案原文。

### F. 从错题本重做练习题

见 Q4。

## 3. 用户决定（2026-10-09）

- **Q1 只禁完整写法**：禁用标签只取答案整串、按中文标点切开的分句、坐标对和「x = 值」等式，而且必须含数字（防止「A」这类答案误删大量标签）。
  比对时不去掉 `y=` 前缀，数字两侧看边界（`x=1` 不命中 `x=10`）。不禁单独的数字。
- **Q2 整道题都生效**：从第一轮起，整个会话都带禁用标签，不依赖本轮节点判定。
- **Q3 本机历史 + 云同步**：会话新增 `diagramForbid`（字符串数组）。加进 `shared/conversationCloud.ts` 的会话白名单；旧客户端改写时远端缺这个字段，就保留本机的值。
- **Q4 连错题本重做一起做**：练习题存进错题本时，把禁用标签写进条目；从错题本重做时带进会话。

## 4. 测试

- `practiceForbid` 单元测试：坐标、等式、分数、根号、中文答案、空答案。
- 服务端：
  - 带 `diagramForbid` 时，leak 样例去掉「顶点 (1, 2)」；
  - 非法 `diagramForbid` 被忽略，请求照常；
  - 不带时行为与现在逐字节一致。
- 真实 hook：
  - 「做这道」后第一轮请求带 `diagramForbid`；
  - 改过题干后不带；
  - 历史恢复后，后续轮次仍然带（按 Q3）。
- 浏览器验收夹具：练习题「做这道」→ 图上不出现答案标签；1280 / 390 × 日 / 夜。

## 5. 不做

- 不把答案发给模型或写进提示词；
- 不改计费；不做线上迁移；不推送、不部署。

## 6. 交接给 Codex（2026-10-09，Claude Code 暂停于此）

**工作区里有两处未提交的改动，可以直接沿用**（只跑过相关的 63 项图形测试，完整 verify 还没跑，也还没写新测试）：

1. `shared/diagramSpec.ts`
   - 新增并导出 `labelRevealsAnswer(label, answer)`。用专用归一化，不去掉 `y=` 前缀；数字看边界。
   - `scrub` 的范围恢复为参考实现 `reference/diagram-core.js`：只删点、竖线、区间、受力注释、运动方向的标签；函数 / 数据标签和力的名字不删。原先删掉必填标签会让保存后的再校验失败。
   - `gap.text` 写出答案时，整条差值标注一起去掉。
2. `shared/practiceForbid.ts`（新）
   - `practiceForbidLabels(answer)`：按 §3 Q1 推导禁用标签。
   - `isDiagramForbidList(value)`：最多 12 项、每项 1–40 字，供云同步和服务端校验用。
   - 两者都还没有调用方。

**剩下的步骤**（行号以提交 `f6140e0` 为准）：

1. **「做这道」入口**：`src/App.tsx:679` 的 `openGeneratedPractice` 用 `practiceForbidLabels(question.answer)` 算出禁用标签，交给做题。
2. **useSolveSession**（`src/solve/useSolveSession.ts`）：
   - 新增"待绑定的练习题"（`{ stem, forbid }` 的 ref 和设置方法）。`resetSolve`（:322）清空它。
   - 首轮建会话（:574 `sessionRef.current = {...}`）时，只有题干仍等于 `stem` 才写入 `sessionRef.current.diagramForbid`，`source` 记为 `generated_practice`。
   - 错题本从头重做 `startRedoFromScratch`（:359）：把 `entry.diagramForbid` 设成待绑定，首轮按同样规则绑定。
   - 继续上次会话 `resumeRedoSession`（:443 建会话处），以及历史恢复 `resumeHistorySession`（:1288）：从 `session.diagramForbid` 带回。
   - 请求：`requestAssistantReply` 里调用 `askClaude` 的选项（约 :1002）加 `diagramForbid: requestSession.diagramForbid`；保存回复的 `projectDiagramMessage`（:1116）上下文加 `forbid`。
3. **请求体**：`src/ai/studyApi.ts:488` 的 `askClaude` 有两处拼请求体（图片路径和普通 JSON 路径），都要带上可选的 `diagramForbid`。
4. **服务端**：`cloudflare/compat/ask-claude.js`
   - :175-183 的白名单解构加 `diagramForbid`，用 `isDiagramForbidList` 校验；不合规就忽略并记日志，不报 400。
   - 校验通过后传进 :378 `diagramProviderStream` 和 :526 `sanitizeDiagramReply` 的上下文 `forbid`。
   - 不进提示词，不改计费。
5. **云同步**：
   - `shared/conversationCloud.ts:30` 的 `sessionFields` 加 `"diagramForbid"`；`validateConversation` 里用 `isDiagramForbidList` 校验，不合规抛 `invalid_diagram_forbid`。
   - `src/cloud/conversationSync.ts` 仿照 `preserveDiagramFields`：旧客户端改写时远端缺这个字段，就保留本机值。
   - 本机历史：确认 `src/history/historyPersistence.ts` / `historyRestoration.ts` 会保存和恢复会话级的 `diagramForbid`，按字段挑选的地方要补上。
6. **错题本**：
   - `src/wrongBook/useWrongBookActions.ts:262` 的 `addGeneratedPracticeQuestion` 把 `practiceForbidLabels(question.answer)` 写进条目（最后一个参数的元数据对象）。
   - 先查错题本条目的本机存储和云备份有没有字段白名单，有就一起补。
7. **测试**（见 §4），另加：
   - `labelRevealsAnswer` 的边界用例；
   - `practiceForbidLabels` 的用例：坐标、LaTeX 分数、根号、下标、不含数字的答案；
   - `scrub` 范围：函数标签不删；差值文字命中时整条去掉，且保存后 `validStoredDiagrams` 仍然通过。
8. **收尾**：
   - 门槛：`npm run verify`（本机没有 `.env`，构建用合成公开配置）、`git diff --check`；
   - 验收夹具 `test/browser/handoff-r1-app-server.ts`（端口 5198）下，完整应用 1280 / 390 × 日 / 夜检查；
   - 在本文件写实施记录；中文提交信息、不加署名行，只在本地提交，不推送。

## 7. 实施记录（2026-10-09，本地）

用户已在本地验收通道确认「验收完成，通过」，验收代码为 `9d470b2`；本批收尾。此次确认仅记录本地验收，不含发布授权。

以 Claude Code 的 `f6140e0` 为基线，沿用 §6 的两份草稿；没有整合旧 accuracy 工作树。

- 「做这道」通过 `startPractice` 设置待绑定题干与派生标签，首轮只在 trim 后题干一致时绑定，后续整段会话复用。改题干、手动新题、重置、换账号及过期响应均不能沿用旧绑定。
- `practiceForbidLabels` 只取可靠的完整答案写法，排除裸数值、裸分数及裸根号；保护坐标内的中文逗号，补齐变量、分数、小数和句末标点的匹配边界。最多 12 项，每项 trim 后 1–40 字。
- JSON、SSE、图片队列和任务恢复均携带可选字段；除了计划指出的 compat handler，还接入真实原生 Worker `cloudflare/api/ai/study-answer.js` 和队列提交/恢复比较。非法请求字段只记录原因并忽略，provider 的 messages/system 和计费语义保持原样；原生入口无有效列表时维持原回复字节。
- 流式显示、停止时的正文快照、完成保存、历史首次恢复应用相同上下文；保留既有正在画图的占位，未完成描述不泄露 JSON。函数/数据名称和力名称保持可用，命中答案的差值标注整条删除，保存后可再校验。
- 本机历史、P4 云会话白名单、JSON 备份、错题摘要云备份及重做都保留派生列表。补齐实际历史字段挑选及从 Solve 保存当前练习的入口；只保存派生标签，不新增标准答案或讲解字段。
- 同题旧客户端缺字段时保留本机合法列表；显式 `[]` 清空，换题丢弃旧列表。错题云备份的非法字段保留同题现有合法值；会话云协议按计划拒绝非法值。编辑错题文字/图片会显式清空旧列表。

验证结果：新增 81 项回归，完整 `npm run verify` 实际退出 0，**1876/1876** 测试、四套 TypeScript 检查和生产构建通过。首轮沙箱测试有两项本机端口 `EPERM`；另一个旧源码正则依赖被实际 mounted hook 的停止正文回归替代，随后在允许本机监听的环境完整重验通过。没有跳过测试，也没有改变验证门槛。`git diff --check` 通过。

完整应用中英 × 1280/390 × 日夜共 8 组通过；另验收错题重做/追问/放大关闭、改题干、取消停止确认再停止、退出后最近记录恢复、主链路两次复跑、快速重复操作。主 Agent 已查看真实截图。证据和操作步骤见 [验收记录](verification/practice-forbid/ACCEPTANCE.md)。

本批沿用现有视觉与 R1 动效，无新增视觉方案；本机使用合成公开配置和模拟 AI。真实模型效果、iOS/iPadOS/Android 相机/PWA/安全区仍未验收。没有生产迁移、权限/密钥/开关变更、付费模型调用、PR、推送、合并或部署。本地验收服务保持在 `127.0.0.1:5198`。
