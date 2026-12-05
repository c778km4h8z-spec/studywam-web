# T5 通用工具循环接口（供 F11 / T6 复用）

2026-10-13，基线远端 main `816533e`。所有新增工具必须在调用方完成身份、权益、默认关闭的开关检查；循环不授予权限。

第 2 批目标接口：`cloudflare/api/ai/toolLoop.ts` 的 `streamWithTools({stream,messages,system,options,session,now,maxContinuations,disableToolsOnFinalPass})`。

- `ToolCall = {id,name,arguments}`，arguments 保留供应商分片拼接后的 JSON 字符串。
- `ToolSession = {definitions,execute(call,context?)}`；`context = {signal,timeoutMs}`，执行器必须传播信号并在副作用前检查取消；循环也限制等待时间。`execute` 返回 `{forModel,metadata?,requiresContinuation?}`。`metadata` 是仅服务器内部的领域结果，调用方负责选择可公开字段；`forModel` 是交还模型的 JSON 数据。
- `composeToolSessions(...sessions)` 按工具名路由，只执行已登记的工具，重复定义拒绝。没有工具时不调用循环，保留原来的 provider 请求。
- 输出可见 text / thinking 信号，最终合并所有 pass 的 usage；reasoning 只用于供应商续写，永不公开。`toolPending` / `toolResult` 是内部旁路信号，不能作为正文发出。
- 默认最多续写一次，保持记忆原有的「完整回答后仅执行 / 短回答后续写一次」。`requiresContinuation` 为 true 的资料读取，即使已经有较长正文，也必须把结果交还模型再续写。
- 搜索最多两次，总共最多三次 provider pass，最后一次不带工具；同一个 deadline 与 AbortSignal 覆盖工具等待及续写。所有 pass 用量走原来同一笔 reservation / settlement，异常保留累计 usage 和领域 metadata。
- `memory/tools.ts` 保留 `streamWithMemoryTools` 兼容导出，记忆执行器和限制仍留在原模块。学习回答的混合适配在 `ai/studyTools.ts`；F11 可新增自己的适配和领域 session，复用通用循环，不在 memory 模块继续扩展业务。

F11 第 8 批仍需在 T5 合并后变基使用；本分支不实现书本工具，也不修改 T6 区域。接口在最终验收后以实际 TypeScript 文件为准。
