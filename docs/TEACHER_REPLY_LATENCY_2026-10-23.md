# 老师/同学回复等待时间优化（2026-10-23）

Albert 反馈：主页进入思考已明显变快，但老师回复仍等得久。本次分两个 PR：PR A 去掉服务端多余等待，PR B（叠在 A 上）让回复逐字流式出现，默认关闭。

## 各模式路径（改前）

| 模式 | 入口 | 改前路径 |
| --- | --- | --- |
| 老师 / 同学 / 群聊 | `TeammateChat` → POST `/api/teammate-rounds` | Queue `teammate_round` → `runRoundStep` 提交回复任务 → 第二次 Queue（`study_reply`，批量等待约 1 秒）→ 本步只查一次状态，未完成就 2 秒后重新入队 → 浏览器每 2 秒读一次，回复整段出现。群聊每位发言人之间再走一次 Queue。 |
| 联机 | `MultiplayerRoom` DO alarm → `RoomCore` | `ai.submit` → 第二次 Queue → 每 2 秒查状态（30 秒一片）→ WebSocket 广播整段回复。 |

## PR A 实施记录

- `roundService.studyTaskPorts`：默认处理器带 `worker`，提交后在本步（Queue 步骤或 DO alarm）内直接调用 worker 执行任务并等待；Queue 消息改为 15 秒延迟的兜底。worker 的原子 claim 保证只执行一次；内联失败或超过 12.5 分钟则回到原来的查状态 + 2 秒重试。
- `runTeammateRoundStep`：一次 Queue 调用内连续执行下一位发言人（开始新一步前已用时不超过 2 分钟、最多 8 步），2 + 12.5 分钟在 15 分钟墙钟内；超出后交回 Queue。
- 准入预检（`studyAccessDecision`）按 owner+mode 缓存 60 秒，只缓存通过结果；worker 自身准入仍逐任务检查和计费。owner 读取在一轮内复用同一处理器。
- 浏览器 `follow()`：变化后 20 秒内每 0.5 秒读一次，60 秒内每 1 秒，之后回到 2 秒；未变化的轮次不重复合并。
- 计时日志：`[teammate-round] submitted`（handleMs）、`step_start`（距创建/更新的毫秒数）、`step_done`、`[teammate-task] inline_run`。只记 id 和毫秒，不记内容。
- 联机通过同一个 `studyTaskPorts` 默认处理器自动获得内联执行和准入缓存，无需改 DO。

### 验证

- 定向：cloudflare-queue、teammate-round-service、live-round、teammate-round-runner、teammate-rounds-handler、multiplayer-room-object、teammate-server-round-client、teammates-group、study-durable-direct-stream、study-admission-jobs、study-reply-jobs 全部通过。
- `npm run typecheck`（app/tests/cloudflare/symphony）通过；`git diff --check` 通过。
- `npm test`：4254 项 2 项失败，均为 main 上已有：`cloud-backup-cas-sql`（依赖机器时区，TZ=UTC 下通过）、`mcp-widgets-build`（main 同样失败）。

## PR B 实施记录（叠在 PR A 上，先合 #166）

开关 `STUDY_TEAMMATE_STREAM_ENABLED`，默认关闭；不设或不为 `"1"` 时行为与 PR A 完全相同。

- `createStudyJobHandlers` 新增 `durableStream` 选项：调用方用自己的开关决定是否接纳 `durable_stream` 任务，默认仍取主页的 `STUDY_DURABLE_STREAM_ENABLED`。
- `roundPorts`：开关打开时，回复任务带 `stream: true` 提交，成为可直连流式的持久任务（`durable_stream`）。联机房间不变。
- `studyTaskPorts({ stream })`：提交后先等 1.5 秒（`STREAM_CLAIM_GRACE_MS`），让打开的聊天通过 `/api/study-reply-stream` 认领并执行；没人认领就照 PR A 在本步内执行。如果 worker 回 `ignored`（任务已被浏览器或兜底执行），本步每 1 秒查一次状态跟到结束（上限同内联 12.5 分钟），不再“查一次就重新入队”。
- GET `/api/teammate-rounds?id=` 在开关打开时多返回 `stream: true`（放在外层，轮次结构不变）。
- 浏览器：`src/ai/studyJobReplyStream.ts` 按 jobId 连接直连流，并用教学回复投影器投影；任务尚未提交时（404）每 0.4 秒重试，最多 15 次，其它错误只结束预览。`src/teammates/serverRoundStream.ts` 记住轮次是否流式，找出正在发言的回合。`TeammateChat.follow()` 在发言人换人时切换流，预览用 `previewSpeaker` 显示，轮次结束时关闭。最终回复仍由轮次合并写入，预览只是显示。
- 多人轮次（群聊）：每位发言人的回合各自有 jobId，逐个流式。

### 风险

- 浏览器认领的任务在 HTTP `waitUntil` 中执行，用户中途离开可能被截断；之后要靠持久任务的过期回收（约 13 分钟）重跑。与 #164 主页直连流同样的已接受风险，开关默认关闭。
- 每个回合多一个 1.5 秒的认领等待（只在开关打开时）。浏览器没打开时这 1.5 秒是纯等待。

### 验证

- 新增/更新测试：study-durable-direct-stream（`durableStream` 选项）、teammate-round-service（开关开/关的提交体、等待认领后内联、`ignored` 后跟随）、teammate-rounds-handler（GET 的 `stream`）、teammate-server-round-stream（流式重试、投影、开关记录）。
- `npm run typecheck` 通过；`git diff --check` 通过。
- `npm test`：4263 项 2 项失败，与 PR A 相同，均为 main 上已有（`cloud-backup-cas-sql` 时区相关、`mcp-widgets-build`）。
