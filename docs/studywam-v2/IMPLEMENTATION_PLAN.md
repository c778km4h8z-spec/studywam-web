# StudyWAM V2 Implementation Plan

> **2026-09-16 补充：** Phase 7 中的 P6 已实施（数据与呈现规则见 [DATA_AMENDMENT_2026-09-16.md](./DATA_AMENDMENT_2026-09-16.md) §6）；Wami 已由用户删除；P5 仍待决定。

> **历史方案，已由 R1 替代，不再直接执行。** 当前入口见 [README.md](./README.md)，实施以 [DELIVERY_PLAN.md](./DELIVERY_PLAN.md)、[CAPABILITY_ACCEPTANCE.md](./CAPABILITY_ACCEPTANCE.md)、[DATA_LIFECYCLE.md](./DATA_LIFECYCLE.md) 为准。
> 下文原文保留用于追溯。旧阶段完成状态、自动提交暗示、固定退款文案、数据字段与依赖不得覆盖 R1。
> 历史状态：**已冻结（Phase 0 交付物）**
> 配套：语义见 `PRODUCT_CONTRACT.md`，视觉见 `DESIGN_SYSTEM.md`。
> 本文件定义**分期、依赖、验收与回滚**。任何 Phase 的范围以本文件为准，实现时不得顺手扩张到下一 Phase。

---

## 0. 执行纪律（对每个 Phase 都生效）

1. **一次只完成当前 Phase。** 不顺手实现后续 Phase。
2. **不 push。** 每个 Phase 结束报告可建立的 Git 检查点。
3. **不修改与当前任务无关的代码。**
4. **不改变**现有计费语义、套餐权益、鉴权语义、AI provider 策略、Cloudflare/Netlify 迁移逻辑。
5. **不为了重设计重写已经成熟工作的基础设施。**
6. **优先复用现有**：`ConversationScroll`、`ImageViewer`、`MathText` / KaTeX、history persistence、retry 机制、SM-2、local/cloud storage abstractions。
7. **新代码默认 TypeScript / TSX**（`AGENTS.md`）。`App.jsx` 不得继续扩大。
8. **所有新功能必须支持旧数据**；缺字段不得让页面崩溃；**不自动回填或覆盖用户已经人工修改的数据**。
9. **生产日志不得输出**学生正文、图片正文、token、session secret。
10. 每个 Phase 的**开工前与收尾**都必须跑：

```bash
npm run verify      # npm test && typecheck ×4 && vite build
git diff --check
```

> **新测试必须放在 `test/` 根目录**：`npm test` 的命令是
> `node --experimental-strip-types --test test/*.test.js test/*.test.ts`，
> 它**不会递归子目录**。放进 `test/子目录/` 的测试会被静默跳过。

11. 若 baseline 本身失败：**停下来报告**，不要偷偷修与当前任务无关的问题。

### 0.1 强制闸门

| 闸门 | 规则 |
|---|---|
| **G-A** | Phase 5 不得先于 Phase 4C（P4）上线。设计决议 07：三 tab 只在 P4 存在后 ship。 |
| **G-B** | Phase 4A / 4B / 4C **不得合并成一次大型修改**。三者各自独立提交、独立 verify、独立回滚。 |
| **G-C** | Phase 6 依赖 Phase 4A（P1）与 Phase 4C 的 evidence 模型；不得用模板句冒充实诊断。 |
| **G-D** | 任何 Phase 都不得新增云 schema 字段（含 P4）。若确有必要，先改契约并单独决策。 |
| **G-E** | 改 `src/app/routeConfig.ts` 后必须验证真实路由渲染测试（`router-navigation` / `nav-tabs` / 各 `*-route-render`）。 |
| **G-F** | 移动端 Dock / 安全区 / 禁止缩放 / standalone 的改动必须留给**真机验收**（见 `LOCAL-VERIFICATION.md`）。 |

---

## 1. Phase 总览与依赖

```
Phase 1  visual foundations ─────────┐
Phase 2  shared Working Line ────────┼──> Phase 3  stress / error states
                                     │
Phase 4A P1 stuckPoint ──────────────┤
Phase 4B P2 merged review queue ─────┤
Phase 4C P4 contextual explain ──────┴──> Phase 5  three-tab IA   [G-A 闸门]
                                              │
                                              └──> Phase 6  report / P3
                                                        │
                                                        └──> Phase 7  optional P6 / P5 / Wami
```

