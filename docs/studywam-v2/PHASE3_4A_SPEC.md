# Phase 3 收尾 + §3 节点证据基础 + Phase 4A（P1 卡点）详细实施方案

> **2026-09-16 补充：** 下文「证据只存本地、不进云端 payload」「selfClaim 禁止赋值 / 无读取路径」已不成立——付费账号的 evaluation 随 P4 对话文档上云，卡点随错题上云，P6 selfClaim 已实施。见 [DATA_AMENDMENT_2026-09-16.md](./DATA_AMENDMENT_2026-09-16.md)。

> **历史工程草案，禁止直接按下文 Step 2/3/4 实施。** 已由 [DELIVERY_PLAN.md](./DELIVERY_PLAN.md) 的 W02–W05 和 [DATA_LIFECYCLE.md](./DATA_LIFECYCLE.md) 替代。
> 已知被替代的错误包括：回答后改变 turn ID、随机旧记录 key、盲信 AI 与绝不误判的矛盾、ID 单测冒充阅读位置验收、同步文件零改动保证本地 only。当前消息 ID 在途代码应核验保留，不按此处旧“未实现”重做。

> 本文件是可执行的工程规格，写给负责实现的 coding agent（Codex / DeepSeek）看，不是给人读的摘要。
> 配套文档：契约见 `PRODUCT_CONTRACT.md`，视觉见 `DESIGN_SYSTEM.md`，分期门禁见 `IMPLEMENTATION_PLAN.md`，总进度见 `REMAINING_WORK.md`。
> 本文件写成时的代码基线：调查结论见下方"当前实现"各节，均已在仓库里逐文件核实（不是从旧文档推测）。

---

## 0. 已经锁定的决策，不要重新讨论

这两条是产品侧已经拍板的，实现时按这个来，不要在 PR 里重新提出别的方案：

- **D1**：消息级标识**只加在本地**（IndexedDB）。云端 `study_records.payload` 的结构和字段**不变**，不新增、不同步 `messageId`。
- **D2**：评价记录（"这条学生消息被判定为想通了/卡过"）**跟着 `messages[]` 走**，不建独立的存储表或 collection。

其余在 `REMAINING_WORK.md` 里列出的决策（D3 `stuckPoint` 是否上云、D6 报告趋势、D7 转化率阈值等）与本文件无关，不要在做这部分工作时顺手处理。

---

## 1. 这次要做的四步，以及依赖关系

```
Step 1  消息级 id（本地）           ← 地基，Step 2/3/4 都依赖它
Step 2  Turn id 改成基于消息 id     ← 依赖 Step 1
Step 3  评价证据结构（got_it/stuck）← 依赖 Step 1，可与 Step 2 并行
Step 4  Phase 4A：P1 stuckPoint    ← 依赖 Step 1 + Step 3 全部完成
```

**强制要求（沿用 `IMPLEMENTATION_PLAN.md` 的 G-B）**：这四步各自独立提交、独立跑 `npm run verify`、独立可回滚，不得合并成一次大改动。每步开工前后都跑：

```bash
npm run verify
git diff --check
```

---

## 2. Step 1 — 消息级 id（本地）

### 2.1 当前实现（已核实，不要重新调查）

内存态消息在这些地方被构造，目前都**没有** `id` 字段：

- `src/solve/useSolveSession.ts`（做题会话）
- `src/chat/useChatThread.js`（聊天）
- 讲题检查相关的会话构造点（`src/explain/` 下）

历史落盘结构定义在 `src/history/historyPersistence.ts`：

```ts
export type HistoryMessageRecord = {
  role: "user" | "assistant";
  displayText: string;
  hadImage: boolean;
  imageCount?: number;
  imageIds?: string[];
};
```

历史恢复结构定义在 `src/history/historyRestoration.ts`：

```ts
export type RestoredHistoryMessage = {
  role: unknown;
  displayText: string;
  apiContent: unknown;
  imageDataUrls: string[];
  imageObjects: unknown[];
};
```

本地存储：IndexedDB `study-wam-local`，`DB_VERSION = 3`（`src/localStudyStorage.js`），历史 session 存在 `study-sessions` object store，`keyPath: "id"`（这是**会话级** id，不是消息级）。

