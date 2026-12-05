# StudyWAM V2 Product Contract

> **2026-09-16 补充：** §F 的 selfClaim 已实施，字段落地为学生消息上的 `selfClaim: { schemaVersion, claimedAt, targetRevision? }`（不是 §F.3 的 `studentClaimedUnderstanding` 布尔值）；AI 已下判断时不覆盖。§N 的 P1–P4、P6 状态表为撰写时快照。见 [DATA_AMENDMENT_2026-09-16.md](./DATA_AMENDMENT_2026-09-16.md)。

> **早期语义来源，已由 R1 增补和纠错。** 当前规范入口见 [README.md](./README.md)，范围和验收见 [DELIVERY_PLAN.md](./DELIVERY_PLAN.md)，字段与生命周期见 [DATA_LIFECYCLE.md](./DATA_LIFECYCLE.md)。
> 原文保留供追溯。冲突时以 R1 为准，包括完成标志现状、聊天／讲题计轮、EvidenceMessageId、AI 推断等级、本地同步边界和退款文案。没有冲突的原有产品约束继续保留；R1 中待批准的决策不得冒充已批准。
> 历史状态：**已冻结（Phase 0 交付物）**
> 本文件不含实现代码，只定义**语义**。实现分期见 `IMPLEMENTATION_PLAN.md`，视觉规范见 `DESIGN_SYSTEM.md`。

---

## 0. 事实基础与证据等级

本契约收敛以下输入：

| 输入 | 路径 | 性质 |
|---|---|---|
| V1 设计理由书 | `../../重新设计studywamv1/StudyWAM Direction.dc.html` | 设计参考，非实现代码 |
| V1 画面稿 | `../../重新设计studywamv1/StudyWAM Screens.dc.html` | 设计参考 |
| V2 设计理由书 | `../../v2/StudyWAM Direction V2.dc.html` | 设计参考，**与 V1 冲突时 V2 优先** |
| V2 画面稿 | `../../v2/StudyWAM Screens V2.dc.html` | 设计参考，含 target state |
| 设计落地清单 | `../v2-redesign-checklist.md` | 既有审计与落地清单 |
| 现有实现 | `src/`、`shared/`、`netlify/` | 唯一可依赖的现状事实 |

**证据等级（Evidence Grade）**——本契约所有涉及"学生诊断"的结论都必须标等级，用于约束 AI 输出：

| 等级 | 定义 | 允许的输出形式 |
|---|---|---|
| `observed` | 来自持久化的真实记录（错题条目、复习评分、会话轮次、`stuckPoint`） | 可以陈述，必须可点击核实到具体条目 |
| `derived` | 由 `observed` 用确定性统计算出的量（次数、占比、趋势差） | 可以陈述，必须附口径与样本量 |
| `inferred` | AI 从文本推断的认知判断 | 必须以不确定语气陈述；置信不足时禁止输出 |
| `absent` | 没有数据支撑（例如没有分数/mark 数据） | **禁止**输出任何形式的确定结论 |

> 设计稿 `Screens V2` 的 `01 结论` 写了「这个月 4 次，**每次都丢掉最后一步的分**」。这句里的"最后一步的分"属于 `absent` 等级——StudyWAM 没有 mark/score 数据。
> **这是设计稿与契约的明确冲突，以契约 §K 为准：禁止此类表述。**

### 0.1 现有实现映射（写死的事实，实现时直接按此对接）

