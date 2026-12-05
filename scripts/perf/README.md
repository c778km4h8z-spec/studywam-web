# E8 本地采集与汇总

本工具不联网。真实账号采样、线上变量、部署和付费调用属于第 2 批，须另行授权。

1. 在待测浏览器的开发者工具设置 `sessionStorage.setItem("studywam:timing", "1")`。
2. 每个小组结束调用 `window.__studywamTimingExport()`，将返回的数组 JSON 序列化后保存为 `browser.json`。Chrome DevTools 可用 `copy(JSON.stringify(window.__studywamTimingExport()))`；缓冲区最多 500 条，仅在内存，不写历史或 IndexedDB。确认导出文件保存后可调用 `window.__studywamTimingClear()` 清空缓冲区；关闭标签页即丢失。关闭采集可执行 `sessionStorage.removeItem("studywam:timing")`，新的发送不再创建计时器。
3. 授权后才采集 `wrangler tail --format json` 的输出，保存为 `tail.json`。tail 原始文件可能带平台请求元数据，请只在本机保管；汇总器只读取 `logs[].message` 内白名单计时事件，不输出原始日志。
4. 创建本地 `samples.json`，以浏览器事件最后采用的 requestId 标注场景。例如：

```json
[
  { "requestId": "11111111-1111-4111-8111-111111111111", "scenario": "纯文字做题首轮" }
]
```

可选 `payloadBytes`、`retries` 用于补记/覆盖载荷和人工重试数，不要放题目、账号或用户 ID。脚本只输出明确字段。

```bash
node --experimental-strip-types scripts/perf/summarize-timing.ts browser.json tail.json --samples samples.json --out report.md
```

可以只输入浏览器文件。每个场景至少 10 个不同请求，nearest-rank 分位数；报告同时给出 requestId 明细和场景 p50/p95、有效样本数。未标注事件单列「未标注」，缺失指标显示 `—`，不补零。不要重复传入同一份事件或多个重叠缓冲区快照。

## 口径

- `send_click` 在做题、讲题、聊天发送入口创建，包含请求前的本地保存；`context_ready` 在内容转换和序列化之后、首次 POST 前记。
- `request_attempt` 是补充的数值事件：`payloadBytes` 为真正发送的 POST JSON 的 UTF-8 字节数，`retryCount` 为当前 span 中的重发次数，包括 401 刷新后重发；GET 轮询不计重试。用户手动重试另有 span，可用采样清单补记。
- 请求采用 Queue jobId 后，早先的 send/context 事件仍有同一个 spanId；汇总器按 spanId 找到最终 requestId，不丢前置工作。
- 首轮单图识题与教学各有 requestId；识题请求单独标注「单图识题」，自动教学沿用原点击起点，标注「单图首答」。多题等待用户选择时，从选题入口重新起算（包含切题前的本地保存），不包含学生思考时间。继承原点击起点的后续调用，其 `context_ready` 包含前序调用耗时；E2 的本地准备分析只使用首个调用的该指标。
- 讲题分段/重规划每次调用各有 span；都保留最初点击起点，只有最终解析出的反馈记首字、保存和可见帧，中间结构化结果不算学生看到回答。将中间请求与最终请求标注为不同场景，不能一起算作多次独立首答。
- `save_complete` 只在保存回调成功后记；失败不记。首次完成的本地保存作为节点，后续云同步独立计时。
- `first_visible_frame` 沿用两帧 RAF 与 DOM 可见性检查；讲题首轮观察反馈得分/结论区域。后台标签页、视口外内容不会被报为可见。
- Worker 直接回答和图片任务提交在读取 body 之前启动 span；Netlify 接收到的是平台已解析 body，不能假造平台读入耗时。两端继续共用隔离与白名单实现。
- 服务端计时只在同一 span 内相减，或使用明确的 durationMs；数据库排队时间仍只使用数据库时间戳。重复服务端阶段按 requestId 合计；同请求的多个浏览器尝试取最大累计时长，并不把多个时钟偏移相加。
- 本地工具不会证明线上性能改善；E1 报告还需记录提交、Worker 版本、设备、浏览器、网络和异常。

## 线上被动采集（E12，PERFORMANCE_PLAN 第 2.8a 批）

`wrangler.jsonc` 已设 `STUDY_TIMING_ENABLED=1` 并打开 Observability 日志保存（关闭平台自动附带的请求元数据、去掉 URL 查询参数）。上线后照常使用即可，不需要手动测试，也不产生额外模型调用。

- 日志只含阶段名、耗时和随机 requestId，**没有题目、账号或用户 id**。
- 查看：Cloudflare 控制台 → Workers → `studywam-candidate` → Observability，筛选 `kind = "study_timing"`。保留天数以 Cloudflare 官网为准（付费版通常 7 天），要在保留期内导出或汇总。
- 导出的 JSON（或 `wrangler tail --format json` 的输出）用下面的命令汇总，不需要 `samples.json`：

```bash
node --experimental-strip-types scripts/perf/summarize-timing.ts --server-only logs.json --out report.md
```

报告的两个总览指标，按「直连」（纯文字）和「后台任务」（带图）分开：

- **我们的准备时间**：请求进入 Worker（后台任务为开始执行）到开始调用 DeepSeek；
- **DeepSeek 首字时间**：开始调用到第一个可见字。

其余是各阶段的 p50 / p95 / p99。多份导出有重叠时会自动去重。控制台的实际操作步骤（按钮名、导出方式）由上线后第一次查询的人补在这里。
