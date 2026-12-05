# 额度耗尽后立即提示

## 调查与决定

2026-10-28：当前 main 基线 `5b2789214e2d07aec6b178d0dc9759fa1c4247e7`。回复会通过 applyUsageResult 更新权益，但结算结果保留预约时的 ok；ChatPage 和 SolvePage 只在空对话显示 UsageBlockedNotice。ExplainPage 则会用提示替换已有结果。

行为：最后一次回复结束后，在原输入框位置显示现有额度提示，保留全部回答；生成中不提前打断。判断必须同时考虑周期额度和补充包；无限额度、all_free/local_unlimited、reserved 均不得提前拦截。预支用尽保留 advance_pending_exhausted。恢复额度后继续显示输入框。

## 分工与清单

| 批次 | 执行者 | 分支 | 状态 |
| --- | --- | --- | --- |
| Q1 | Codex 子任务 | fix/quota-notice-after-reply | 已完成，待合并 |

1. 新建 src/account/usageAvailability.ts：纯函数，以明确的剩余额度和补充余额推导已完成用量的可用性；保留已有拒绝原因及绕过条件。在 EntitlementProvider.tsx 的 nextEntitlement 完成合并后调用它。
2. ChatPage.tsx：非空对话的输入框在 usageBlocked && !thread.busy 时替换为 UsageBlockedNotice，回答继续显示。
3. SolvePage.tsx：普通做题和重做两处追问输入框同样处理，生成中保留原输入框停止按钮。
4. ExplainPage.tsx：已有反馈或正在生成时保留内容；反馈后的输入框在 usageBlocked && !explainBusy 时显示提示。空白且未生成时保持现有拦截。
5. 不添加文案，复用中英 UsageBlockedNotice。不得扩大 App.tsx。

## 每个 PR 的测试范围

- node --experimental-strip-types --test test/usage-availability.test.ts test/chat-explain-route-render.test.ts test/solve-route-render.test.ts
- 必要时 npm run typecheck:app；git diff --check。
- 不跑 npm run verify、全部 test/*、npm run typecheck、构建、浏览器或截图。不调用付费模型，不操作数据库/生产开关。

## 验收

覆盖免费最后一次、付费周期耗尽、补充包余额、预支、无限/内测、reserved、恢复额度；页面断言回答仍可见、提示自动出现、生成中不出现、恢复后输入框可用。

## 实施记录

### Q1 · Codex 子任务 · `fix/quota-notice-after-reply`

- 新增纯函数 `normalizeUsageAvailability`，在权益合并后归一化 `quotaAvailable`、`ok` 和 `reason`。只有剩余额度明确为 0、补充余额明确为 0、额度上限非空且不属于 `reserved`、`all_free` 或 `local_unlimited` 时才推导耗尽；未知余额不触发推导。预支状态使用 `advance_pending_exhausted`，已有拒绝原因继续保留。
- Chat、做题和讲题页在额度耗尽且未生成时，将现有输入位置替换为 `UsageBlockedNotice`。聊天/做题已有回答保持可见；生成中保留输入框和停止入口；讲题反馈及原有反馈动作保持可见，追问位置展示提示。
- 新增纯函数用例和路由渲染用例，覆盖最后一次用量、预支、`reserved`、无限/内测、未知余额、已有拒绝原因、恢复额度、回答保留及生成中状态。
- 验证：主 agent 审核后统一运行 `node --experimental-strip-types --test test/usage-availability.test.ts test/chat-explain-route-render.test.ts test/solve-route-render.test.ts`，29/29 通过；`npm run typecheck:app` 和 `git diff --check` 通过。未运行完整 `npm run verify`、全量测试、构建、浏览器或截图。SSR 测试存在 React 既有 useLayoutEffect 服务端警告，不影响测试结果。
- 安卓影响：共享网页代码，下次 APK 打包后生效；本次无登录、存储、数据库及服务端协议变更。
- 2026-10-28：#223（`f15fa16c`，PWA 回退后普通刷新即可落到新版）合入 main 后，本分支与 main 仅在 `docs/ROADMAP.md`「现在在哪」冲突。已将 main 合并进本分支，两段状态都保留：额度耗尽提示仍在最上，PWA 回退刷新记录紧随其后。PWA 恢复入口、`skipWaiting` 与额度提示代码均未改写。
- 2026-10-28：#221（`85ebd099`，公开隐私政策与用户协议）再次合入 main。冲突仍只在「现在在哪」。三段状态都保留：额度提示、隐私/协议静态页、PWA 回退刷新。服务工作者同时保留 `pwaRecoveryPlugin()`、`skipWaiting: true`、`clientsClaim: false`，以及 `/privacy`、`/terms` 不预缓存、不换成应用外壳。额度提示代码未改写。