| Phase | 名称 | 依赖 | 是否改变数据 | 是否改变行为 | 可否独立回滚 |
|---|---|---|---|---|---|
| 1 | visual foundations | — | 否 | 否 | 是 |
| 2 | shared Working Line renderer | 1 | 否 | 否 | 是 |
| 3 | stress / error states | 1, 2 | 否 | 否 | 是 |
| 4A | P1 `stuckPoint` | 1, 2 | **是（新增可选字段）** | 是 | 是 |
| 4B | P2 merged review queue | 1, 2 | 否（只做 view model） | 是 | 是 |
| 4C | P4 contextual explain | 1, 2 | 否 | 是 | 是 |
| 5 | three-tab IA | 4C | 否（路由配置） | 是 | 是 |
| 6 | report / P3 | 4A, 4C | 否（派生） | 是 | 是 |
| 7 | optional P6 / P5 / Wami | 6 | 视取舍 | 是 | 是 |

---

## 2. Phase 1 — Visual foundations

**目标**：把 V2 的纸/灰纸/墨 token 系统落地，删除玻璃拟态，主按钮改墨色。**纯视觉，零行为变化。**

### 2.1 范围

- Token 全量替换，按 `DESIGN_SYSTEM.md` §2 的迁移表执行。
- 删除 `--glass*` / `--blur` / `--shadow-*` / `--bloom-*` / `--accent-grad` / `--blue*` / `--accent-soft` / `--mid`。
- 主按钮 `--accent` → `--action`（ink solid），文字色 `--action-ink`。
- 青 / 朱语义收紧：`--green*` → `--qing`，`--rust` / `--accent-ink` → `--zhu`；**逐个引用点确认语义合法**。
- 三套字体栈落地；mono 字号地板 11px → 12px。
- 圆角收到 2px；`999px` 仅保留给学生拥有的东西。
- 焦点环统一 `2px solid var(--ink)`；清理不当的 `outline:none`。
- **会话长度量词修正**：`src/App.jsx` 的 `{session.messages?.length} 条消息` 改为按 `PRODUCT_CONTRACT.md` §C 的 completed turn 计数 + `轮`。
- 删除报告页"分类完整度"指标区（`已分类 N / M 道` 不再作为结论区指标）。

### 2.2 主要触点

| 文件 | 说明 |
|---|---|
| `src/theme.css`、`src/msc-theme.css` | token 定义（重点：`msc-theme.css` 承载 28/40 处 `backdrop-filter`） |
| `src/app-base.css`、`src/index.css`、`src/desktop-shell.css`、`src/focus.css` | 全局样式 |
| `src/auth/cover.css`、`src/account/account.css`、`src/payment/payment.css`、`src/auth/auth.css` | 各 feature 样式（6 / 2 / … 处模糊） |
| `src/report/report.css`、`src/flashcards/flashcards.css` | feature 样式 |
| `src/App.jsx` | 会话长度量词（仅此一处逻辑） |
| `.impeccable/config.json` | 移除 Inter / Fraunces 豁免 |

### 2.3 非目标（本 Phase 明确不做）

- ❌ 不重写对话渲染（气泡 → 脊线是 **Phase 2**）。
- ❌ 不引入任何节点组件（**Phase 2**）。
- ❌ 不动任何 AI prompt、计费、权益、鉴权。
- ❌ 不改任何持久化格式。
- ❌ 不做三 tab 导航（**Phase 5**）。

### 2.4 测试与验收

**自动**

```bash
npm run verify
git diff --check
```

- 现有全部 95 个测试必须继续通过（本 Phase 不应改动任何测试断言逻辑）。
- 新增 `test/history-turn-count.test.js`：验证 completed turn 计数在以下输入下正确且不抛错 ——
  - 正常交替序列
  - 末尾 open turn
  - `messages` 为 `undefined` / `[]` / 非数组
  - 非法 `role`
  - 含 `hadImage` 的 message

**可量化验收**

