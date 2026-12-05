# W00 — 现场核验与覆盖矩阵

> 工作包：W00（只读核验 + 矩阵补全）。规范依据：[DELIVERY_PLAN.md](./DELIVERY_PLAN.md)、[CAPABILITY_ACCEPTANCE.md](./CAPABILITY_ACCEPTANCE.md)。
> **本包不改产品代码**（除本文件与矩阵补全）。不 commit、不 push、不部署。
> 结论只代表核验当时的工作区快照，**不代表任何工作包已验收**。

---

## 1. 基线

| 项 | 值 |
|---|---|
| 工作目录 | `~/Documents/Codex/Claude code/StudyWAM` |
| 分支 | `cloudflare-migration` |
| HEAD | `f159dba`（docs: 新设备登录提醒导入旧设备记录 - 规格文档） |
| 核验时间 | 2026-09-13 |

### 1.1 基线命令结果（本包实际运行）

| 命令 | 结果 |
|---|---|
| `npm run verify` | **exit 0**；842 测试通过 / 0 失败；typecheck ×4 通过；vite build 成功 |
| `git diff --check` | **exit 0** |

> README 指出"前几轮报告的 836 项测试通过不是本轮重新运行的结果"。本包已**实际重跑**，当前为 **842**（新增 6 条来自 `test/message-id.test.ts`）。

### 1.2 工作区未提交范围

已跟踪文件改动 14 个、未跟踪 6 个，全部属于**消息 ID 在途实现**（详见 §3）：

```
 M src/App.jsx                       M src/solve/useSolveSession.ts
 M src/chat/useChatThread.js         M src/history/historyPersistence.ts
 M src/explain/explainHistory.ts     M src/history/historyRestoration.ts
 M src/explain/useExplainSession.ts
 M docs/studywam-v2/{DESIGN_SYSTEM,IMPLEMENTATION_PLAN,NEW_DEVICE_IMPORT_SPEC,
                     PHASE3_4A_SPEC,PRODUCT_CONTRACT,REMAINING_WORK}.md
 M docs/v2-redesign-checklist.md
?? src/messageId.ts                  ?? test/message-id.test.ts
?? docs/studywam-v2/{CAPABILITY_ACCEPTANCE,DATA_LIFECYCLE,DELIVERY_PLAN,README}.md
```

**未发现需要清理的用户改动。** 本包不清理任何用户代码（W00 回滚条款）。

### 1.3 已提交的既有成果（非本包范围，仅登记）

Phase 1–3 的成果已在此前的提交里，不在工作区：

| 提交 | 内容 |
|---|---|
| `4cffeb5` | 页面重做 Phase 1（视觉基础） |
| `412b1bd` | Phase 2（共享思路线） |
| `5752514` | Phase 3：压力测试与错误态覆盖 |
| `91bfff7` | Phase 2 补充：三色字标、侧栏会话进度、共享思路线打磨 |

---

## 2. 页面与状态覆盖矩阵（S01–S19）

每行给出**实际源文件与入口**。状态覆盖列为该表面**当前是否存在**对应状态；「目标」列标出由哪个包补齐。

