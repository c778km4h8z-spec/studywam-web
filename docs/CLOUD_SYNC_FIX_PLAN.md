# 摘要云同步防丢与并发保护

日期：2026-10-13。独立修复分支 `codex/fix-cloud-sync-2026-10-13`，基于 main `816533e`。用户授权本次全部诊断修复、非 main 草稿 PR；不合并、不部署、不执行线上 SQL、不触发真实付费模型。七项功能 PR7–12、T6 与本分支独立。

## 已确认问题与完成标准

诊断来源：`/workspace/studywam-diagnosis-2026-10-13.md` 的 §4，模拟证据在 `/workspace/studywam-diagnosis-evidence/`。本计划仅修改 `study_records` 摘要/错题/卡片/书本通道，不改 P4 原始字节 hash、pending operation identity 或 CAS。

| 根因 | 修复 | 完成标准 |
|---|---|---|
| 离线早写晚上传、设备慢钟落在逻辑时间游标后 | 每轮可靠全量 pull，旧 `since` 仍接受但不筛除记录；按不可变 id 分页，新客户端支持 afterId keyset；lastPullAt 仅显示完成时间 | 后续完整轮次包含晚上传记录，不以响应完成时间推断已覆盖内容 |
| 两请求读取同一旧版后无条件 upsert | service_role 专用事务 CAS RPC 比较完整预期 snapshot；冲突后重新读取、执行现有 LWW/书本并集、重新 CAS | 旧写不能覆盖新写；迁移章节并集仍收敛，墓碑及旧客户端遗漏归属保留 |
| 旧上传回执覆盖等待期间的新队列 | 回执基于最新持久队列，只 ack 本次发送精确指纹；旧失败也不得污染新版本 | 同 id v2、另一新 id 均保留并最终上传，不出现虚假 pending=0 |
| 三次临时网络/5xx失败后永久退出 | 整批失败保持 pending，退避并在 online/visible/pageshow 重试；重试策略 v3 一次救回历史临时永久项，存储 schema 保持 v2 | 三次后网络恢复自动成功；逐条验证/超限项仍 permanent，无忙循环 |
| 摘要历史 title 被白名单剥离 | 补齐服务端 title 字段清洗 | 自定义标题摘要往返，图片及本地证据仍不上传 |
| 浏览器验收发现已上传书本仍显示 0 本 | 云状态缓存保留 notebook 数量，总数默认求和包含书本 | 缓存往返与旧缺字段兼容，四组完整应用显示 Books 1 |

## 协议与实现选择

