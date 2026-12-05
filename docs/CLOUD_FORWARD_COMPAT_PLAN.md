# 云端对话的向前兼容（提案，待用户决定）

> 2026-10-29 主 agent 调查。起因：安卓 0.7.1 打包的是 v214 时期的网页；main 上线后，网页产生的对话带有新字段（老师选项 `choices`、查错清单 `homeworkCheck` 等），旧 APK 同步这些对话时报「云端数据无效」。以后每加一个消息字段都会再发生一次。

## 1. 现在怎么做（main `50ebbec8`）

- 云端文档的校验在 `shared/conversationCloud.ts` 的 `validateConversation`：用 `canonicalSession` 按白名单（`messageFields` 等）挑出字段，再与原文逐字比较（`stableJson`），**多出任何不认识的字段就抛 `unexpected_history_fields`**。
- 客户端下载（`src/cloud/conversationSync.ts` 的 `getRemote`，约 68 行）和服务端读写（`cloudflare/api/handlers/conversations.ts`）都走这个校验。
- 客户端恢复（`restoreConversation`）把云端会话写回本地；本地历史只保存认识的字段。上传时（`buildDocument` 约 41 行）用 `canonicalSession` 只挑认识的字段，按版本号 CAS 写回。

## 2. 关键约束：不能只是「忽略不认识的字段」

如果旧客户端读的时候忽略新字段，它在本地就没有这些字段；之后在这条对话里再发一条消息并上传，CAS 会成功，**云端的新字段被抹掉**（例如新版写进去的查错清单、已讲标记）。现在的严格校验虽然让旧客户端报错，但也挡住了这种数据丢失。

## 3. 选项

| | 做法 | 旧客户端体验 | 数据安全 | 工作量 |
|---|---|---|---|---|
| A | 保持现状（严格） | 新字段的对话在旧客户端报错，需要升级 | 安全 | 0 |
| B | 宽松读 + 只读保护：客户端读到不认识的字段时照常显示，但把这条对话标成「需要新版才能继续」，不再上传它的修改 | 能看，不能接着写 | 安全 | 中（客户端） |
| C | 宽松读 + 服务端合并：客户端上传时带上自己认识的字段版本；服务端发现旧文档里有该版本不认识的字段，按消息 id 合并回去再存 | 能看能写 | 安全（服务端兜底） | 中偏大（服务端 + 协议 + 测试） |

所有选项都**救不了已经发出去的 0.7.1**（它的代码是严格校验），只对之后打包的版本有效；0.7.1 只能靠升级。

## 4. 推荐

**C**，理由：学生在网页和 App 之间来回用是常态，B 的「能看不能写」会让人困惑；C 由服务端（永远是最新版）负责不丢字段，客户端只需要「读的时候不报错」和「上传时声明版本」。若想先快后好，可以先做 B（客户端小改），C 作为下一步。

C 的要点（供拍板后写分批）：

1. `shared/conversationCloud.ts`：校验分两档——服务端写入时严格（照旧）；客户端读取时只校验认识的字段，不认识的忽略（仍按原文核对内容哈希）。
2. 协议：上传请求带 `schemaFields`（客户端认识的消息 / 会话字段表的版本号或摘要）。
3. 服务端 `put`：取旧文档，凡是旧文档里有、而客户端声明的字段表里没有的字段，按消息 id 合并进新文档；新文档里删掉的消息不合并。合并后照常校验、算哈希、CAS。
4. 测试：旧客户端视角读新文档不报错；旧客户端编辑后上传，新字段保留；新客户端编辑不受影响；消息被删时不复活旧字段。
5. 安卓：按 `AGENTS.md`「Clients」，属于存储与同步改动，网页和安卓两边都验证过才能发布；和下一次安卓打包一起验收。

## 5. 用户决定（2026-10-29）：**B 只读保护**

## 6. 分批

| 批 | 内容 | 执行者 | 分支 |
|---|---|---|---|
| CB1 | 宽松读 + 只读保护（客户端），服务端保持严格 | Claude（sonnet 子 agent） | `claude/cloud-compat-b1` |

### CB1

改哪些文件：`shared/conversationCloud.ts`、`src/cloud/conversationSync.ts`、`src/cloud/useConversationSync.ts`（或 `useCloudSyncController.tsx`，把状态交给界面的那一层）、老师对话里显示提示与禁用输入的位置（`src/solve/SolvePage.tsx` 或其 composer）、`src/copy/`（中英两份）、测试。**不改服务端**（`cloudflare/api/handlers/conversations.ts` 仍用严格校验：服务端永远是最新版）。

规则：

1. `validateConversation` 增加只给客户端读用的宽松模式（例如 `validateConversation(value, { unknownFields: "collect" })`）：对认识的字段做原有全部检查；不认识的会话 / 消息字段不报错，而是收集起来返回（字段名列表）。默认仍是严格模式，服务端调用不变。内容哈希仍按收到的原文核对。
2. `getRemote` 用宽松模式；结果里带 `unknownFields`。
3. 有不认识字段的对话：
   - 照常恢复到本地显示（`restoreConversation`）；
   - 在这条对话的本机同步状态（`d.state(id)`，只存在本机，不进云端）里记 `needsNewerClient: true`（附字段名，便于排查）；
   - 之后本机对这条对话的修改**不上传**：`syncOneConversation` 遇到这个标记时既不 `put`、也不抛冲突，只把状态报给界面；`flushPending` 里已有的待发内容同样不发；
   - 云端这条对话后来不再含不认识字段（例如用户升级后在新版里编辑过，或标记已过时）时，标记自动清除，恢复正常同步。
4. 界面：打开带标记的老师对话时，在对话顶部显示一句「这段对话在新版 StudyWAM 里有更新的内容，请更新后继续」（中英两份），输入框禁用；看历史、滚动、复制不受影响。
5. 其他没有不认识字段的对话，行为与现在完全一样（逐字节一致的请求和存储）。
6. 不改 `canonicalSession` 的白名单，不改上传文档的形态。

验收：用「比当前代码多一个未知消息字段」的云端文档模拟新版写入：本机能打开显示、输入框禁用、显示提示；本机修改不会产生 `put`；云端去掉该字段后自动恢复同步；普通对话的同步测试全部不变。

测试范围：新建 `test/cloud-forward-compat.test.ts`；`node --experimental-strip-types --test test/cloud-forward-compat.test.ts test/conversation-sync.test.ts test/conversation-cloud.test.ts test/cloud-study-sync.test.ts test/audit-history-images.test.ts test/homework-on-message.test.ts`（不存在的跳过），加 `rg` 找到的引用 `validateConversation`、`getRemote`、`restoreConversation`、`syncOneConversation`、`flushPending` 的测试；`npm run typecheck:app`、`npm run typecheck:cloudflare`（因为改了 `shared/`）、`npm run typecheck:tests`；`git diff --check`。

安卓影响：属于存储与同步改动，按 `AGENTS.md`「Clients」须在网页和安卓两边验证后才能发布。网页上目前不会触发（网页总是最新版）；对安卓的意义在于从下一次打包开始，以后再加字段，旧 App 不报错、不丢数据。**PR 开好后等用户安排安卓打包验收再合并。**