| 概念 | 现有实现 | 说明 |
|---|---|---|
| 会话记录 | IndexedDB `study-wam-local` / store `study-sessions`，字段 `id / historyType / title / problem / createdAt / updatedAt / messages[]` | `messages[]` 元素为 `{role, displayText, hadImage, imageCount?, imageIds?}`；本地保留上限 `LOCAL_HISTORY_LIMIT = 30` |
| 会话类型 | `HISTORY_TYPES = { solve, explain, chat }`（`src/history.js`） | 只有 `solve`（引导做题）参与"轮"与"上次停在哪里" |
| 会话完成标志 | **不存在** | 必须按 §C 定义派生，不得新增破坏兼容的必填字段 |
| 错题条目 | localStorage `studywam-account-v1:{userId}:error-log` | 字段见 §G.2 |
| 学习卡片 | localStorage `studywam-account-v1:{userId}:flashcards` | 字段见 §G.2 |
| 账号隔离 | `src/account/localAccountStorage.ts` | 所有本地业务数据必须经该模块读写；新数据沿用同一前缀 |
| SM-2 | `src/App.jsx` 的 `sm2Update()`，`MASTERED_INTERVAL_DAYS = 60` | 错题与卡片共用同一引擎，不得分叉出第二套算法 |
| 云同步 | `study_records`（仅文字），错题图片走独立私有桶 | **本契约不新增任何云 schema 字段** |
| 图片 | `imageIds: string[]`，本地 IndexedDB `wrong-book-images` | 浏览器无 Storage policy，只经服务端 service_role |

---

## A. Node 状态机

会话转录上的每个思考节点（node）恰好处于四种状态之一。状态由**形状 + 颜色 + 文字**三重编码，不允许只靠颜色。

### A.1 四态冻结

#### `○ OPEN / 待答`

- 当前仍然需要学生动作。
- 以下情形都停留在 `open`：尚未回答、需要补充、输入条件不足、等待学生选择。
- **`open` 本身不是错误**，不使用朱色，不使用"错误/失败"语义。
- 视觉：空心圆，1.5px 中性描边。
- 未来 Wami（P7，可选）只绑定 `live/open` node。

#### `● GOT_IT / 想通了`

- 当前思考节点由学生完成。
- 合法来源：
  1. 明确的学生回答成功（AI 判定学生在这一步走通了）；
  2. 学生自证 `selfClaim`（见 §F），此时只改变当前节点的**视觉状态**。
- **不等于长期 mastery。** `●` 是当前节点的即时状态，不是掌握度结论。
- **禁止仅因为"AI 给出了答案"而填青。** AI 讲明白不等于学生想通了。

#### `◎ STUCK / 卡过`

- 学生**自己的知识或推理过程**曾经卡住。
- 触发例：答错、请求提示（hint）、明确表示"不知道/忘了/不会"。
- 是 **retrospective state**：在回合结束后追加标记，不用于预测。
- 可以作为 `stuckPoint` 的候选证据（见 §E）。
- 视觉：加粗描边（2.5px）朱色描边圆——**朱色描边，不是实心**，与 `●` 的形状可区分。

#### `▪ BREAK / 断点`

- **只**表示 StudyWAM 自身链路真正中断：
  - network failure
  - provider failure
  - generation failure
  - internal processing failure
- **不表示学生做错。**
- **不表示普通 unreadable image**（见 A.2）。
- 视觉：实心方块，**墨色，永远不用朱色**。产品自己的失败不得被渲染成学生的失败。
- 渲染时该节点上下各留 6px 空隙，携带"重试"与退款说明的平实文案。

### A.2 不可读图片规则（独立于 BREAK）

图片模糊、反光、裁切、图形看不清、字迹无法辨认时：

| 项 | 规则 |
|---|---|
| 节点状态 | **保持 `○ open`** |
| 不使用 `◎` | 看不清不是"卡过"的证据 |
| **不默认使用 `▪`** | 只有链路真正中断才是 `▪`；一次成功的"看不清"判定是产品**正常工作**的结果，不是断点 |
| 标记方式 | 朱色 **unresolved annotation**（未解决批注），不是状态节点 |
| 必须出现的文案 | 必须**明确告诉用户不代表做错了** |

标注词表（四选一或组合，写在批注内）：

```
图片没看清
裁切不完整
字迹无法辨认
图形不清
```

必需免责声明（语义不可省略，措辞可微调但不得弱化）：

> **这不代表做错了。**