| ID | 实际源文件 / 入口 | 状态覆盖（默认/空/加载/成功/失败/受限/极长） | 包 |
|---|---|---|---|
| S01 做题首页·三模式 | `src/solve/SolvePage.jsx`、`SolveRoute.tsx`、`HomeComposer`（同文件）；模式 `ASK_MODES`；路由 `/`（别名 `/solve`） | 默认✓ 空✓ 加载✓ 成功✓ 失败✓ 受限✓ 极长△（长题干未专项验） | W01/W06/W11 |
| S02 实时对话与历史转录 | `src/ui/WorkingLineTranscript.tsx`、`src/ui/workingLineModel.ts`、`src/ui/NodeMark.tsx`、`ConversationScroll.tsx` | 默认✓ 空✓ 加载✓（等待短语）成功✓ 失败✓（▪断点）受限✓ 极长△（200% 未验） | W01/W02/W04 |
| S03 上传确认·批改·不可读图·拆题队列 | `SolvePage.jsx`（`BatchCheckResultPanel`/`PendingQuestionsPanel`）、`src/solve/unreadableAnnotations.ts`、`WrongBookNewImagePicker.tsx` | 默认✓ 空✓ 加载✓ 成功✓ 失败✓（含重试/退款）受限✓ 极长△ | W01/W07 |
| S04 错题库·详情·编辑·批量 | `src/wrongBook/WrongBookPage.jsx`、`WrongBookRoute.tsx`、`WrongBookContentEditor.tsx`；路由 `/wrong-book`（`/mistakes`、`/wrongbook`） | 默认✓ 空✓ 加载✓ 成功✓ 失败✓ 受限✓ 极长△ | W05/W09/W11 |
| S05 卡片库·创建编辑·来源·翻面评分 | `src/flashcards/FlashcardsPage.jsx`、`CardGenerator.tsx`、`CardsRoute.tsx`、`useCardSourceSelection.ts`；路由 `/cards`（`/flashcards`） | 默认✓ 空✓ 加载✓ 成功✓ 失败✓ 受限✓（feature `flashcards`）极长△ | W07/W09/W11 |
| S06 统一复习列表／四种空态 | **不存在**。当前是错题本与卡片两个独立页面、各有一个空态 | ❌ 四种空态与统一队列均为目标 | W07 |
| S07 讲题输入·检查·追问·批注修订 | `src/explain/ExplainPage.jsx`、`ExplainRoute.tsx`、`useExplainSession.ts`、`feedback.ts`、`prompts.ts`；路由 `/explain`（feature `explain`） | 默认✓ 空✓ 加载✓ 成功✓ 失败✓ 受限✓ 极长△；**批注修订不存在** | W08 |
| S08 会话结束与重新进入 | **不存在**独立结束页；仅有 `SolvePage` 内的会话元数据行与"标记本题完成" | ❌ 结束页为 W06 目标 |
| S09 学习历史各类型 | `src/App.jsx`（`HistorySessionList`、`HistorySessionBody`）、`src/history/*`；路由 `/history`（feature `history`） | 默认✓ 空✓ 加载✓ 成功✓ 失败△（图片读不出已提示）受限✓ 极长✓（30 条裁剪） | W01/W09 |
| S10 我的与账户操作 | `src/account/MyPage.jsx`；路由 `/account`（`/me`、`/mine`） | 默认✓ 空✓ 加载✓ 成功✓ 失败✓ 受限✓ 极长△ | W12 |
| S11 订阅·订单·付款状态 | `src/subscription/SubscriptionPage.*`、`src/payment/PaymentGate.jsx`、`PaymentClaimPage.jsx`；路由 `/subscription` | 默认✓ 空✓ 加载✓ 成功✓ 失败✓ 受限✓ | W12 |
| S12 备份恢复与新设备提示 | `src/backup/BackupPage.jsx`、`useBackupController.tsx`；路由 `/backup`；**新设备提示不存在** | 默认✓ 空✓ 加载✓ 成功✓ 失败✓；❌ 新设备提示为 W13 | W03/W12/W13 |
| S13 登录注册·验证·找回·启动异常·限制账户 | `src/auth/AuthScreen.jsx`、`auth.css`、`src/app/AppErrorBoundary.tsx`、`BrandLoadingState.tsx`、`src/community/RestrictedAccountPage.tsx` | 默认✓ 空— 加载✓ 成功✓ 失败✓ 受限✓ | W12 |
| S14 付款管理／管理员入口 | `src/payment/PaymentAdminPage.jsx`、`ModerationPanel.tsx`；路由 `/admin`（requiresAdmin，hidden） | 默认✓ 空✓ 加载✓ 成功✓ 失败✓ 受限✓（权限拒绝） | W12 |
| S15 PWA·安装更新·通用弹层 | `src/pwa/*`（`AddToHomeScreenPrompt`、`PwaUpdatePrompt`、`viewportLock`）、`msc-action-sheet-layer`、`msc-confirm-layer`、`msc-image-lightbox-dialog`、`msc-history-prune-layer` | 默认✓ 加载✓ 成功✓ 失败✓ 受限✓ | W01/W12/W14 |
| S16 报告·证据·下一步·Max actions | `src/report/ReportPage.jsx`、`MaxLearningInsights.jsx`；路由 `/reports`（`/report`，feature `report`） | 默认✓ 空✓ 加载✓ 成功✓ 失败✓ 受限✓；**证据/下一步为 W10 目标** | W10 |
| S17 桌面平板壳·侧栏·移动 Dock | `src/app/AppShell.jsx`、`src/desktop-shell.css`；断点 720px | 默认✓ 成功✓ 受限✓（locked 入口） | W11/W14 |
| S18 独立官网·新 onboarding | **不存在**（官网在仓库外；无新 onboarding） | 待 R08 决定 | W00决定 |
| S19 P6/P5/Wami | **均不存在**（全仓无 `selfClaim`、无回执、无角色） | 待 R07 决定 | O01–O03 |

### 2.1 路由与非路由入口归属（矩阵补充）

**canonical 路由（11 条）与全部别名**：

| tab | path | 别名 | 导航 | 门禁 |
|---|---|---|---|---|
| solve | `/` | `/solve` | primary | — |
| chat | `/chat` | — | primary | — |
| explain | `/explain` | — | primary | feature `explain` |
| log | `/wrong-book` | `/mistakes`、`/wrongbook` | primary | feature `wrongBook` |
| cards | `/cards` | `/flashcards` | primary | feature `flashcards` |
| mine | `/account` | `/me`、`/mine` | primary | — |
| subscription | `/subscription` | — | account | — |
| backup | `/backup` | — | account | — |
| history | `/history` | — | account | feature `history` |
| report | `/reports` | `/report` | account | feature `report` |
| admin | `/admin` | — | hidden | requiresAdmin |

