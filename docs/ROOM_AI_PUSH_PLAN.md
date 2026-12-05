# 房间 AI 完成通知：第 1 阶段（2026-11-07）

## 调查与决定

基线 `origin/main` / `2ac588cb`，分支 `feat/room-ai-push-notify`。已读 AGENTS.md、CLAUDE.md、MULTIPLAYER_PLAN、DURABLE_DIRECT_STREAM_2026-10-22，调查 roomConnection、房间 handler/票据、RoomCore/Object/Client、roundService、study-jobs、Queue producer/consumer。

- 房间已有鉴权票据、按 roomId 分配的 DO、持久日志与 hello(after) 补发；无需另建客户端订阅或公开通知入口。刷新/休眠/重连沿用日志，不按客户端查询 Supabase。
- 常规任务在 alarm 内 inline 执行，已完成后读一次；高频查询来自被别的执行者持有/恢复中的 waitFor。保留 inline 路径，房间改为严格单次状态查询，不改变非房间队友回合行为。
- 每个 turn 在提交前持久化随机通知 capability，内部 Queue 消息附带 roomId/ownerId/capability，不能来自公开请求字段。执行器结束后读取最小任务状态一次，只有权威终态（含取消）才向 namespace 内路由发送 taskId/status/version；capability 作为鉴权材料，不进入 WebSocket、不带消息正文。接收端同时核对当前房间、任务、owner 与 capability。
- 接收后仅持久化待处理通知、安排 alarm；不能在通知 HTTP 中等待整条 AI 回合，避免重入/阻塞。任务已完成早于提交返回，也能被持久 turn 与随后的权威查询覆盖。重复版本不重复唤醒/读库/发消息。
- turn 持久化 submitted 标记、补查次数和下次时间；等待期间不重复 submit。正常路径 inline 完成一次查状态。外部完成由通知唤醒一次查状态。丢通知/临时错误用指数退避、有界次数兜底（覆盖既有 12 分钟任务预算），耗尽后停止自动数据库查询；未知不视为失败；归档原turn身份与上下文，由内部通知或重连hello触发单次补取，不能伪造成功或重新调用模型。
- 兼容部署前已存的 turn（无 capability/submitted 字段），关闭/清空/替换 turn 后旧通知无效。不修改模型、计费、SQL、生产开关、NOTION_TOKEN_KEY、PR321/261 或无关 DO 历史异常。

## 执行分工与验收清单

| 批次 | 执行者 | 分支 | 范围 |
|---|---|---|---|
| P1 | Codex 子 agent | feat/room-ai-push-notify | 实现与定向测试；仅本地提交 |
| P2 | Codex 主 agent | 同上 | diff 审核、类型检查、必要修补与 REPORT |

P1 所有权：`cloudflare/api/multiplayer/{roomCore,roomObject,roomClient}.ts`、新增房间通知 TS 模块、`cloudflare/api/teammates/roundService.ts`、`cloudflare/api/jobs/{consumer,legacy-runtime}.ts`、`cloudflare/api/types.ts`；测试 `test/room-ai-push.test.ts`、现有 multiplayer / Queue / round-service 相关测试；本文件实施记录。若调查发现需要额外生命周期接线，先向主 agent 说明，勿扩大到计费或共享请求协议。

验收：正常完成、失败/取消、断线/刷新后 hello 补发、完成/提交竞态、跨房间/错误 capability/移除与关闭、重复通知和消息幂等、持久退避次数和封顶。读写压力测试必须实际计数 mock Supabase 查询链与写操作，区分基线模型估算与可执行计数；1 房间 N 客户端不放大任务状态读。

每批定向：`node --experimental-strip-types --test test/room-ai-push.test.ts test/cloudflare-queue.test.ts test/teammate-round-service.test.ts test/multiplayer-room-core.test.ts test/multiplayer-room-object.test.ts test/multiplayer-rooms.test.ts test/multiplayer-client.test.ts test/multiplayer-round.test.ts`，加 rg 找到的源码约束测试。类型检查使用 `npm run typecheck:cloudflare`、`npm run typecheck:tests`，主 agent 跑其余两套（用户要求 typecheck）。每批 `git diff --check`。