现有实现中已存在等价文案，保留其语义：`src/solve/SolvePage.jsx` 已有 `这不代表做错了，请重新拍清楚后再试。`。**Phase 3 只允许改视觉与位置，不允许删掉这句免责。**

> **修订（2026-10-16 用户决定）**：删除「这不代表做错了」免责句及同类防御性文案。不可读图片仍保持 `○ open`、朱色批注和标注词表，
> 批注后只给「你自己核对一下，或者重新拍清楚再检查一次」。上表「必须出现的文案」一行与本段要求随之废止。见 `docs/FRONTEND_POLISH_PLAN.md`。

### A.3 状态来源与数据要求

| 状态 | 判定来源 | 数据前提 |
|---|---|---|
| `○ open` | 默认值 | 无 |
| `● got_it` | AI 判定成功 / `selfClaim` | 该轮必须存在学生 message |
| `◎ stuck` | AI 判定 + 学生信号（答错/要 hint/说不知道） | 该轮必须存在学生 message |
| `▪ break` | 系统错误分类器 | 无（可与任何轮并存） |

**硬约束**：`messages[]` 中某轮之后**没有学生 message** 时，该轮**不得**渲染为 `●` 或 `◎`。缺字段、缺证据时一律降级到 `○`。

### A.4 `○` 等待中的状态短语

`○` 节点旁的等待短语不得暗示模型私有思维过程：

- **禁止**：`深度推理中`、`思考中（N 个 token）`、任何"展示模型内心活动"的措辞。
- **允许**（V2 画面稿已定稿的语气）：`正在等你 · 不着急`、`夜深了 · 慢慢来`。
- 等待短语是**静态文本**，不做动画；做动画的是节点描边本身。
- 该短语不进入 margin 之外的任何位置。

---

## B. 青 / 朱语义（可执行的硬规则）

### B.1 一键判定规则

> **如果这个元素在学生动手之前就已经是这个颜色，它就不允许是青。**

### B.2 青 = earned state，不是 affordance

**合法**：

| 场景 | 说明 |
|---|---|
| `●` 想通了 | 学生走通当前节点 |
| 已经确认的理解/掌握结果 | `mastered` 状态、已掌握脊线/标签 |
| 学生赢得的 interval / progress | 复习间隔已赚得的单位、已理解步骤计数 |
| "我自己想出来了"（`selfClaim`）控件 | 学生主动声明理解——这是一个 claim，不是 offer |
| SM-2 "轻松想起" 评分控件 | 同上，学生自己发声 |
| StudyWAM 字标中的品牌例外 | 仅 WAM 字样 |

**非法**：

| 场景 | 正确做法 |
|---|---|
| 普通 primary button | **ink solid**（`--action`） |
| 普通 link | ink + underline |
| active navigation | ink |
| input focus / 光标 | ink 1.5px |
| section kicker / 小标题 | `--ink-faint` |
| generic emphasis | 走 §D.5 的 emphasis ladder（size → family → weight → tier → rule → 最后才是颜色） |

**Primary action = ink solid。** 现有实现里以 `--accent` / `--accent-grad` 表达的主按钮统一改为 `--action`（= `--ink`），文字用 `--action-ink`。

### B.3 朱 = unresolved / 需要处理

朱色标记"尚未解决、需要处理、需要回头看"：

- 到期（due）
- 卡过（`◎`）
- 未解决批注（图片看不清）
- 朱批（讲题检查里的批注下划线）
- `加入错题本`（按下即归档为未完成——保留朱色）
- 删除**确认弹窗**（此刻状态确实"未解决"）

**朱不能成为通用 destructive colour。** 删除等 destructive action 默认使用 **ink**；只有进入确认阶段才可以用朱色。

---

## C. Turn / Message 定义

### C.1 定义

**Message**：单条 AI 或 student message。

**Turn**：一轮完整的
```
AI question/prompt → student answer
```

这是"轮"的**唯一**定义。