```bash
# 以下四个搜索必须全部返回 0
grep -rn "\-\-glass\|--bloom-\|--shadow-\|--blur\b" --include="*.css" src
grep -rn "backdrop-filter" --include="*.css" src
grep -rn "var(--accent-grad)" --include="*.css" src
grep -rn "var(--accent\b\|var(--blue\|var(--green\|var(--rust\|var(--mid\b" --include="*.css" src
```

**人工验收**

1. 明暗两套主题各走一遍：首页 / 引导对话 / 复习 / 报告 / 我的 / 订阅 / 备份。**无白屏、无残留橙色按钮、无玻璃卡片。**
2. Tab 键走完全部交互元素，焦点环始终可见。
3. 系统字号调到 200%：对话正文、报告、复习行**无内容丢失**。
4. 开启"减少动态效果"：无位移/缩放动画。
5. 报告页：数字仍与改版前一致（**只改版式，不改口径**）。
6. 历史列表：显示为 `N 轮`，且 N 与手工数出的 completed turns 一致。

### 2.5 回滚

纯 token + 样式改动，`git revert` 即可。**唯一逻辑改动**是 turn 计数，单独一个 commit，便于独立回滚。

---

## 3. Phase 2 — Shared Working Line renderer

**目标**：把对话从气泡改成"脊线 + 节点 + 页边批注"的共享渲染器，成为后续所有状态展示的基础。

### 3.1 范围

- 新建共享节点组件（四态：`○ ● ◎ ▪`），行为规范见 `PRODUCT_CONTRACT.md` §A、视觉见 `DESIGN_SYSTEM.md` §4。
- 新建共享 Working Line / transcript 渲染器，替换 `src/solve/SolvePage.jsx`、`src/App.jsx` 的历史会话视图、以及 `src/solve/conversationParts.jsx` 中的气泡布局。
- 节点对齐到题干**第一行基线**。
- display 公式独立整宽 block。
- **长对话折叠**（`PRODUCT_CONTRACT.md` §D）——但注意：折叠是渲染层决策，不新增持久化字段。
- 复用现有 `ConversationScroll` / `conversationScroll.ts` 做 scroll anchor，不新造滚动容器。

### 3.2 非目标

- ❌ 不实现 `stuckPoint`（**4A**）。
- ❌ 不实现 `selfClaim` 控件（**7**）。
- ❌ 不合并复习队列（**4B**）。
- ❌ 不改任何存储格式。
- ❌ 不做"会话回执"（**7**）。

### 3.3 测试与验收

**自动**

```bash
npm run verify
git diff --check
```

- 新增 `test/working-line-node.test.ts`：四态组件在缺字段 / 未知状态下不崩溃，且渲染出**文字**（不止颜色）。
- 新增 `test/conversation-collapse.test.ts`：
  - 当前 open turn **永远展开**
  - 折叠预览是学生原话的 verbatim prefix
  - 折叠预览**不含**任何 AI 概括（断言 preview 是原文的 `startsWith` 前缀）
  - expand 后完整学生原文与完整 AI 问题都在 DOM 中
- 扩展 `test/conversation-scroll.test.js`：折叠切换前后锚点位置保持。
- 现有 `solve-page-render` / `solve-route-render` / `chat-explain-route-render` 必须继续通过。

**人工验收**

1. 造一个 **15+ 轮**会话：滚动长度合理，节点计数完整（"你可以一眼看到自己走通了 11 个"）。
2. 造一个**超长学生作答**（>1000 字）：**无截断、无"展开"链接、无 `max-height` 截断**。
3. 长 CJK 题干 + display 公式：节点对齐第一行基线；公式整宽、不居中。
4. 点击折叠行展开后：**页面不跳走**（记录点击前的锚点文字，展开后仍停在视口同一位置）。
5. 200% 字号下折叠/展开均不丢内容。
6. 键盘：折叠切换可用 Tab + Enter/Space，`aria-expanded` 正确。

### 3.4 回滚

新渲染器 + 旧渲染器并存一个 commit 批次，通过一个开关或直接 revert 切回。**不要在同一 commit 里删除旧渲染路径。**

---

## 4. Phase 3 — Stress / error states

**目标**：把 7 个压力场景全部收敛到契约语义。

### 4.1 范围（对应设计稿 A7）