默认路由 `solve`。主入口 6 个，账户子页 4 个，隐藏 1 个。

**非路由覆盖层（4 类）**：

| 覆盖层 | 实现 | 归属 |
|---|---|---|
| 操作面板 | `msc-action-sheet-layer` | S01/S15 |
| 通用确认对话 | `msc-confirm-layer` / `msc-confirm-dialog` | S15（含停止确认） |
| 图片大图 | `msc-image-lightbox-dialog`（portal） | S03/S05 |
| 历史裁剪提示 | `msc-history-prune-layer` | S09 |

**结论**：现有 routeConfig 全部 11 项、4 类非路由覆盖层均有矩阵归属；**未发现表外既有页面**。新增页面（S06 统一复习、S08 结束页、S12 新设备提示）已在矩阵内登记为目标，不需补行。

---

## 3. 消息 ID 在途实现核验（本包重点）

README 要求"存在消息 ID 相关的用户未提交代码和测试，必须保留并核验，不得按旧文档的'未开始'重写覆盖"。已逐文件审查。

### 3.1 实现现状

| 文件 | 作用 | 核验 |
|---|---|---|
| `src/messageId.ts`（新增） | `makeMessageId()` 生成 `msg-{时间戳}-{uuid}`；`isStableMessageId()` 只认这个格式；`legacyMessageId(sessionId, index)` 返回 `legacy:{id}:{index}` | ✓ 24 行，注释明确"local-only，独立于云 schema" |
| `src/solve/useSolveSession.ts` | 首发题目、后续每轮用户消息、AI 回复（含首轮 `firstAssistantReply` 路径）都带 `id` | ✓ 三处写入均覆盖 |
| `src/chat/useChatThread.js` | 用户消息与 AI 回复都带 `id` | ✓ |
| `src/explain/useExplainSession.ts` | 追问的用户/助手消息带 `id`；恢复时把首两条的 id 存进 `session.baseMessageIds` | ✓ |
| `src/explain/explainHistory.ts` | `buildExplainHistoryMessages` 接受 `baseMessageIds`，首两条基础消息沿用原 id；追问沿用自身 id，缺失则新生成 | ✓ |
| `src/history/historyPersistence.ts` | `HistoryMessageRecord.id?` 可选；有 id 才写 | ✓ |
| `src/history/historyRestoration.ts` | 有 id 用原 id；缺失用 `legacyMessageId(session.id, index)` | ✓ |

### 3.2 契约边界核验

| 要求 | 结论 |
|---|---|
| 消息 ID 只存本地、**不新增云 schema** | ✓ 已验证：`test/message-id.test.ts` 断言 `toCloudRecord("history", …)` 的 payload 里 `messages === undefined`，且不含任何 messageId |
| 旧记录不伪造可评价证据 | ✓ `legacy:*` 格式被 `isStableMessageId()` 判为**不可信**，注释写明"identifies a position, not a message" |
| 缺失 id 不崩 | ✓ 三处读取都做 `typeof === "string" && trim()` 守卫 |
| 字段可选、旧代码可忽略 | ✓ `id?: string` 全部可选 |

### 3.3 本包发现的问题（不修，登记给 W02）

| # | 问题 | 严重度 | 归属 | 证据 |
|---|---|---|---|---|
| 1 | `session.baseMessageIds` 是**运行期字段**，只在 explain 恢复时写入。刷新后丢失，下次保存时 `buildExplainHistoryMessages` 会**新生成**首两条 id → **"恢复→再保存"后首两条消息 id 漂移** | **P1**（身份稳定性，正是 T06 的验收项） | W02 | 已实测复现，见下 |
| 2 | 轮次（turn）id 仍是 `turn:${index}` 下标派生，**未改为基于消息 id** | 未做 | W02 | `workingLineModel.ts` `makeTurn()` |
| 3 | 尚无"评价指向某条消息"的结构 | 未做 | W04 | 全仓无对应字段 |

**已核验为不成立的一条**（记录以免后续误信）：一度怀疑 `useSolveSession` / `useChatThread` 的恢复路径没把 id 带回会话。
实际核验：`restoreHistoryMessages` 会写入 `id`，两处恢复都是 `setConversation(restoredMessages)`，**id 确实随消息带回来了**。此条不成立。

#### 问题 1 的实测复现

```
首次保存      : msg-A | msg-B
带 baseMessageIds 再存 : msg-A | msg-B   → 一致 ✓
无 baseMessageIds 再存 : msg-C | msg-D   → 不一致 ✗（漂移）
```