### 2.2 要改什么

**新增字段**：给每条消息加一个 `id: string`。

生成规则：复用 `src/App.jsx` 里已有的 `makeLocalId()` 模式，新增一个消息级前缀，例如：

```ts
function makeMessageId() {
  const randomPart = globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2);
  return `msg-${Date.now()}-${randomPart}`;
}
```

（具体放在哪个共享文件由实现者决定，建议放进 `src/history.js` 或新建 `src/messageId.ts`，避免 `useSolveSession.ts`、`useChatThread.js`、讲题检查会话各自重复实现。）

**写入点**：在以下三处构造消息对象时加上 `id: makeMessageId()`：

1. `src/solve/useSolveSession.ts` 里构造 `{ role: "user", ... }` 和 `{ role: "assistant", ... }` 的地方（首条题目消息、追加消息、AI 回复消息，一共 3 处按调查报告列出的位置）。
2. `src/chat/useChatThread.js` 里对应的消息构造点。
3. 讲题检查会话构造点。

**历史持久化**：`HistoryMessageRecord` 加一个可选字段：

```ts
export type HistoryMessageRecord = {
  role: "user" | "assistant";
  displayText: string;
  hadImage: boolean;
  imageCount?: number;
  imageIds?: string[];
  id?: string;        // 新增。旧记录没有这个字段，读取时按 undefined 处理，不得报错
};
```

`buildHistoryMessageRecords()` 把内存态消息的 `id` 原样写进去。

**历史恢复**：`RestoredHistoryMessage` 同步加 `id?: string`，恢复时原样读出。**旧记录没有 `id` 字段时，不得伪造一个看起来稳定的 id**——用一个明显带 `legacy` 标记的合成 id，例如：

```ts
const messageId = record.id ?? `legacy:${session.id}:${index}`;
```

任何读取 `messageId` 做证据引用的代码，看到 `legacy:` 前缀时都必须当作"没有稳定证据"处理（不能假装这是一条可信引用），具体用在 Step 3。

**IndexedDB 版本**：**不需要升级 `DB_VERSION`**。IndexedDB 的 object store 没有列级 schema，`study-sessions` 里存的就是 JSON，新增可选字段不需要 `onupgradeneeded`。这一点纠正了 `REMAINING_WORK.md` 里"是否需要版本升级"的疑问——不需要。

**云端**：完全不动。`cloudStudySync.js`、`netlify/functions/cloud-backup.js`、`study_records.payload` 的任何代码和字段都不要碰。云端摘要本来就不保存完整消息，`messageId` 在云端没有意义。

### 2.3 验收标准

- 新产生的会话，`messages[]` 里每条消息都有非空 `id`，格式符合 `msg-<timestamp>-<random>`。
- 一条消息：保存到历史 → 重新载入 → 关闭浏览器再打开 → `id` 保持不变。
- 读取一条**旧的、写这次改动之前就存在**的历史记录，`id` 字段是 `legacy:<sessionId>:<index>` 形式，页面不崩溃，正常显示消息内容。
- 云端 `study_records` 表结构、`payload` 内容、相关 netlify function 一行代码都没有变化（`git diff` 里不应该出现这些文件）。
- `npm test` 全过，新增至少一个测试文件验证："旧记录没有 id 时会生成 legacy 前缀的合成 id，且该 id 不会被判定为稳定证据"。

---

## 3. Step 2 — Turn id 改成基于消息 id

### 3.1 当前实现（已核实）

`src/ui/workingLineModel.ts` 的 `makeTurn()`：

```ts
function makeTurn(index, student, assistant, mode) {
  return {
    id: `turn:${index}`,
    ...
  };
}
```

`turn:${index}` 是纯数组下标，插入/裁剪消息、重新配对后会变化，不能跨恢复使用。

### 3.2 要改什么

Turn id 改成从**消息 id 派生**，不再依赖数组下标：