1. **读取采用保守全量，不引入伪安全游标。** 原数据库逻辑 `updated_at` 保持原意；不新增依赖序列分配/提交先后关系的水位。`since` 参数校验及回显保留兼容旧客户端，但不会筛除记录。新客户端使用服务端 `nextAfterId` 游标；连接旧服务时兼容 offset。记录 id 不随内容更新变化。全量分页可能跨事务观察不同版本；本轮扫描后同 id 的更新在下一轮补到，不将任何时间值当已读覆盖凭证。启动、恢复网络、页面重新可见及低频可见轮询触发新轮次。代价是更多读取流量；现有每用户每类型 5,000 上限仍生效，完整历史仅 30 条活动摘要。
2. **写入保留唯一合并算法。** `mergeNotebookAwarePush` 仍在 TypeScript 执行；不在 SQL 复制复杂书本规则。新 `study_backup_compare_and_set` RPC 用事务账户 advisory 锁和当前行锁检查完整 expected snapshot 后写入 proposed。任何失配无写入，Worker 重新 select→merge→CAS；有界竞争耗尽返回可重试 503，不退回无条件 upsert。RPC 必须校验用户/类型/本地身份，UTC 时间按 timestamptz 比较，payload 按 JSONB 比较。权限 `SECURITY INVOKER`，只给 service_role EXECUTE，PUBLIC/anon/authenticated 撤销。既有表约束、RLS、100 KiB/5,000 限制仍有效。
3. **迁移失败关闭写入。** 新 RPC 不存在、权限不符或返回非法回执时不 fallback；请求失败保留客户端 pending。旧浏览器通过同一 Worker 后自动受益。新迁移是附加兼容变更，不破坏旧服务接口；旧 Worker 的无条件 upsert 本身仍不受新 CAS 协议保护，因此只有迁移和新 Worker 都上线后才能声称服务端竞争已修复。用户已明确允许依赖未执行 SQL 的非 main 草稿分支；生产迁移顺序独立列出，不执行。
4. **回执与重试的身份边界。** 请求开始时持久写尝试数；网络返回后重新读取该账号最新 durable queue。精确指纹包含 recordType/localId/subject/updatedAt/createdAt/deletedAt/payload，以稳定键序列化。仅指纹匹配的项被删除或永久失败；ack 不降低已有确认时间。账号/令牌/权限切换、关闭同步及 destroy 仍 abort 和废弃旧 run，旧响应不能写新账号。
5. **永久失败只用于数据问题。** 本地超限及服务端逐条点名验证错误保留 permanent。网络、整批 5xx/异常、RPC未部署继续 pending；定时退避从 1 秒增长，上限 5 分钟，不按尝试次数转永久。401 会话刷新逻辑不改，403 保留业务权限边界。v1/v2 历史队列只恢复明确已知网络/整批临时原因，未知旧原因保持 permanent；不能让每次加载反复重置尝试。队列 schema 保持 `version:2`，独立 `retryPolicyVersion:3` 及账号 marker key 记录一次迁移；旧 v2 reader 不会误判为空，旧 writer 即使丢弃额外字段也不会重复救回历史失败。
6. **无法确认回执不清队列。** HTTP 200 本身不代表保存完成。push 必须具有 `ok:true/action:push`，received 等于发送条数，pushed+skipped+failed 等于发送条数；failed 必须具备本批发送身份、非空原因且不重复。HTML/坏 JSON/空对象/未知 failed 身份/错误计数均保留 pending。

## 文件归属与合并风险

B owner：`src/cloudStudySync.ts`、`cloudflare/api/backup/store.ts`、`cloudflare/api/backup/records.ts`、`src/account/runtimeStorage.ts` 的书本数量白名单、B 新 SQL、对应测试及本文件。`shared/notebooks.ts` 只有必须时才动，目前计划无改动。

A owner：本地历史保存、学习 hooks、后台模型任务及 studyTurn；B 不改这些文件。ROOT owner：ROADMAP、最终提交、推送、PR、统一 verify 排程；`src/community/accountData.ts` 的重试策略 marker 清理精确 key 行由 ROOT 在 A/B 同步维护，合并时不得漏掉。若 T6/七项功能同改 cloudStudySync/notebooks 归属或白名单，合并必须重跑真实往返、书本并集和 P4 CAS；未合并 PR 不能算线上已修复。

## 回归矩阵（先记录，后实施）

