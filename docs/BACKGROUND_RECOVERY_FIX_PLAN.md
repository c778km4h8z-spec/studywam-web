# 后台生成与前台接续修复（独立 PR A）

基线：`main 816533ee0f86b1ada5dfa14a43f10f23a7b936bb`。依据：2026-10-13 只读诊断。用户已授权全部诊断修复、非 main 分支与草稿 PR；不合并、不部署、不执行线上迁移、不访问付费模型。七项功能 PR 7–12 与 T6 不属于本计划。

## 问题与完成标准

1. hidden/pagehide 调用会 abort 的 departure，取消 frontend reader 及 HTTP 内的 provider。新回合必须在已持久准入的 Queue executor 内执行，客户端断开不能取消 executor。
2. 文字回执没有答案，图片 stream 没有 Queue 接管。text/chat/image/首讲结构化检查/识题的新回合统一保存完整 parsed result/response；取回同 job 不重新调用或计费。旧 stream 任务越过 provider_started 后禁止自动转 Queue。
3. 可恢复身份只在异步离开保存中存在。首次请求前必须保存 incomplete 历史及 owner/session/student message/reply message/generation/job/request body；任一持久保存失败不得发请求。
4. visible/pageshow/online、hook 重建和历史继续必须按原身份接续；原 job 已完成但本地保存失败仍可回放；取消、删除、换账号、换题和旧结果不可串写或复活。
5. 旧 partial 的图片 I/O 晚到会覆盖 full。所有 history persistence 在 await 前取得持久单调 write fence，并在同一 IndexedDB 写事务拒绝过期 fence；被拒保存不安排云写。restore/delete/prune/直接写入也使旧 fence 失效。
6. job API 支持 chat，但 SQL CHECK 不支持。独立 additive 迁移补齐契约并用真实 SQL/PGlite 检验。

## 保守架构选择与兼容

两种交付方式的成本与取舍（在增量实现前记录）：最终轮询只需 job 最终状态/结果写，数据库压力较小，但前台等待整块答案，不能满足用户保留逐字显示的约束。已接受方案使用持久累计进度 + 只读 SSE observer：Queue 每次最多约 750ms 合并一次可见增量、执行 fence 条件写入，有额外数据库读写；每个 observer 定期读原 job 并只发送新增前缀，最终回执权威。不会增加模型调用、reservation 或基础设施。进度写失败只是观察降级，不停止 provider 或产生新任务；完整结果持久失败仍明确失败/needs_reconcile。优先通过节流、有界正文和 observer 取消释放轮询控制成本，运行时写频/延迟须上线日志验证。