### C.2 open turn 与 completed turn

| 术语 | 定义 |
|---|---|
| `openTurn` | AI 已经提问，但学生尚未完成回答 |
| `completedTurn` | 已经有学生回答并结束 |

**派生规则**（不新增持久化字段）：

- 一个 `message.role === "user"` 的 message 结束一个 `completedTurn`。
- 会话末尾若存在"尚未被学生回答的 AI 提问"，即为**当前 open turn**，最多一个。
- 数据缺失、`messages` 非数组、`role` 非法 → 该 message 不参与计数，**不得抛错**。

### C.3 计数规则

- UI 中的"**15 轮**"**只统计 completed turns**。
- 当前 open turn **单独显示，不混入 completed count**。
- **不要把单条 message 的数量称为"轮"。**

现有实现中 `src/App.jsx` 的历史行渲染为：
```
生成时间：{...} · {session.messages?.length || 0} 条消息
```
—— 这是**违反本节**的。Phase 1 必须改为 completed turn 计数，并改用"轮"的量词。

### C.4 头部文案格式

V2 画面稿定稿为：
```
{completedTurns} 轮 · {selfWalkedTurns} 自己想出
```
其中第二个数字只统计"学生自己走通"的轮次（含 `selfClaim`）。open turn 若存在，另起一行显示 §A.4 的等待短语。

---

## D. 长对话折叠

允许折叠 **old turns**；规则如下。

### D.1 展开/折叠边界

| 对象 | 规则 |
|---|---|
| 当前 open turn | **永远展开** |
| 最近若干 completed turns | 保持展开（默认最近 **3** 轮，即设计稿"turns older than the last three"） |
| 更早的 completed turns | 可以折叠成 ruled row（`--turn-collapsed: 30px`） |

### D.2 折叠预览内容

- 折叠预览可以显示**学生原话的 verbatim prefix + ellipsis**。
- **禁止 AI 自动改写、总结、概括学生原话后作为 collapsed preview。**
- 折叠行的数字标记（如"还有 8 轮…"）是**剩余折叠计数**，不是预览内容，两者不得混用同一行文案槽位。

### D.3 展开后必须恢复

- 完整学生原文（**逐字，不截断，不概括**）
- 完整 AI 问题

### D.4 持久化边界

- collapsed preview **不是**持久化 summary。
- 不得把 preview 写回 `messages[]`，不得新增 summary 字段，不得上传云端。
- 折叠状态本身是 UI 状态，**不需要**持久化（跨会话恢复展开态是允许的简化）。

### D.5 scroll anchor

- expand / collapse **必须保持 scroll anchor，不允许页面跳走**。
- 实现要求：切换前后记录锚点元素相对视口的位置，DOM 更新后校正 `scrollTop`。
- 可复用现有 `src/ui/conversationScroll.ts` / `ConversationScroll.tsx`，不新造滚动容器。

### D.6 可访问性

- **200% text size 下不能丢内容**：折叠行在放大时可以更高（30px 是默认值而非硬高度），但展开后全部内容必须可达。
- 折叠切换控件必须是真正的 `<button>`，带 `aria-expanded`，键盘可操作。
- 学生自己的文字**永远不折叠**：折叠的是**整轮**，展开即完整；且**超长学生作答在任何情况下都不做截断或"展开"链接**。

---

## E. stuckPoint / P1

### E.1 定义

```
stuckPoint:
一句话说明学生真正卡在哪个认知步骤。
```

它把"一串题目"变成"一个诊断"，是 P3 报告的前提。

### E.2 字段契约（建议命名，Phase 4A 落地）

```ts
stuckPoint?: string;
stuckPointSource?: "student" | "ai" | "fallback";
stuckPointConfirmed?: boolean;
stuckPointUpdatedAt?: string;      // ISO 8601 UTC
stuckPointEvidenceTurnId?: string | null;
```

### E.3 写入与覆盖规则

