# Symphony

Symphony 是一个独立的 Node 长驻服务：它读取 Linear issue，给每个 issue 分配隔离的 workspace，在该目录内启动 Codex app-server，并负责轮询、并发控制、状态对账、重试、日志和运行快照。

实现位于 `symphony/`，不会被 Vite 前端构建自动打进浏览器产物。根项目只通过 `typecheck:symphony` 检查它，通过以下命令启动：

```bash
npm run symphony -- --workflow /absolute/path/to/WORKFLOW.md
```

也可以通过 `WORKFLOW.md` front matter 中的 `server.port`，或 CLI 的 `--port`，打开仅绑定到 `127.0.0.1` 的 `/healthz` 和 `/snapshot` HTTP 状态接口。

## 最小 WORKFLOW.md

```markdown
---
tracker:
  kind: linear
  api_key: $LINEAR_API_KEY
  project_slug: your-project-slug
polling:
  interval_ms: 30000
workspace:
  root: $SYMPHONY_WORKSPACE_ROOT
agent:
  max_concurrent_agents: 2
codex:
  command: codex app-server
  approval_policy: never
  thread_sandbox: workspace-write
  turn_timeout_ms: 3600000
  stall_timeout_ms: 300000
---

Work on {{ issue.identifier }}: {{ issue.title }}.

Description:
{{ issue.description }}

Labels: {% for label in issue.labels %}{{ label }} {% endfor %}
Attempt: {{ attempt }}

Follow the repository rules, run the relevant checks, and leave the issue at the workflow-defined handoff state.
```

模板使用 Liquid 严格模式：未知变量和未知 filter 会使当前 attempt 失败，并由编排器按失败重试规则处理。

## 安全与信任边界

- 每个 issue 的目录名由 issue identifier 经过 `[A-Za-z0-9._-]` 白名单清洗生成。
- 启动 Agent 前会检查 cwd 是绝对路径，并且位于 workspace root 下；符号链接 workspace 会被拒绝。
- Codex 默认使用 `approval_policy: never`、`thread_sandbox: workspace-write` 和仅允许当前 workspace 的 `workspaceWrite` turn policy。这是面向受信任本机的 unattended 配置，不是通用沙箱保证；需要更严格的环境时，应在 workflow 中显式设置 Codex 策略并由主机 OS 提供额外隔离。
- approval 请求会按配置的 unattended 策略自动接受；Agent 请求人工输入会立即使 attempt 失败，避免无人值守运行无限等待。
- 当前实现没有把 `linear_graphql` 暴露为 Agent 动态工具；未知动态 tool call 会收到失败响应并记录日志。
- Symphony 只读取 Linear。issue 状态、评论、PR 链接等写操作仍由 Agent 依据 workflow 和其可用工具完成。
- 运行日志只记录稳定字段和摘要，不记录 Linear token 或完整协议 payload。

## 已实现的核心行为

- `WORKFLOW.md` front matter 解析、类型化默认值、启动验证和动态 reload。
- Linear candidate pagination、terminal cleanup、running issue state refresh、标签/阻塞关系规范化。
- 全局和按 state 并发上限；`Todo` issue 在 blocker 非 terminal 时不派发。
- workspace 创建/复用、`after_create`、`before_run`、`after_run`、`before_remove` hooks 及超时语义。
- Codex app-server 的 initialize → initialized → thread/start → turn/start handshake、NDJSON 流、同一 thread 的 continuation turns、token/rate-limit telemetry、approval 和 user-input 处理。
- 正常完成后的 1 秒 continuation retry、失败/超时/stall 的指数退避、每 tick 对账和进程重启后的 tracker/filesystem recovery。
- `/snapshot` 中的 running、retrying、turn_count、token 累计、运行秒数和最新 rate limits。

## 本地验证

```bash
npm run typecheck:symphony
npm test -- test/symphony.test.ts
npm run verify
```

代码检查通过不等于真实 Linear/Codex 账号验收；真实验收还需要提供 `LINEAR_API_KEY`、可用的 project slug、目标 Codex app-server 版本和一个不会产生不受控外部副作用的测试 workflow。