```ts
function turnId(student: TranscriptMessage | null, assistant: TranscriptMessage | null): string {
  const studentId = student?.id;
  const assistantId = assistant?.id;
  if (studentId && assistantId) return `turn:${studentId}:${assistantId}`;
  if (assistantId) return `turn:${assistantId}`;
  if (studentId) return `turn:${studentId}`;
  return `turn:unstable:${Date.now()}:${Math.random().toString(36).slice(2)}`;
}
```

- 只要配对的两条消息（或其中一条）有真实 `id`（不是 `legacy:` 开头），turn id 就是稳定的，跨恢复不变。
- 如果两条消息都没有真实 id（旧数据），退回一个明确带 `unstable` 标记的 id——这种 turn **不能**被 Step 3/Step 4 的证据引用逻辑当作可靠锚点。
- 失败态的 `breakTurn("turn:break", null)` 保持不变，这个 id 本来就不需要跨恢复稳定。

`TranscriptMessage` 类型加 `id?: string`，从底层 message 透传下来（`workingLineModel.ts` 里归一化消息的那一步要把 `id` 带上，不要丢).

### 3.3 验收标准

- 同一个会话（有真实消息 id 的），刷新页面/重新打开历史后，每个 turn 的 `id` 不变——新增测试直接断言这一点（这就是 `REMAINING_WORK.md` §2.2 里想要但做不到的"浏览器级验证"的**逻辑层等价物**，JSDOM 就能测，不需要真实浏览器）。
- 旧数据（消息没有真实 id）依然能正常渲染，只是 turn id 带 `unstable` 标记。
- 不改变 `applyFailureState()`、`nodeStateFor()` 的行为（这两个函数在 Step 3 才改）。
- 现有 `test/working-line.test.ts` 全部继续通过（如果个别测试直接断言 `turn:0` 这种旧格式字符串，允许更新这些断言去匹配新格式，但不能删掉它们背后验证的行为）。

---

## 4. Step 3 — 评价证据结构（got_it / stuck）

这是整个方案里**判断最容易错**的一步，务必先读 `PRODUCT_CONTRACT.md` 里关于"评价必须明确指向某条学生消息"和"学生答错误答案绝不能被判定想通了"的条款（如果该契约文件里没有这两条，就以本文件为准）。

### 4.1 当前实现（已核实，这是本次要修的根因）

`shared/solveReply.ts` 的 `parseSolveReply()` 只解析一个 marker：

```ts
export type ParsedSolveReply = {
  text: string;
  replyKind: "correct_answer_clarification" | "guidance";
};
```

`correct_answer_clarification` 的真实含义是"AI 判断学生**第一次提交的题目附带的作答**是对的"，跟"学生某一条后续回答是否想通了"完全是两回事。

`src/ui/workingLineModel.ts` 里：

```ts
export function nodeStateFor(input: { hasStudentMessage: boolean }): NodeState {
  void input;
  return "open"; // 当前恒定返回 open，故意的：没有真实证据来源
}
```

这是**故意留白**，不是 bug——之前的教训是曾经错误地用 `replyKind === "correct_answer_clarification"` 反推"想通了"，结果学生回答"我不知道"也被标记成想通了。仓库里已经有测试锁死了这个错误：

```ts
test("§A 不得用 correct_answer_clarification 推断 ●", () => {
  ...
  assert.equal(turns[1].state, "open");
});
```

**这条测试不能删，也不能改成允许通过旧逻辑推断。**

### 4.2 要建立什么协议

需要 AI 在每次回复时，**明确、结构化地**说出"这一步是否判断学生前一条消息已经想通了/仍然卡住"，而不是让前端去猜。这是新协议，不是复用旧 marker。

**新的服务端输出协议**（在 `netlify/functions/_lib/study-prompts.js` 的苏格拉底式 prompt 里新增一段规则，格式由实现者拟定，但必须满足）：

- 每次 AI 回复的末尾（或开头，位置由实现者定，建议参照现有 `HISTORY_TITLE_INSTRUCTION` 那种"另起一行、固定格式"的写法，方便解析且不影响正文渲染）附加一个结构化判断，只允许三个值之一：
  - `想通了`：学生**上一条**消息里的内容让 AI 确认学生已经自己得出正确结论。
  - `卡住了`：学生**上一条**消息表明她还没想清楚、答错了、或说"不会/不知道"。
  - `继续`：还在提问阶段，AI 自己还没有对学生上一条消息做出对错判断（比如 AI 这次只是继续追问，或者这是本轮的第一条 AI 消息，前面没有学生消息可评价）。
