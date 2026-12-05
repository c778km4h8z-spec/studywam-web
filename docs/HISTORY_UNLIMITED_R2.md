# 全员无限云端聊天记录 · 2026-10-24

Albert t315u 已决定：所有账号无限云端会话，正文 R2，列表 Supabase，D1 搜索保留；单会话 4MB 不变。此决定取代旧 30 条契约和 Free 不上云约束。

| 批次 | 执行者 | 分支 | 状态 |
|---|---|---|---|
| H1 全链路 | Codex | codex/history-unlimited-r2 | 实现、主 agent 审核与定向验证完成，本批本地提交交付；未推送、未合并、未部署 |

## 调查与实施清单

- `src/app/AccountRuntimeProviders.tsx`：对话门控改为 cloudBackup/admin/unlocked/all_free；队友按 TEAMMATE_CLOUD_PLAN 保留独立付费门控，不扩大图片权益。
- `cloudflare/api/handlers/conversations.ts`：所有对话列表每页 100，支持 offset；不改 D1 搜索及 4MB。
- `cloudflare/api/handlers/cloud-backup.ts`、`backup/store.ts`、`backup/d1Store.ts`：停用自动 prune 及 RPC，旧入口安全 no-op；不改 SQL。
- `src/localStudyStorage.ts`、`src/history/useHistoryStore.ts`、`src/backup/useStudyBackupActions.ts`、`src/App.tsx`：去掉强制提示和数量删除。约 50 条正文缓存；只淘汰已确认上云且本地未修改的正文，保留元数据，不产生删除标记。未同步/离线编辑不得因缓存限额丢失。
- `src/cloud/conversationSync.ts`、`useConversationSync.ts`、历史打开路径：云端列表保存元数据，后台不下载全部正文，旧会话打开按需 restore；确认上传后才可淘汰本机正文。显式删除仅作用指定会话，缓存不能冒充删除。
- `src/copy/*`：更新过期用户文案，中英完整、白话；契约文档加本计划指针，ROADMAP §0 更新状态。

## 验收和本批测试范围

必须覆盖 >30 无强制提示；Free 的真实绑定与正文上传；>50 缓存保留完整列表，旧会话打开取云正文；离线/未确认正文不丢；删除单条不调用全库 prune；付费也可分页且图片权益不变。

运行 `node --experimental-strip-types --test` 点名：`test/local-study-storage.test.js`、`test/history-write-fencing.test.ts`、`test/conversation-sync-runtime.test.ts`、`test/conversation-cloud.test.ts`、`test/conversation-local-storage.test.ts`、`test/app-history-persistence.test.ts`，以及新增缓存/Free 测试与 rg 找出的受影响架构/备份测试。运行 `npm run typecheck:app`、`npm run typecheck:cloudflare`、`npm run typecheck:tests`、`git diff --check`。Node PATH 使用 /workspace/tools/node-v22.20.0-linux-x64/bin。禁止完整 verify、全部测试、构建、浏览器、推送、PR、合并、部署、生产迁移及密钥改动。

## 实施记录

### H1 · 2026-10-24

代码由 **Codex** 编写；分支 `codex/history-unlimited-r2`，基线 `7a70fcf46bcc82832f04d1c75a9c0abfbc0f2ad9`。本批未推送、未开 PR、未合并、未部署，未访问生产核实配置，未改密钥、SQL 迁移、生产开关、VITE 默认或额度。

- Free 的对话写入按 `cloudBackup`、管理员、unlocked、all_free 权益绑定，仍受云备份开关控制；真实挂载覆盖 Free 上传完整文字。队友保持独立付费门控，图片权益保持原规则。单会话 4MB 不变。
- 本机保存和列出历史不再按 30 条删减，备份导入也不截断；不再挂载强制 HistoryPruneNotice。Supabase/D1 备份的旧 prune 入口均安全返回 0，handler 不调用 prune，停掉旧 RPC；没有修改 SQL 文件。
- 后台翻完目录页，仅为本地确有改动、未确认或需检查冲突的正文执行同步。云端旧正文不再全部下载；列表卡片可直接打开，继续、改名和加入错题本都先恢复正文。新上传文档附带小显示摘要，旧文档可由旧摘要通道补标题和类型；缺少两种摘要的老文档先显示通用条目，打开后补回真实内容。
- 正文缓存预算为 50，最近恢复的正文优先保留，完整列表元数据保留。只有云端目录版本、hash、持久确认回执和本地 hash 一致，且没有 pending、冲突或进行中的保存 reservation，才可通过本机 CAS 淘汰正文。缓存淘汰不写 tombstone。本机独有图片和队友讨论会保守保留，因此实际正文数可超过 50；离线修改、未同步和未确认内容不因预算丢失。
- 新的显式单删以 R2 账号/id 专属删除标记为准，本机同一事务写入的 deleted fence 承担离线重试；确认写入后才出队。列表过滤已删条目并另外返回 `deletedIds`，翻页游标按过滤前页长计算；get 和旧设备 put 都尊重标记。D1 搜索只清除指定账号的这一会话，搜索方式不变；MCP 读取走同一 handler。旧自动 30 条 prune 的摘要墓碑不作为新的显式云端删除。共享内容寻址的 R2 文档和图片不做物理单删，仍由账号清理生命周期处理。