禁止完整 verify、全量测试、构建、浏览器、真实模型/生产访问、读取密钥文件、push/PR/合并/部署。中文小步本地提交，不加署名行。

## 实施记录

## 第三轮调查与执行清单（2026-11-07）

用户本轮覆盖前述耗尽失败决定与推送流程：只本地提交，不推送 / 合并 / 部署，不碰生产、计费、模型、密钥；不跑完整 verify、构建或浏览器驱动。

调查基线 7c90eaa6：roomCore.ts:366–378 把未知 / 暂时错误转换为本地失败 response，383–403 经 finishRoomTurn 发 ai_failed 并清除 turn；256–262 因而拒绝迟到通知。没有在耗尽分支调用任务写入 / 退款。roundService.ts:189–201 调用既有 status；study-jobs.ts:1128、1130–1142、1151–1183 分别可能过期清理、恢复结算、13分钟无心跳时标记 needs_reconcile、15分钟未启动模型时标失败及恢复派发。study-job-recovery.ts:8–42 对15分钟无活动 needs_reconcile 才做独立过期写入，保留原账本。这些不是9次耗尽触发器，也不能声称 status 始终只读。

| 批次 | 执行者 | 分支 | 文件与验收 |
|---|---|---|---|
| R3-A | Codex 子 agent（中档） | feat/room-ai-push-notify | roomCore.ts、shared/multiplayerProtocol.ts、roomState.ts、RoomView.tsx、copy/multiplayer.ts、定向测试：停止自动查询，持久保留迟到交付身份与上下文，不再对未知状态声称失败；迟到通知仍校验原 capability / owner / room / 成员；结果只出现一次且 hello 可补发；新提问不能覆盖迟到结果。不得增加 Supabase 轮询 / 心跳写。 |
| R3-B | 同一执行者，顺序 | 同上 | 独立开发 Vite config / TS启动脚本、开发页与内存假服务、copy、package script、守卫测试、外部 acceptance/README.md：复用真实 RoomCore + RoomView / useRoom / RoomConnection，四场景可点、有可见预期；固定127.0.0.1端口，envFile:false，隔离真实网络 / 模型，生产默认入口无引用，显式dev守卫；不新增生产开关。 |
| R3-C | Codex 主 agent | 同上 | 审阅、四套 typecheck、REPORT第三轮、ROADMAP、必要收尾。 |

每批测试范围：room-ai-push、multiplayer-room-core、multiplayer-room-object、multiplayer-client、multiplayer-round、multiplayer-rooms、teammate-round-service、cloudflare-queue；B增加mock守卫与内存场景测试；文案加i18n-copy / i18n-cjk-ratchet。主审运行app / tests / cloudflare / symphony四套独立typecheck和git diff --check。移动 / 抽取时rg检索旧引用并保留业务断言。外部README写清手动操作、非生产与未做浏览器验收；不冒充全应用或安卓验收。

### P1 服务端（Codex，2026-11-07）

- 提交前持久化 turn capability、submitted 与补查计数；内部 Queue metadata 传递房间目标，消费者完成后仅一次最小状态投影，namespace 通知只含任务/终态/版本及 capability。DO 接收只持久化信号并设 alarm；终态读与日志广播由 alarm 执行，终态信号含乱序重投不会重复唤醒。
- 保留 inline，房间 ignored 不 follow；非房间行为保持。状态失败/丢通知按 5/10/20/40/80/160/240/240 秒补查，累计 13 分 15 秒，最多初查加 8 次恢复，封顶失败结束。普通等待不重投；不确定提交只有真实状态 404 证明不存在后才允许有界同 ID 重投，避免网络错误丢任务。
- 兼容旧 turn，关闭/清空/移除 owner 后旧信号失效。刷新 hello 仅读 DO 日志，不读任务表。
- 定向 8 文件首轮 172/172 通过；补齐 2 秒基线后新增通知文件 11/11 通过（此时共 173 项）；Cloudflare / tests typecheck 均通过。未运行完整 verify、构建、浏览器、生产/模型调用；既有客户端组件测试使用 envFile:false 的 Vite 测试容器。
- 压力实测使用真实 createStudyJobHandlers.status + Supabase 形状 select/insert/update 链：20 秒外部执行旧 2 秒路径 11 次状态读、ignored follow 21 次；新路径在 5/15 秒补查、20 秒通知后共 4 次状态读 + 1 次最小投影（重复 Queue 投递再加 1 投影，不重复 DO 状态读）。1 / 20 个客户端相同。正常 inline 原本一次状态读，新路径仍一次；延迟备份随后投递时会多一次最小投影。fixture 写次数均为创建 1 次 + 终态 1 次，未计真实模型、计费、provider 流水写。
- 差异：主 agent 审核批准随后补客户端 visibility/pageshow 唤醒；无 SQL/迁移、生产开关、公开协议、用户文案修改。安卓影响：服务端改动实时适用；客户端唤醒随后随 APK 打包生效，需真机休眠恢复验收。