- **禁止**AI 在没有对应学生消息时输出"想通了"或"卡住了"（比如本轮开场提问，前面没有学生作答）。
- 这个判断只能针对**紧邻的上一条学生消息**，不能是本次回复里泛泛的语气判断。

**解析层**（新建函数，建议放在 `shared/solveReply.ts` 旁边或替换其中一部分逻辑，函数名由实现者定，例如 `parseTurnEvaluation()`）：

```ts
export type TurnEvaluation = {
  verdict: "got_it" | "stuck" | null; // null = AI 没有给出明确判断（继续追问阶段）
};
```

解析失败（AI 没有按格式输出，或输出了三个值之外的东西）时，**必须**降级为 `verdict: null`，不能抛错、不能猜测、不能让整条回复消失。这条防呆逻辑要写测试覆盖。

**数据结构**：`verdict` 挂在**触发这次判断的 assistant 消息**上，同时记录它指向哪条学生消息，指向关系用 Step 1 做出来的 `messageId`：

```ts
// assistant message 新增字段
{
  ...现有字段,
  evaluation?: {
    targetMessageId: string;   // 被评价的那条学生消息的 id（Step 1 产出）
    verdict: "got_it" | "stuck";
    source: "ai";              // 预留字段，未来 P6 的学生自证会是 "student"，但本次不做 P6
  };
}
```

**关键约束**：

- `targetMessageId` 如果是 `legacy:` 开头（Step 1 定义的旧数据兜底 id），一律**不生成** `evaluation`——旧数据没有可靠的证据链，宁可没有状态，不能编。
- 如果 AI 说"想通了"但对应的学生消息内容明显是否定式回答（比如"不知道"“不会”），**这属于 prompt 没写好或模型犯错**，不属于前端要修的问题；前端只负责如实转述 AI 给出的判断结构，不做二次语义校验（校验学生是不是真的说了"不知道"是 prompt 工程的责任，不是这一层数据结构的责任）。
- 新协议**替换**旧的 `correct_answer_clarification` 用途里"暗示学生想通了"的那部分误用，但 `correct_answer_clarification` 这个 marker 本身（"学生刚提交的题目自带作答，AI 确认全对"）职责不变，继续用于 `SolvePage.jsx` 的 placeholder 逻辑，两者不冲突、不合并。

### 4.3 `nodeStateFor()` 改造

```ts
export function nodeStateFor(input: {
  hasStudentMessage: boolean;
  studentMessageId?: string;
  evaluation?: { targetMessageId: string; verdict: "got_it" | "stuck" } | null;
}): NodeState {
  if (!input.hasStudentMessage) return "open";
  if (
    input.evaluation
    && input.studentMessageId
    && input.evaluation.targetMessageId === input.studentMessageId
    && !input.studentMessageId.startsWith("legacy:")
  ) {
    return input.evaluation.verdict; // "got_it" | "stuck"
  }
  return "open";
}
```

- 必须**精确匹配** `targetMessageId === studentMessageId`，不能"这一轮有 evaluation 就默认是评价这一轮"——这就是契约"评价必须指向具体消息"的字面实现。
- 找不到匹配、或 id 是 legacy，一律 `open`，绝不能猜。

### 4.4 学生自述与 AI 判断分开（为 P6 预留位置，但不实现 P6）

`PRODUCT_CONTRACT.md` §F 的要求：学生自己说"我懂了"（P6 的"我自己想出来了"控件）**绝对不能**等同于这里的 `evaluation.verdict`，也不能直接等于 SM-2 的 `mastered`。

本次只需要**预留字段位置**，不实现 P6 的交互：

```ts
// student message 新增可选字段，本次不写入任何值，只声明类型、不接 UI
{
  ...现有字段,
  selfClaim?: boolean; // 预留给 P6；本次禁止任何代码给它赋值
}
```

新增一条测试锁死这条契约边界（哪怕现在没有代码会触发）：