| 场景 | 要求 |
|---|---|
| 15+ 轮长会话 | 复用 Phase 2 折叠（**不重复实现**） |
| 超长学生作答 | 永不截断（Phase 2 已保证，本 Phase 加回归测试） |
| 长 CJK 题干 + display 公式 | 节点首行基线对齐（Phase 2 已保证，本 Phase 加回归测试） |
| 大尺寸拍照作业 | 固定 **88px 高**条状预览 + mono 说明；点击全屏；批改结果列表为主内容 |
| 无法识别的图片 | 保持 `○ open` + **朱色 unresolved annotation** + 免责声明；**不默认 `▪`** |
| 网络 / 生成错误 | 统一 `▪` 断点节点（**墨色**），上下 6px 留白，携带重试 + 退款说明 |
| 空的复习页 | 唯一大面积用青的页面；serif 大字 + 下一项到期时间 + "间隔本身就是在起作用" |

### 4.2 关键约束

- 不可读图片的现有免责文案 **`这不代表做错了`** 语义不可删（现位于 `src/solve/SolvePage.jsx`）。
- **系统 / network / provider 错误永远不得表示成学生做错。**
- 错误与退款的文案必须平实，不得渲染成惩罚。

### 4.3 非目标

- ❌ 不改 batch check 的契约（"长度截断或格式不完整必须整次失败"是既有不可回归约束，本 Phase 只改错误态**视觉**）。
- ❌ 不改重试机制本身。
- ❌ 不动退款/计费逻辑。

### 4.4 测试与验收

**自动**

```bash
npm run verify
git diff --check
```

- 新增 `test/break-state.test.ts`：`▪` 断点节点**永远不使用朱色 token**（断言 class/token），且不可读图片**不渲染为断点节点**。
- 新增/扩展图片相关测试：88px 条状预览的渲染契约。
- 现有 `batch-check*` / `solve-batch-lifecycle` / `wrong-book-image-*` 必须继续通过。

**人工验收**

1. 断网状态下发一轮：出现 `▪` 断点（墨色），文案含"额度已经退回"，**没有**任何暗示学生做错。
2. 上传一张模糊/反光照片：节点仍是 `○ open`，出现朱色批注与"这不代表做错了"。
3. 上传整页 A4 作业：图片是 88px 条状，批改结果列表是主内容。
4. 复习队列清空：看到大字号青色的"今天没有要复习的" + 下一批时间。
5. 真机（iOS/Android）确认图片条与点击全屏行为。

### 4.5 回滚

逐场景独立 commit，可按场景 revert。

---

## 5. Phase 4A — P1 `stuckPoint`

> **不得与 4B / 4C 合并**（G-B）。

### 5.1 范围

- 落地 `PRODUCT_CONTRACT.md` §E 的字段契约。
- 写入路径：AI 在**存档错题时**从会话的 `◎` 轮抽取一句话。
- 编辑路径：**学生必须能编辑**。编辑后 `source = "student"`，`confirmed = true`。
- 覆盖保护：**AI 后续不得覆盖 student-confirmed 内容**。
- 低置信度不假装确定；证据不足允许没有 `stuckPoint`。
- fallback：只显示**题目第一行**，不得伪造认知诊断。
- UI：复习行显示 `卡在：{stuckPoint}`；无字段时显示题目首行。
- 旧数据：**不做大规模自动 AI backfill**；允许 `null`；允许在重新打开/复习时 lazy generate。

### 5.2 非目标

- ❌ 不做报告诊断段（**Phase 6**）。
- ❌ 不为了 P1 改云 schema（`stuckPoint*` 随现有错题记录走**本地 + 现有文字云记录**，若确需上云字段，先改契约并单独决策）。
- ❌ 不做 P6（`selfClaim`）。

### 5.3 测试与验收

**自动**

```bash
npm run verify
git diff --check
```

新增 `test/stuck-point-contract.test.ts`，必须覆盖：

- AI 建议 → `source: "ai"`，`confirmed: false`
- 学生编辑 → `source: "student"`，`confirmed: true`
- **AI 再次建议时不覆盖 `confirmed: true` 的既有值**（核心回归）
- 旧记录（无该字段）读取不抛错，UI 走 fallback
- `stuckPointEvidenceTurnId` 指向的轮次不存在时不崩溃
- 低置信度 / 证据不足 → 允许无 `stuckPoint`