- 复用已有 `STUDY_JOBS` Queue、`study_reply_jobs`、执行 lease/fence、`provider_started` 标记、reservation 和稳定 billing operation。没有新 Queue/DO/Workflow/R2 资源或生产配置操作。
- 新客户端学习回合发送 `durable: true`，submit 是任务准入，SSE 是已持久任务的只读观察。Queue 保存有界可见文字的累计进度与 revision（串行节流并核对 execution fence），observer 轮询原 job 的已持久进度并发送 start/delta/done；停止读取只释放 observer，不取消 executor。前台保留逐字显示，最终结果轮询只作观察连接故障的恢复路径。完整结果落库和原 reservation 结算先于 succeeded 回执；不把 HTTP `waitUntil` 当成长时间执行保证。
- 旧客户端仍走已有协议。新字段是 opt-in；旧 stream 记录保留 transport 语义，执行开始后不补派 Queue，也不以 retry/new key 静默重生成。
- 提交前依次持久保存原历史与 owner 隔离的 pending 元数据及原请求，保存失败 fail closed。两次写入无须假称原子：历史已存而 pending 失败时没有模型请求；pending 已存而准入未返回时只重试同 job/body。
- 客户端硬结束后，只有持久身份已成功保存才能保证找回；未完成准入可按同 job/body 补准入，hash 校验拒绝身份复用不同输入。恢复不走直接付费 live fallback。
- 隐藏与会话导航是停止订阅/保存检查点；不取消 executor。账号退出/切换停止当前 owner 的取回，不发送跨账号取消。原账号再次登录才可取回原任务。
- 明确 Stop 走 owner-auth cancel 契约并持久标记 stopped。未 claim 的 job 取消不得调用 provider；已开始 job 做最保守的停止交付、保留结果和原结算，不承诺 provider 内部计算或收费立即终止。取消结果永不自动写入 history；取消与 claim/完成的竞态由数据库锁/fence处理。
- 删除/裁剪历史使原 pending 的结果不可发布，晚到保存不得重建已删会话。无完成结果的旧不确定任务仍需要人工账务核对，不以重新调用“修复”。
- 本地 history write fence 保存在既有 IndexedDB v3 metadata store 中的独立 kind/key/owner namespace。没有升 DB version，旧 PWA 显式 open(v3) 可继续读取；旧批量来源 prune/clear 的 owner 筛选不触碰 fence。新账号注销清理按真实 accountId 只删除自己的 fence；随机 token 防清理后计数重置使旧 ticket 再次有效。fence 绝不加入 P4 canonical document、hash、expectedRevision 或 operationId；P4 原字节与 CAS 语义维持原协议。
- durable 完整结果与前端恢复窗口均为 7 天；过期后清题目/答案/增量正文，保留无正文的 job/request hash/账务终态身份至账号删除，回执明确 result_expired，禁止把过期任务当作 404 后重新收费。取消正文可 24 小时清除，取消 tombstone 身份保留。
- 已有完整答案但结算待重试的 needs_reconcile 同样 7 天清正文：result_expired_at + 纯 metadata receipt marker 保留“provider 已完成、不得再调用”的执行证据，以及必要 provider_usage、imageCount、reservation/usage 快照。可继续按原 billing operation 结算；expired marker 与可交付结果分开判断，status/observer/recovery 永远返回明确 410，不把空 stub 当 200 答案。未知账务继续 needs_reconcile，不伪造退款。此策略在相应实现前记录，并补第 8 天清正文后重复结算的回归。
- running Stop 只停止交付，仍占现有物理 one-active-per-mode slot 到 executor 终态；queued Stop 立即释放。防止 Stop 循环多开 provider。前端等待原执行槽时依据 executionStatus，不把“交付 failed”当作执行已结束。
- 每种 mode 启动恢复最新仍存在的 pending 原会话；其余 pending 在历史原会话有可访问入口及待完成状态，打开原会话后接续。服务端结果已持久但 inactive 会话不由全局协调器自动写入 UI 状态，这是避免跨 mode 状态投影的保守边界。
- 旧请求协议兼容不代表旧缓存 JS 的 hidden abort/无 pending 行为已经修复；已启动旧 live 任务不能无风险迁移。上线验收必须核对并刷新旧 PWA/App 前端缓存版本。
- 旧版本从未保存的完整文字答案、已取消且没有 durable result 的旧 live 任务，不能由本修复追回；它们维持不确定/失败身份，需提供方和账务日志核对，绝不自动重新生成当作“恢复”。本次代码完成的是新回合的持久执行/安全取回及保存竞态修复，不把过去丢失的答案或真实设备行为假报已恢复。
- 新 SQL 仅写文件、离线执行验证；代码上线依赖迁移明确标记。回滚代码兼容 additive 字段；已入队 durable job 必须保留本次已验证消费者完成或 reconcile，再核对数据库与真实 Queue 已无 active/pending/backlog/inflight/retry，才能更换旧 consumer。不删任务、列或重置账务。

## 文件与并行负责人