```ts
test("selfClaim 字段即使存在，也绝不影响 nodeStateFor 或 SM-2 mastered", () => {
  // 断言 nodeStateFor 的实现完全不读取 selfClaim 字段
  // 断言 sm2Update / addEntry 的实现完全不读取 selfClaim 字段
});
```

### 4.5 历史持久化

`HistoryMessageRecord` 再加一个可选字段：

```ts
export type HistoryMessageRecord = {
  role: "user" | "assistant";
  displayText: string;
  hadImage: boolean;
  imageCount?: number;
  imageIds?: string[];
  id?: string;
  evaluation?: { targetMessageId: string; verdict: "got_it" | "stuck" }; // 新增，仅 assistant 消息可能有
};
```

只存本地（IndexedDB），**不进云端 payload**（呼应 D1/D2：本地 only）。

### 4.6 验收标准

- 新对话里，学生给出明显正确的回答后，下一条 AI 回复如果按新协议标了"想通了"，对应节点变成 `● got_it`。
- 学生回答"我不知道"，无论 AI 回复里说了什么，节点**不得**变成 `got_it`——新增测试直接用这句话做输入断言。
- AI 输出格式被破坏（比如没输出判断标记）时，节点保持 `open`，页面不崩、回复正文正常显示。
- 旧历史记录（Step 1 里 legacy id 的消息）永远不会产生 `got_it`/`stuck`，只会是 `open`。
- `selfClaim` 字段存在但没有任何读取它的生产代码路径。
- `npm test` 全过，且原有那条"不得用 correct_answer_clarification 推断想通了"的测试原样保留并通过。

---

## 5. Step 4 — Phase 4A：P1「卡在哪一步」

**开工前提**：Step 1–3 必须已经合并且 `npm run verify` 通过。这一步做的是"从证据里提炼卡点"，没有证据基础就是空中楼阁。

### 5.1 当前实现（已核实）

`src/App.jsx` 的 `addEntry()` 创建的错题条目当前字段（完整列表见调查报告 §6.1），**不存在** `stuckPoint` 相关任何字段。`src/study/studyData.ts` 的 `migrateEntry()` 是唯一的旧数据兼容层。

`SolvePage.jsx` 重做流程里的 `redoRecall`（"你还记得卡在哪一步"）只是拼进 prompt 的临时文本，不落地成结构化字段。

### 5.2 要改什么

**新增错题条目字段**（对齐 `IMPLEMENTATION_PLAN.md` 原定的字段名，用 Step 3 的 `messageId` 替换原计划里语义不清的 "turn id"）：

```ts
{
  ...现有字段,
  stuckPoint?: string;                    // 一句话描述卡点，学生可读
  stuckPointSource?: "ai" | "student" | "fallback";
  stuckPointConfirmed?: boolean;          // true = 学生确认/编辑过，AI 以后不能覆盖
  stuckPointUpdatedAt?: string;
  stuckPointEvidenceMessageId?: string;   // 指向 Step 1 的消息 id，legacy id 不得作为证据
}
```

`migrateEntry()` 对旧记录**不做任何补造**——这五个字段在旧记录上一律 `undefined`，页面读取时按"没有卡点信息"处理，展示题目第一行做兜底（沿用 `REMAINING_WORK.md` §4 原定的 fallback 规则）。

**写入时机**：保存错题本条目时（`addEntry()` 调用点，包括手动记录、批改识别、从会话生成三条路径），如果这道题所在会话里存在 `stuck` 状态的证据（即 Step 3 产出的 `evaluation.verdict === "stuck"` 且 `targetMessageId` 不是 legacy），尝试抽取一句话：

