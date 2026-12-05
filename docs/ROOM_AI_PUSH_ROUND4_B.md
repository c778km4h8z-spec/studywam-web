# 房间 AI 通知第四轮 R4-B 实施记录

执行者：Codex 测试子 agent；起点 `feat/room-ai-push-notify` / `0549fcf6`。只改测试与 fixture；共享工作区，不回退其他执行者改动。按主 agent 指令不提交，由主 agent 串联本地提交；不推送、合并或部署。

- P2c：默认导入固定的 `test/fixtures/room-study-task-ports-2ac588cb.ts`，不再回退到当前实现。来源为 `origin/main` 提交 `2ac588cb2088edc6969a4026c28d5bdc0c5d7b9f`、源文件 `cloudflare/api/teammates/roundService.ts`、Git blob `762b81f75b538e5fef6507d945eaef52cbdb18f7`。逐字提取 `studyTaskPorts` 主体与必要 event/parsed，移除无关 R2 编排，显式要求注入 handlers。已用 `git show` 比对函数主体完全相同，新增固定 SHA-256 断言及旧轮询常量断言；证据见 `verification/round4/baseline-provenance.json`。所有旧轮询成本/时延测试均使用该独立旧端口。
- 新增 `test/fixtures/room-handler-chain.ts`：两侧实际运行 RoomCore、task ports、submit/status/worker handlers、roundOwner 缓存、cachedAccessDecision 与实际 admission RPC 调用、Queue consumer、权威终态投影；记录 claim/provider receipt/billing finalization/terminal RPC。模型假实现调用实际生命周期回调，其余替换为 Auth admin/PostgREST/RPC/Queue/DO 的外部传输 double。两侧 handlers 共用当前实现，**不是整个旧仓库的处理器快照**；不证明线上 SQL 并发或真实模型、reservation/扣费操作。
- P2d：旧答案为 `The answer`，新通知为 `New notification answer`；由独立 RoomCore 生成不同序号及 id（新房间从 seq 10 开始）。通知前断言新正文不存在；通知后重复注入两次实际终态 frame，断言正文恰好一次、thinking 消失、序号/id 不同。Vite `cacheDir` 指向 `/tmp/studywam-room-ai-push-vite`。
- 原有迟到瞬时读失败用例改为推进到持久化 alarm 再执行，适配 R4-A 的独立交付退避；重复通知不再绕开退避时间。

## 任务状态查询成本快照

以下每行都是一个房间、一次任务，模型 20 秒完成（inline 为立即完成）。N 仅为 WebSocket 客户端数。状态读/投影读为任务状态查询成本；其他读、直接写、RPC 分开披露，**不是总体数据库或应用负担**。直接写是 insert/update 语句调用次数，不包括 RPC 内部可能发生的写；SQL 本身由边界 double 实现。

|场景|N|状态读|投影读|其他任务表读|insert|update|RPC|
|---|---:|---:|---:|---:|---:|---:|---:|
|固定旧基线 inline + ignored backup|1|1|0|3|1|1|8|
|房间通知 inline + ignored backup|1|1|0|3|1|1|8|
|固定旧基线两秒轮询|1|11|0|2|1|1|7|
|房间通知外部执行完成|1|4|1|3|1|1|8|
|固定旧基线 inline + ignored backup|20|1|0|3|1|1|8|
|房间通知 inline + ignored backup|20|1|0|3|1|1|8|
|固定旧基线两秒轮询|20|11|0|2|1|1|7|
|房间通知外部执行完成|20|4|1|3|1|1|8|

数字由真实处理器链生成，并以硬编码快照断言锁定；JSON 在交付目录 `verification/round4/task-status-costs.json`。原有轻量状态 fixture 的重复通知场景为 4 状态读 + 2 投影读，单通知场景才为 4 + 1，不应混用。

## 红灯与绿灯

运行时源文件仍为 `0549fcf6` 上的未提交第四轮工作区；最终 head 由主 agent 在统一提交后记录。日志目录 `/home/box/work/studywam-room-push-2026-11-07/verification/round4`。

- 首先增加独立基线身份断言、新通知答案恰好一次断言，修复前运行 `node --experimental-strip-types --test --test-isolation=none --test-reporter=tap test/room-ai-push.test.ts`：退出码 1，19 tests / 17 pass / 2 fail。失败分别为基线等于当前实现、DOM 缺新正文；日志 `r4-b-red.log`。
- 修复并新增真实链与 provenance 后：`ROOM_AI_COSTS_OUT=/home/box/work/studywam-room-push-2026-11-07/verification/round4/task-status-costs.json ROOM_AI_LATENCY_OUT=/home/box/work/studywam-room-push-2026-11-07/verification/round4/latency.json node --experimental-strip-types --test --test-isolation=none --test-reporter=tap test/room-ai-push.test.ts`：退出码 0，21 tests / 21 pass / 0 fail；日志 `r4-b-green.log`。
- `git diff --check`：退出码 0。四套 typecheck 与最终组合测试由主 agent 统一运行。未运行完整 verify、构建、浏览器或全站截图。
