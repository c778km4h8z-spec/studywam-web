# 2026-11-10 审计 PR5 清单

| 批次 | 执行者 | 分支 | 状态 |
|---|---|---|---|
| A–G | Codex 子 agent 实现、主 agent 审核 | fix/audit-1110-remaining | 本地完成，验证通过；未推送 |

本轮遵从用户明确范围：一次本地提交，不推送、不开 PR、不构建、不运行 verify；全量 npm test 与 npm run typecheck 已获授权。生产数据库、密钥、开关均不操作。

## 文件、行为与验收

- A：supabase_payment_state_machine_v2.sql / test/payment-state-machine-sql.test.js。两张私有付款账本启用 RLS，保持 revoke / service_role select；幂等且无客户端策略。
- B：cloudflare/api/handlers/async-jobs.ts、ask-claude.ts 与新 TypeScript 限流模块、shared/copy/serverJobs.ts、对应测试。所有昂贵提交入口共享进程内滑动窗口，账号 30/min、IP 60/min；可信 Cloudflare IP，认证后账号 ID，不限 Supabase 登录；429 和 Retry-After；不限制 status/cancel 或只观察的流，不改 listen-payment.ts。检查实际 stream 是否能执行模型并覆盖该路径。测试边界、账号/IP 独立性、窗口过期和入口接线。
- C：cloudflare/api/handlers/conversations.ts / test/conversation-cloud.test.ts。并发组 25，删除与摘要逻辑保持；测试并发有界。
- D：src/ai/durableStudyReply.ts / test/study-durable-reply-client.test.ts。保留流优先与本地轻量取消/attempt 检查；完整历史仅初始、重连、job 改变或终态检查。测试轮询成本、取消、旧 attempt 与删除后的终态防护。
- E：async-jobs.ts 的 deepSeekGenerate 明确 60000ms，仅练习/卡片；相关测试断言，不改主回复预算。
- F：.gitleaks.toml / 新 .ts 测试。仅 generic-api-key 规则对 docs/verification/ 和 test/ 路径放行，其它规则仍生效；继承默认规则。
- G：cloudflare/api/multiplayer/roomClient.ts / 新 .ts 测试。说明 query 门票必须短期一次性、日志必须 redact_query_string；读取 wrangler.jsonc 锁定 true。

## 本 PR 测试范围

定向：payment-state-machine-sql、conversation-cloud、study-durable-reply-client、新限流/审计配置测试，以及 async-jobs/ask-claude/stream 接线相关现有测试（通过 rg 确认）。主审随后运行 npm test、npm run typecheck、git diff --check。禁止 verify、build、浏览器、付费请求；同一失败不重试超过两次。

## 实施记录

A–G 实现完成，主 agent 已审核 diff/实际接线与关键行为，最终全量验证通过。新增 `generationRateLimit.ts` 为所有昂贵提交共用进程内账号/IP 滑动窗口，IP 在认证前拦截，账号只取认证返回的 id；practice/card 仅 submit/replace/regenerate 计入，429 附 Retry-After。stream 只读取已存在且归属当前认证用户的任务，可能抢占执行该已提交任务，但不会创建新任务；保留不计次，避免观察重连重复计入限流和抢占后限流搁置任务。status/cancel 不计次。

实现差异：实际 Queue 出题/卡片模型调用在 `jobs/consumer.ts`，因此也加同样的 60000ms 上限，保留调用者更短预算；主回复模型预算不变。完整历史校验保留初始、页面重连、流断开/返回、终态；每轮仍读取轻量 recovery 防取消/旧 attempt，job 改变立即拒绝。

定向验证：首轮 55/55（限流、配置、付款 SQL、对话云、durable 客户端）；扩大范围至这 5 类加 durable-direct-stream、request-body、admission-answer、queue、dead-letter-consumer 共 147 项，146 通过，新增 service_role 直读断言失败。查明既有 tighten SQL 故意撤回私有账本 service_role 直读权限后删除该不正确断言，付款 SQL 重跑 3/3 通过；运行时 RLS 开启、ALTER 幂等和原状态机验证保留。diff --check 通过。另一次最初运行曾因新限流类使用 strip-only 不支持的参数属性失败，改显式字段后通过。同一失败均仅修复后重试一次。主 agent 负责最终 npm test/typecheck 和提交；未运行 verify、build、浏览器、付费请求。

新增回归覆盖真实 ask handler 账号第31次/IP第61次 429（IP 超限不调用认证/模型）、40轮轮询完整历史读取 <=4 次且每轮 recovery fence、轮询终态删除防护、R2 并发峰值25且摘要/删除/分页不变，以及密钥规则/日志配置。限流为 isolate 内保护，不构成跨 isolate 全局配额。

RLS 需 Albert 在生产执行两条 ALTER，不能声称已执行；service_role 绕过 RLS，Worker 无迁移依赖。安卓影响：客户端轮询优化需下次 APK 打包带入，服务端限流同时影响网页/安卓；不改登录、captcha、持久化格式或生产配置，未真机验收。

主审验证：10份定向147/147；追加断流删除历史回归后durable28/28。真实 gitleaks 8.21.2 合成样例验证路径例外与高置信规则均符合预期。四套 typecheck 最终代码通过。首轮全量5801项中5798通过、3失败，均为 on-demand-diagrams-api 测试对同一假账号一分钟内发出超过30次请求；仅隔离各fixture账号（fixture内身份不变），保留全部图表断言，该文件38/38通过，未放松生产限流。第二轮 `npm test` 5801/5801（资源密集12 + 普通5789）通过、退出0；最终 `npm run typecheck` 四套通过，`git diff --check` 通过。仅本地提交，无推送/PR/部署。
