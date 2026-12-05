# R1 数据与范围修订 · 2026-09-16

> 2026-10-24 修订：全员完整文字云端历史不设条数上限，取代本文旧 Free 不上云和 30 条约束；图片与队友权限仍按原规则。实现差异（目录选择器、小摘要 R2 sidecar）、缓存与删除规则见 [全员无限云端历史](../HISTORY_UNLIMITED_R2.md)。本批未部署。

> 本文件记录用户在 2026-09-15 / 2026-09-16 的明确决定，**覆盖** R1 三份文件（DELIVERY_PLAN、DATA_LIFECYCLE、CAPABILITY_ACCEPTANCE）以及 PRODUCT_CONTRACT、NEW_DEVICE_IMPORT_SPEC、PHASE3_4A_SPEC、REMAINING_WORK 中与之冲突的条款。
> 被覆盖的原文保留作追溯，已在原处加注指向本文件。两处说法冲突时，以本文件为准。

## 1. 为什么需要这份修订

R1 写于 2026-09-13，当时的前提是「学习证据（evaluation、卡点、批注、时长）只存本地，不新增云端完整历史」，新设备提示也是在这个前提下设计的。

之后用户批准了四项改变，这个前提不再成立：

1. **P4 完整对话云端持久化**（2026-09-15 批准，见 [P4_CONVERSATION_CLOUD.md](../P4_CONVERSATION_CLOUD.md)）：付费账号的完整对话、消息 ID、AI 评价、讲题修订与批注、活动时长都进入云端对话文档。
2. **卡点随错题上云**（2026-09-16）。
3. **新设备提示改为面向免费用户**（2026-09-16）。
4. **P6「我自己想出来了」纳入本次范围并立即实施**（2026-09-16，回答 R07 中的 P6 部分）。

## 2. 套餐与云端范围（当前事实）

| 套餐 | 完整对话文字 + 学习状态 | 对话图片 | 错题本 / 卡片 / 卡点 | 新设备提示 |
|---|---|---|---|---|
| 免费 | 只在本机 | 只在本机 | 只在本机 | **显示**（一次，按账号） |
| Plus | 云端（P4 文字模式） | **不上云**，保留 `imageCount` 占位 | 云端（study_records 文字） | 不显示 |
| Pro / Max / Developer | 云端（P4 完整模式） | 云端（R2） | 云端；错题图片按既有 Pro/Max 规则 | 不显示 |
| 付费到期 | 云端只读恢复，不再写入 | 已有的保留，不新增 | 云端只读 | 不显示 |

付费账号的自动同步仍受「云备份」开关控制（`backup.optIn`）；关掉开关的付费账号不同步，也不会看到新设备提示，这是用户自己的选择，备份页始终可用。

「学习状态」指 P4 文档里的 `evaluation`、`selfClaim`、`revision`、讲题 `revisions`/批注、`activeDurationMs`、`lastStoppedAt`/`lastStoppedMessageId`、`contextTarget`。字段白名单以 `shared/conversationCloud.ts` 的 `sessionFields` / `messageFields` 为准。

## 3. 两条同步通道的分工

| 通道 | 代码 | 携带 | 不携带 |
|---|---|---|---|
| 完整对话（P4） | `shared/conversationCloud.ts`、`src/cloud/conversationSync.ts` | 上表「学习状态」及完整消息 | 本机图片 ID、data URL、任何白名单外字段 |
| 摘要备份（study_records） | `src/cloudStudySync.ts` | 历史摘要、错题 / 卡片公共字段、**错题顶层的归一化 `stuckPoint`** | 其余 `LOCAL_ONLY_KEYS`（evaluation、批注、时长等）——这些由 P4 负责，不在摘要通道重复 |

摘要通道仍然不能替换或删除 P4 恢复出来的完整历史（已有测试覆盖）。

## 4. 卡点上云规则（修订 R01、DATA_LIFECYCLE §1 / §3.1 / §5.1）

- 只有**错题记录顶层**的 `stuckPoint` 放行，出站前经 `normalizeStuckPoint` 归一化：只保留 `text / source / confirmed / evidenceMessageId / contentRevision / cleared`，非法形状不外传。卡片和其他嵌套位置的同名字段仍被剥离。
- 清除以 `{ cleared: true }` 墓碑同步，别的设备上的 AI 不能把它补回来。
- 入站同样重新归一化（云端是不可信输入），合并规则见 `mergeSyncedStuckPoint`：
  - 云端没有卡点（旧客户端）→ 保留本机；
  - 本机是学生写的 / 已确认的卡点，云端是**未确认的 AI 建议** → 保留本机；
  - 其余情况（学生在别的设备编辑、确认、清除）→ 按较新的错题记录生效。