| 规则 | 要求 |
|---|---|
| AI 可以建议 stuckPoint | 允许 |
| 学生必须能编辑 | **必须** |
| 学生编辑后 | `source = "student"`，`confirmed = true` |
| AI 后续覆盖 | **禁止覆盖 student-confirmed 内容**（任何自动流程都不行） |
| AI 建议 | `source = "ai"`，`confirmed = false` |
| 低置信度 | 不得假装确定；宁可不给 |
| 证据不足 | 允许没有 `stuckPoint`（字段缺失或 `null`） |
| fallback | 可以只显示**题目第一行**，**不得伪造认知诊断** |

AI 建议必须来自 `◎` 轮的 `observed` 证据，并写入 `stuckPointEvidenceTurnId` 指向那一轮。

### E.4 旧数据策略

- **不进行大规模自动 AI backfill。**
- 旧记录允许 `stuckPoint = null` / 字段缺失。
- 允许在用户**重新打开 / 重新复习**时 lazy generate。
- 缺字段不得导致页面崩溃；渲染层必须把 `undefined`、`null`、空字符串视为同一情况。

### E.5 UI 文案格式

- 有 `stuckPoint`：`卡在：{stuckPoint}`
- 无 `stuckPoint`：显示题目第一行（fallback），**不得**显示看起来像诊断的措辞。

---

## F. selfClaim 与 mastery

### F.1 定义

`selfClaim` = 学生声明：

> **"我自己想出来了。"**

它表示**当前主观理解**。

### F.2 绝对不等于

- `selfClaim` **绝对不能**直接等于 SM-2 `mastered`
- **不能**等于长期 mastery
- **不能**等于永久掌握

### F.3 概念字段

建议引入（Phase 7 / P6 落地）：

```ts
studentClaimedUnderstanding?: boolean;   // 学生声明"我自己想出来了"
```

### F.4 长期 mastery 的唯一判据

长期 mastery **继续由后续复习表现验证**（SM-2 间隔达到 `MASTERED_INTERVAL_DAYS`）。

`selfClaim` 只做两件事：

1. 让**当前节点**进入 `●` 的视觉状态；
2. 作为 P1 `stuckPoint` 抽取时的 `●/◎` 分类输入。

**不允许把 self-claim 当成 mastery**（任何计数、徽章、报告里的"已掌握"口径都不行）。

---

## G. Review Queue / P2

### G.1 原则

错题与卡片在 **UI 上合并成一个 review queue**，但**底层数据 store 暂时保持独立**（`error-log` 与 `flashcards` 两个 key 不变，云表不变）。

### G.2 统一 view model

```ts
type ReviewKind = "wrong" | "card";

type ReviewItemView = {
  kind: ReviewKind;
  id: string;
  dueAt: string;              // 由 nextReview 归一化而来，见下
  status: "active" | "mastered";
  title: string;
  subtitle: string;
  reviewAction: ReviewAction; // 该 kind 自己的复习交互
  locked: boolean;            // 当前用户是否有权执行
};
```

字段来源映射（**不改变底层存储格式**）：

| view model 字段 | `wrong`（错题） | `card`（卡片） |
|---|---|---|
| `id` | `entry.id` | `card.id` |
| `dueAt` | `entry.nextReview` | `card.nextReview` |
| `status` | `entry.status` | `card.status` |
| `title` | `entry.title \|\| problem 首行` | `card.front` |
| `subtitle` | `subject · 第 N 次 · 间隔 Xd` / `卡在：…` | `subject · 第 N 次 · 间隔 Xd` |
| `reviewAction` | 错题复习流程 | 卡片翻面 + SM-2 三档评分 |
| `locked` | 见 G.5 | 见 G.5 |

两种 kind 的 `reviewAction` **绝对不同**——`kind` 存在的唯一目的就是路由到正确的交互。

### G.3 排序（冻结）

1. `dueAt` 早的优先
2. 相同 `dueAt` 时 **`wrong` 在 `card` 前**
3. 最后按稳定 `id` / `createdAt` 排序