### P1 审核修补：保留 owner 缓存（Codex，2026-11-07）

- RoomObject 继续按 owner 复用 ports，保留原用户查询和 admission 短缓存；Queue metadata 改用按 jobId 校验的内部 resolver，旧任务晚派发时不可能取到新任务 capability。hibernation 恢复时用持久 turn 重新接入目标。
- 新增实际 roundOwner / cachedAccessDecision 缓存计数回归：同 owner 两个任务只创建一次 ports、只读取一次用户与准入；两个 capability 不同，旧 taskId resolver 返回空。正常 inline 备份投递额外一次投影也有实测断言。
- 通知测试 12/12 通过；其余定向服务端文件一起复跑 145/145 通过，Cloudflare / tests typecheck 通过。未运行完整 verify。

### P1 客户端唤醒（Codex，2026-11-07）

- 经主 agent 审核扩充范围，修改 `src/multiplayer/roomConnection.ts` 与 `test/multiplayer-client.test.ts`：页面重新 visible 或从 BFCache 恢复时，即使旧 WebSocket 仍显示 OPEN，也用新票据重新连接并 `hello(after)` 补发。
- 用连接 generation 忽略旧异步票据及拒绝，旧 socket 事件/keepalive 不影响新连接；stop/removed 清理订阅且幂等，晚事件不会复活已退出房间。没有新增客户端任务状态轮询。
- 客户端 33/33 通过（新增 4 项覆盖静默假 OPEN、补发、异步票据竞态、stop/removed、默认页面事件及清理），加服务端 145/145，8 个核心文件合计 178 项。Cloudflare / tests typecheck 通过；其余两套由主 agent 最终审核执行。所有批次 `git diff --check` 通过。未跑完整 verify、构建、浏览器或全站截图。
- 安卓影响：客户端代码随下一次 APK 打包生效；未改会话、存储、第三方脚本或 CSP。网页/安卓真实休眠、断网恢复仍需真机验收；本地单测不代表真机通过。没有推送、PR、合并或部署。

### P2 主 agent 审核与最终验证（2026-11-07）

- 已审阅完整代码 diff、真实 Queue producer/consumer 接线、namespace 路由与 capability 校验、旧任务目标 resolver、submitted/404 恢复、终态信号去重及连接 generation 围栏。`git merge-tree --write-tree origin/main HEAD` 对用户指定基线 `2ac588cb` 无冲突。
- 主 agent 最终逐文件复跑 8 个核心文件 **178/178**，补充 15 个受共享 Queue / 任务执行影响的文件 **315/315**，共 **23 文件 493/493**；使用 `--test-isolation=none --test-reporter=tap`，避免本环境默认隔离模式只报告文件通过、无法核实子用例计数。结果清单与逐文件日志存入交付目录 `verification/`。
- 四套独立 `npm run typecheck:app`、`typecheck:tests`、`typecheck:cloudflare`、`typecheck:symphony` 全部退出 0；全批 `git diff --check` 通过。未跑完整 verify、构建、浏览器或真机，没有生产访问、真实模型调用、推送、PR、合并或部署。
- 本地提交：调查 `fa678a5e`；服务端 `db87d291`；缓存修补 `77676fe9`；客户端 `922103ae`。原工作区 `.git` 指向沙箱只读目录，提交保存在交付目录的独立 Git 元数据并提供 bundle；源码文件仍在 `/workspace/room-push`。报告为 `/home/box/work/studywam-room-push-2026-11-07/REPORT.md`，说明导入方法、测量边界与风险。

