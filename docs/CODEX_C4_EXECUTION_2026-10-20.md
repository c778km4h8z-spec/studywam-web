# C4 实施清单与审核边界

## 主线追加兼容检查（PR #150）

main `d801e281` 新增 `text_folded`。按 C1→C2→C4 顺序合入主线，各自更新原 PR；房间追加与队友/补索引均写入折叠列，保留主线 Unicode 检索与原有权限/幂等断言。C1 只跑 history-search、multiplayer-room-object 和 cloudflare 类型；C2 只跑 history-search、teammates-cloud-server、d1-history-backfill 和 cloudflare/tests 类型；C4 只跑 history-search、study-domain-lifecycle、memory lifecycle 和 cloudflare/tests 类型。修改 SQL 文件名时先 rg 全部旧名引用并跑命中的既有指定测试，不跑 verify。合并文档冲突保留双方记录，不强推，不合 PR，不做线上操作。C4 的账号 fence 迁移与主线 0011 不重号，改为 0012/0013 并同步文档/测试。

实施记录：C4 普通合入 C2 `f727b2a7`（含 C1、主线折叠检索），`history/index.ts` 与 `TEACHER_HISTORY_PLAN.md` 自动合并且保留两侧内容。旧迁移名搜索仅命中 `study-domain-lifecycle.test.ts`；历史 fence/记忆 fence 依次改为 `0012`/`0013`，该夹具先应用主线 `0011`。限定三文件测试 31/31、Cloudflare/tests 类型与 `git diff --check` 均通过，原始日志见 `/tmp/studywam-c4-unicode-merge-*.log`；没有运行 verify、构建、浏览器或线上迁移。