排序必须是**稳定排序**，且不得依赖 `Array.prototype.sort` 之外的随机源。

### G.4 数量上限

- **第一版不设置 20 项 hard cap。**
- **不要把设计稿里的 20 当产品常量。** 设计稿的 "20" 是画面里的示例数值。
- 若未来引入上限，必须遵守 G.6 的 badge 规则并单独决策（滚动/过期策略属未决项）。

### G.5 "今天"的口径

- 按**用户当前本地 timezone** 计算。
- 持久化 timestamp 使用**现有 UTC/ISO 习惯**（`toISOString()`）。
- "今天到期"的 day key 由本地时区派生，**不得**用 UTC 日期直接比较，否则跨时区用户会看到错误的到期集合。

### G.6 badge

- badge **只统计当前用户真正可以执行的 due items**。
- **locked 付费功能不应该让 badge 告诉用户"你有 10 项任务"，点进去却做不了。**
- locked item 可以在列表内如实显示（并给出解锁入口说明），但**不进入 badge 数字**、不进入"开始今天的 N 项"的 N。
- 若全部 due item 都被 locked 挡住，badge 显示 0，页面必须给出明确的解锁说明而非空白。

---

## H. Contextual Explain / P4

### H.1 定位

讲题检查**不是 primary destination**，而是**某道题上的 contextual action**。

### H.2 入口（全部必须支持）

- `session end`（引导会话结束卡片）
- `review item`（复习队列的每一行）
- `wrong-book item`（错题本条目行）

### H.3 ExplainContext

至少能携带：

| 字段 | 说明 |
|---|---|
| `problemId` / `problemText` | 题目身份与正文 |
| `historySessionId` | 若存在 |
| `stuckPoint` | 若存在 |
| `relevantTranscript` | 若存在 |
| `images` | **仅当本设备可以合法访问**时携带 |

### H.4 云 schema 边界

- **第一版本不要为了 P4 扩大 cloud history schema。**

### H.5 上下文降级（必须诚实）

| 情况 | 行为 |
|---|---|
| 完整 transcript 仅存在本地 | 使用**本地完整 transcript** |
| 跨设备只有 cloud summary | 降级为 `problem + stuckPoint + available summary` |
| 任何降级 | **不伪装成拥有完整上下文**；提示语必须如实说明"这次只能看到概要" |

### H.6 深链兼容

- **旧 `/explain` deep link 必须继续工作。**
- 传参优先走路由 state + 本地查询（如 session id → 本地 IndexedDB），**不要**把题目正文塞进 query string（长度、隐私、日志三重问题）。
- 无参数的 `/explain` 仍然可用（保持今天的空白进入行为作为兜底）。

### H.7 三 tab 的硬依赖

设计决议 07：三 tab 结构 **ships only once P4 exists**。P4 未完成前，Phase 5 不得上线。

---

## I. last stopped

### I.1 定义（第一版）

> **"上次停在哪里" = 最近一个尚未完成的 learning session。**

### I.2 判定

- 范围：`historyType === "solve"` 的会话。
- "尚未完成"：会话末尾存在未被回答的 AI 提问（即存在 open turn，见 §C.2）。
- **completed session 不应该继续显示为"停在"。**

### I.3 首页展示

```
上次停在 · {topic} · {relative time}
```

- `topic` 取自会话标题（`title`），缺失时用题目首行的 fallback。
- 点击**恢复 session**。

### I.4 第一版不做的事

- **第一版不需要精确恢复 scroll position。**
- 未来 node persistence 完整以后再扩展（届时契约在此处增补）。

---

## J. session duration

### J.1 目标

**不是精密 time tracking。**

### J.2 第一版规则

| 规则 | 要求 |
|---|---|
| 累计条件 | **页面 visible 时累计** |
| 暂停条件 | **长时间 hidden/background 时暂停** |
| 展示 | `约 6 分钟` 即可 |
| 明令禁止 | **不允许把 `createdAt → updatedAt` 的纯墙钟差直接称为学习时长** |