**人工验收**

1. 用一段包含 `◎` 的会话存错题：复习行出现 `卡在：…`。
2. 手动改成自己的说法：刷新后仍是学生版本。
3. 再次触发 AI 抽取：**学生版本未被覆盖**。
4. 打开一条旧错题（早于本次改动）：显示题目首行，**不显示伪诊断**，页面不崩。
5. 断网时打开复习页：lazy generate 失败不影响列表渲染。

### 5.4 回滚

字段是**可选**的，回滚代码后旧数据仍可读；已写入的 `stuckPoint` 成为无害的冗余字段，**不要**写清理脚本。

---

## 6. Phase 4B — P2 merged review queue

> **不得与 4A / 4C 合并**（G-B）。

### 6.1 范围

- 按 `PRODUCT_CONTRACT.md` §G 建立统一 view model（`kind / id / dueAt / status / title / subtitle / reviewAction / locked`）。
- **底层 store 保持独立**：`error-log` 与 `flashcards` 两个 key 不变，云表不变。
- 排序冻结：`dueAt` 早优先 → 同 `dueAt` 时 `wrong` 在 `card` 前 → 稳定 `id` / `createdAt`。
- **第一版不设 20 项 hard cap**（设计稿的 20 不是产品常量）。
- "今天"按**用户本地 timezone**；持久化仍用现有 UTC/ISO。
- badge **只统计当前用户真正能执行的 due items**；locked 不进入 badge，也不进入"开始今天的 N 项"的 N。
- 两种 `kind` 的 `reviewAction` 不同，`kind` 用于路由到正确交互。

### 6.2 非目标

- ❌ 不合并存储（不动 localStorage key、不动云表、不动 SM-2）。
- ❌ 不做三 tab 导航（**Phase 5**）。
- ❌ 不做每日上限与滚动策略（未决项，见契约 §O）。

### 6.3 测试与验收

**自动**

```bash
npm run verify
git diff --check
```

新增 `test/review-queue-view-model.test.ts`，必须覆盖：

- 排序三规则（含相同 `dueAt` 的 `wrong` 优先、稳定 tie-break）
- **时区**：用非 UTC 时区构造 `nextReview`，断言"今天到期"的集合符合本地日历日（跨日边界各测一次）
- **badge 排除 locked**：构造 10 个 due 中 4 个 locked → badge 为 6
- **无 hard cap**：构造 50 个 due → 全部返回，不被截断到 20
- 旧卡片 / 旧错题缺字段（无 `nextReview`、无 `status`）不崩溃
- `mastered` 项不进入 due 队列

**人工验收**

1. 同时制造错题与卡片到期：合并成一个队列，排序符合规则。
2. 相同到期时间下错题排在卡片前。
3. 用不同账号登录：队列与 badge 按账号隔离。
4. 用 locked 权益账号：badge 数字与"开始今天的 N 项"的 N **一致**，且都是真能做的数量。
5. 改系统时区到 UTC-8 / UTC+9：今天到期的集合符合本地日历日。

### 6.4 回滚

view model 是纯派生层，revert 后自动回到两套独立列表。

---

## 7. Phase 4C — P4 Contextual explain

> **不得与 4A / 4B 合并**（G-B）。**Phase 5 的硬依赖**。

### 7.1 范围

- 讲题检查从 primary destination 降级为**某道题上的 contextual action**。
- 入口：`session end`（会话结束卡片）、`review item`、`wrong-book item`。
- `ExplainContext` 至少携带：`problemId` / `problemText`、`historySessionId`、`stuckPoint`、`relevantTranscript`、`images`（**仅当本设备可合法访问**）。
- **第一版不扩大 cloud history schema**（G-D）。
- 上下文降级：本地有完整 transcript 就用本地；跨设备只有 cloud summary 则降级为 `problem + stuckPoint + available summary`，**明确提示只能看到概要，不伪装拥有完整上下文**。
- **旧 `/explain` deep link 必须继续工作**；无参数进入仍可用。
- 传参走路由 state + 本地查询，**不把题目正文塞进 query string**。

### 7.2 非目标