| 范围 | 负责人 | 文件边界 |
| --- | --- | --- |
| 服务端/SQL | server_jobs | study jobs/async handler/router、shared/studyTurn、独立 SQL 与 server tests |
| 前端接续 | frontend_recovery | src/ai、solve/chat/explain hooks、独立 pending IDB 模块、文案与 frontend tests |
| history fencing/集成 | A owner | useHistoryPersistence、localStudyStorage 中 history-only 部分、计划与历史 tests |
| 摘要云同步 | 独立 PR B | cloudStudySync、backup store/records、shared/notebooks；A 不修改 |
| ROADMAP/提交/推送/PR | root | 两个 PR 独立记录与最终发布 |

P4 shared/conversationCloud 与 conversationSync、未合并功能分支字段均不修改。共享 localStudyStorage 的任何额外需求先由 A owner 协调，禁止同时编辑。

## 回归矩阵（全部提供方 mock）

| 场景 | 本地验收标准 | 上线/真机待验 |
| --- | --- | --- |
| solve/chat/explain 首次与追问 × text/image × thinking 开关 | 新任务 Queue，hidden/pagehide 后同 job succeeded，provider=1，完整结果可取 | Safari/PWA/WebView/桌面真实生命周期 |
| structured first Explain / question extraction | 完整原格式回执可重复读取，学习状态无 partial verdict | 真实图片识别仅另行授权 |
| abort/cancel reader/network/offline/无 hide unmount | 仅停止订阅，executor 不接收浏览器 signal；重建查询原 job | 锁屏/系统 kill/长期后台 |
| durable 前台逐字/断 observer/重连/offset | 原 provider 只调用一次，progress 顺序单调，重复前缀不追加，最终原文权威 | 真队列存储写频与读取延迟 |
| 完成同时断开/保存失败 | full result 先落库；pending 保留至本地 accepted save，不重计费 | Queue/DB日志对齐 |
| 首次准入前硬结束、ACK 丢失、重复 dispatch | 相同 job/body 幂等，无新 reservation/provider | 真队列投递与生产schema |
| 明确 Stop 前 claim/后 provider_started/同时完成 | 未开始无 provider；已开始停止交付、无自动重跑/串写 | provider实际计算/收费 |
| owner 切换/换题/删历史/恢复旧 session | owner/session/generation guard；晚到结果不复活、不写当前页 | 多账号真设备 |
| 旧 partial 图片保存延迟，full先存 | 旧 ticket 被拒，最终 full，旧请求不 schedule 云 | IndexedDB真设备空间压力 |
| delete/prune/restore 与旧 save 交错 | 同事务 fence，无历史复活，P4恢复 CAS 保持 | 真实多标签页 |
| 旧 IDB v3/open 多 tab 与 batch clear/账号注销 | 旧版本可开，无 VersionError；batch clear 保 fence，账号清理只清自己的 fence | 真实旧 PWA 缓存 |
| 24h/第7天/第8天任务清理 | 恢复窗口内结果可读；过期回执明确且不重新 provider/计费 | 生产 cleanup 版本 |
| 已完整结果但结算待重试，第8天清正文 | 只保metadata stub/原reservation及token/image计费证据；后续单次结算，永不空200/重调用 | 真实ledger故障与账单 |
| 旧客户端 stream、已 provider_started 失败任务 | 旧协议可用，原 stream 禁止自动 Queue 接管 | 旧 PWA bundle |
| chat job 新迁移/权限/重复迁移 | SQL 允许 chat、旧 solve/explain有效；service-only权限 | 用户先执行迁移并核对 |
| P4 hash/CAS/R2/receipt/billing已有全套 | 原校验与幂等行为不回归 | 原有生产迁移情况 |

## 验证与交付

先专项测试；所有代码集成后独立审查、`npm run verify`、`git diff --check`。带 sidebar/dock 的完整应用 1280/390 × 日/夜检查，浏览器模拟 hidden/visible/offline/重建等生命周期。记录真实退出码、测试数、失败修正和未验证范围，不把 jsdom/mock 或 SQL 单连接当真机/生产证明。

生产待执行清单：迁移及 schema/permissions 核对；Queue现有binding/consumer与部署版本核对；真实设备生命周期；provider运行/账单核对。上述动作没有本次授权，不执行。