- **抽取方式**（由实现者决定具体 prompt 文案，但必须满足下列硬性约束）：
  - 只能基于**真实存在**的 `stuck` 证据消息内容做抽取，不能凭题目本身编造。
  - 抽取不出可信内容时，`stuckPoint` 字段留空（`undefined`），**不写入**兜底文案本身——题目第一行只是**展示层**的 fallback，不能把它写进 `stuckPoint` 字段，否则以后没法区分"真的有卡点"和"没有数据只是显示了题目"。
  - `stuckPointSource` 在这种情况下也不设置为 `"fallback"` 并写入数据；`"fallback"` 这个值只用于向调用方/UI 表明"这次展示用的是兜底逻辑"，不需要真的落库一条 `source: "fallback"` 的记录——如果实现者觉得需要落库以便统计，必须同时保证 `stuckPoint` 字段本身为空。
  - `stuckPointEvidenceMessageId` 必须填真实的 `messageId`；抽取不出内容时这个字段也留空。
- **旧错题的补抽取**：`REMAINING_WORK.md` 已经决定"不批量回填旧数据"。如果实现者想做"旧记录懒加载抽取"（用户打开某条旧错题时才尝试抽取一次），这是允许的可选优化，但抽取失败不能影响页面渲染，且这个懒加载路径不在本次验收范围内，做不做由实现者自行判断。

**学生编辑入口**：`WrongBookContentEditor.tsx` 增加一个可选的"卡点"编辑字段。学生编辑并保存后：

```ts
stuckPointSource: "student",
stuckPointConfirmed: true,
stuckPointUpdatedAt: new Date().toISOString(),
```

**AI 不得覆盖学生确认版本**：任何 AI 抽取逻辑在写入前必须检查 `stuckPointConfirmed !== true`，否则跳过，不覆盖。这是一条硬性回归测试点。

**云端**：本次不把 `stuckPoint*` 同步上云（对应 D1 的延伸：既然 messageId 只在本地，`stuckPointEvidenceMessageId` 引用的东西也只在本地有意义，同步上云也没用）。如果未来要做，需要单独决策（`REMAINING_WORK.md` 的 D3），本次不做。

### 5.3 验收标准

- 学生在一次做题会话里被判定 `stuck`，保存到错题本后，条目上出现 `stuckPoint`（有真实抽取内容时）或该字段为空（抽取不出内容时）——两种情况都不能崩溃、不能显示乱码占位符。
- 学生编辑过卡点之后，重新做一次同一题、再次触发 AI 抽取，`stuckPoint` **不变**（新增测试：AI 抽取函数被调用，但因为 `stuckPointConfirmed === true` 而跳过写入）。
- 旧错题条目（这次改动之前创建的）打开后不报错，`stuckPoint` 相关字段全部是 `undefined`，UI 展示题目第一行作为 fallback。
- `stuckPointEvidenceMessageId` 永远不会是 `legacy:` 开头的 id。
- `npm run verify` 全过。

---

## 6. 本次明确不做的事情

不要在做这四步时顺手做以下内容，这些要么是后续 Phase，要么是仍然悬而未决的产品决策：

- P6"我自己想出来了"控件的真实交互（只留 `selfClaim` 字段位置）。
- Phase 4B 合并复习队列、Phase 4C 上下文讲题、Phase 5 三 Tab、Phase 6 报告闭环。
- 逐句批注（3B 朱批两栏）。
- `stuckPoint` 上云。
- 旧历史记录的批量回填或补造。
- 为了让这四步"看起来更完整"而扩大范围去动计费、鉴权、AI provider 选择相关代码——`IMPLEMENTATION_PLAN.md` 的执行纪律第 4 条依然生效。

---

## 7. 给 Codex / DeepSeek 的检查清单（开工前过一遍）

- [ ] 已读完 `PRODUCT_CONTRACT.md` 里关于证据、`selfClaim` 与 mastery 分离的条款
- [ ] 已确认 D1（消息 id 本地 only）、D2（评价跟着 messages[] 走）不需要重新讨论
- [ ] Step 1 完成并单独提交、`npm run verify` 通过，再开始 Step 2/3
- [ ] Step 3 的新协议 prompt 改动，跑过至少一次真实模型请求（本地 `netlify dev`），确认 AI 真的会按新格式输出判断标记，不是只在单元测试里造数据通过
- [ ] Step 4 开工前，Step 1–3 已经在 `main`（或约定的集成分支）上稳定
- [ ] 每一步都新增了对应的"防呆"测试（旧数据、AI 输出格式错误、legacy id 不得作为证据），而不是只测"正常路径"
