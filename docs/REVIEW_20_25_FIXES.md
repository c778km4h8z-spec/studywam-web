# Review #20 / #25 修复清单（2026-10-22）

本批由 Codex 在 `fix/review-20-25` 分支实现，主 agent 审核、验证并开 PR（不合并）。

## #20 注销与识别结算

已确认：注销先写 deleting fence，发布拒绝 fence，已结算但未终结的页面又阻止 D1 删除。
- 文件：`cloudflare/api/studyDomain/lifecycle.ts`、`test/study-domain-lifecycle.test.ts`。
- 规则：只凭权威 Supabase settled / over_budget 回执，在 deleting fence 下把未终结页面标记 account_deleting；保留原回执与收费信息。不得放行 reserved、provider_started、unknown 等未解决计费。
- 验收：provider_completed 页面能继续注销，Auth 失败后可重试；未结算页面仍阻止清理；无 deleting fence 不改变页面。
- 定向测试：`test/study-domain-lifecycle.test.ts`、`test/notebook-materials-lifecycle-review.test.ts`、`test/account-self-deletion.test.ts`；按需 Cloudflare/tests tsc。

实施记录（2026-10-22）：注销流程审计 Supabase `scan_billing_read` 后收集 `settled` / `over_budget` 的 reservation key；仅在 D1 已有 `deleting` fence 时，这些权威已结算回执对应的页面可通过待计费检查并按原有顺序删除。保留页面原状态、provider 回执与收费字段直到删除；`reserved`、`provider_started`、`provider_completed`、`unknown` 和无 reservation key 等未结算页面仍阻止注销。与原计划的差异：不在 deleting fence 下更新页面为 `account_deleting`，因为 `d1/0008_study_domain_lifecycle.sql` 的 fence trigger 只允许未启动且已释放的页面更新；使用一次审计结果贯穿注销前检查和 D1 删除检查，无需数据库迁移。新增已结算/超预算未终结、混合未结算、无 fence、Auth 失败重试回归。Cloudflare 与 tests 两套定向 TypeScript 检查和 `git diff --check` 通过；本地 Node v20.19.2 不支持 `--experimental-strip-types`，相关 3 个测试文件待支持该参数的运行时执行。未跑完整 verify。

## #25 请求体上限

已确认：ask 的 timing adapter、billing-admin 的 legacy adapter 在鉴权前 request.text()；check-usage 鉴权后也无上限。
- 文件：新增 `cloudflare/api/requestBody.ts`、`shared/copy/serverRequest.ts`，修改 ask-claude、billing-admin、check-usage handlers；可给 study-timing 增加可注入 reader，保留默认行为。cloud-backup 原有 helper 和行为不变。
- 规则：Content-Length 提前拒绝，流式按 UTF-8 字节计数并取消超额读取；413 JSON 使用双语 copy 与稳定 reason。ask cap 根据客户端图像压缩、图片数和历史请求契约选定；其余 64 KiB。保持 legacy 的 action/auth 路由顺序，先用有界读取隔离风险；check-usage 保持鉴权先行。
- 验收：声明超限及无长度的流超限都返回 413；ask/admin 超限不调用 auth/provider；正常请求不变。
- 定向测试：新增 TS 请求体/adapter 回归，`test/ask-claude.test.js`、`test/cloudflare-billing-admin.test.ts`、`test/cloudflare-check-usage.test.js`、`test/performance-timing.test.ts`、`test/on-demand-diagrams-api.test.ts`、`test/i18n-copy.test.ts`、`test/i18n-cjk-ratchet.test.ts`；按需 Cloudflare/tests tsc。若抽取旧 helper 必须 rg 旧引用并补跑对应测试。

实施记录（2026-10-22）：新增 TypeScript 有界请求体读取器，先按 Content-Length 拒绝，再逐块按原始 UTF-8 字节计数，流超限时取消读取；ask、app-settings、manual-payment、check-usage 返回双语 JSON 413 和稳定 `request_body_too_large`。ask 保留 timing 埋点并注入 reader，legacy adapter 保留原 action/auth 处理顺序，check-usage 仍先鉴权。ask 设 16 MiB：最多 4 张、每张目标 900 KiB，base64 约 4.8 MiB，余量容纳历史与文字；app-settings/check-usage 设 64 KiB。与清单差异：manual-payment 设 3 MiB，因为原 `proofDataUrl` 合约允许 2 MiB 二进制收据，base64 约 2.67 MiB，64 KiB 会使合法付款凭证失败。新增 `test/cloudflare-request-body.test.ts` 8 项，覆盖字节边界、多字节分块、取消、长度声明、各 native handler 及常规请求；原有相关测试范围照清单。当前 Node 20 不支持指定的 `--experimental-strip-types`，未运行单元测试；类型检查由主 agent 汇总执行。未运行完整 verify、构建或浏览器。

最终验证（主 agent，Node v24.21.0）：
- 点名 20 个相关测试文件 241/241 通过（含 study-domain-lifecycle、account-self-deletion、notebook-materials-lifecycle-review、account-lifecycle、cloudflare-request-body、ask-claude、cloudflare-billing-admin、cloudflare-check-usage、performance-timing、study-timing、server-timing-summary、on-demand-diagrams-api、compat-adapters、cloudflare-worker、i18n-copy、i18n-cjk-ratchet 等）。
- 回退 lifecycle/account-lifecycle 改动后，新增/改写的两项 #20 回归测试失败，恢复后通过。
- `npm run typecheck`（app/tests/cloudflare/symphony 四套）通过；`git diff --check` 通过。
- 全量 `npm test`：4192 项中 4188 通过；失败的 4 项（cloud-backup-cas-sql 时区、combined-p4-search-sql 依赖浅克隆缺失的历史提交、mcp-widgets-build 摘要、symphony 配置重载）在未改动的 main 上同样失败，属本机环境问题。未跑 `npm run build`。