- AI 卡点的 `evidenceMessageId` 指向的对话在付费账号下由 P4 一起恢复，因此换设备后「卡在」仍能核实；对话不可用时按原规则降级为条目级说明。
- 测试：`test/cloud-study-sync.test.js`（出站形状、非法形状、墓碑、卡片不带卡点、入站四种合并情形）。

## 5. 新设备提示（修订 W13、DATA_LIFECYCLE §6.4、CAPABILITY_ACCEPTANCE T19、NEW_DEVICE_IMPORT_SPEC）

**对象**：没有云同步的账号，即免费方案（`cloudBackupEntitled` 与 `cloudBackupExpired` 均为假）。付费与到期账号的记录会自动恢复，再提示「去导入备份」是误导，所以不显示。

原规格明确「不对免费用户做检测、不用注册时间判断」；本次按用户决定改变。使用的信号只来自已登录会话里已有的数据，**不新增任何服务端记录、设备指纹或追踪**：

1. 本机数据、历史、套餐信息都已读到；
2. 这台设备上该账号的错题 + 卡片 + 历史总数为 0；
3. 账号注册时间（Supabase `user.created_at`）早于 24 小时；时间缺失或不可解析时按「新账号」处理，不提示；
4. 该账号在本机尚未关闭 / 导入过提示。

文案如实说明：免费方案的记录只在原设备，需要在旧设备「备份与恢复」导出文件再导入；这只是根据「账号用过、本机没有记录」做的提醒，第一次在这台设备学习或旧设备已不在时可以忽略。操作仍是「去备份与恢复」「暂不导入」，一次性、按账号，不自动导入。

实现：`src/backup/newDeviceRecovery.ts`、`src/backup/NewDeviceImportPrompt.tsx`、`App.tsx` 接线；测试：`test/new-device-recovery.test.ts`、浏览器夹具 `test/browser/new-device*.ts(x)`（新增「付费空设备保持静默」场景）。

已知限制：免费用户在同一台设备上清空了浏览器数据，也会看到一次提示——这时导入旧备份同样有用，所以接受。

## 6. P6「我自己想出来了」（回答 R07 的 P6 部分；O01 纳入范围）

R07 中 P5 分享回执仍待决定；Wami 已由用户删除，不再是候选。

### 6.1 数据

```ts
// 保存在被认领的那条**学生**消息上，与 AI 的 evaluation 分开
selfClaim?: { schemaVersion: 1; claimedAt: string; targetRevision?: string };
```

- 只能认领：有稳定 `msg-*` id、角色是学生、内容不是「不知道 / 不会」等无作答短语的回答；重复 id 不写。
- 绑定 `revision`：回答内容版本变了，声明失效。
- 撤销 = 删除该字段。
- 流向：内存会话 → 本地历史（`historyPersistence` / `historyRestoration`）→ P4 云端对话文档（`messageFields` 含 `selfClaim`，服务端校验只允许出现在学生消息上、只允许三个字段）。摘要通道不带。
- **不写** SM-2 的任何字段（interval / repetition / nextReview / status），不进入任何「已掌握」口径；报告不读取它。

### 6.2 呈现

- 只在实时做题页出现（`transcriptMode = "solve"` 且传入处理函数）；聊天、讲题、历史只读视图不出现按钮。
- 只在「已经收到对这次回答的反馈、且 AI 没有给出 ● / ◎ 判断」的轮次提供认领——**不覆盖 AI 判断**。已认领的轮次即使之后 AI 给了判断，按钮仍在，可撤销。
- 节点：AI 未判断时，认领让节点显示 ●；AI 判断为 ◎ 时仍显示 ◎（卡过是回顾性事实），按钮旁说明「节点按 AI 显示」。
- 颜色：未认领是墨色文字按钮（学生动手之前不许是青，契约 §B.1）；认领后点和文字变青，再点一次撤销。
- 请求进行中：按钮锁住（进行中的请求会用发送时的会话快照回写，改动会被覆盖）；正在等反馈的那一轮暂不出现按钮，避免 AI 判断到达时闪烁。
- S5 结束回顾：认领的轮次单独计为「N 处你自己想出来」，节点标「自己想出」，不计入「回答得到肯定」。

### 6.3 证据

`test/self-claim.test.ts`（10 项：写入 / 撤销 / 幂等、可认领条件、revision 绑定、节点合成与不覆盖 AI、聊天不适用、S5 计数、历史往返、P4 文档校验、不写复习数据与颜色规则、SSR 渲染条件）。真实浏览器与真机交互验收仍待做，按 W14 门槛记录。

## 7. 仍然有效、没有被本修订改变的约束

- 不改价格、权益、计费 / 退款语义、SM-2 参数与 mastered 口径。
- 学生确认的内容不被 AI、云合并或导入静默覆盖。
- 删除 / 裁剪本机历史不自动删除云端完整副本（P4 既有规则）。
- 所有真实账号、真实云端、跨设备与真机验收仍未完成；本修订不把「代码已接通」改称「已验收」。