### J.3 派生

- 建议概念字段：`activeDurationMs`（派生量，不改变现有会话存储格式；若需持久化，必须可选且旧数据缺失时降级为"不显示时长"）。
- 缺失时**不显示**时长，而不是显示 `0 分钟` 或墙钟估算。
- 设计稿画面写 `7m04s`——**第一版不采用秒级精度**，按 §J.2 显示分钟级近似值。

---

## K. Report / P3

### K.1 默认时间范围

- 默认：**近 30 天**。
- **同时显示实际日期范围**（例如 `08.14 — 09.12`）。

### K.2 结构（顺序冻结）

```
1. diagnosis    结论
2. evidence     证据
3. next steps   下一步
4. trend        变化
5. distribution 分布
```

### K.3 diagnosis

- **必须来自真实 evidence**（`observed` / `derived`）。
- 数据不足时必须明确写：

  > **"最近还没有足够记录看出稳定规律。"**

- **不得编造得分、失分或考试结果。**
- 除非系统**真的有 mark data**，否则禁止：

  > "每次都丢了最后一步的分"

  这类表达。（`Screens V2` 画面稿的原文属于禁止范围，见 §0。）
- AI 推断语气必须是 `inferred` 等级；置信不足时走 K.3 的拒答句。

### K.4 evidence

- 最多 **3 条**最相关真实记录。
- **如果只有 2 条，就写 2 条。不硬凑三条。**
- 每条必须可点击核实（跳到对应错题/复习条目）。
- 每条应带 `卡在：` 说明（依赖 P1）；无 `stuckPoint` 时退化为题目首行。

### K.5 与 `MaxLearningInsights` 的统一

**现有 `MaxLearningInsights` 与新 P3 不允许成为两个相互竞争的"学习真相系统"。**

必须设计成**统一 learning insight domain**：

| 层 | 内容 | 数据 |
|---|---|---|
| 基础报告 | 对全部用户可用 | `deterministic` / `statistical` evidence |
| 高级功能 | 更长历史、更深 AI 分析 | 复用现有 Max 权益动作 |

- **不改变现有套餐/计费语义**，除非以后单独决策。
- 现有 Max 动作（`weak_knowledge` / `long_term_report` / `batch_wrong_book` / `review_plan`）的权益与计费**保持不变**；P3 只负责把"确定性基础"和"AI 增强"收敛到**同一个 domain、同一份 evidence 模型、同一套口径**，不允许出现两套"已掌握/薄弱点"的算法。
- 若两份结论不一致，以 `deterministic` 基础层为准，AI 层必须标注为推断。

### K.6 已废弃的指标

删除"分类完整度"这类以**录入完整度**为主角的指标（"已分类 18/25 道"）。未分类提示改为安静的**行内提示**，不再出现在报告的结论区。

---

## L. Motion

### L.1 原则

> **motion is drawing, never bouncing.**

心理模型是纸上的笔：笔画有方向，并且**会结束**。

### L.2 允许

- spine 延伸
- node 描边 / 填充
- text reveal
- turn expand / collapse
- subtle crossfade

### L.3 禁止

- confetti
- reward explosion
- aggressive spring
- shake punishment
- endless mascot idle loop

### L.4 时长与降级

| 动作 | 时长 | 缓动 |
|---|---|---|
| 新轮：spine 延伸 | 220ms | `cubic-bezier(.2,0,0,1)` |
| node 描边/填充 | 180ms | 同上 |
| text reveal | 160ms | 同上 |
| 页面切换 crossfade | 120ms | 同上 |

- 除等待指示器外**没有任何动画超过 240ms**。
- **`prefers-reduced-motion`：降级到必要 opacity / instant state。**
- 「node 填充」是整个产品**唯一的奖励动画**。没有 streak、没有 XP、没有 badge、没有 confetti。