- ❌ 不改三 tab 导航（**Phase 5**，但本 Phase 必须先把入口做出来）。
- ❌ 不改讲题检查的 prompt 之外的 AI 策略。
- ❌ 不做 P5 session receipt。

### 7.3 测试与验收

**自动**

```bash
npm run verify
git diff --check
```

- 新增 `test/explain-context.test.ts`：`ExplainContext` 构造与降级路径（本地完整 / 仅有 summary / 两者皆无）。
- 扩展 `test/explain-session-history.test.ts`：带 context 进入时历史仍正确写入。
- 扩展 `test/chat-explain-route-render.test.ts`：**旧 `/explain` 无参数深链仍能渲染**。
- 新增断言：context 只包含本设备可访问的 `images`（模拟图片在云端但本设备无权 → 不带 images，且不报错）。

**人工验收**

1. 从一个已结束会话卡片点"讲给我听"：进入讲题检查，**题目已带上**，不是空白。
2. 从复习行点讲题入口：同样带上题目与 `stuckPoint`。
3. 从错题本条目点讲题入口：同上。
4. 直接访问旧 `/explain`：**仍然可用**（空白进入的兜底行为）。
5. 在另一台设备（只有 cloud summary）进入：界面如实说明"只能看到概要"。
6. 401 / 403 语义不变：401 触发会话刷新，403 保留业务权限错误。

### 7.4 回滚

入口是新增按钮，移除后 `/explain` 回到今天的行为，无数据影响。

---

## 8. Phase 5 — Three-tab IA

> **闸门 G-A：不得先于 4C 上线。** 上线前必须完成 4C。

### 8.1 范围

- `src/app/routeConfig.ts` 改造为三个主 tab：
  - **做题**（默认路由；J1/J2/J6）：单一输入框 + 三种模式切换 —— 引导 / 查找错题 / 随便聊；会话结束提供"讲给我听"与"加入错题本"。
  - **复习**（J3/J4/J5）：诊断句 + 合并队列（4B）+ 排队中 + 已掌握 + 跳完整报告 + 每行讲题入口（4C）。
  - **我的**（J7）：方案/额度/历史/备份/主题/后台管理入口。定位是**台账**，不是仪表盘。
- `讲题检查` tab 降级为行内动作 + 会话结束入口；**路由保留作深链**。
- `聊天` tab 降级为做题页 composer 模式；现有问候语文案原样保留作为"随便聊"占位符。
- 错题本 + 卡片合并为一个"复习"tab；archive 与卡片库成为**筛选器**。
- 徽章从一个合成一个。
- 报告从"我的"里提出：**一句话诊断钉在复习页顶部**，完整报告一跳可达。

### 8.2 非目标

- ❌ 不做报告五段式的完整实现（**Phase 6**）。
- ❌ 不做桌面端专属布局（未决项）。
- ❌ 不改任何权益/计费判定。

### 8.3 测试与验收

```bash
npm run verify
git diff --check
```

- 扩展 `test/nav-tabs.test.js` / `test/navigation.test.js` / `test/router-navigation.test.ts`：三个主 tab 的路径与标题。
- **保留深链测试**：`/explain`、`/chat`、`/wrong-book`、`/cards`、`/reports` 仍可直连渲染。
- 扩展 `test/route-policy.test.js` / `test/repository-contracts.test.js`（若路由数量断言存在，按新 IA 更新）。
- 所有 `*-route-render.test.ts` 继续通过。

**人工验收**

1. 三 tab dock 在移动端与桌面端均正确；安全区、禁止缩放、standalone 行为**留真机验收**。
2. 从复习行进讲题检查 → 带题目进入。
3. 直接访问旧 `/explain` 深链 → 可用。
4. 聊天作为模式进入 → 问候语与改版前一致。
5. **转化率监测**：`讲题检查` 与 `AI 卡片` 是付费差异化卖点。移除常驻 tab 后若转化率比改版前**掉超过 30%**，按设计稿建议**直接回滚这次降级**。

### 8.4 回滚

路由配置改动集中在 `routeConfig.ts`，revert 即恢复六 tab。

---

## 9. Phase 6 — Report / P3

> 依赖 Phase 4A（P1）与 Phase 4C 的 evidence 模型。**闸门 G-C。**

### 9.1 范围

