# 第四轮 R4-A 实施记录

执行者：Codex 后端子 agent；起点 `feat/room-ai-push-notify` / `0549fcf6`。共享工作区，仅修改所认领文件；因原工作区 Git index 为只读，按主 agent 指示不提交，由主 agent 收集到本地恢复分支，不推送、不合并、不部署。

## 实现

- `cloudflare/api/multiplayer/roomCore.ts`：保留终态 `notificationVersion`、任务与 capability 身份；使用独立持久 `deliveryChecks`，终态投影读取瞬时失败后按 1 / 2 / 5 / 10 秒最多四次重试，不受先前八次任务状态补查耗尽影响。
- 终态交付预算耗尽仍保留 `late:` 待交付记录，停止自动读取并提示刷新。重连 `hello` 对已知终态重置一次有界交付预算；尚未知终态的归档任务只允许一次 hello 补取，不恢复无限后台查询。重复终态通知仍幂等。
- 已确认 submit 的 404 走未知结果停放：不发 `ai_failed`，不重发模型；已收到终态的晚任务也保留身份并可 hello 恢复。
- 统一 `idle` 调度比较当前可运行 round、可启动 pending、late 通知/补查、过期时间；不能因 future late 推迟当前工作，也不能因 active 外部 await 的后续恢复调度覆盖已到来的 late 通知。active turn 等待未来时间时，pending 不触发空转。
- `src/copy/multiplayer.ts` 中文和英文都补充“刷新获取结果”恢复入口；交付目录 `acceptance/README.md` 同步新的独立重试、耗尽与 hello 行为。
- 没有新增 Supabase 轮询心跳写、模型调用路径、生产配置、计费或密钥修改。安卓影响：共用房间提示会在下次 APK 打包后生效，本轮没有安卓真机验收；没有发布。

## 回归与验证证据

日志目录：`/home/box/work/studywam-room-push-2026-11-07/verification/round4/`。

|阶段|命令|结果|日志|
|---|---|---|---|
|先写断言，原实现红灯|`node --experimental-strip-types --test --test-isolation=none test/multiplayer-room-core.test.ts`|退出码 1，45 通过、5 失败|`core-red.log`|
|追加已知终态 late 404 红灯|`node --experimental-strip-types --test --test-isolation=none --test-name-pattern='404 on a confirmed terminal late' /tmp/room-round4-red.test.ts`|退出码 1，0 通过、1 失败|`late-404-red.log`|
|修复后定向组|`node --experimental-strip-types --test --test-isolation=none test/multiplayer-room-core.test.ts test/multiplayer-room-object.test.ts test/teammate-round-service.test.ts test/room-mock.test.ts test/i18n-copy.test.ts`|退出码 0，94 通过、0 失败|`backend-green.log`|
|差异检查|`git diff --check`|退出码 0|主 agent 最终合并验证再留统一证据|

新增八项 core 回归：晚终态读取失败后无新通知自动交付并经历 core 重建；独立预算有界且 hello 后再次失败仍继续新预算；确认提交后 404；外部 await 期间归档通知抢占未来恢复；future late 不推迟可运行 round；已知终态 late 404 保留身份并可刷新恢复；submit 回执丢失时终态通知仍能证明存在，404 后 hello 不得重投。交付测试预置旧任务状态恢复计数已耗尽，并断言精确读取次数、单次答案与 submit 次数。

`late-404-red.log` 使用 `git show 0549fcf6:cloudflare/api/multiplayer/roomCore.ts` 导出的只读语义副本，临时模块只把相对 import 改成绝对路径，并补充仅供其他跳过测试引用的 delivery 常量；运行时仍为原 404 逻辑，未替换或回退工作区代码。失败断言明确为缺少待交付身份。

此环境默认隔离子进程的 `node --test` 只报整文件失败，没有断言明细；`--test-isolation=none` 给出正常测试计数与明细。没有运行完整 verify、构建、浏览器驱动或截图；四套类型检查由主 agent 统一执行。最终代码 head 由主 agent 在总 REPORT 记录。

主审追加防重投断言先在当前修复版失败：`node --experimental-strip-types --test --test-isolation=none --test-name-pattern='a terminal notification fences' test/multiplayer-room-core.test.ts`，退出码 1，0 通过、1 失败，日志 `lost-receipt-red.log`。随后将终态通知本身也作为任务存在的证明，只有既无回执又无终态的权威 404 才允许重新 dispatch。

额外覆盖终态通知恰在 404 状态读取外部 await 期间到达：先跑 `--test-name-pattern='a terminal notification arriving'`，退出码 1，日志 `racing-receipt-red.log`。修复通过权威重读和 persistTurn 的终态防重投栅栏保留模型任务身份；最终同组 94 通过、0 失败。
