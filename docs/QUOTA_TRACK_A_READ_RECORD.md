# 轨 A：实时额度读取实施记录

2026-10-24，分支 `codex/quota-track-a-read`，基于 `7cda22bd`。

- `loadEffectiveEntitlement` 在 Free、已过期付费、礼物到期与缺失权益行时调用现有 `max_gift_project_entitlement` RPC；有效付费和终身权益沿用当前读取。投影继续处于原来的整体超时、AbortSignal 与 pending order 并行读取范围内。
- RPC 出错或已有权益行却没有返回投影时不使用陈旧的缓存行；无记录且客户端未提供 RPC 时按 Free catalog 默认值解析。兼容现有无 RPC 测试客户端；线上 Supabase 客户端应提供 RPC。
- 更新账号用量测试桩以模拟投影，新增 TypeScript 测试覆盖缓存耗尽后滑动窗恢复、过期付费回 Free、缺行、有效付费、投影失败与 abort。
- 验证：指定的 5 个测试文件共 23 项通过；`git diff --check` 通过。未运行完整 verify、构建、浏览器或线上验证。
- 与计划差异：原轨 A 清单未单列实时读取，按主 agent 派工补充本批；新 SQL 投影须先上线，具体依赖 `supabase_free_sliding_window_v1.sql`。本提交不推送。
- 安卓影响：服务端额度读取同时影响网页和安卓 App；本批未涉及登录、存储、安全头或 App 壳，未做安卓真机验收。

复核补充：修正新测试的 RPC 桩类型断言后，`npm run typecheck:tests` 通过，指定 5 文件 23 项再次通过。额外抽查 `test/cloud-backup.test.js`、`test/cloudflare-check-usage.test.js`、`test/study-reply-jobs.test.js` 共 54 项，47 项通过；前两文件各有 4 项和 3 项因旧 `async rpc` 桩不支持投影请求的 `.abortSignal()` 而失败，已通知主 agent 在集成时更新这两份测试桩。

集成复核：已把云备份与 Cloudflare check-usage 两份旧测试桩更新为可响应投影 RPC，并保留原业务断言、追加核对投影只使用验证后的用户 ID。两份文件连同原指定 5 文件共 43 项通过；本次未修改 TypeScript，沿用上一提交通过的 `typecheck:tests` 结果。