| 场景 | 验收 | 测试层 |
|---|---|---|
| A 离线早改，B 先 pull，A 晚上传；A 时钟慢 | B 下次完整 pull 收到 mistake/card/history，title 保留 | 真实 Worker+模拟 DB、client |
| 200+ 条分页，页间新插入/已有记录更新/时间戳降低 | 不以时间排除；keyset 稳定，下一轮补齐 | client/server 专项 |
| new→old、old→new、同时间冲突、删除/晚到实体 | 单调 LWW/原规则保留；墓碑不复活 | CAS SQL/PGlite + Worker |
| 两设备未改迁移书本章集合并、改名、显式归属 null、旧客户端遗漏归属 | 并集保留，用户改名/删除不被迁移覆盖 | 现有 notebook-server-sync + 新竞争测试 |
| v1 上传在途，schedule 同 id v2 或新 id | 晚 ack/失败只作用于 v1 精确指纹；v2 最终成功 | client deferred |
| push 三次 TypeError/503，之后恢复 | pending 保留，退避/online/visible 自动恢复，provider 无调用 | fake timer/client + browser |
| 旧 v2 临时 permanent、逐条验证 permanent、超限项 | 仅临时项迁移回 pending；不会每次重置 | durable queue migration |
| account A 等待回执时切 B/退出/停同步 | A 的晚到结果不写 B 队列、不污染当前状态 | 既有账号取消 + 新回归 |
| SQL 不存在/权限拒绝/无效 RPC 回执/并发预算耗尽 | 无无条件 fallback，无假成功，pending 可重试 | Worker mock |
| 完整 P4 与摘要混合恢复、hash/CAS/丢ack重放 | P4 原始 hash/CAS 不变，摘要不覆盖完整历史 | 既有 conversation tests |
| 完整应用 1280/390 × 日/夜：断网失败→恢复、标题、云状态 | 保留当前完整应用桌面侧栏/移动菜单导航，无外部请求，无白屏，pending 状态符合实测 | 本地 browser fixture/screenshot |

## 验证与交付

先专项测试、SQL/PGlite、typecheck；ROOT 协调逐 PR 串行 `npm run verify` 与 `git diff --check`，独立审查，再本地中文提交。草稿 PR 单独解释本修复、SQL依赖、成本/可靠性权衡与未验证项。

待用户独立授权执行的生产清单：执行新 CAS SQL；核对函数签名/仅 service_role 权限；迁移后按兼容顺序部署 Worker/前端；核对线上元数据日志和三平台真机。真实双连接数据库压力、iOS freeze/discard、Android WebView、跨设备线上行为均不能用本地模拟冒充已验收。本分支不请求/操作生产资源、开关、密钥、数据或付费模型。

## 实施记录

- 2026-10-13：已先读 AGENTS、最新 main 和诊断证据，记录方案/矩阵。使用 Cloudflare、Supabase 及 Postgres best practices 技能；官方 Supabase changelog 网络读取 403、web 工具不支持 markdown，已核对官方 RPC 文档和 PostgreSQL locking 文档。产品代码尚未修改，方案提交 ROOT 内部确认。
- ROOT 内部确认后实施：`store.ts` 改完整 snapshot CAS（最多 5 次竞争重读）、可靠全量 id keyset/旧 offset 读取；`records.ts` 保留标题、逐条可识别验证失败。`cloudStudySync.ts` 改精确指纹回执、失败保 pending、1 秒至 5 分钟退避、online/pageshow/visible 唤醒、可见时 60 秒补拉。保留原有账号/令牌/读写权限取消边界及 P4 通道。
- 独立审查补充发现并修复：旧历史 trim 先读 id 后晚删可能墓碑覆盖新摘要。新增 `study_backup_prune_history` 与 CAS 使用同账户锁，当前排名+完整快照条件原子清理最近 30 条之外的摘要；慢/未来设备时钟的墓碑至少比原版本晚 1 毫秒。SQL 增加 `(user_id,id)` keyset 索引，两个 RPC 为 invoker、仅 service_role，保留表 RLS/现有 trigger。
- 独立审查补充发现并修复：HTTP 200 错误页/空 JSON 不得 ack；同 key 写 schema v3 会被 cached v2 视为空队列并擦掉墓碑，因此改为 schema v2 + retryPolicy v3 + 独立 durable marker。真实旧 main 客户端与新客户端共享存储的删除调度 probe 由失败改为通过；正式 frozen v2 reader/writer contract 回归验证额外字段保留。
- ROOT 已补账号本地数据清理的独立 marker key，避免注销/清理遗漏；A/B 共用 `src/community/accountData.ts` 的这一行需合并保留。marker 先随 queue 内容保存、再写独立 key；第二次写失败时 queue 自身仍含 policy3，下一次加载不会重置尝试，也不会假 ack。
- 浏览器截图复核发现书本已实际上传但备份状态显示 Books 0：`normalizeCloudBackupStatus` 的原白名单遗漏 notebook。ROOT 依据用户全部修复授权批准窄修，加入 notebook count 与 total fallback；旧缓存无字段按 0，账号缓存往返独立。补 marker clearA/keepB 功能断言，两文件专项 16/16，tests typecheck 退出 0；四组浏览器另加实际 Books 1/cache.notebook=1/total=4 断言后重跑。
- 当前时间戳同值的普通记录继续遵守原 LWW tie：已有版本保留、后到同时间不同 payload 被 skipped（专项明确验证）。迁移书本的未修改章节仍按现有确定性并集规则合并。CAS 保证预期 snapshot 未变化，不能替产品定义“同逻辑时间哪个内容更新”；本分支不重新解释设备时钟或 P4 哈希。