### 与原清单的差异和保留风险

1. **固定 Supabase 目录尚未落实。** 仓库 `selectConversationStore` 已按 `STUDY_RECORDS_STORE` 支持 Supabase / D1 / readonly；本批保留它，避免直接硬切导致既有目录不可见。没有访问生产核实实际配置。若要强制目录回 Supabase，需要另行核对数据源、迁移与切换授权，不能把本批称作已经固定 Supabase。
2. **新文档的显示摘要存放于 R2 metadata sidecar。** 现有目录表没有标题/类型字段；为不改 SQL、不下载全部正文，本批用每文档不超过 1500 UTF-8 字节的小摘要，超长 Unicode 标题/标识会裁短或省可选字段，4MB 正文不受影响。它与“全部列表元数据都在 Supabase”的目标仍有差异。旧文档没有 sidecar 时按上一节兼容。
3. 每页 100 条，R2 HEAD 并发最多 10；每条先查删除标记，未删条目再查显示摘要，因此完整页最多约 200 次 HEAD。没有后台整库正文下载，但大目录的列举延迟和 R2 请求成本仍需真实规模观察。
4. 手动文件备份仍保留既有 **300 条历史** 校验；这不是云端会话目录的上限。本批没有扩大手动文件格式预算，超过 300 条的手动文件备份需另行处理。旧 `study_records` 的 payload / 每类型记录保护上限也未改，不能用该摘要通道条数代表完整正文云端是否确认。
5. 用户显式删除过的 id 由永久删除标记阻止旧设备复活；同 id 的手动旧备份不能覆盖此标记。旧本机 deleted fence 不会被当成新的云端删除任务。

### 验证与失败记录

Node 使用 `/workspace/tools/node-v22.20.0-linux-x64/bin`，未安装依赖。最终点名 30 文件 **219/219**；补充备份与修正后窄回归 **62/62**（包含重复覆盖，不相加称作唯一总数）。三套独立 typecheck 和 `git diff --check` 通过。

首轮六文件 44 项：38 通过、6 失败（旧 30 条保留/旧 access 形状断言，含父子测试失败计数），已改为新业务约束；第二轮 49 项中 2 项新夹具失败：恢复前夹具持有旧快照，以及“未确认”夹具实际上可从相同云文档确认祖先，分别改为使用实际 raw 快照、明确模拟云端缺失。相关备份首轮 80 项中 2 项仍断言自动砍到 30，已改为保留全部并验证无墓碑。新增 summary guard 曾使 app/tests 类型检查报告 unknown，改为经过既有净化器取得的 record 后全部通过。失败未通过删业务断言绕过。

最终完整点名命令：

```bash
export PATH=/workspace/tools/node-v22.20.0-linux-x64/bin:$PATH
node --experimental-strip-types --test test/local-study-storage.test.js test/history-write-fencing.test.ts test/conversation-sync-runtime.test.ts test/conversation-cloud.test.ts test/conversation-local-storage.test.ts test/app-history-persistence.test.ts test/history-unlimited-r2.test.ts test/history-free-binding.test.ts test/history-continuation.test.ts test/history-session-list.test.ts test/cloud-backup.test.js test/history-search.test.ts test/study-domain-store-contract.test.ts test/study-domain-selection.test.ts test/study-domain-conversations.test.ts test/account-runtime-boundary.test.js test/wrong-book-image-route-boundary.test.ts test/feature-runtime-ownership.test.ts test/notebook-picker.test.ts test/teammates-cloud-server.test.ts test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts test/history-persistence-order.test.ts test/history-route-render.test.ts test/history.test.js test/history-persistence.test.js test/history-context.test.ts test/history-practice-forbid.test.ts test/history-node-evaluation.test.ts test/cloud-study-sync.test.js
node --experimental-strip-types --test test/cloud-study-sync.test.js test/history-unlimited-r2.test.ts test/local-study-backup.test.ts test/study-backup.test.js test/app-backup-actions.test.ts test/notebook-backup.test.ts test/practice-forbid-backup.test.ts
npm run typecheck:app
npm run typecheck:cloudflare
npm run typecheck:tests
git diff --check
```

没有运行完整 `npm run verify`、聚合 typecheck、生产构建或浏览器驱动/截图，没有调用付费模型。单元测试的 DOM 挂载使用现有 support-dom，不代表真机验收。

**安卓影响**：共享 IndexedDB、正文缓存与云端同步行为改变，下次 APK 打包生效；网页/安卓真机、离线重连、切账号、全新安装与覆盖升级尚未验收。安卓发布仍须 RELEASE_CHECKLIST 的登录硬门槛；本批不发布。
