# P4 — 完整 Conversation 云端持久化

> 2026-10-24 修订：全员完整文字云端历史不设条数上限，取代本文旧 Free 不上云和 30 条约束；图片与队友权限仍按原规则。实现差异（目录选择器、小摘要 R2 sidecar）、缓存与删除规则见 [全员无限云端历史](HISTORY_UNLIMITED_R2.md)。本批未部署。

本文件指 2026-09-15 用户批准的 Conversation 云持久化 P4，不是旧版 W08「上下文讲题」的 P4。

> 2026-09-16 补充：对话文档的消息字段新增 P6 `selfClaim`（只允许出现在学生消息上）；错题卡点不在对话文档里，而是随错题摘要通道上云。见 [studywam-v2/DATA_AMENDMENT_2026-09-16.md](./studywam-v2/DATA_AMENDMENT_2026-09-16.md)。

## 基线和范围

- 开工核对：HEAD `62ea55e`，工作区干净；P1–P3 已存在于该基线。
- 旧 `study_records` 的 history payload 只有摘要，没有完整消息、图片和评价。不能据其数量/时间声称完整对话保存成功。
- 本轮没有调整计费、图片推理、图片压缩、键盘、布局或错题本默认复习入口。
- History 恢复后继续原 ID。模型请求上下文窗口仍独立于 canonical 历史。
- 有必要的 P3 恢复入口收紧：历史自身图片优先；P4 恢复的文字占位不能被错题本另一版本图片补位。未迁移且无图片引用的旧历史仍可使用旧兜底。

## 数据和确认协议

- 新私有 R2 binding：`R2_CONVERSATIONS`，当前配置名 `studywam-candidate-conversations`。本轮只修改配置，未创建远端 bucket。
- R2 文档：`<authenticated-user>/documents/<sha256>.json`；schemaVersion、session、按序 messages、原 messageId/revision/evaluation、讲题 revisions/annotations、显式图片 manifest。
- R2 图片：`<authenticated-user>/images/<sha256>`；直接读取已持久化的 AI 请求图片 Blob，字节不重新编码、不使用错题本 720px 云图替代、不上传相机原图。
- 图片关联以 `messageId + slot + hash` 定位；恢复时每个消息/位置使用独立本机 imageId，即使图片字节相同也不会合并掉一个位置。
- DB `study_conversations` 只存 user_id、conversation_id、版本、对象路径、hash、图片模式、服务端更新时间。
- DB `study_conversation_receipts` 存幂等回执。`commit_study_conversation` 在事务锁内做 expectedRevision CAS，拒绝旧设备覆盖；首次插入也受锁保护。
- 客户端在首次上传前将完整 pending 文档、图片 Blob、expectedRevision、operationId 写入账号隔离 IndexedDB。先重试该操作，再处理重试期间新增的本机消息。
- operationId 由 conversationId、expectedRevision、内容 hash 确定。服务端成功但响应丢失时重放同一回执，不创建新对话。
- R2 put 返回成功且 HEAD 的大小/hash/归属校验成功、所有图片存在，再提交 DB 指针；只有 DB 回执匹配才确认成功。没有后台 fire-and-forget 保存。
- 完整恢复先校验文档/图片，最后在同一 IndexedDB 事务内 CAS 本机快照并写入图片和消息。恢复期间产生本机新消息则拒绝覆盖。
- 旧摘要同步通道在纯合并层与 IndexedDB 写入层都不能替换/删除完整历史。备份页将旧摘要通道的计数/时间与完整对话状态分开展示。

## 套餐与不删除边界

- Plus：完整文字、顺序、学习状态；上传端不读取或上传图片。缺图保留 imageCount/hadImage 占位，不伪造原图。
- Pro / Max / Developer（现有 admin/unlocked/lifetime 身份）：完整文字、图片、状态；云索引默认返回按服务端更新时间排序的最近 30 段。
- Plus 的文字索引分页读取。现有本机历史 UI 仍显示 30 条；并未据此裁剪云端完整文档。
- 降级到 Plus 后允许继续写文字并保留已经在云端的图片引用；禁止增加图片资产。不能借降级或普通同步移除已有图片。
- 超过 30 的记录与历史对象暂保留，不进行淘汰、TTL、降级删除或孤儿对象清理。30 是当前完整云对话读取窗口，不是破坏性删除规则。
- 删除/裁剪本机历史不自动删除完整云副本，也不自动复活已在该设备消失的已同步记录；界面明确说明这一点。本轮不定义新的云端删除规则。
- 唯一接入删除的路径是已有的「显式注销本人账号」流程：在 Auth 删除前清理该账号 R2 前缀，失败时不声称注销成功。没有对真实账号执行此动作。

## 冲突与可恢复失败

- 未知同步基线且本机与云端不同：冲突，不把刚拉到的新版本当作旧本机写入的基线。
- 已有本机完整记录时，即使本机看起来干净，也不后台替换云端新版本；旧 runtime 可能仍打开着该对话。提示冲突，用户明确选择后保留本机冲突副本、恢复云端并重新载入。
- 冲突副本包括本机 session、图片和 pending 重试快照，存于账号隔离 `studywam-conversation-sync-v1/conflicts`，可从历史/备份页「导出已保留的本机冲突副本」导出。
- 没有完整记录的新设备或旧 summaryOnly 记录自动恢复同一 ID；没有云端完整文档时不制造假完整对话。
- 本机原图片已遗失的 Pro 历史不能被“补成完整”：显示未同步，保留本机文字。需要原设备/备份提供图片；不调用 AI 重造。
- 有界请求：单个 canonical JSON 文档 4 MiB、单张图 12 MiB。超过限制明确失败而不是截断/摘要替换。按需扩大安全上限或分块协议是后续独立工作。
- 断网、R2/DB 异常、权限变化、缺图、校验失败都不会进入“已同步”。可手动重试；自动调度有防重入、账号切换取消和可用时的跨标签页 Web Lock。

