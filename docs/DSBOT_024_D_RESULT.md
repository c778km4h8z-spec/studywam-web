# DS-Bot 0.2.4 D：旁支追问实施记录

2026-10-30，分支 `codex/dsbot-side`。参考 DS-Bot v0.2.4 的 `host/side.js`、`client/side-model.js`，改写为独立 TypeScript 协议、API 和组件。

## 已接线

- `SolvePage` 挂载 `SideChat`；组件直接读取 AuthContext，不扩大 App.tsx，不占用主学习请求的 busy/stop 状态。主聊天可同时继续，群聊没有旁支入口。
- 打开时复制已完成的文字消息作为固定快照；正在流式生成、失败的残留回答、系统消息和图片不进入快照。后续旁支复用同一快照并带全部已完成旁支问答；失败/取消问题保留供重试，迟到结果不并入状态。
- 保留第一条能放下的题目与近期完整消息，顺序不变；不截公式、代码或表情。快照限制 20,000 字符、约 7,000 token、100 条；已完成旁支历史限制 10,000 字符、约 4,000 token、8 对；新问题限制 2,000 字符/约 1,000 token；单次输出限制 2,000 token/8,000 字符。字符与估算 token 双重校验，实际计费复用已有保守计费估算。超出预算停止新请求并提示关闭重开，不偷偷丢掉已完成旁支。
- 中英文说明明确标注文字快照、图片缺失、预算省略、AI 用量计费以及会话内保留限制。没有“已保存”等持久化承诺。
- API 入口模块为 `cloudflare/api/handlers/side-chat.ts`，导出 `handleSideChatRequest`；主 agent 负责在 `routes.ts` 统一注册 `side-chat` POST 路由，避免与 C 并发争写。

## 权限、计费与取消

- 服务端使用 `requireVerifiedUser` 与既有 `chat` 权益检查。默认模型走已有 DeepSeek V4.1 Flash 适配与 default 模型计费，复用 reserve → provider-started → settle；失败、空回答、截断、意外工具调用和生成阶段取消均释放预扣。余额不足不启动模型，结算超预算不交付答案、不重复释放已结算的预扣。仅既有 all_free/本地无限模式沿用原有豁免。
- 不接受工具、账号、主会话修改或额外指令字段；只传 text messages，`tools: null`。意外工具调用直接失败，不派发任何工具、不自动补第二次模型请求。不读写主对话、记忆、评分和计划。
- 请求的 AbortSignal 与响应流的 cancel 同时连接 provider 的真实 AbortSignal。使用专有 JSON 媒体类型避免英文响应被本地化中间件先整段缓冲，从而保留取消通路；流内错误就地本地化。所有内容缓冲至完整完成与计费结算后才作为答案交付。
- 客户端停止、关闭、卸载会 abort；账号/主会话变化通过 keyed subtree 当次渲染隔离旧文字并清理请求。401 沿用一次强制刷新，保留 force 参数；如果刷新后账号变化，拒绝用新账号 token 重试旧快照。403 保留业务权限错误，不刷新登录。
- 取消恰好与已经开始的结算交错时，已结算调用不会二次退款，客户端仍丢弃迟到结果。沿用现有计费边界，不承诺所有取消均免费。

## 保存限制与安卓影响

本批只提供当前页面会话内旁支：关闭旁支、离开做题页、刷新页面、切账号或切主会话都会清除旁支，不云存档、不跨设备同步。现有主对话存储白名单不容纳独立旁支；本批不扩展其契约，也不新增表/迁移来阻塞发布。重新打开会从当时正文获取新快照。

未修改 Supabase 登录、token 刷新、cookie/localStorage/IndexedDB、CSP、service worker 或第三方域名。旁支仅复用鉴权请求；新增的 401 包装维持现有强制刷新参数并额外检查账号归属。网页 UI 更新后，安卓需下一次 APK 打包才会包含入口；新 API 可独立提供。新增组件使用现有样式变量、局部可滚动面板与最小宽度约束；1280/390、日夜模式及安卓 WebView 的键盘、滚动、停止请求还需按已有人工验收门槛检查，本批未运行浏览器/真机。

## 验证

- 定向 `side-chat`、`side-chat-client`；回归 `solve-page-render`、`router-host`、`study-turn-matrix`。
- 权限、预扣失败、输出预算、退款、工具拒绝、真正 provider abort、英文中间件取消通道；固定快照、已完成历史、失败重试、卸载和账号隔离、401 force/跨账号拒绝均使用本地替身验证，没有模型费用或生产访问。
- 最终定向命令：`node --experimental-strip-types --test test/side-chat.test.ts test/side-chat-client.test.ts test/solve-page-render.test.js test/router-host.test.js test/study-turn-matrix.test.ts`，**72/72 通过**（API 12、client 11、既有回归 49）。渲染测试有既有 `useLayoutEffect` SSR 警告，不影响通过。
- `npm run typecheck:app`、`npm run typecheck:cloudflare` 与 `git diff --check` 均通过。复核修正请求预算的边界，给当前回答预留一对，完成第八对后不再发送新请求；服务端同样拒绝已有八对的请求。DeepSeek JS 入口实际支持 signal，但 TS 对无默认值的解构属性推断不完整，调用处使用具名参数对象保留真实 AbortSignal，不修改共用适配器。
- 不运行完整 verify、全量测试、构建、浏览器、付费模型、生产调用或迁移；不推送、不创建 PR、不合并。