---

## M. AI waiting status phrases

**这不是 Phase 0 blocker。** 这里只记录原则，供后续与 motion 一起 polish：

- **不假装展示模型私有思维。**
- **不使用"深度推理中"之类后台词。**
- **不过度拟人。**
- 后续与 motion 一起 polish；Phase 1 只保证不新增违规文案。

允许的现有语气参考（V2 画面稿）：`正在等你 · 不着急`、`夜深了 · 慢慢来`。

---

## N. Product proposal dependencies（P1–P6）

### N.1 提案清单

| ID | 名称 | 依赖 | 状态 |
|---|---|---|---|
| P1 | `stuckPoint`「卡在哪一步」 | — | 已实现（W05）；2026-09-16 起随错题上云 |
| P2 | 合并后的复习队列 | — | 已实现（W07） |
| P3 | 报告诊断段落 | **P1** | 已实现（W10 观察型报告信） |
| P4 | contextual explain（讲题检查绑定具体问题） | — | 已实现（W08）；三主入口已上线（W11） |
| P5 | session receipt | — | 未实现；待决定 |
| P6 | `selfClaim`「我自己想出来了」 | — | 已实现（2026-09-16，见 DATA_AMENDMENT §6） |

### N.2 强制声明

> **`Screens V2` 中依赖 P1–P6 的区域属于 target state，不代表 current implementation。**

设计稿出现这些 UI **不代表**当前已经实现。任何 UI 元素若其数据/行为来自 P1–P6，在该 Phase 落地前：

- 不得渲染成"已有数据"的样子；
- 必须走降级路径（例如无 `stuckPoint` 时显示题目首行）；
- 不得留下看起来可用但点了没反应的空控件。

`DESIGN_SYSTEM.md` 中重复此声明。

---

## O. 未决事项（不得当成已定）

以下仍是 open question，**不得在实现中私自拍板**：

- P1–P6 的最终取舍本身（是否全做 / 砍 P5）
- 每日复习上限的具体数值、是否跨天滚动（第一版明确**不设** hard cap）
- "随便聊"模式是否保留独立问候语文案池
- 三个已画屏幕之外的桌面端专属布局
- 图标描边的最终定稿
- 报告周期是否为滚动 30 天之外的其它口径（第一版按 §K.1）
- Wami 角色设计（Phase 7 可选，且必须在 Working Line 落地之后）

---

## 附：契约与设计稿的冲突清单

实现时按本契约执行。每一处都建议在 code review 中被引用。

| # | 设计稿原文 | 冲突点 | 契约裁定 |
|---|---|---|---|
| 1 | `Screens V2` 报告 01 结论「每次都丢掉最后一步的分」 | 无 mark data 支撑 | §K.3 禁止 |
| 2 | `Direction V2` P2「hard cap of 20 per day」 | 20 被当成常量 | §G.4 第一版无上限 |
| 3 | `Screens V2` V2-2「15 轮 · 11 自己想出」与「前 12 轮」「还有 8 轮…」 | "轮"口径不一致 | §C 只统计 completed turns |
| 4 | `Screens V2` 报告标题「这个月 4 次」 | 周期被隐含为自然月 | §K.1 滚动 30 天 + 显示实际日期范围 |
| 5 | `Screens V2` S5「7m04s」 | 秒级时长 | §J.2 分钟级近似，visible 累计 |
| 6 | V1 §12 青为主按钮色 | 青当 affordance | §B.2 primary = ink |
| 7 | V1「删除」用朱 | 朱当 destructive | §B.3 destructive = ink，仅确认弹窗可用朱 |
| 8 | `Screens V2` S2 朱批与 ▪ 同屏 | 不可读图片被视觉混同于断点 | §A.2 ○ open + 朱批，不默认 ▪ |
| 9 | 设计稿未覆盖的字段语义（`stuckPointSource` 等） | 歧义 | §E.2 冻结命名 |
