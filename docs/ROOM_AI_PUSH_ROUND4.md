# 房间 AI 通知第四轮修复清单

起点：`feat/room-ai-push-notify` / `0549fcf6`，PR336；仅本地提交，不推送、合并、部署。依据 codex-review 最后一段 P1 + 4 P2；CQO 审计只读。

|批次|执行者|分支|所有权|
|---|---|---|---|
|R4-A|Codex 后端子 agent|当前分支|roomCore、定向 core 回归测试、必要双语提示、acceptance/README.md|
|R4-B|Codex 测试子 agent|当前分支|test/room-ai-push.test.ts、test/fixtures、成本数值证据|
|R4-C|Codex 主 agent|当前分支|审阅、四套类型检查、ROADMAP/计划/REPORT/验证清单|

## R4-A：交付与调度

只读 roomCore、roomObject、roundService 及其对应测试、shared 协议/双语 notice、dev room-mock 相关文件。先增加能在原代码失败的断言并保存失败日志，再修复。

- P1：未收到终态的补查与收到终态后的交付读取分开；后者持久保存身份与待交付状态，独立有界退避。耗尽后明确提示可刷新重连 hello 重取，不做 Supabase 心跳写、不重提模型。
- P2a：提交确认后的 404 仅表示结果未知，保留身份，不发 ai_failed、不重新 submit。
- P2b：所有 alarm 调度统一取当前 turn、pending、归档可运行任务与通知的最早时间；回归必须覆盖外部 await 期间旧任务通知。
- dev:room-mock 耗尽可见预期同步 acceptance/README.md。
- 验收：瞬时读失败后自行交付；重建 core 后继续；交付重试有界并可 hello 恢复；404 不误报；竞态不推迟通知；旧鉴权/幂等仍成立。
- 定向命令：node --experimental-strip-types --test test/multiplayer-room-core.test.ts test/multiplayer-room-object.test.ts test/teammate-round-service.test.ts test/room-mock.test.ts；新增测试需纳入。禁止 verify、全 test/*、总 typecheck、构建、浏览器。记录日志到交付目录 verification/round4，实施记录写本文件 R4-A。

## R4-B：独立基线与可见答案

只读 test/room-ai-push.test.ts、roundService、jobs handlers/consumer 及这些模块对应测试。先写失败断言再修复。

- P2c：默认不得自比；优先固定 2ac588cb 旧模块 fixture（注明来源与哈希）；无法覆盖真实链路时明确 skip 及范围。尽量真实 submit/worker/鉴权/claim/RPC/状态/投影链路，只替换模型和外部传输；无法做到须明确未证明范围。
- P2d：旧答案、新通知答案各用独立正文和序号，新答案注入前不存在、注入后恰好一次，并保持身份和 thinking 断言。
- Vite cacheDir 指向 /tmp 可写目录。
- 输出 N=1/20 各场景的状态读/投影读/任务写/RPC 数值 JSON，口径仅“任务状态查询成本”，不得声称总体成本。
- 定向命令：node --experimental-strip-types --test test/room-ai-push.test.ts；禁止 verify、全 test/*、总 typecheck、构建、浏览器。日志放 verification/round4，实施记录写本文件 R4-B。

两个子任务文件不重叠，共享当前工作区，禁止还原他人修改，不嵌套派活。各自只 stage 自己的文件，小步中文提交、不加署名，不推送。主 agent 审核并跑相关测试、四套独立 typecheck、diff check 后记录最终代码 head；报告提交本身另列，避免自引用 hash。

## R4-A 实施记录

见 [R4-A 实施记录](ROOM_AI_PUSH_ROUND4_A.md)。

## R4-B 实施记录

见 [R4-B 实施记录](ROOM_AI_PUSH_ROUND4_B.md)。

## 本地提交限制

普通 git add 实测无法建立 `/workspace/studywam/.git/worktrees/room-push/index.lock`（EROFS）。采用 `/tmp/room-ai-round4.index` 加 commit-tree 在原对象库保存中文小步提交，引用 `local/room-ai-push-round4`；原 feat 分支与只读索引不修改。没有推送、合并或部署。最终验证绑定恢复分支代码提交及 tree，详情见 REPORT 第四轮。
