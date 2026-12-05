# F3 授权刷新隔离实施记录

执行者：Codex 子任务 oauth_fix。分支 `codex/audit-f3-refresh`，本地重建基线 `d5c92e2`（远端源码 `c27c866e`）。

## 行为

- 刷新快照增加仅服务端使用的 `refreshCiphertext`。每次保存的 AES-GCM 随机 IV 使密文不可在删除重建后重用；不改 0017 或其它迁移。
- 取得租约时递增 revision，返回 `{until, revision, refreshCiphertext}`。提交、失败清理、释放均核对这份租约与原令牌密文；同毫秒重取、断开重建及迟到响应都不能碰新持有者。
- 过期租约不接手重放旧轮换令牌，而是清掉原连接令牌并要求重新连接。元数据发现结束后、真正发刷新前再次检查身份和到期时间。
- 网络结果不明、服务端 5xx、成功响应不可解析时，原连接要求重连。明确的客户端拒绝/限流保留令牌允许后续重试。刷新已发出后数据库提交失败保留租约，过期后安全失效，避免下次重放可能已消费的令牌。
- `getSummary` 与所有客户端响应保持无令牌/无密文字段。`saveConnection` / `deleteConnection` 的稳定导出代际由 D 批另行接线，本批不添加迁移依赖。

## 验证

`node --experimental-strip-types --test test/notion-store.test.ts test/notion-oauth.test.ts test/notion-client.test.ts`：59/59 通过。

新增/更新行为断言覆盖：迟到 invalid_grant（含不删除的重授权）、成功迟到与 revision 重置、旧 finally 清理不影响新租约、同毫秒重取、过期在途刷新不重放、慢发现不越期发送、网络丢回执/成功坏响应/5xx、模型已轮换但数据库提交失败。原正常并发刷新、401 换新令牌、PKCE、加密、跨用户隔离保持。

`npm run typecheck:cloudflare` 与 `git diff --check` 通过。未跑完整 verify、全量测试、构建、浏览器、真机或真实 Notion 服务；未推送、合并、部署或执行线上操作。

## 安卓影响与限制

仅服务端 Notion 连接逻辑，无客户端会话或存储格式改动。网页与安卓后续启用 Notion 都使用此服务端保护；功能按既有开关默认关闭。真实授权往返、Notion 工具参数和安卓入口仍需上线前验收。

刷新请求结果不明时可能需要学生重新连接；这是避免重新使用已轮换令牌的安全恢复方式。若要提高此场景下的可恢复性，需要上游提供可核对的刷新凭证，当前未引入猜测性重试。