## 根因修复证据与剩余范围

| 根因 | 本地完成证据 | 未验证/保留边界 |
|---|---|---|
| 晚上传/慢钟漏拉 | `cloud-sync-reliability.test.ts` legacy since、每轮 full、keyset 变时钟及较小新 id 下一轮补齐；browser 四组可见后慢钟 title 入 IndexedDB | 同轮不是 snapshot；真实多设备及高水量流量待验 |
| 服务端并发旧写/书本并集 | 同测试强制两次 stale read→CAS；`cloud-backup-cas-sql.test.ts` 完整字段、墓碑、时区微秒、不存在并发插入、事务回滚 | PGlite 单连接不证明真实 Postgres 多连接锁负载；旧 Worker 完成替换前仍可能无条件写 |
| 晚回执误清新队列 | same-id/new-id，旧逐条/整批失败、账号切换和 malformed 200 共专项 | cached 旧 JS 仍有旧 ack 实现，需加载新 bundle；不能声称旧 JS 自动修好 |
| 临时失败三次停止 | fake timers 自动四次恢复、一次迁移保真数据失败、browser 重启 pending + 浏览器 offline/online 自动完成 | 未知旧永久原因不自动救回；cached 旧 JS 三次失败逻辑需刷新新 bundle |
| 标题剥离 | Worker sanitized title 往返、browser slow-clock summary title 恢复 | P4 标题/字节/hash/CAS 保持独立，旧字段扩展风险由 T6 等独立工作处理 |
| 晚到历史 trim | 原子排名 SQL 最近 30、墓碑/账号/类型隔离、更新重排、未来钟测试 | SQL 未线上执行；不能回收此前已被错误清理且没有其他副本的正文 |
| v3 被旧 reader 清空 | 新队列 schema2/policy3、冻结旧 reader/writer test、真实 main 旧 runtime 共享删除 probe | 新 marker 不能修改已缓存旧逻辑，只保证存储结构兼容及一次救回 |
| 云书本数量显示 0 | `account-runtime-boundary.test.js` 旧状态兼容/账号缓存往返，browser 四格真实 Books 1 | 这是缓存显示错误，未把截图误判为上传数据丢失 |

## 本地验收命令与证据

`test/cloud-sync-reliability.test.ts`：25/25（[TAP](./verification/cloud-sync-fix/client-reliability.tap)）。`test/cloud-backup-cas-sql.test.ts`：23/23。账号缓存/书本备份两文件：16/16（[TAP](./verification/cloud-sync-fix/account-books-cache.tap)）。ROOT 对精确冻结 B 源码串行执行完整 `npm run verify` 实际 exit0，2431/2431，四套 TypeScript 检查与生产构建 exit0；`git diff --check` exit0。完整日志已在 [verify-final.log](./verification/cloud-sync-fix/verify-final.log)，实际合成环境命令、退出码与源码哈希见 [verify-result.json](./verification/cloud-sync-fix/verify-result.json)。局部测试数量不累加为独立总数。

