# Durable 普通回答直接执行清单

Albert 在维护模式下单独批准本次修复，基于 PR-C（079d6dec）。仅本地编辑和离线模拟验证；用户明确禁止提交、推送、部署、生产调用、读取 secrets/.env、浏览器、build 和完整 verify，优先于 AGENTS.md 默认交付流程。子任务不嵌套委派。

## 调查与决定

- durable 任务已有 request_hash、原子 claim、attempt 围栏、provider_started、进度写入和账务恢复，不改 SQL 或计费顺序。
- 新 durable + wantsStream 在 Cloudflare 下可保存内部 deliveryMode=durable_stream。对客户端 receipt/status 仍报告 observer，保留老客户端与同 jobId 重连协议。
- 提交仍发 Queue 消息，只有 durable_stream 的初次派发延迟 4 秒；消息只含 family/jobId，延迟通过内部 Queue 适配器传入 send 选项。非 durable_stream 不变；状态恢复派发不延迟。
- 新开关 STUDY_DURABLE_STREAM_ENABLED，默认关闭，不写 wrangler 或生产配置。原因：HTTP waitUntil 受平台存活时间约束，新旧传输竞争需要 Albert 上线前评估；已接纳的 durable_stream 关开关后仍能由 Queue 完成。
- stream 仅对 queued、未开始 provider、无持久化结果、未取消/过期、after=0、有 trackExecution 的 durable_stream 尝试原子 claim。失败与所有重连/运行中/旧任务走原 observer；两条连接同时读取 queued 仍由 claim 裁决。
- claim 成功后的完整行仅通过进程内参数交给原 worker，不能从 JSON 请求体注入，避免二次 claim；所有执行、落盘、结算仍使用原 worker 围栏。worker 的 transport_mismatch 仅为旧非 durable direct 模式保留。
- durable stream 的断线只停止 SSE 交付，不能向 provider 传播 abort；必须以 trackExecution/waitUntil 托管直到执行/持久化完成。保持旧图片 stream 的取消语义。
- SSE 开始立即发空 thinking，并在 provider_started 标记成功后再发；进度继续持久化，同时直接发 delta/search/thinking，不轮询数据库。最终只读已保存的终态结果；终态落盘失败仍用原 status 恢复。
- 不展示 reasoning_content 正文：本次只用已有 thinking 状态，保留推理与回答、记忆、计费之间的现有边界。

## 实现范围与验收

1. `cloudflare/compat/_lib/study-jobs.ts`、`cloudflare/api/jobs/legacy-runtime.ts`、`cloudflare/api/types.ts`、`shared/studyJobStream.ts`：落实上方行为，任何 Queue/stream 竞争只执行一个 provider；保留原计费、取消、失去执行权与 stale/needs_reconcile 语义。
2. 客户端更新过时注释（`src/ai/durableStudyReply.ts`），`src/ai/studyApi.ts` 的 durable 新请求显式携带 stream 意图；SSE thinking 同时推进 onProgress("running") 并保留原 onThinking 回调，确保 Chat/Explain 在首字前离开准备态。复用既有 thinking 解析与 observer receipt，不改既存 recovery body 或身份，无新文案或新事件类型。
3. 新 `test/study-durable-direct-stream.test.ts`，必要时扩展 `test/cloudflare-queue.test.ts`：覆盖直接执行、延迟 Queue 兜底、并发 stream、Queue 先赢、断线后 waitUntil 完成和后缀恢复、provider_started 之后不重跑、一次预扣与结算/释放、旧客户端、关闭开关、thinking 时序、无 DB 轮询与 reasoning 不泄露。必要时扩展既有 Worker 离线集成测试。

## 本次测试范围

- 核心：`test/study-durable-direct-stream.test.ts`、`test/cloudflare-queue.test.ts`、`test/study-background-observer.test.ts`、`test/study-image-stream.test.ts`、`test/study-stream-wire.test.ts`、`test/study-background-jobs.test.ts`、`test/study-admission-jobs.test.ts`、`test/cf-job-001-execution-fencing.test.ts`、`test/study-durable-reply-client.test.ts`。
- 主 agent 根据 `rg -l 'study-reply-stream|createStudyJobStream|createStudyJobObserver|study-jobs|durableStudyReply|studyApi|consumer|transport_mismatch|deliveryMode' test/ --glob '*.test.*'` 扩充全部相关测试，并纳入 SQL/计费与 CJK 检查；Vite 测试必须在不包含 .env 或密钥目录的临时源码副本执行。
- 命令：逐文件 `node --experimental-strip-types --test test/<file>`；存在既有全局 mock 依赖时可用 `--test-isolation=none`；`npx tsc -p tsconfig.app.json --noEmit`、tests/cloudflare 对应命令；`git diff --check`。禁止 verify、通配全量测试、构建、浏览器或生产请求。
- 主 agent 审核关键 diff、Queue send delay 真实接线、claim/fencing 与断线寿命，最终在 PERFORMANCE_PLAN 写实施记录并更新 ROADMAP。本次无提交或 PR。