- 默认范围**近 30 天**，**同时显示实际日期范围**。
- 五段式（顺序冻结）：`01 结论` / `02 证据` / `03 下一步` / `04 变化` / `05 分布`。
- 诊断**必须来自真实 evidence**；数据不足时写 **"最近还没有足够记录看出稳定规律。"**
- **不得编造得分、失分或考试结果**；无 mark data 时禁止"每次都丢了最后一步的分"这类表述。
- 证据：**最多 3 条**，只有 2 条就写 2 条，**不硬凑三条**；每条可点击核实。
- 趋势：先给文字，再给数字（`这类错误上个月 7 次，这个月 4 次` + 两段式短走势条）。
- 分布：图表降到首屏以下，只用墨色柱 + **至多一根朱色柱**（对应结论提到的那类错误）；数字放边注不放柱上。
- **统一 learning insight domain**：把现有 `MaxLearningInsights` 与 P3 收敛到同一 domain、同一 evidence 模型、同一口径。基础报告用 deterministic/statistical evidence；高级功能复用现有 Max 权益动作，**不改计费语义**。
- AI 层结论与 deterministic 基础层不一致时，**以基础层为准**，AI 层必须标注为推断。

### 9.2 非目标

- ❌ 不改 `MAX_INSIGHT_RULES` 的 feature / cost（`shared/maxLearningInsights.ts`）。
- ❌ 不改套餐权益、不改 provider 策略。
- ❌ 不做"分类完整度"指标（已废弃）。

### 9.3 测试与验收

```bash
npm run verify
git diff --check
```

- 新增 `test/report-diagnosis-contract.test.ts`：
  - 证据 2 条时**只输出 2 条**，不补第三条
  - 证据 0 条时输出拒答句，且**不产生任何结论**
  - 输出文本**不含**禁用词（如"丢分""得分""考试"），在无 mark data 时
  - 日期范围与 30 天窗口一致（含跨月、跨年）
- 扩展 `test/max-learning-insights.test.js`：**计费与权益行为完全不变**（回归基线）。
- 扩展 `test/reports-route-render.test.ts`。

**人工验收**

1. 新账号（0 条记录）打开报告：看到拒答句，**没有任何编造的规律**。
2. 只有 2 条错题：证据区写 2 条。
3. 造 ≥30 天数据：日期范围如实显示；趋势文字与数字自洽（手工核对）。
4. Max 账号：现有 Max 动作仍可用，扣量与改版前一致。
5. 分布图：只有一根朱色柱，且对应结论提到的那类。

### 9.4 回滚

Phase 1 已把版式骨架做好；本 Phase 主要是接入真诊断。回滚后回到模板句版本，版式不受影响。

---

## 10. Phase 7 — Optional：P6 / P5 / Wami

> 本 Phase 整体可选。**P5 是最优先砍掉的候选项。** Wami 必须在 Working Line 落地之后才设计。

| 项 | 范围 | 硬约束 |
|---|---|---|
| **P6** `selfClaim` | 每轮的"我自己想出来了"控件 | **不得等于 mastery**；只改当前节点视觉状态 + 作为 P1 的 `●/◎` 分类输入；是仅有的两个可用青色的控件之一 |
| **P5** session receipt | 折叠节点条 → 可保存/可分享产物 + 图片导出 | 无其它功能依赖；优先砍 |
| **Wami** | 角色 | 只绑定 `live/open` node；**禁止 endless idle loop**；必须先有 Working Line |

**P6 的测试要求**：断言 `selfClaim` **不写** `interval` / `repetition` / `status: "mastered"`，并且长期 mastery 仍只由 SM-2 判定。

---

## 11. 风险登记

