# Symphony 实施记录

## 目标

在 StudyWAM 仓库内加入一个独立运行的 Symphony 服务：按 `WORKFLOW.md` 读取 Linear 项目中的工作项，为每个工作项创建隔离工作区，调用 Codex `app-server` 完成任务，并持续同步状态、重试和运行统计。

Symphony 是一个编排器（orchestrator），不是 StudyWAM 的前端页面或业务 API；它通过 `npm run symphony` 单独启动，避免把长时间运行的调度循环放进浏览器或 Cloudflare Worker 请求生命周期。

## 已实现范围

- `WORKFLOW.md` YAML front matter、环境变量引用、默认值、Liquid 模板渲染和文件变更热加载；非法热更新保留上一份可用配置。
- Linear GraphQL 客户端：候选工作项分页、终态分页、项目筛选、阻塞关系解析、状态刷新、超时和错误归一化。
- 单一编排状态机：启动清理、周期 reconcile、全局/按状态并发上限、阻塞项判断、终态取消、继续轮次、指数退避重试和运行快照。
- 工作区安全边界：路径清洗、根目录 containment 检查、symlink 拒绝、生命周期 hooks、超时与清理策略。
- Codex app-server NDJSON 客户端：initialize/thread/start/turn/start 握手、连续轮次、审批自动接受、超时、停滞、进程退出、速率限制和 token 统计。
- 可选本地状态接口：`/healthz` 与 `/snapshot`。
- CLI、示例工作流、专项测试和类型检查入口。

规范中标注为可选扩展的 SSH 多主机调度和 `linear_graphql` 动态工具没有伪装成已实现功能；当前运行器会对不支持的动态工具调用返回受控失败。

## 安全边界与运行方式

`WORKFLOW.md` 中的 hooks、Codex 命令和提示词属于操作者明确配置的执行指令。服务不会从 Linear issue 描述中执行 shell 命令，但会把 issue 内容作为模板数据传给配置的 Codex 进程。第一次接入真实项目时，应使用专用工作区、最小权限的 Linear key，并先用测试项目验证 hooks 和 Codex 审批策略。

示例配置见 `symphony/WORKFLOW.example.md`。准备好实际的 `WORKFLOW.md` 后运行：

```sh
npm run symphony -- --workflow /absolute/path/to/WORKFLOW.md
```

需要的最小配置是 `tracker.kind: linear`、`tracker.api_key`、`tracker.project_slug`，以及本机可执行的 `codex app-server`。状态服务端口可通过 `server.port` 配置。

## 验证证据

- `node --experimental-strip-types --test test/symphony.test.ts`：8/8 通过。
- `npm run verify`：全量 1,350 个测试通过，应用/函数/测试/Cloudflare/Symphony 类型检查通过，Vite 生产构建通过。
- `git diff --check`：通过。

以上是本地代码验证，不等同于真实 Linear 账号、真实 Codex 会话或生产部署验收。当前没有写入真实凭据、没有迁移数据库、没有部署或推送。

## 后续验收

接入真实环境时按以下顺序进行：

1. 使用测试 Linear 项目和专用 API key，确认候选筛选、阻塞关系、终态清理和重试行为。
2. 让 Codex 在临时仓库执行一个无副作用任务，确认 app-server 审批、连续轮次、超时和工作区清理。
3. 再决定是否需要实现 SSH 多主机或 `linear_graphql` 动态工具扩展；它们不属于当前核心实现的必要路径。
