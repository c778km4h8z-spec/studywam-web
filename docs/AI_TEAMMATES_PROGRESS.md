# 学习队友交付与接手

更新：2026-10-15 15:42 UTC。PR19 的约定代码验收门槛已全部通过；仅交独立分支与 PR，不合并、不部署。原定 14:26 UTC 目标未赶上，完整验证于 15:38:22 UTC 完成。

## 分支与冻结源码

- 仓库 `c778km4h8z-spec/math-study-companion-6`；分支 `codex/ai-study-teammates-2026-10-15`；[PR19](https://github.com/c778km4h8z-spec/math-study-companion-6/pull/19)。
- 最终被测源码：`f89c921a9f7b7022218a479b67c1e9eb17b0c435`。之后仅提交文档和原始验收证据，96 项源文件 SHA-256 均匹配该提交。
- 浏览器/Worker dry-run 冻结源：`a93c5ddfea8b80d16dbd856eac3b0b2687388238`。到最终源码只改五个单测/夹具文件；产品、页面、Worker、包、浏览器脚本与夹具完全不变，因此沿用原页面与 dry-run 结果，未伪称重新跑过。
- 15:41 UTC 用 `git ls-remote` 只读核对远端 main 仍为 `f9813a559f03947c2b3206f670e62cabd7dcd366`，PR17/18 已合并并复用。准确 PR head 以远端最新提交为准；接手应重新核对 main。
- 用户已授权非 main 分支推送和 PR。没有 main 推送、合并、部署、线上 SQL、生产开关/密钥修改或付费调用；没有新生产 Worker 版本号。

## 交付范围

原题辅助面板有三名明确标识 AI 的同学、同题上下文、选句引用、中文点名、有限串行轮次、停止、原回执续接和重试。每书有 AI 老师与三名同学、学新知识/一起复习、资料页引用、各自知识点进度及尝试→核对→纠正→复检。原题与资料仍是主区，手机可折叠；书本默认讨论页不变，课堂使用显式入口。

老师和同学可分别配置名字、性格与表达；老师另有教学方式，同学另有基础、强弱和节奏。跨书按固定角色延续有用户原话证据的记忆，可查看、纠正和删除；角色互相隔离，模拟进度不写用户掌握度。用户可开启有限追问，创建老师布置→同学准备→老师检查三步任务，查看成果、暂停、继续、取消或移除终态记录。离开不继续启动下一阶段。

复用既有 Queue、持久回执、owner CAS、P4、云同步、记忆、账号权限和模型路由；未新增 SQL、依赖、绑定或权限。许可固定 SHA、LICENSE/NOTICE 和修改说明保留在 [SOURCES.md](../third_party/ai-teammates/SOURCES.md)。详细范围与限制见 [验收](verification/ai-teammates/ACCEPTANCE.md)；完整分阶段实施历史见 [计划](AI_TEAMMATES_PLAN.md)。

## 最终验证

| 检查 | 实际结果 | 证据 |
| --- | --- | --- |
| 完整 `npm run verify` | **退出 0；3591/3591**，失败/取消/跳过/todo 均 0；15:08:52–15:38:22 UTC | [真实回执](verification/ai-teammates/timeout-recovery/verify9-execution.json)、[完整日志 gzip](verification/ai-teammates/timeout-recovery/verify9.log.gz) |
| 测试文件全集 | 385 个文件全部执行一次：6 重型串行、379 普通并发 4；两批分别 12/12 与 3579/3579（含嵌套） | [证据审计](verification/ai-teammates/timeout-recovery/final-evidence-audit.json) |
| 四套 TypeScript + 生产构建 | 完整 verify 中均通过；app/tests/cloudflare/symphony 各一次；Vite build 成功 | 同一完整日志 |
| 完整 AppShell 浏览器 | **22/22 配置、47 图**，1280/390、日/夜、中/英；真实前端与持久化，合成身份/模型/Queue/远端 | [原题8](verification/ai-teammates/release-group/results.json)、[伙伴4](verification/ai-teammates/release-companions/results.json)、[课堂8](verification/ai-teammates/release-classroom/results.json)、[字段2](verification/ai-teammates/release-profile-lower/execution.json) |
| Worker dry-run | 退出 0，日志有 `--dry-run: exiting now.`；没有上传或部署 | [记录](verification/ai-teammates/release-build/README.md) |
| 源码/证据/清理审计 | `artifactIntegrity=true`、`fullVerify=true`、`allGates=true`，审计实际退出 0；96 源哈希匹配，日志解压 SHA 校验通过；无活动测试进程或遗留私有数据库目录 | [审计](verification/ai-teammates/timeout-recovery/final-evidence-audit.json)、[清理](verification/ai-teammates/timeout-recovery/verify9-cleanup-audit.json) |

构建用无效的合成公开配置，不证明生产登录配置。浏览器阻止外部网络、无付费模型调用。既有包体积提示不导致构建失败。

## 两处超时修复

- `4e36556f7c0d5aed74175b558f2cd508aa50c49f`：只在长讲题 A/B/C 同步脚本测试中把 1500ms 空闲轮询快进，真实 GET404→提交 running→状态终态协议、40 项原断言、30000/12000ms 上限和 40ms 缓冲不变。E8、卸载/重载用例不快进。整文件专项 5/5 实际 0。
- `f89c921a9f7b7022218a479b67c1e9eb17b0c435`：PGlite 测试 fixture 改每实例独占临时 NodeFS 冷库，PG 默认参数、原 SQL/重复迁移/seed、Miniflare/R2/HTTP 和 50 项原断言不变；初始化与 Worker bundle 在原 30 秒内并行，失败/关闭清理私有目录。MCP 与学习状态专项 7/7 实际 0；完整 verify 中 MCP 21.365 秒通过。

没有延长超时、降低数据量、跳过文件或删断言。Node22、空模板、MemoryFS 并行、WASM flags 等失败或未采用方向及原始记录全部保留在 [timeout-recovery](verification/ai-teammates/timeout-recovery/README.md)；前八轮失败/中断也保留在 [failures](verification/ai-teammates/failures/README.md)。历史 `checkpoint/artifact-audit.json` 的 false 是当时真实状态，不重写为成功。

用户最新指定 GPT6.1sol ultra fast；工具无法核实服务档位，不声称调整成功。独立复核仅使用既有 GPT6 Luna max 子智能体。

## 未执行与产品边界

真实模型教学正确性、语义安全、延迟/计费、生产登录/DB/Queue/R2 以及物理 iOS/Android/PWA 未验收。本次无这些授权或设备；代码验收通过不代表这些已测。书本仍需既有前后端开关、Max 权益、F11 结构和私有桶，生产均未启用或修改。

每节 30 次/80 条消息，每次动作最多 5 次串行回应；每书最多 6 项三阶段任务，每项最多 3 次调用。课堂计数是客户端限制，既有服务端账户额度仍适用。换知识点不重置预算，确认“新一节”才重置；任务上下文创建时冻结。暂停停止观察和下一阶段，已接纳任务可能完成，回来只观察原回执。没有无界后台互聊。

记忆删除阻止未来注入，既有 30 天软删除清理不撤回历史消息或已提交任务；独立记忆需单独删除。History 删除沿用摘要墓碑，不宣称物理抹除 P4/备份；清空与删除均拒绝旧回执复活。

## 接手与复核

```bash
cd /workspace/math-study-companion-6
git status --short
git fetch origin
git switch codex/ai-study-teammates-2026-10-15
git pull --ff-only origin codex/ai-study-teammates-2026-10-15
git ls-remote --heads origin main codex/ai-study-teammates-2026-10-15
python docs/verification/ai-teammates/timeout-recovery/validate-final9.py.txt "$PWD"
git diff --check
```

证据审计只读、不调用模型或生产；实际退出 0 才算一致。若没有新源改动，无需重跑已完成长验证。需要复现完整 verify 时，使用锁文件依赖、Node24.19.0/npm11.9.0 与以下无效合成配置：

```bash
export VITE_SUPABASE_URL=https://studywam-build.invalid
export VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_local_verification_not_a_credential
npm run verify
```

可恢复包装器保存在 [run-with-receipt.py.txt](verification/ai-teammates/checkpoint/run-with-receipt.py.txt)。最终各进程已结束；不要按历史 PID 杀进程，不复制旧 phase2/phase3 工作树 diff。PR 审阅、合并和生产操作由用户决定。

## 审查修复（2026-10-16）

对 PR #19 做代码审查后修复 8 项问题，只改既有行为的缺陷，不扩功能、不新增 SQL/依赖/绑定。

1. **长回复卡死课堂**：服务端允许 2048 输出 token，前端超过 6000 字符即报失败，已完成的回执无法消费，`pending` 永远不清。改为 `clampTeammateAnswer` 截断到存储上限（不切断代理对），不再抛错。
2. **导入备份撤销清空/覆盖进行中回复**：`mergeLocalStudyBackupRecords` 合并较新会话时整体覆盖 `teammates`。现对完整本地会话用 `preserveClassroom` 保留本地课堂（与 `saveHistorySession` 一致）；摘要存根仍可由备份补全。
3. **云端格式与旧版不兼容**：`teammates` 进入所有会话的白名单，旧客户端/回滚后的 Worker 会以 `unexpected_history_fields` 拒绝普通会话。现仅 `classroom-*` 书内课堂会话上云携带 `teammates`；普通会话保持 schema-1 字段集，原题讨论只留本地，恢复较新云端副本时保留本地 `teammates`。
   **假设**：原题小组讨论不跨设备同步（此前也未单独承诺）；若需要同步，应走类似 placement 的独立信封，另行规划。
4. **单个坏课堂阻止导出**：`createStudyBackup` 现跳过校验不通过的课堂记录，其余照常导出。导入侧超过 20 个课堂整次拒绝维持原设计（已有测试明确要求“不截断”）。
5. **记忆更新多一次全量查询**：新增 `MemoryStore.activeEvidence` 按 id 只取一条的 evidence；evidence 添加后不变，在 RPC 锁外读取不会过期。
6. **课堂前台路径反复全量扫描历史**：新增 `readHistorySessionRaw` 按 key 读取单条，课堂相关 5 处改用；`main` 上既有的扫描未动。
7. **组件里直接写记忆协议**：`useLearningMemories` 新增 `addQuoted`，引用校验移到 `isAuthoredClassroomQuote`；两个组件不再直接调用 `featureRequest`。
8. **脱敏逻辑重复**：两处内联脱敏改用同文件的 `redactedTeammateRecovery`。

新增测试 3 个：导入较新备份不撤销清空、导出跳过坏课堂（两者撤掉修复后失败）、回复截断。

验证：`npm run test` 3594/3594（重型 12 + 普通 3582），失败/取消/跳过 0；四套 TypeScript 通过；`npm run build` 用上文合成配置退出 0（未设变量时构建按预期拒绝）；`git diff --check` 通过。源码已变，上文 96 项源码 hash 审计与浏览器截图证据对应的是旧源码 `f89c921`，本次未重跑完整应用浏览器验收。