基线先继承C3完成分支，并由父合入C2完成分支（含C1），统一账号删除fence与房间追加索引。一项C4一个PR（包含2d、2e）；默认STUDY_RECORDS_STORE仍不设置，任何线上步骤每次单独问。参考[设计 e89616e2 的 §3–§5](https://github.com/c778km4h8z-spec/math-study-companion-6/blob/e89616e2/docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md)，不合并#103或其他PR。

2d 文件：新增d1/0007_notebook_material_recognition.sql，studyDomain/recognition.ts（RPC形状保持19函数/读方法）、supabase_notebook_material_recognition_billing_bridge.sql（仅scan账本wrapper/receipt），notebookStudy/recognition.ts/recognitionEngine.ts接选库，必要ai/deepseek-billing.js窄适配/或提供storeRPC桥不改计费数值。既有materialStore及notebookStore复用，不能再从Supabase读迁后material/page/job。默认路径零行为变化，readonly准入拒绝503，已接受receipt/费用/R2窄收尾可执行。

核心安全决定：call_generation与处理租约attempt_count分离，稳定key scan:<page>:<generation>，任何超时/新租约不得换key重调模型。每个跨库外部结果都能按原key读Supabase账本receipt权威；D1 billing_status只是确认投影。Supabase wrapper须同账本事务验证user/page/generation/key与不变输入ownership，不复制学习内容/余额。reserve未知先查原key，不能把缓存空当新预扣。authorize同key S provider_started后D1 CAS started-null且当前owner，只有首次成功CAS可返回true启动调用；响应丢失/标记后未发出的不可观测间隙保守unknown，绝不重新调用。record模型完整receipt先D1，再Srecord防退款，Ssettle，再D1确认，已付费可重试R2发布。started缺receipt永不超时release；明确调用前失败才release，同key对账。免费路径仍有D1持久一次性许可。恢复只重排queued未开始和provider_completed有receipt；unknown不自动跑。保留retryOnEmpty:false及原费率/权益/approval有效性。

2e 文件：studyDomain/lifecycle.ts、d1/0008_study_domain_lifecycle.sql（账号删除持久fence与必要保护）、supabase_study_domain_write_gate.sql、account-lifecycle.ts、handlers/account-status.ts、jobs/scheduled.ts、scripts/d1/{copy,verify,reverse}-study-domain.ts和共用引擎/在线连接，必要scripts/d1/study-domain-preflight.ts（默认离线/--confirm-online必需）。15学习表固定白名单（0002到0007），独立memory和history索引按原生命周期处理。R2字节不搬。

账号状态任务写“计数”，源码account-status实际是exportRecords读取study_records（没有现有count字段）；以选定BackupStore.pullPage/read status代替直接Supabase读，保持原导出响应shape/order/50页，不凭空添加字段，实施记录说明。账号删除/到期封禁先Supabase冻结身份和D1持久fence（区别于通用跨库锁），拒绝fence后的迟到学习写；先完成或保守拒绝未决scan/账务，再清R2/资料元数据，按外键子先父清D1所有学习store，Auth最后。旧未迁表时默认模式的清理须兼容缺表，不掩盖真实D1错误；d1模式缺schemafail closed。sweep标记无AuthFK必须保留/重设，Auth之后仍能清迟到对象。删除失败保留fence和可重试状态。

冻结gate：Worker readonly覆盖所有新学习域写，不忽略资料/识别/定时清理/MCP；旧Supabase直接service_role或旧RPC也必须在数据库trigger层被拦，不仅RLS/HTTP。学习域gate默认open保持旧功能；frozen时拒绝普通学习表DML，已接受识别receipt/账单收尾、身份删除与经限定迁移导入需要严格窄例外，不能让任意调用者用自定义session变量打开全表写。迁移工具只可固定白名单、受freeze状态限定的导入入口；不改billing/Auth/OAuth/其他域。不新增通用账号锁协调协议。

复制/核对/反向工具：CLI必须--confirm-online且明确冻结/排空准入，连接前检查；按主键复合cursor分页、每列保留主键/墓碑/微秒/JSONB/回执/已消耗复习授权和评分保护事实，不损坏id/unicode/numeric，D1独有revision有明确投影规则。固定15表父先子复制/子先父清理或幂等upsert；只发幂等写，不用HTTPadapter逐条batch当业务事务。不打印正文/账号/secret，仅表级统计/哈希差异数量，坏数据/未知/错误非0退出。预检在复制/切换/回滚前读两端pending识别/费用/资料pending/R2发布/清理/队列可观测状态；可观测不到的队列在途需明确operator排空证明，不能假装检查完整。unknown拒绝推进。反向必须防旧数据复活与授权重复使用，不允许仅保留旧库即宣称回滚。预检容量/参数上限另需线上授权，不执行线上脚本。

验证点名：2d原test/notebook-material-recognition-{sql,engine,integration,api}.test.ts、test/provider-token-billing.test.js、新test/notebook-material-recognition-cross-store.test.ts（逐外部断点响应丢失/无重复模型及账单、旧epoch、unknown、免费、readonly收尾）；可新增同域test/study-domain-recognition.test.ts覆盖真实PG/sqlite RPC语义。2e test/account-self-deletion.test.ts、test/account-lifecycle.test.js、test/account-deletion-sql.test.ts、test/scheduled-maintenance.test.ts、test/mcp-learning-write-gate.test.ts、新test/study-domain-migration.test.ts、新test/study-domain-old-rpc-gate.test.ts、新test/study-domain-lifecycle.test.ts；直接接线相关test/learning-memory-d1-lifecycle.test.ts、test/account-runtime-boundary.test.ts、test/notebook-materials-deletion-bridge.test.ts如断言依赖也须跑，先rg旧调用/路径。typecheck:cloudflare与typecheck:tests分别跑、diffcheck。不跑verify/npm test/全量/四套合跑/build/browser/任何线上操作/付费模型。

上线D1 changes与INSTEAD OF trigger预检：先完成可审阅脚本+本地验证，再父向用户展示实际命令/只用codex_c4_probe_*测试表/视图/触发器、清理和不碰应用数据的边界，单独请求本次执行。没授权不执行，不因预检未授权放弃代码/本地PR。线上预检与代码完成状态分开报告。

额外父review：Supabase usage_entitlements已有notebook_material_entitlement_changed触发器会同步写旧retention；全学习表frozen gate不能因此让续费/权益变更报错。gate迁移需在frozen/d1旧副本状态下让该“学习retention刷新”触发器跳过旧表写（D1准入/cron补算），open时保留原行为；测试明确冻结下变更权益成功且旧retention不写，不能扩大冻结billing表。JSONB迁移不得通过PostgREST普通JS number隐式损失大整数/高精度数字；若做不到无损，必须在写入前明确拒绝并报告，不静默比较两边已丢精度值为identical。

账号fence附加要求：房间DO可能仍持有注销成员的旧cast，注销后新的房间追加索引不能复活该账号的history。C4需把history索引的迟到写也纳入持久删除fence（清旧记录之外，INSERT本身同SQL检查fence，或等效数据库trigger）；第一段memory开关独立不代表账号删除可以忽略它。H2索引表可能未迁移，保证缺可选表不阻断原默认注销，而d1模式缺必需迁移仍failclosed；具体通过固定白名单、明确schema版本/可选表兼容策略实现，不能执行无授权线上DDL。测试要先fence+delete，再模拟旧cast/迟到indexConversation/indexRoomMessage和学习store写入，确认不能复活。