> 这正是 README 警告的典型：**"测试全绿"不能代替行为验证**。`test/message-id.test.ts` 覆盖了纯函数与单次构建，**没有覆盖"恢复→再保存"的往返**，所以 842 全绿也漏掉了这条 P1。

---

## 4. 旧能力保全基线（F01–F13 的现状登记）

本包只登记**当前是否存在**对应能力，不代替 W01 的实测。

| ID | 能力 | 现状 | 证据 |
|---|---|---|---|
| F01 输入与提交 | 存在 | `ChatComposer`（Enter/Shift+Enter、IME、图片、语音、发送门禁）；`msc-draft-*` 草稿键 | 已有测试 `chat-explain-route-render`、`voice-input` |
| F02 停止等待 | **存在性待 W01 实测** | 见 §5 | — |
| F03 重试与后台任务 | 存在 | `retryContext` + `isRetryableAiError`；`activeBatchCheckJob` 恢复 | 已有测试 `solve-batch-lifecycle`、`batch-check-async` |
| F04 阅读与内容 | 存在，**阅读位置未实测** | Working Line、`ConversationScroll`、锚点恢复函数 + 单测 | 见 §5.2 |
| F05 图片 | 存在 | `ImageViewer`、`StoredImageGallery`（含 `missing` 状态）、私有桶云图 | 已有测试 `image-viewer-render`、`wrong-book-image-*` |
| F06 题目与会话 | 存在 | `completed` 布尔 + `toggleSessionCompleted`；轮数与题数已分离（`completedTurnCount` / 队列长度） | 已有测试 `working-line`、`desktop-layout` |
| F07 错题管理 | 存在 | 搜索、分类、编辑、批量、出题、删除 | 已有测试 `wrong-book-*`（8 个） |
| F08 卡片 | 存在 | AI/手动创建、来源、编辑删除、翻面评分 | 已有测试 `card-generation`、`card-source-selection`、`cards-route-render` |
| F09 历史 | 存在 | 三类型计数与渲染匹配（已修：按 `historyType` 选模式）、重命名、继续、删除、裁剪 | 已有测试 `history*`、`desktop-layout` |
| F10 数据与账号 | 存在 | 账号隔离（`accountStorageKey`）、导出导入、云偏好 | 已有测试 `local-account-storage`、`cloud-backup`、`study-backup` |
| F11 商业与权限 | 存在 | feature gate、额度、支付状态、管理权限 | 已有测试 `effective-entitlement`、`feature-access`、`billing` 等 |
| F12 导航与原生体验 | 存在 | canonical + 6 别名、PWA、viewportLock | 已有测试 `navigation`、`router-navigation`、`nav-tabs`、`runtime-flags` |
| F13 既有细节 | 存在 | 问候语、帮助、确认、错误恢复 | 已有测试 `greeting`、`conversation-prompts` |

---

## 5. 待确认决策（本包不代替批准）

| ID | 决策 | 对本包的影响 |
|---|---|---|
| R07 | P5／P6／Wami 是否纳入本次；建议 P6 单独决定、P5 与角色插画延后 | 决定 S19 是否有目标；不批准则本计划不宣称"设计稿全部功能完成" |
| R08 | 独立官网、新三步 onboarding 是否纳入 | 决定 S18 是否有目标；现有登录说明与引导**不得删** |
| R01–R04 | 卡点／批注本地化、导入补全、删除后引用、AI 请求复用 | 阻塞 W03/W05/W08；**未确认前不开放证据／卡点的新写入路径** |
| R05 | 有效时长的定义与持久化 | 阻塞 W06 时长部分 |
| R06 | 报告趋势：不建事件则如实说明无法比较 | 阻塞 W10 |
| R09 | 导航回滚口径（30% 不是已批准常量） | 阻塞 W11 发布 |

**本包结论**：R07/R08 在 W00 输出里被要求确认，但**我没有代为决定**。其余决策按 DELIVERY_PLAN §4 的依赖关系阻塞对应包，不影响 W01。

---

## 6. 本包交付与回滚

| 项 | 内容 |
|---|---|
| 包 ID | W00 |
| 范围 | 只读核验 + 矩阵补全（本文件） |
| 变更 | 新增 `docs/studywam-v2/W00_VERIFICATION.md`（本文件）。**未改任何产品代码** |
| 自动结果 | `npm run verify` exit 0（842 通过）；`git diff --check` exit 0 |
| 未测项 | F02 停止等待、F04 阅读位置 → 均由 **W01** 覆盖；R07/R08 未决 |
| 回滚 | 本包只读与文档，**不清理任何用户代码** |

**下一步**：W01（会话旧能力保全与真实阅读位置验收）。W02（审收已有 ID 工作）在其后。
R01–R04 未确认前不开放证据／卡点的新写入路径。
