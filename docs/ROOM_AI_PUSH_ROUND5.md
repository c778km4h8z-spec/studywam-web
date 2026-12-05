# 房间 AI 通知第五轮清单

起点 feat/room-ai-push-notify / d26e40d4，PR336。只本地小步中文提交，不推送、开 PR、合并、部署；不改生产配置、计费、模型或密钥。执行者先读 AGENTS.md，不嵌套派活，不还原其他人的改动。

调查：roomState.ts 的 notice 分支追加 ai_pending，message/messages 分支均没有删除该提示；RoomView 将 state.notices 逐条渲染并附关闭按钮。roomCore 的 suspend 发 ai_pending，迟到成功 append 后仅广播 ai 状态，未发与该 turn 关联的提示终结帧。这是产品状态残留，mock 不得隐藏。

|批次|执行者|分支|文件所有权|
|---|---|---|---|
|R5-A|Codex 实现子 agent|当前分支|shared/multiplayerProtocol.ts、src/multiplayer/roomState.ts、cloudflare/api/multiplayer/roomCore.ts、test/room-ai-push.test.ts、必要 core/client 测试|
|R5-B|Codex 开发页子 agent|当前分支|dev/room-mock/*、src/copy/roomMock.ts、test/room-mock.test.ts、交付目录 acceptance/README.md|
|R5-C|Codex 主 agent|当前分支|审阅、ROADMAP、本清单、交付 REPORT/验证记录|

## R5-A

给未知 notice 和明确终结建立 turn 关联，收到成功或明确终态时清除对应未知提示及其关闭控件，保留其他 turn 提示和正在进行的 thinking；同时覆盖 hello 日志补发与离线错过终态。不得在 mock 或 RoomView 按答案存在隐藏。测试先红后绿，使用真实 RoomCore → 客户端 reducer → 挂载 RoomView 的路径验证耗尽、提示出现、迟到成功、提示和关闭控件消失、答案一次；包含通知重复、重连 hello 补取、明确失败/无正文终态、不误清其他 turn。

测试范围：node --experimental-strip-types --test test/room-ai-push.test.ts test/multiplayer-client.test.ts test/multiplayer-room-core.test.ts test/multiplayer-room-object.test.ts test/multiplayer-protocol.test.ts（实际存在的文件）；Vite cacheDir /tmp。禁止 verify、全 test/*、总 typecheck、构建、浏览器。保存红绿日志到交付目录 verification/round5；实施记录写独立 docs/ROOM_AI_PUSH_ROUND5_A.md。一次本地中文提交，禁止推送。

## R5-B

保留四场景，增加手动分阶段模式：发送、每次补查、耗尽、完成任务（不投递）、投递通知、逐次交付重试、刷新式 hello 恢复。时钟与 alarm 必须受按钮控制，不被真实时间自动越过；实时展示 stage、reads、通知、连接、真实 UI thinking/未知提示状态。新增迟到读取失败一次后恢复、持续失败至交付预算耗尽再 hello 恢复场景。继续复用真实产品组件，保留网络封锁、仅 dev 边界。新文案双语集中 copy。cacheDir /tmp。acceptance/README.md 写逐场景每阶段操作与预期，清楚区分页面刷新丢内存与模拟 hello 刷新保留内存。

测试范围：node --experimental-strip-types --test test/room-mock.test.ts test/i18n-copy.test.ts test/i18n-cjk-ratchet.test.ts。禁止 verify、全 test/*、总 typecheck、构建、浏览器。实施记录写 docs/ROOM_AI_PUSH_ROUND5_B.md；一次本地中文提交，禁止推送。

## 主审验收

审阅 diff 和实际状态链路；跑相关测试、四套独立 typecheck、git diff --check。不跑完整 verify、生产构建、浏览器驱动或截图。REPORT 修正仅两项失败在 main 同签名复现，浏览器只观测最终状态；第五轮列文件行证据、验证、风险、最终代码 HEAD 与最终文档提交。安卓共享 UI 下次打包生效，真机待验。

## 主审实施记录

- 已审阅产品协议、RoomCore、reducer、DOM回归和开发页边界。根因与修复证据见 [R5-A](ROOM_AI_PUSH_ROUND5_A.md)，手动场景与差异见 [R5-B](ROOM_AI_PUSH_ROUND5_B.md)。未通过mock隐藏产品提示。
- 红灯日志 A-red.log 在原代码上验证成功结果送达后 pending 仍1；绿灯含六种真实帧到挂载RoomView路径与不同turn隔离。仅JSDOM逻辑可见性，不代表浏览器paint或真机。
- 主审逐文件执行12份测试共225/225（room-ai-push 23、room-core 53、room-object 13、client 33、round 25、rooms 26、round-service 17、mock 10、copy 5、cjk 3、body-text-scale 4、polish 13），0失败/跳过。使用 node --experimental-strip-types --test --test-isolation=none --test-reporter=tap；三个Vite配置/harness缓存均位于/tmp。四套独立typecheck和diff检查退出0。
- 整合验证起点7c0959ef，期间手动模式预期文案/entry/docs收尾到49dca358；核心代码与测试不变。已对受影响mock/i18n三文件18项及四套typecheck在49dca358重新执行，重复测试不累加为新项。逐命令、日志哈希和绑定说明见交付 verification/round5/run-manifest.json。
- 代码HEAD `49dca358bdc01e47fd1978b00d1d3bbd1cdea42d`（tree `86dd9793c873639a8e39e8f25a1d13c3525b834c`）。提交：0361247e清单、0fd2acc0产品修复、7c0959ef手动mock、49dca358手动预期收尾；最终文档提交另记于外部REPORT，避免自引用。
- 普通git add仍受只读worktree索引限制；独立元数据/tmp/room-push-round5.git本地提交后导入原对象库local/room-ai-push-round5引用，并提供bundle。不覆盖原feat索引，不推送、合并或部署。
- acceptance/README.md已写逐阶段操作/reads/UI预期，REPORT限定仅2项历史失败在main同签名复现、浏览器仅观测最终状态。本轮未跑完整verify、全量测试、构建、浏览器驱动/截图、网页或安卓真机；安卓共享UI修复须下次打包生效。无迁移、生产配置、计费、模型、密钥或导航改动。
