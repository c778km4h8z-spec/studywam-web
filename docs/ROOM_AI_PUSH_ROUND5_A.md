# R5-A 实施记录（2026-11-07）

执行者：Codex 产品修复子 agent；分支 `feat/room-ai-push-notify`，起点 `d26e40d4`。只本地提交；未推送、开 PR、合并或部署。

起点证据（均为 d26e40d4 的行号）：`src/multiplayer/roomState.ts:43–44` 的 messages/message 只处理消息和按 speaker 清思考，`:52` 把 notice 追加；`cloudflare/api/multiplayer/roomCore.ts:364` 发未知提示，`:439–453` 迟到终态缺少关联 turn 的提示终结帧；`src/multiplayer/RoomView.tsx:235–236` 渲染提示及 ×。× 调用 dismiss，仅关闭提示，不取消模型任务。

产品修改：AI 日志消息、thinking 和未知 notice 统一附可选 `turnId`（当前 job UUID）；迟到成功/明确失败/无正文终态广播 `ai_finished`；reducer 只删除该 turn 的 `ai_pending`，不误删别的 turn 或同 speaker 新 thinking。消息与日志补发同样按 turn 清除。hello 恢复 active turn 并发送当前 socket owner 的未决归档 turn ID 权威快照；已错过无正文终态时不需要永久保存全部终态记录，快照可清旧 pending。仍未决的提示保留，原有 hello 单次补取机制不变。重复 pending 帧去重。

最终修复证据：`shared/multiplayerProtocol.ts:33,59–65` 定义关联字段和终态/快照；`src/multiplayer/roomState.ts:31–36,48–61` 消息/补发/终态/快照清除；`cloudflare/api/multiplayer/roomCore.ts:185–197,367,389,443–454` 真实发帧路径。未修改 RoomView 或 mock 来隐藏残留。

回归：`test/room-ai-push.test.ts:614` 六场景分别独立挂载真实 RoomView，交付真实 RoomCore 帧，经连接 parser/useRoom/reducer 到 DOM。先出现 unknown 文本和关闭控件，后迟到成功、明确失败、无正文终态、断线错过成功终态再 hello 日志补发、错过失败终态再 hello 快照、无通知由 hello 单次唤醒补取，均消除 unknown。重复通知和重复终态帧不重插答案；成功前无答案，后 DOM 恰好一次。`:662` 起验证不同 turn 提示、同 speaker 新 thinking、live/backfill/terminal 和 owner snapshot。不把 JSDOM 断言称为浏览器绘制计时或真机验收。

验证命令：`node --experimental-strip-types --test --test-isolation=none test/room-ai-push.test.ts test/multiplayer-client.test.ts test/multiplayer-room-core.test.ts test/multiplayer-room-object.test.ts`，实际执行 4 个现存文件，122/122（23 + 33 + 53 + 13）；最初命令还传入不存在的 `test/multiplayer-protocol.test.ts`，Node 未将其作为测试文件执行，此处删除该无效参数以准确记录有效测试范围；`git diff --check` 通过。默认 test isolation 在当前环境无诊断退出，使用 Node 提供的 none 隔离模式正常执行。红灯日志 `verification/round5/A-red.log`（真实 success 后 pending 仍为 1 的断言失败）；绿灯 `verification/round5/A-green.log`。日志位于 `/home/box/work/studywam-room-push-2026-11-07/`。两个 Vite DOM harness cacheDir 均为 /tmp。

差异与风险：采用 hello 未决权威快照，避免终态历史无限增长；只扩展现有协议可选字段，旧日志缺 turnId 继续兼容，新客户端保留旧无关联 message 的原 thinking 清除行为。旧已发布客户端不认识新终态帧，需重新加载后获得修复；安卓共用 UI，要下次打包才生效，网页/安卓真机待验。没有数据库迁移、计费、模型、密钥、生产配置、导航或存储规则修改。未跑完整 verify、全量测试、构建或浏览器；四套独立类型检查由主审统一执行。