## 第二轮调查与执行清单（2026-11-07）

用户要求在当前分支本地小步提交；覆盖前述禁止浏览器条款，仅在已有 Playwright 可离线运行时授权相关浏览器测试。禁止 push / PR / 合并 / 部署、真实模型及收费调用，禁止修改生产配置、密钥、PR321/261。

| 批次 | 执行者 | 分支 | 文件 / 验收 |
|---|---|---|---|
| R2-A | Codex 子 agent | feat/room-ai-push-notify | consumer.ts、room-ai-push.test.ts；ignored 备份不投影、不通知；inline 查询/暂停/写入严格等于旧基线，保留实际完成通知与鉴权矩阵 |
| R2-B | Codex 子 agent | 同上（顺序） | room-ai-push.test.ts、必要的房间恢复模块；九次耗尽后 turn 清除、AI 结束、重连与下次操作可用；模拟旧 2 秒与通知完成→客户端可见时间 |
| R2-C | Codex 主 agent | 同上 | 审核、四套 typecheck、REPORT 第二轮、verification/round2/ 证据、ROADMAP |

调查：claim_study_reply_job 在任务 succeeded / failed 时返回空，worker 将其映射为 ignored。消费者目前对 ignored 仍投影，造成普通 inline 备份额外读取。只对 ignored 跳过投影/通知：未发生执行不推断终态，仍由执行者通知或持久补查发现取消、终态及通知丢失；不改变执行、结算或 SQL。真实完成的 4 次状态读暂保留：t=0 确认 inline/held 结果；t=5、15 为丢通知容错；t=20 通知后带 owner 条件读取权威答案。最小投影用于区分真实终态/取消，先保持，避免把 worker 返回码当持久结果。

每批测试：room-ai-push、cloudflare-queue；R2-B 加 multiplayer-room-core / object / client / round / rooms、teammate-round-service。主审按引用搜索补测共享执行链；四套独立 typecheck。均须 git diff --check，不跑 verify、全量测试或构建。子 agent 不嵌套派活，不推送、不另开 PR；用户本次指令优先于默认推送流程。实施记录追加本节后。

### R2-A 实施记录（续跑，2026-11-07）

- 保留中断前改动并审阅：ignored 消费不再投影或通知；真实执行仍读权威投影并经原房间 / 任务 / owner / capability 鉴权。没有改变任务执行、状态 handler、写库或等待。
- 使用 `git show origin/main:cloudflare/api/teammates/roundService.ts` 生成同目录临时模块，`ROOM_AI_BASELINE_MODULE` 对照实际旧实现：13/13（inline 计数严格等于基线），Queue 7/7；`git diff --check` 通过。证据 `verification/round2/inline-baseline.log`、`cloudflare-queue.log`。无完整 verify、推送或生产调用。
- 原独立 Git 中 `f88ce12e` 的清单已完整保留在本提交；此次直接提交工作区 Git，无重置或丢弃原对象。

### R2-B 主审与恢复 / 延迟验证（2026-11-07）

- 主审独立发现离线跨补查封顶会错过 ai:null；旧客户端保存 thinking，hello 只补消息，可能永远思考。hello 现在先发送当前持久 turn 的 ai 状态快照（有 turn 恢复 speaker / owner，无 turn 清空），再按原顺序补消息 / memory，只多一次 DO 读取，不读 Supabase。
- 测试覆盖活跃 hello、初查 +8 次恢复耗尽、turn / round 清除、明确失败 notice、下一 alarm 清除思考、旧通知拒绝、重连纠正旧 thinking、下一 say 成功；提交和 worker 次数都严格计数，恢复不重复模型调用。
- 20 秒后台的 t=0 / 5 / 15 / 完成后共 4 状态读 +1 投影逐项审计后保留：前两次补查保障丢通知恢复，投影确认终态 / 取消，最终状态读取得带 owner 条件的权威答案；不通过携带答案的内部通知或侵入共享结算协议省读。重复真实完成投递为4+2；ignored备份为0投影。
- 非生产 fake-clock 终态相位 20000 / 20001 / 21000 / 21999ms：实际旧 2 秒等待分别 0 /1999 /1000 /1ms，新通知同步 fixture 为0ms。RoomView + JSDOM 验证答案出现和思考消失；不包含真实网络、alarm延迟或paint。首字时间未改、未测，整体时间只报告模拟值。结构化结果与复现说明在交付目录 `verification/round2/latency.json` 与 REPORT 第二轮。
- 浏览器检查：仓库登录 smoke 依赖账号和线上；共享 playwright-core 可以解析，但本地 Chrome / Chromium 启动分别因 setsockopt / shutdown EPERM 退出，故无法离线运行相关浏览器测试，保留失败日志，不声称浏览器或真机通过。