可执行只读 preflight/postflight、固定迁移 SHA256、依赖/权限与回滚门槛见 [发布核对](verification/background-recovery/RELEASE.md)；最终完整应用浏览器运行与归档见 [浏览器接续验证](verification/background-recovery/BROWSER_QA.md)。两个 SQL 检查脚本只提供文件并由本地 PGlite 执行，未连接生产。

迁移顺序与核对项（仅待执行清单，不执行线上）：确认已有 `supabase_study_reply_jobs.sql`、`supabase_study_reply_jobs_receipts.sql`、`supabase_cf_job_001_execution_fencing.sql` 及既有 token billing/service-boundary 迁移，才执行本 PR 的 `supabase_study_reply_background.sql`。核对五个新增 nullable request_hash/cancel_requested_at/progress_text/thinking_started_at/result_expired_at 列、progress_revision integer NOT NULL DEFAULT 0、chat mode CHECK、现有 one-active 部分唯一索引、两个新增 RPC 只有 service_role 可执行。核对 `STUDY_JOBS` 已有 binding/consumer 可运行且版本与前端一致；不新建资源、不改生产开关。新协议遇缺迁移明确不可用，绝不降级启动直接模型。发布前测试旧客户端原协议，发布后刷新 PWA/App 前端缓存；未刷新缓存的旧 JS 行为仍需单独标记。

合并风险：App 的 historyOwnerId 单行传参、shared/studyTurn 新 durable 字段与测试清单、worker routes 新 cancel 入口可能与 PR 7–12/T6 共享文件；这些功能 PR 没有包含在本分支。`src/community/accountData.ts` 仅有一行 B 新 retry-policy marker 的清理兼容，由 root 同步到两分支；其他 pending/fence 清理归 PR A。最终合并时重新执行全量验证及 P4 canonical/hash/CAS 回归，不把未合并 T6 字段静默加入 P4。

## 实施记录

