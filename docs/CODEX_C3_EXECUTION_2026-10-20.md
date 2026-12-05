# C3 书本资料实施清单（2026-10-20）

依照AGENTS与CODEX_HANDOFF A，不跑verify/全量/构建/浏览器。仅本地实现和定向检查，线上每步需授权。不合并、不push main、不force、不创建worktree；父review后一次中文提交并push非main，父开PR。

## C3 书本资料

接远端codex/d1-2c-materials-wip；先审阅diff与失败源码断言，保留业务断言。PRAGMA foreign_keys=ON后回归任务点名study-domain测试；新增PG/sqlite对照资料契约覆盖任务列出的操作。只跑任务限定notebook-materials、notebook-material-recognition、scheduled-maintenance、study-domain文件和cloudflare/tests单项类型检查、diffcheck。更新D1计划§9第二段2c/ROADMAP；账号删除资料接线留C4的2e。

父已fetch WIP 0d468222，main与WIP merge-tree干净；C2完成后从WIP开新codex/c3-materials-contract分支并merge最新main（不包含C1/C2，保持D1 PR独立），不丢6文件既有实现。源码失败原因：lifecycle-review第21项仍找client.rpc，而真实materials.ts现调用store.rpc，仍应保留claim存在、早于bucket.delete及p_before:null/===true三项断言。rg旧client.rpc/材料函数引用后，仅任务指定文件中直接相关断言跟着改，不能删业务断言。

对照测试：新test/study-materials-d1.test.ts，PGlite加载supabase_notebook_materials.sql与所需最小账号/权益/备份fixture，D1加载0002–0006并开外键；对同场景比较去掉随机/时钟字段后的真实结果与持久状态。覆盖prepare重复/书本隔离/20份、reserve原件/pages/scan的路径/大小/2GiB与重复、finalize CAS/缺书本/废弃对象、rollback/claim/finish不删仍引用对象、删除/封禁/retention/墓碑/abandoned条件、move目标重复/额度/section、失权90天首次计时和恢复、账号sweep与Auth后迟到清扫、外键拒绝孤儿。发现实际WIP缺陷须修实现并保留回归。

测试文件严格展开任务范围：study-materials-d1、notebook-materials、notebook-materials-worker、notebook-materials-upload-race、notebook-materials-route、notebook-materials-pdf、notebook-materials-pdf-resource、notebook-materials-pdf-cancellation、notebook-materials-lifecycle-review、notebook-materials-integration、notebook-materials-deletion-bridge、notebook-material-recognition-sql、notebook-material-recognition-integration、notebook-material-recognition-engine、notebook-material-recognition-client、notebook-material-recognition-api、scheduled-maintenance、study-domain-notebooks、study-domain-store-contract、study-domain-conversations、study-domain-mcp、study-domain-selection（均test/*.test.ts）。只跑这些、typecheck:cloudflare、typecheck:tests、diffcheck；首轮失败只定向复跑。日志/tmp/studywam-c3-*.log。