### R2-C 最终验证与提交位置（2026-11-07）

- 主审最终相关23文件497/497（核心8文件182项、共享执行链15文件315项）；最终 origin/main 实际模块对照 + 通知16/16，hello修改后另复跑core/object58/58，不把重复运行叠加计数。四套独立 app / tests / cloudflare / symphony typecheck 全部退出0；最终测试类型问题已修正并重跑，git diff --check通过。未跑完整verify、构建、真实模型、浏览器或真机。
- 本地提交A `317ce732`、B `3e7f85a0`，保留原独立Git的清单 `f88ce12e` 为祖先。主Git可写但worktree元数据目录仍单独ro挂载，普通git add失败；以临时index / commit-tree把提交直接写入原仓库对象库，保存在本地恢复分支 `local/room-ai-push-round2`。未改原分支 / 索引，以免制造过期index；当前工作区仍显示改动，需挂载修复后导入。详见 REPORT 第二轮和 verification/round2/git-mounts.txt。
- 未push、更新PR、合并或部署；无迁移、计费、模型、密钥、生产配置、PR321/261改动。报告与证据：`/home/box/work/studywam-room-push-2026-11-07/REPORT.md`、`verification/round2/`。

### R3-A 实施记录（2026-11-07）

- 9次补查耗尽后持久归档原回合身份与上下文，清除当前思考并显示双语未知提示；不再把未知当失败。归档由经room / task / owner / capability / 当前成员校验的内部通知，或重连hello的单次补取唤醒，单次读取权威结果，复用finishRoomTurn、日志、memory和hello补发。归档读取短暂失败立即停放、允许相同通知重投，不再开启自动补查。
- 迟到答案不覆盖pending或已启动的新round；完成后恢复当前思考快照。关闭、移除owner、清空/purge删除归档。普通新任务与既有status/计费/模型规则不变。
- 定向 room-ai-push、multiplayer-room-core、multiplayer-room-object、i18n-copy、i18n-cjk-ratchet **84/84**；Cloudflare单独typecheck通过，git diff --check通过。未跑完整verify、构建、浏览器或真机。
- 差异与限制：真实status既有13分钟needs_reconcile写与恢复dispatch RPC仍可能发生，测试明确保留而非声称status只读；没有新增任务failed写、退款、Supabase心跳或轮询。耗尽后若通知丢失，归档仅在用户重连hello时单次补取，不会自行查询；真实任务的15分钟孤儿清理与结算仍遵循共享规则。安卓影响：新增提示随下次APK打包生效，服务端交付适用于现有客户端；尚未真机验收。本轮仅本地提交。

### R3-A 补充：通知遗失后的用户触发补取（2026-11-07）

- hello对仍有有效成员的归档排入一次alarm；多个hello在待读取期间去重。socket handler只读写DO，不直接查询任务。读不到真实终态即重新停放，不自动补查；真实结果沿日志进入房间。新增耗尽→完成但通知遗失→重复hello→仅一次状态读与一条答案的回归。
- room-ai-push连同下述B、i18n-copy、i18n-cjk-ratchet合计 **33/33**（19+6+8）；tests单独typecheck和git diff --check通过。未跑完整verify。安卓影响与R3-A相同，仍需随APK更新及真机验证。

### R3-B 实施记录（2026-11-07）