- 2026-10-13：完成基线/AGENTS/诊断复核，建立上述方案与矩阵；root 内部确认后并行实施。用户后续要求保持前台逐字，覆盖最初“最终轮询”技术选择；在增量代码前已更新为持久进度 + 只读 SSE observer，不新增基础设施。
- history 阶段：新增持久 write fence，覆盖 chat/solve/explain 图片 I/O 前的预留及 session/image 同事务校验；delete/clear/prune/restore/直接编辑/快照替换使旧 ticket 失效。真实三类 hook 的晚 partial 竞态 3/3 通过；history/P4/backup/migration 合并专项共 50/50 通过（与其他测试组重叠，不累加）。没有产品字段/hash 或 DB version 改动。
- 浏览器前序开发轮次：真实 main.tsx/AppShell，独立 Node synthetic Queue 在页面销毁后继续，1280/390 × day/night × solve/chat/explain 共 12/12 通过；额外 offline+断 observer+online、明确 Stop 后晚结果、账号切换及原账号接续 3 项通过。逐字前缀在最终回执前可见；刷新自动显示原 bubble，provider/submit 计数不增加，原 session/message 持久保存 full 且前缀不重复。最终源码冻结后须重跑并将 24 张截图、12 组 probe、results/sourceHashes 和 SHA256 manifest 归档到 `docs/verification/background-recovery/`；前序 `/tmp` 记录不当作最终冻结验收。这是模拟生命周期，不是真机/生产队列证明。
- 分阶段 app/tests/Cloudflare 类型检查均 exit 0；root 冻结后执行的完整 verify/生产构建与最终独立审查结果记录在下方。
- 服务端阶段：opt-in durable Queue + 只读增量 observer、owner cancel-before-admit tombstone/启动 fence/物理 one-active、输入哈希幂等与七天正文到期已实施。专项 131/131，后续补充 54/54、最新 29/29（有重叠，不累计）；含真实 Miniflare/workerd + 仓库 Queue consumer、mock provider 的断连接续 1 项，provider=1/settle=1。SQL 只在本地 PGlite 验证。详细输出 `/tmp/studywam-background-server-targeted.log`。
- fixture 兼容：历史 diagramForbid 原回归只 mock 了 saveHistorySession，补 reserve 的 I/O fixture 以继续检验原 feature 逻辑；history 相关最新 24/24 通过。核心 fence/图片字节顺序仍由真实 IndexedDB 的独立测试覆盖。
- 发布核对阶段：两份只读 preflight/postflight 覆盖依赖、列、chat CHECK、物理 one-active、owner cancel / provider-start fence RPC、service-only ACL 与 RLS；root 在冻结 SQL 上独立执行 PGlite 17/17，真实退出 0。迁移 SHA256 `0217d17aadf47c085bcceaa2df1e0830d5f0100137b1e90b4d9f63081a034dbb`，脚本哈希及日志见 `verification/background-recovery/RELEASE.md`。没有连接生产。
- 独立审查阶段：补同账号导航后迟到 cancel ACK 的 mounted/session/navigation guard，以及 checkpoint 晚保存后的准确 Stop 提示。导航 probe 修正前 0/3、修正后 3/3；正式 5/5 回归、相关类型检查真实退出 0。详见 `verification/background-recovery-fix/`。先前 browser 通过轮次因这次源码修正已 superseded，留 `/tmp`，不混入最终 PR 图。
- 最终浏览器冻结轮次：完整实际 main.tsx/AppShell + synthetic auth/provider/Node Queue，12/12 × 1280/390/日夜/solve/chat/explain 与额外 offline/Stop/account 3 场景通过，真实退出 0。fixture 尾空格清理后再跑同矩阵，20 项 driver source hash 运行前后相同，root 最新54项验证输入也逐一匹配。最终24 PNG、12 probe、results、运行日志/退出码和源码冻结清单归档 `verification/background-recovery/`。只证明本地模拟生命周期；准入前保存时序、同账号迟ACK导航等由相应专项覆盖，真机与生产仍待授权验收。

- root 完整 verify 首轮真实退出 1：2478 tests / 2457 pass / 21 fail。[失败日志](verification/background-recovery/background-first-verify-failed.log) 保留。17 项 practice 与 1 项 redraw 旧夹具补真实历史保存及 durable 模拟；默认回合预期补 `wantsDurable:false`；另外两项等待实际图卡交付/IndexedDB 确认，保留冻结图形、元数据及计费次数断言。相关联合专项 19/19、93/93、默认契约 10/10 分别实际退出 0，组间有重叠，不累加。新增 practice 同 job 重连回归，不修改产品或共享模拟 helper。最终 browser 20 项运行源码 hash 仍匹配。
- 修正测试后重新冻结 54 项完整验证输入，root 终轮 `npm run verify` **实际退出 0：2479/2479**，四套 TypeScript 检查与生产构建均通过；`git diff --check` 退出 0。运行后 54 项哈希逐一匹配；[最终日志](verification/background-recovery/verify-final.log)、[实际结果与输入哈希](verification/background-recovery/verify-result.json) 单独保存。新增 practice 回归使总数比首轮多 1，不将重叠专项相加。
- 组合检查补充：提交前普通 working-tree diffcheck 未覆盖新增日志；从基线检查已提交内容发现原始 stdout 的行尾空白与 browser fixture 一处尾空格，实际 exit2。日志展示只清行尾 ASCII 空白，原字节保存为 `.log.raw.gz` 并记录原始/展示 SHA256；不更改计数或退出码。fixture 仅清一处尾空格后重新冻结，完整verify实际退出0（2479/2479、四套类型和构建），12+3 browser也实际退出0，最新54/20项输入哈希均匹配。基线和cached diffcheck补验退出0。原始日志索引见 `verification/background-recovery/RAW_LOGS.json`，前一次成功输出另存 `verify-before-fixture-cleanup.log.raw.gz`。
