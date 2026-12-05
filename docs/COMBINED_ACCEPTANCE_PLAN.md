# 十项组合实施与验收方案（2026-10-13）

本次授权为十个独立 draft PR 的云端组合验收与范围内可逆修复。候选只推独立 codex 分支、开 draft PR；不合并，不改远端 main，不部署，不执行生产 SQL，不使用生产数据、凭据或权限，不调用付费模型/搜索。Supabase 全迁移取消、E3/E6 暂停，T6 限已有批次1–7。

## 冻结来源

远端核验 main：`816533ee0f86b1ada5dfa14a43f10f23a7b936bb`。十 PR 在本轮核验时均为 open/draft/unmerged，原结果只作历史参考，不作本轮通过证据。

| 顺序 | PR | 固定 head SHA |
|---|---|---|
| 1 T1 评测 | #8 | 20db1663235cd775718cb45b3fe23bdf8b33a757 |
| 2 T5 搜索 | #10 | 5577b972897e32b18506628ccaae3898efd74eb7 |
| 3 T2 复习卡 | #7 | 47209b5cd92152fe77c15a453d02a88a723c67d7 |
| 4 T3 示例 | #11 | 4c889f00fa4692b33f6e14486098aa29f314f12f |
| 5 T7 帮助 | #9 | 40589fc608765cb2693c7996feea83899d6a98dd |
| 6 T4 MCP 卡片 | #12 | 58d1207228ff70a1d9c41e847ed8fca1e455046d |
| 7 云同步 | #13 | 59c25e3726d490df5c6e771bb4b53d83cd7624a7 |
| 8 后台生成 | #14 | 4dea8f210d7d8e94932ebf49086bd5179f1ef05b |
| 9 T6 书本1–7 | #15 | 25e1109001cc1907cc37e9a94e9187829a77d108 |
| 10 引用追问 | #16 | b21f0be2a27c39f87a673959a97c3e81f02230b6 |

自行决定：在原七项建议顺序中，T6之前先放同步/后台修复，使大书本分支按最终可靠性契约整合；引用最后绑定最终composer/请求/恢复。逐个非快进本地合并保留全部源PR祖先，便于核验；冲突提交并不表示阶段验收通过，只有最终冻结源码证据构成组合结论。

## 实施

1. 已读取 AGENTS、DOTS交接、ROADMAP及相关计划。仓库和当前refs未找到 CODEX_PRACTICE_FORBID_PROMPT.md 或 .agents/skills；不调用仓库教学插件。
2. 从冻结main建立 `codex/combined-acceptance-2026-10-13`；逐项合入，保留App编排、账号隔离、全部默认关闭门禁。
3. T2/T4统一 `shared/reviewCard.ts`，know=3/again=0。同步全量pull保留MCP评分发现；push使用snapshot CAS、精确ACK和T6关联清理。
4. 请求必须同时保留webSearch/notebookContext/durable；引用由来源账号/会话/消息/正文版本绑定，只显式发送。P4正文canonical/hash与旧client不变；关联sidecar、history fence保留各自边界。
5. 排查组合特有恢复/搜索/书本重放、后台detach/Stop、旧结果/离线晚上传冲突；允许相关TypeScript测试和代码修复，不关闭测试或放宽基线。

## 验收

1. 隔离服务交叉测试：PGlite真实SQL＋mock Supabase adapter、Worker/Queue/R2模拟、模拟模型；检查同job的provider/settlement一次，CAS/旧client/账号/迟到结果边界。明确模拟不等于生产集群。
2. 八配置完整App：1280×900/390×844 × 日夜 × 中英。统一链路书本→讲题→整句/片段引用→后台/断网恢复→保存同步→复习；补搜索引用、demo/help零账号泄露，取消/返回/重复、键盘、200%缩放、reduced-motion与可见截图。
3. 重新运行各功能可复用回归驱动，输出本轮新目录；该结果与统一链路分开记录，不累加旧测试数。
4. 独立审查者核查冲突语义和最终截图。保留失败日志/截图和修复前后hash；任何源码更改后重跑受影响流程，最终完整npm run verify、四套类型、生产构建/设计守卫、git diff --check。
5. 报告列确切组合SHA/源SHA/顺序/问题修复/所有执行和未执行检查/截图索引/生产SQL与开关/回退。推送独立分支后创建包含全部既有PR的draft，提醒避免重复误合；再核远端head/main/CI真实状态，无CI不称CI通过。

真机原生选区、虚拟键盘/PWA安全区、iOS/Android冻结、正式Supabase/Queue/R2、多连接负载、真实MCP宿主和模型教学质量/账单只列证据边界，不把普通云端测试转交用户。

## 实施记录

本轮依赖安装首次因默认npm缓存不可写失败，改用 `/tmp/combined-npm-cache`；失败原日志保留。详细结果以 `docs/verification/combined/ACCEPTANCE.md` 与相应收据为准。