- 新增独立 `npm run dev:room-mock`，固定127.0.0.1:4176 strictPort；专用config拒绝build与普通模式，envFile:false / envDir:false / envPrefix:[]，Supabase值显式置空。普通生产入口无引用，未更改生产配置。
- 页面复用真实RoomCore、RoomView、useRoom、RoomConnection、真实CSS；开发边界只替换内存任务/fetch/socket、权益与语音/服务端workerClient。真实网络由allowlist、拒绝桩与专用开发CSP封闭。四个可点场景有双语预期、进度、状态读/假任务/通知/连接观察值；迟到场景1秒=1分钟，13.25秒耗尽、15秒交付。
- mock守卫及真实内存场景 **6/6**，包含真实resolveConfig构建入口拒绝、继承VITE sentinel不暴露、正常生产入口无引用、真实view/entry模块变换、四场景交付与去重。最终tests单独typecheck通过，git diff --check通过。测试容器明确禁用watch和dependency optimizer，实际开发配置保留React/Katex浏览器依赖预打包。
- 外部手动说明：`/home/box/work/studywam-room-push-2026-11-07/acceptance/README.md`。当前沙箱实际启动报listen EPERM，需允许本地服务的桌面终端运行；未运行浏览器驱动、截图、全应用或安卓验收。未跑完整verify、生产构建、真实服务/模型调用。安卓影响：本批开发页不进入APK或生产入口；真实客户端提示按A批随下次APK更新。

### R3-C 主审与交付（2026-11-07）

- 主agent审阅归档/通知鉴权、hello用户事件单次补取、暂时读取失败停放、新回合保留及close/evict/purge围栏；确认开发页实际加载RoomView、useRoom、RoomConnection、RoomCore和所需CSS，开发配置环境变量与网络边界均隔离。真实Vite构建配置解析会拒绝mock入口，未执行生产构建。
- 最终13个相关文件 **216/216**：8个核心房间/Queue/round-service文件185项，mock6项，i18n8项，源码约束17项。app / tests / cloudflare / symphony四套独立typecheck退出0，tests包含开发夹具且最终修改后复查通过；git diff --check通过。未跑完整verify、全量测试、生产构建或浏览器/真机。
- 本地提交A `91aed13b`、A2 `968701f5`、B `74092d87`；worktree元数据仍只读，提交保存在原对象库本地恢复分支 `local/room-ai-push-round3`，未改原feat分支/索引。报告第三轮、原始逐行证据、逐文件TAP与启动失败日志在 `/home/box/work/studywam-room-push-2026-11-07/`。当前沙箱listen EPERM，不能宣称页面已可访问，手动启动说明见acceptance/README.md。
- 没有推送、合并、部署，未改生产、计费、模型、密钥或NOTION_TOKEN_KEY；没有迁移依赖。网页/安卓真实断网、休眠恢复及视觉验收仍待执行。

## 第四轮主审与验证（2026-11-07）

详见 [第四轮清单](ROOM_AI_PUSH_ROUND4.md)、[R4-A](ROOM_AI_PUSH_ROUND4_A.md)、[R4-B](ROOM_AI_PUSH_ROUND4_B.md)。P1和4项P2均先补失败断言再修复，额外修复终态与404外部await竞态不得重投。终态交付1/2/5/10秒独立预算持久化，耗尽保留身份并提示刷新；404归结果未知，调度统一取最早时间；固定旧ports基线与逐N处理器链计数，DOM新旧正文/身份区分。

主agent逐文件定向16文件278/278（8核心195，mock6，i18n8，源码约束17，共享补测52），无失败或跳过；app/tests/cloudflare/symphony四套独立typecheck与diff检查均退出0。验证代码提交 `aa8d48862a30e707da7649eb00b9f4fa2146a430`，原feat仍0549fcf6，worktree元数据EROFS，以临时index/commit-tree保存原对象库本地恢复分支 `local/room-ai-push-round4`。最终文档提交另列REPORT，不与代码验证head混用。

REPORT第四轮与 `verification/round4/run-manifest.json` 包含各命令/退出码/源码tree和日志摘要；已修正耗尽失败/拒绝迟到答案旧说法，撤回158、明确159/182/497/216历史分组与绑定限制。任务状态查询成本只涵盖所列外部调用，RPC内部SQL、计费模型、取票认证与总体负担不在结论内。Android影响：提示随下次APK，服务端两端共用；网页/安卓真机仍待验收。未跑完整verify、全量测试、构建、浏览器或真机；未推送、合并、部署或改动生产/模型/计费/密钥。
