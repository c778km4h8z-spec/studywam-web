# PR3 监听支付 key 泄露加固

## 认领

| 批次 | 执行者 | 分支 | 状态 |
|---|---|---|---|
| PR3 单批 | Codex 主 agent 审核、子 agent 实现 | fix/audit-1110-listen-payment | 本地完成；只本地一次提交，不推送、不开 PR |

## 调查与决定

- 保持 VmqApk 原始字符串 MD5 心跳/上报协议、http 及 success 响应；不改生产密钥，不调用真实支付。
- 主 key 保持必需，可选 PREVIOUS；验证遍历全部非空 key，逐个 timing-safe 比较，不因主 key 匹配提前返回。
- 小时上限默认 12，正整数环境变量覆盖；已有 activated_at + payment_kind=listen + listen_match_note 精确开通标记可统计成功新开通，重复 RPC 不增加计数，不依赖审计写入成功。计数失败必须不开通。
- 达到 cap 后新单不自动开通，审计 velocity_cap needs_manual，返回 success；保留待支付状态及 nonce 绑定。无新增生产迁移，跨 isolate 的查询/开通非原子限制须披露；同 isolate 可串行化避免并发超额。
- 若 created_at 有效且上报早于建单超过 TIMESTAMP_SKEW_MS，不开通，审计 needs_manual 并返回 success。
- 建单在鉴权后、RPC 前同步按用户 8/10 分钟、IP 20/10 分钟滑动窗口；IP 只取 CF-Connecting-IP，缺失时共享 unknown 桶。失败关闭；清理过期桶，避免无界内存。429 文案放 shared/copy/serverPayment.ts 中英两份。

## 文件、行为、验收

- cloudflare/api/handlers/listen-payment.ts、cloudflare/api/types.ts：双 key、熔断、建单时间检查及建单限流；保持精确匹配、nonce、防重放与时间窗。
- 可新增 cloudflare/api/ 下独立 TypeScript 限流模块；shared/copy/serverPayment.ts 添加限流文案。
- test/listen-payment-protocol.test.ts、test/listen-payment-replay.test.ts；新增限流测试可用 test/listen-payment-rate-limit.test.ts：覆盖双 key 心跳/上报、错误签名、既有精确/近似/重放、cap 阈值与重复排除/计数失败、时间检查、用户/IP 限流窗口及拒绝时无建单 RPC。
- scripts/payment-listen/README.md：Albert 先把旧 key 放 PREVIOUS、新 key 放主 key，再改手机 App（其他监听端同步），等 24h 后删 PREVIOUS；说明 cap/人工核对及残余风险，不放真实 key。
- 本计划实施记录及 docs/ROADMAP.md 当前状态同步。

## 本 PR 测试范围

先运行所有 test/listen-payment-*.test.ts 以及 payment API/routing 相关测试；主 agent 最终运行用户明确要求的全量 npm test、npm run typecheck:cloudflare、npm run typecheck:tests、git diff --check。不跑 verify、build、浏览器，不触及线上服务。同一失败不重试超过两次。

## 实施记录

已完成双 key 逐一验签、数据库精确开通小时计数及同 isolate 串行检查、建单时间拦截、鉴权后的用户/IP 滑窗限流，更新轮换说明与相关测试。监听支付测试首次 45/45；扩充近似/退款断言后 45/46，唯一失败是测试夹具断言误计非精确开通行，已修正但未再重跑；最终测试数与全量验证由主 agent 审核后补入。与计划差异：限流容量达到 10,000 个活跃桶时返回 503，避免清退活跃桶绕过限制；上报计数失败按 `needs_manual count_error` 返回 200 success。安卓影响：服务端接口行为变化，安卓版购买入口也会收到建单 429；没有改登录、存储、脚本或客户端打包内容。局限：内存限流与开通串行只覆盖当前 Worker isolate，跨 isolate 不能严格全局限额；真实收款与手机/Mac 监听端需上线前人工核对。未改生产密钥、未调用真实支付、无需数据库迁移。


最终验证（Codex 主 agent）：支付相关 58/58 通过（全部 listen-payment-*.test.ts，加 payment-api、payment-expiry-query-hotfix、payment-rpc-diagnostics）；typecheck:cloudflare 与 typecheck:tests 通过，git diff --check 通过。全量 npm test 共 5777 项，5775 通过、2 失败：mcp-widgets.test.ts、multiplayer-rooms.test.ts 进程被 SIGKILL，无断言失败；两文件随后串行复查 36/36 通过（可能为同机并发资源竞争，未证明根因）。未重新跑整套，未跑 verify/build/浏览器。初次测试类型检查发现测试 ENV 的 never 展开错误，已改为 satisfies CloudflareEnv 并复查通过。无需生产迁移；按用户要求不推送、不开 PR。
