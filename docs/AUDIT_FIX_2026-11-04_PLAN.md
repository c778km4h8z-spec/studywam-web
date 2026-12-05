# 2026-11-04 审计六项修复

基于 GitHub main c27c866eb36d631be87e3bb6302c27ff4bd5e17c，主审 Codex。先完成全部实现、回归和审阅；不跑完整 verify、生产迁移、真实模型或浏览器驱动。本地仓库由固定版本源码重建，不能直接推送本地历史；发布时通过真实远端 parent 生成差异提交。涉及账号/IndexedDB 的 F1/F2 在网页与安卓验收前不发布。

## A 历史关联（F1）
执行者 history 子任务，分支 codex/audit-f1-history。
- 文件：src/localStudyStorage.ts、src/history/useHistoryActions.ts、相关类型及 test/audit-history-images.test.ts 或新的定向测试。
- 在 IndexedDB 事务中读取最新历史，仅合并 wrongBookEntryId 与必要时间；保留新消息、标题、书本归属、classroom 和其它字段；已删历史不得复活。操作不得让无关新回复的写入凭证失效。返回当前保存的完整记录用于页面与云同步；更换账号后不更新旧页面。
- 验收：收藏等待期间新消息、改名、归属修改、删除均安全。原图独立保存和改名续写测试保留。
- 测试：audit-history-images、history-continuation、history-persistence-order、local-study-storage、app-history-persistence；typecheck:app。

## B 客户端账号绑定（F2）
执行者 client 子任务，分支 codex/audit-f2-owner。
- 文件：src/notion/notionApi.ts、useNotionConnection.ts、NotionImportPanel.tsx（必要时）、test/notion-ui.test.ts 及新行为测试。
- 每个请求绑定发起账号。复用 actorBoundSession，刷新前后、响应前核对账号；401 才刷新。卸载和换账号取消请求。React StrictMode effect 重建正确；普通 token 轮换不得清空导入预览。导入子面板请求共享同一账号生命周期。
- 验收：旧账号断开、导出、搜索、预览、确认均不能以新账号重试；卸载/StrictMode/正常刷新、403 有测试。
- 测试：notion-ui、新 hook 行为、oauth-auth-requests、notebook-study-bound-auth；typecheck:app。

## C 授权连接身份（F3）
执行者 oauth 子任务，分支 codex/audit-f3-refresh。
- 文件：cloudflare/api/notion/store.ts、oauth.ts、test/notion-store.test.ts、notion-oauth.test.ts。
- 不改已发布迁移。可用持有的加密 refresh 字段与 revision、独占随机租约作为连接身份，或其它不会在删除重建后重用的现有身份。成功提交、invalid_grant 清理和租约释放均只影响原连接。旧结果不得覆盖重连。考虑 metadata+token 多段超时超过租约的情况，确保不会重放轮换 token；必要时失效连接并要求重连。
- 验收：迟到 invalid_grant、断开后重连 revision 重置、并发正常刷新、租约失效和旧释放均有测试。
- 测试：notion-oauth、notion-store、notion-client；typecheck:cloudflare。

## D 导入/导出操作与限流（F4/F5/F6）
执行者 operations 子任务，分支 codex/audit-f456-operations。
- 文件：cloudflare/api/notion/import.ts、export.ts、store.ts（仅限流区，与 C 隔离）、新增 operationStore.ts、必要 handlers/types、d1/0019_notion_operations.sql、account-lifecycle 清理、support-notion 和相关测试。
- 导入 token nonce + 候选绑定持久凭证；domain write 与凭证同一事务，支持部分失败恢复、并发和删除后重试不复活，不把一次成功后的网络丢失当成新导入。尽量复用 guardedReviewDatabase 对 plan / memory D1 的事务保护；若跨 Supabase 不可原子，设计确定性标识或明确关闭不安全路径，不能静默漏数据。
- 导出按连接身份串行。外部建页成功、回执丢失属于不确定结果，禁止盲目重试创建重复页；提供明确的可恢复状态。用户断开重连后旧导出不能写回新连接。不要仅在当前进程用 Map 锁。
- 严格实现任意 600000ms 内最多 3 次；边界并发原子。限流重连不能重置。
- 新迁移默认 Notion 开关关，执行迁移/开关仍需单独授权。完整实现并在本地 SQLite 验证；不得推送依赖新迁移的代码。
- 验收：并发确认仅一份、响应丢失重试返回原结果、部分失败不丢/不重复、删后重放、同时首次导出、建页回执不明、重连、0/200/400/600 秒边界；注销/封禁清理。
- 测试：notion-import/export/store/routes、memory-import、learning-memory-d1-lifecycle/account-lifecycle；typecheck:cloudflare。

## 子任务交付
每项只改分工文件；新增逻辑/测试用 TypeScript。不得嵌套派活、不得直接远端写入、不得构建/全量测试/浏览器。各工作树在自己的结果文档 AUDIT_FIX_2026-11-04_A/B/C/D.md 写实施记录，定向测试、diff check 后本地一次提交。主审负责整合、复跑、远端差异、PR 与发布限制。