| # | 风险 | 影响 | 缓解 |
|---|---|---|---|
| R1 | **V2-2"15 轮"口径不一致**（画面稿同时出现"15 轮""前 12 轮""还有 8 轮…"） | 实现者可能按 message 数计数 | 契约 §C 已冻结为 completed turns；Phase 1 加单测 |
| R2 | **报告"每次都丢掉最后一步的分"被直接照抄** | 输出无依据的学生诊断，违反规则 12 | 契约 §0/§K.3 明文禁止；Phase 6 加禁用词断言 |
| R3 | **不可读图片被渲染成 `▪` 断点或 `◎` 卡过** | 把产品能力边界说成学生的问题 | 契约 §A.2 + `DESIGN_SYSTEM.md` §4.3；Phase 3 加切面测试 |
| R4 | **P2 的 20 被当成产品常量** | 用户看到"10 项"却只做到 20 之外的内容，或反之 | 契约 §G.4；Phase 4B 加 50 项不截断断言 |
| R5 | **AI 覆盖学生手工编辑的 `stuckPoint`** | 违反规则 11，破坏用户信任 | 契约 §E.3；Phase 4A 加核心回归测试 |
| R6 | **`selfClaim` 被计入"已掌握"** | 违反规则 13，长期 mastery 被污染 | 契约 §F；Phase 7 加断言 |
| R7 | **token 名一次性硬切导致大面积样式回归** | 视觉崩坏、验收困难 | 迁移表（`DESIGN_SYSTEM.md` §2）+ Phase 1 的 grep 归零验收 + 明暗双主题人工走查 |
| R8 | **`--action-ink` 被硬编码为 `#ffffff`** | night 模式按钮文字在浅底上不可读 | `DESIGN_SYSTEM.md` §2.7 明确要求解析到 `--paper` |
| R9 | **三 tab 先于 P4 上线** | 讲题检查变得不可达（付费卖点流失） | 闸门 G-A；Phase 5 上线前检查 4C 已完成 |
| R10 | **折叠破坏 scroll anchor** | 页面跳走，长会话体验崩坏 | 契约 §D.5；Phase 2 加锚点单测 |
| R11 | **折叠预览用 AI 概括代替学生原话** | 违反规则（学生原话不可被改写） | 契约 §D.2；Phase 2 断言 preview 是原文前缀 |
| R12 | **新测试放进 `test/子目录`** | 被 `npm test` 静默跳过，形成假绿灯 | 纪律 §0 第 10 条明文警告 |
| R13 | **旧数据缺字段导致白屏** | 违反规则 10 | 每个 Phase 的测试都含"旧记录不崩溃"用例 |
| R14 | **P4 为了拿上下文而扩大云 schema** | 违反闸门 G-D，牵动迁移与隐私边界 | 契约 §H.4；Phase 4C 明确降级路径 |
| R15 | **报告与 `MaxLearningInsights` 形成两套"学习真相"** | 同一学生两个互斥结论 | 契约 §K.5；Phase 6 统一 domain 并加 Max 计费回归 |
| R16 | **在日志里输出学生正文 / 图片 / token** | 隐私事故 | 纪律 §0 第 9 条；review 清单 `DESIGN_SYSTEM.md` §11 |

---

## 12. 跨 Phase 的数据兼容契约

以下规则**每个 Phase 都必须遵守**：

1. **新增字段一律可选**，旧记录缺失时走降级路径，**不得崩溃**。
2. **不自动回填、不覆盖用户已人工修改的数据。**
3. **不改现有 localStorage key**（`studywam-account-v1:{userId}:error-log` / `:flashcards` 等）与 IndexedDB 库名 / store 名（`study-wam-local` / `study-sessions` / `wrong-book-images`）。
4. **不改云表结构**（`study_records` 只上传文字记录；**任何情况下都不上传图片**；错题图片走独立私有桶，仅服务端 service_role 读写）。
5. **不动 SM-2 参数语义**（`MASTERED_INTERVAL_DAYS = 60`、`sm2Update` 的 quality 口径）。
6. **不动鉴权语义**：401 才触发会话刷新；403 必须保留业务权限错误。
7. 本地历史保留上限 `LOCAL_HISTORY_LIMIT = 30` 与裁剪提示行为保持不变。

---

## 13. 全局验证与交付

每个 Phase 结束必须执行并报告：

```bash
npm run verify
git diff --check
```

并输出：

- 修改文件
- 实现内容
- 未实现内容
- 测试结果
- 风险
- 人工验收步骤
- `git diff` 摘要

**自动测试、TypeScript 检查与生产构建只证明代码层通过。** iOS/iPadOS/Android 的相机、PWA、安全区与真实作业识别必须按 `LOCAL-VERIFICATION.md` **真机验证**。

完成后**停止，等待人工验收，不进入下一 Phase**。