## 实施记录（本地未提交）

- 新增默认关闭的 `STUDY_DURABLE_STREAM_ENABLED=1` 准入门；新 durable + stream 任务保存 `durable_stream`，客户端仍收 observer receipt。初次 Queue 兜底只经内部 header 传 4 秒延迟，Queue body 仍只有 family/jobId；状态恢复不延迟。关闭开关不改变已接纳任务，Queue 仍可完成。
- stream 先原子 claim，再将完整 claimed row 通过私有进程内字段交给原 worker，省去重复 claim/路由查询；输掉竞争、重连与无 lifetime tracker 的请求继续 observer。读到 queued 后若 claim 得到已存 receipt，则托管恢复并用 observer 重放，不重调模型。
- durable SSE 即时发送空 thinking，begin-provider 成功后再发；delta/thinking/search 直接发送并保留进度落盘。thinking 进度写入也不阻塞发送或 provider 启动，执行托管覆盖进度 drain、结果保存和结算。HTTP abort/reader.cancel 只关闭交付；旧图片直连保留取消语义。
- 补齐客户端原本缺少的 stream 意图，并将 thinking 事件转为 running 进度；已有恢复 body 与 job 身份保持原值。无新文案、事件类型、SQL 或生产开关配置。
- 子任务验证：五文件定向 Node 套件初版 48/48 通过；新增竞态/恢复/wiring 三例后，新增 direct + Queue 两文件重跑 24/24 通过（上述五文件最终共覆盖 51 个不同测试）。Cloudflare 与 tests 两套单独 tsc 通过，新增测试后 tests tsc 重跑通过，`git diff --check` 通过。客户端新增三例由主 agent 在不含 .env/密钥的临时副本验证并另记。未跑完整 verify、构建或浏览器；未提交、推送、部署或调用生产模型。
- 差异与风险：按实际入口调查扩展到 `studyApi.ts` 及其既有客户端测试；无共享 DB fixture 修改。stale provider_started/needs_reconcile 测试模拟 SQL 返回，真实 SQL 围栏由主 agent 的既有 PGlite 回归覆盖；native handler lifetime 接线由源码边界断言验证，未启动本地监听器。waitUntil 仅在平台允许的存活窗口内延长执行，不保证无限寿命；线上表现和真实延迟仍待用户后续验收，开关继续默认关闭。

## 主 agent 最终审阅与验证（2026-10-23）

- 已审阅完整差异、真实 Queue binding 的 delaySeconds 接线、进程内 claimed row 的外部不可注入性、客户端 stream 意图/同任务恢复、双通道 claim 与账务围栏。客户端 25/25、新 direct 18/18、Queue 6/6、既有 observer/image/wire 27/27 通过。无生产/配置变更，无提交、推送或 PR。
- 上方 rg 在最终源码中选中 62 个测试文件；另加入 `test/cf-job-001-execution-fencing.test.ts`、`test/i18n-cjk-ratchet.test.ts`、`test/i18n-copy.test.ts`、`test/provider-token-billing.test.js`、`test/study-admission-sql.test.ts`、`test/study-background-jobs-sql.test.ts`、`test/study-reply-receipts-sql.test.js`、`test/token-billing.test.js`，共 70 文件。逐文件执行 `node --experimental-strip-types --test --test-isolation=none --test-reporter=tap test/<file>`，最终按每文件最后一次结果去重汇总：1075 项，1072 通过、3 失败、0 跳过。3 项均为沙箱本地 `listen EPERM`，位于 `combined-service-worker`、`study-background-observer-worker`、`study-image-stream-worker`，与 PR-C 验证限制相同，未声称 workerd 集成通过。
- 旧 Vite 测试在排除环境/密钥文件的临时源码副本运行；修复临时 node_modules 缓存目录只读后，10 个加载失败文件和 1 个超时文件全部复验通过。客户端新增测试修正省略 stream 键的期望值后通过，产品行为未因此改动。app/tests/cloudflare 单独 tsc 与 diff 检查通过，未运行完整 verify、生产 build 或浏览器。完整收益、平台寿命及回滚说明见 PERFORMANCE_PLAN §2.8.11。
