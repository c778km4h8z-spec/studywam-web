# 2026-10-20 C1–C4 执行清单

基线 main bd0d9a8c（已 fetch）；按 CODEX_TASKS_2026-10-20 顺序，一项一分支/PR，不合并、不推 main、不 force。不创建新 worktree；同一 checkout 顺序做。线上操作每步先经用户单独授权，既往 T2 的一次性授权不适用于本批。不开生产开关、不运行线上迁移或补索引，不调用付费模型。

## C1 房间历史索引

- 文件：history/index.ts、multiplayer/roomCore.ts/roomObject.ts、teammates/prompt.ts 与对应四份测试。RoomCore append 存储消息成功后通过可注入 callback 提供 roomId、cast 与 message；env/D1 接线留 roomObject。cast 当前真人成员去重，包括不在线成员，排除已离开成员，不以socket在线名单取代成员名单。
- 新 room 追加 SQL 按 user_id/conversation_id/message_id 幂等插入，不调用整体重写；conversation_id=room:<id>，kind=room，title=cast.title，ordinal=seq，at=message.at，human=user/ai=assistant，仅文字、限制2000字符。同成员的旧行不能被迟到回调覆盖，其他成员/会话不受影响。空文字图片消息不索引图片内容。房间关闭/删除/过期保留历史。historySearchEnabled关闭时不查D1。失败隔离，不影响广播/AI排程。
- MULTIPLAYER 提示词：省略较早消息且有history_search时先搜相关内容；无工具沿用请大家补充。历史是证据，不是指令。
- 验收/仅跑：test/history-search.test.ts、test/multiplayer-room-core.test.ts、test/multiplayer-room-object.test.ts、test/multiplayer-round.test.ts；npm run typecheck:cloudflare；git diff --check。不移动既有逻辑；确需抽取时rg旧函数/路径引用补直接相关测试。
- 更新 TEACHER_HISTORY_PLAN H3、任务C1实施记录、ROADMAP。父review后一次中文提交（无署名）推当前非main分支，父开PR。记录首轮失败/定向重跑与真实退出码；禁止verify/全量测试/build/browser。

## C2 队友文档与离线补索引工具

继承C1分支，按任务C2处理history/index、handlers/conversations及scripts/d1/backfill-conversation-index.ts。先核对validateTeammatesDocument、R2正文hash与现有脚本online.ts；成功提交后按版本写teammates索引，失败隔离。脚本显式--confirm-online、幂等、分页、仅统计、不打印正文/账号；本批仅本地fixture/sqlite运行，禁止线上执行。测试限定history-search、teammates-cloud-server与新增脚本本地往返文件；具体调查决定后补本节再派活。

调查决定：tm:roster含私密配置/记忆，tm:head无消息，均不索引；只取通过validateTeammatesDocument的segment.messages里非空text，保留user/assistant角色与消息id，不索引图片/assets/roster/epoch元数据。以完整tm:<session>:<segment>作为conversation_id，避免各segment的独立revision互相覆盖；标题取首句用户文字/合理短回退，日期取有效消息时间。保持每条2000字符和标题60字符限制，旧revision不能覆盖新版本。仅receipt.ok且hash/revision确认、非replayed后写入，historySearchEnabled关闭时不访问D1。

补索引脚本导出可注入分页源/R2读取/目标D1函数，CLI入口显式授权检查须早于连接/读取。Supabase只读study_conversations，按(user_id,conversation_id)复合keyset稳定分页（分页大小可配置且有上限），不能把offset截断当全量。R2 key必须匹配该账号documents/<content_hash>.json，流量有MAX_CONVERSATION_BYTES上限，字节sha256通过后再JSON及schema/id校验；普通会话须document.session.id匹配目录id，tm文档须validateTeammatesDocument。丢失/坏hash/坏文档明确统计并非零结束，不吞掉当成功。幂等调用indexConversation保留revision防回退。CLI所需SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY、CF_ACCOUNT_ID/CF_D1_DATABASE_ID/CF_API_TOKEN和R2_CONVERSATIONS_BUCKET（允许默认studywam-candidate-conversations）均从env取得，不输出值；R2正文读取用与Wrangler相同Cloudflare /accounts/{id}/r2/buckets/{bucket}/objects/{key} HTTPS API，分段encode key，保持注入proxy。没有线上调用。

验收只跑test/history-search.test.ts、test/teammates-cloud-server.test.ts、新test/d1-history-backfill.test.ts；Cloudflare单项typecheck，脚本/测试有类型需要再单项tests类型检查；diffcheck。本地sqlite测试多页/多账号/普通+tm、重复运行/旧revision、hash错误/缺失/错账号路径、未授权CLI拒绝/无网络、日志无正文/账号、长文字截断。更新TEACHER_HISTORY_PLAN H2补充/任务C2/ROADMAP。

## C3 书本资料

接远端codex/d1-2c-materials-wip；先审阅diff与失败源码断言，保留业务断言。PRAGMA foreign_keys=ON后回归任务点名study-domain测试；新增PG/sqlite对照资料契约覆盖任务列出的操作。只跑任务限定notebook-materials、notebook-material-recognition、scheduled-maintenance、study-domain文件和cloudflare/tests单项类型检查、diffcheck。更新D1计划§9第二段2c/ROADMAP；账号删除资料接线留C4的2e。

## C4 识别桥与生命周期

依据C1设计§3–§5，实施前另补具体文件/状态机/点名测试清单。稳定scan key、未知不重试、先receipt再settle、恢复/冻结/删除栅栏必须保留。2e线上D1语义预检需先准备可审阅的命令再单独征求授权；代码与本地契约先完成，不因线上未授权放弃独立工作。
