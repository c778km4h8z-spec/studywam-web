# 联机连续追问保留接话对象

2026-10-19，用户反馈联机里老师先回答、队友随后回答后，继续不 @ 时老师不再参与。基线 `origin/main 1ea5ab9f`（包括 #114–#119）；新分支 `codex/room-teacher-continuity`。只修联机；普通队友群聊本次不改排程。

## 调查和决定

`shared/multiplayerRound.ts` 的 `planRoomRound` 只找同一真人最近一条消息，再对其文字调用 `followUpSpeakers`。因此 `@老师 → 无点名追问 → 无点名追问` 在最后一步丢掉老师：最近一句没有点名，默认 `roomAis` 又只有队友。并非后面回答的 AI 应该替换老师。现有 `multiplayer-round` 用例甚至把“上一句未点名便结束继承”写成断言，需要按这次反馈修正该行为要求。

- 当前没有明确点名时，向前查同一真人的有效点名，跳过其间未点名追问、其他真人发言和所有 AI 回复。连续追问继承原对象，后面队友的回答顺序不覆盖它。
- 新的明确 AI/老师点名替换原对象；明确点名真人（包括自己）或 @所有人结束原链。沿用现有点名解析，不新增自然语言识别规则。不从其他用户借用对象。
- 只读 trigger.seq 之前的历史，不能把当前或后来消息当祖先；目标按当前房间归属过滤，离开者不能借旧对象复活。遇到明确目标但已无有效归属则结束，不能继续找更早目标。
- 继承者仍排前、去重，最多默认三位；原在线/安静豁免、`followUp`/`mayPass`、限额/计费、最后一人兜底不变。不强制老师每轮说话，也不把老师无条件加到所有轮次。
- 不加持久化字段、迁移或配置，不改变冻结回合重试的输入。共享提示词将“上一条点名”改为“较早点名并继续追问”，兼容普通群聊单步跟进，避免多轮时给模型错误描述。

## 实施文件

- `shared/multiplayerRound.ts`：本地纯函数或窄逻辑追溯点名链，接入现有 `planRoomRound`，无需改共享单条文字解析 API。
- `cloudflare/api/teammates/prompt.ts`：只修上述 followUp 英文说明，保留身份、语言和允许沉默约束。
- `test/multiplayer-round.test.ts`：完整三轮以上例子，老师先答、队友后答、连续追问仍老师优先；普通 AI 同样可接续；明确改叫 AI、真人/自己/@all 截断；跨用户隔离、seq、目标归属、去重/上限与旗标。
- `test/multiplayer-room-core.test.ts`：实际 RoomCore 的 say/alarm/AI request 链，检查老师后有队友回答后再次追问仍给老师 `followUp:true`，不是只测伪造名单。
- 本文实施记录、`docs/MENTION_FOLLOW_UP_PLAN.md` 追加本次联机规则修订（保留历史记录）、`docs/ROADMAP.md` 现在在哪更新。

## 点名验证与交付

先用新增三轮回归在旧逻辑复现失败，再改实现，仅重跑对应失败文件及本批相关文件。命令：`node --experimental-strip-types --test test/multiplayer-round.test.ts test/multiplayer-room-core.test.ts test/teammates.test.ts test/teammate-round.test.ts`。prompt 的相关断言在 teammates 中；新增按需要放上述现有 TS 测试。不改 copy 或 i18n 基线。

如抽取/重命名，先 `rg` 搜测试中的旧文件、函数和导入引用，将真正受影响文件报告父后纳入。独立运行 `npm run typecheck:app`、`npm run typecheck:cloudflare`、`npm run typecheck:tests`、`git diff --check`。日志 `/tmp/studywam-room-continuity-*.log` 保留真实 EXIT_CODE 和首轮失败，禁止 verify/npm test/全部测试/合并 typecheck/build/browser/截图/线上读写/wrangler/付费模型。

按 AGENTS 父负责调查/清单/审核，中档子 agent 实施，不嵌套、不创建 worktree。先交 review，再一次中文提交、显式推送该非 main 分支（命令级邮箱 `300701595+298751352+c778km4h8z-spec@users.noreply.github.com`），子 agent 不开 PR；父核对真实链路和日志、merge-tree 后建 PR。不合并、不部署。真实模型是否判定追问需要发言仍需用户验收。

## 实施记录

2026-10-19，分支 `codex/room-teacher-continuity`。`planRoomRound` 在当前句未点名时，倒序扫描当前触发序号之前、同一真人的消息：跳过未点名句与 AI / 他人回复；找到明确 AI / 老师点名则按现有解析及房间归属继承；先遇到明确真人（含自己）或 @所有人则清除。仍由原有 `withFollowUp`、默认人数上限、在线 / 安静、`startRound` 和 `turnFlags` 处理后续选择及 `followUp` / `mayPass`。保留当前人名分支原匹配语义，普通队友群聊排程及共享单条 `followUpSpeakers` API 未改。提示词英文改为较早点名后继续追问，身份、语言、沉默条件保持。

先补回归再改实现：原代码在连续追问纯逻辑断言及 RoomCore 真正 `say` / `alarm` 第三句老师优先断言失败，分别见 `/tmp/studywam-room-continuity-repro.log`、`/tmp/studywam-room-continuity-core-repro.log`（均 `EXIT_CODE=1`）。最终指定四文件共 **93 项通过**，无失败、跳过或取消；随后补提示词措辞断言，仅复跑受影响的 `teammates` 12 项，通过。`typecheck:app`、`typecheck:cloudflare`、`typecheck:tests`、`git diff --check` 均通过。日志为 `/tmp/studywam-room-continuity-tests.log`、`/tmp/studywam-room-continuity-teammates-final.log`、`/tmp/studywam-room-continuity-typecheck-app.log`、`/tmp/studywam-room-continuity-typecheck-cloudflare.log`、`/tmp/studywam-room-continuity-typecheck-tests.log`、`/tmp/studywam-room-continuity-diff-check.log`，末尾均记录真实 `EXIT_CODE=0`。未跑完整 verify、构建、浏览器或线上操作。

与清单的差异和风险：历史中已移出房间的队友名字无法通过当前房间名单解析；本批遵守现有点名语法，未加入猜测未知 `@` 的新规则。老师是否实际开口仍由模型按内容与 `mayPass` 决定，联机真机体验待验收。无迁移、配置或持久化字段变动。