## 自动化证据

测试代码：

- `test/conversation-cloud.test.ts`：真实迁移 SQL 在 PGlite 执行；实际 Worker handler；模拟 R2 与独立设备。
  - 完整消息和图片字节往返、原 ID、红/青节点状态与目标消息保持一致。
  - 旧设备/未来本机时钟不能覆盖云端；R2 throw/null/HEAD 失败、DB 写失败不能确认。
  - 丢确认后仍重试原 operation，先确认旧版本再追加新消息。
  - Plus 禁止新图片上传，降级保留旧图片；30 条窗口不删数据；跨账号不可读。
  - 无效 message/image/evaluation 关联拒绝；R2 文件丢失不恢复摘要替代品。
  - 实际权益解析器覆盖 Plus/Pro/Max/Developer/Free/到期；直接浏览器写 DB/RPC 被禁止。
- `test/conversation-local-storage.test.ts`：fake-indexeddb 执行实际本机事务；下载期间的新写入保护、旧摘要/删除标记隔离、原图片优先、Plus 不误用错题图、冲突副本可读取且账号隔离。
- `test/conversation-sync-runtime.test.ts`：实际 React hook 挂载、模拟网络；请求中/失败不显示 saved，手动 retry 等待确认，停用后清除旧状态。
- 最终本地检查（2026-09-16）：`npm run verify` 成功，1070/1070 测试通过（含 18 项 P4 专项检查）、全部类型检查和生产构建通过；`git diff --check` 通过。构建有非阻塞的大 chunk 提示。
- 模拟存储、测试用户、React/DOM 测试与 PGlite 不能证明真实 Supabase/R2/双设备验收。

## 尚需明确授权后进行的真实环境验收

本轮未执行迁移、建远端 bucket、commit、push 或 deploy。当前线上不会因此自动具备 P4。

上线前顺序：人工审查并应用 `supabase_conversations.sql` → 建立私有 bucket 并绑定 → 在指定测试环境发布 Worker 与前端 → 验收下列项目。不得直接套用为生产发布授权。

1. 真 Plus 账号发送长文字、多轮对话和可产生红/青状态的作答。检查每条文字/顺序/状态都在 R2 文档里，且没有任何新图片 object/上传请求。
2. 真 Pro/Max/Developer：题图、后续图片、同图重复附件、讲题 revision/批注。检查 DB 指向的精确 R2 key、字节数、hash；与浏览器实际发送给 AI 的图片字节核对，不能只看 bucket 总数。
3. 设备 A 保存 → 全新设备 B 登录 → 从历史进入同一 ID；全部消息、图片、红/青节点和批注对齐。B 追加后同一 DB 索引版本递增，不产生 duplicate。
4. A 离线保留旧状态，B 继续更新，再让 A 联网且将 A 时钟调快。A 应显示冲突，云端 B 版本不变；导出本机冲突副本后再显式恢复。
5. 故障环境阻断 R2 put/HEAD、DB commit 或在服务端成功后断开响应。界面不得显示完整已同步；恢复网络重试仍是同一 conversationId，版本/回执数正确。
6. 在恢复图片期间本机继续写、账号 A→B 切换、双标签页、刷新、关闭再打开，检查无覆盖、无串号、无丢失 pending。
7. Pro → Plus → Pro/到期：检查文字可继续按权益同步、旧图不被删除、Plus 不上传新图，缺失图片明确报错。
8. 超过 30 个完整对话：最新 30 窗口正确，旧索引/对象仍保留，不出现自动清理。
9. 数据量/空间不足：大文档与浏览器配额失败不会保存半份记录；用户能看到失败并导出本机备份。

完成本轮 P4 后停止，不进入 P5。

## 生产发布进度（2026-09-16，后续明确授权）

- 用户已明确授权直接更新现有 `studywam-candidate`（承载 `studywam.com`）；不 commit、不 push。
- 再次完整 verify：1070/1070 通过，类型检查及构建通过。Wrangler dry-run 通过，不代表已发布。
- 已创建 `studywam-candidate-conversations`，远端 GET 核实 Standard 存储；managed domain `enabled: false`，custom domains 为空。未上传对话数据。
- 最初因数据库控制台失去响应暂停；随后用户手动执行迁移，提供成功截图，并提供两张表及提交函数存在性检查全部为 true 的截图。本机直连 Supabase 的只读请求因 TLS 连接中断未完成，尚未独立核验远端权限及函数定义。
- 用户随后重新授权代理继续发布。发布前版本 `d25e4651-add3-458c-823f-4090be78bc1b`；新版本 `ec21d813-5de4-447b-99cf-1e6ac0cc66b7`，部署 ID `aeb23660-e79e-4226-b322-eabfc88aa98f`，Cloudflare 时间 `2026-09-15T16:19:58.320361Z`（台北 2026-09-16 00:19）。发布命令成功退出，远端部署 API 确认新版本 100%。
- 远端确认 `R2_CONVERSATIONS` 正确绑定，原有 secrets、队列及两个 R2 绑定保留，`studywam.com` 仍启用并指向同一 Worker。
- 线上首页 HTTP 200，内容与本地 dist/index.html 完全一致；未登录 POST /api/conversations（action:list）返回 HTTP 401/auth_required。未调用付费 AI，也未使用真实账号写入测试数据。
- 真实账号完整保存、实际 R2 文档/图片写入、跨设备恢复及冲突验收仍未完成。没有 commit、push，不进入 P5。