```bash
node --experimental-strip-types --test --test-reporter=tap test/cloud-sync-reliability.test.ts test/cloud-backup-cas-sql.test.ts test/cloud-study-sync.test.js test/cloud-backup.test.js test/notebook-server-sync.test.ts test/notebook-sync.test.ts test/product-mode.test.js
node --experimental-strip-types --test --test-reporter=tap test/account-runtime-boundary.test.js test/notebook-backup.test.ts
STUDYWAM_PLAYWRIGHT_PATH=/opt/codex/runtimes/cua/lib/node_modules/playwright-core/index.mjs CHROME_PATH=/usr/bin/chromium node --experimental-strip-types test/browser/cloud-sync-fix-driver.ts
```

浏览器是完整 `main.tsx` + 合成账号/API；测试工具只缩短 debounce/退避并暴露真实 controller，不替换生产同步逻辑。四组 1280/390 × 日/夜都验证 3 次以上 503 后 pending>0/permanent=0、重载保持队列、pageshow 后成功、hidden 不额外 pull/visible 自动补拉慢钟摘要和标题、浏览器 offline→online 自动上传。无 pageerror、无外部请求。截图/逐组 state 在 [browser-results.json](./verification/cloud-sync-fix/browser-results.json) 与同目录 PNG。当前 main 移动端使用菜单/抽屉导航，没有 bottom Dock；未为了验收伪造额外界面。Chromium 模拟不等于 iPhone/Android 真机。

## 生产待执行清单与运行取舍

精确 SQL SHA256、可执行只读 Preflight/Postflight、旧 Worker 排空、回滚 pending 保护，以及 A/B 合并候选的可复用串行 fixture 命令见 [发布核对清单](./CLOUD_SYNC_FIX_RELEASE_CHECKLIST.md)。本次没有统一生成→P4→摘要的 flow driver；分离 fixtures 通过不能替代七项功能全部完成后的组合云验收。

1. 经用户独立授权，在已执行基础 `supabase_cloud_backup.sql`、service boundary、`supabase_notebooks.sql` 的环境执行 `supabase_cloud_backup_cas.sql`（本次未执行）。核对两个 RPC 签名、service_role EXECUTE、PUBLIC/anon/authenticated 无 EXECUTE、RLS/表权限及 `(user_id,id)` 索引。不需要启用新基础设施。
2. 迁移完成后再部署新 Worker 与前端。SQL/权限缺失返回可重试 503，无无条件 fallback；prune RPC 同样是上线依赖。旧 Worker 仍能在新 CAS 事务提交后普通写覆盖，必须确认旧请求已排空、新 Worker 版本已生效才能归结生产竞争修复。cached 旧 PWA 的队列结构兼容，但旧 ack/三次永久化逻辑需刷新新 bundle。
3. 全量每轮都读取全部记录，包括墓碑；60 秒可见补拉有成本。RPC 正常每条记录增加一次 select 与一次 CAS 往返（一次 API 最多 200 条），需要核对 Worker 运行套餐/子请求配置、Supabase 延迟与真实批量压力；没有以 mock/PGlite 证明这些生产性能。官方 [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) 与本次业务流量权衡分别核对，不能仅看应用付费方案推断 Worker 套餐。
4. 真设备检查旧 PWA/新版并存、断网/进程结束重启、两设备先后及同时编辑、单条与 200 条批量、账号切换/退出/删除。按 recordType/localId、logical updatedAt、CAS conflict/retry、queue status/指纹及 API回执对齐元数据；不采集学生正文或密钥。
5. 回滚代码可保留附加 SQL 与索引；存储 wire schema2 避免旧 reader 清空。回滚后重新出现的旧客户端/旧 Worker 行为不能描述为继续修复；有 pending 的设备保留本地数据/墓碑并再次加载修复版本。未 merge/deploy、未创建/修改生产资源或模型付费调用。
