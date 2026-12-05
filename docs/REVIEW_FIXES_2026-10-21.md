# 账号删除与对话读取：四项审查修复

基线 main `7473ddef`。仅修本次四项，不扩审计，不改 SQL、配置、线上数据、模型或前端。一个修复分支 `codex/fix-account-conversation-review-2026-10-21`，一个 PR，不合并。

## 核查结论与最小行为

1. 已确认：永久 deleting fence 不允许降级为 banned，但到期封禁状态查询仍按 banned 删除，触发 CAS 冲突，挡住状态与删号重试。`accountRestriction` 对已 `deleting` 的账户不再启动封禁保留期清理，返回正在删除状态，由已有明确确认的删号流程继续。不能把 deleting fence 降级或放宽 stale-ban 校验。回归必须模拟被封用户删号失败→保留期满→状态查询→删号重试；永久标记和迟到写保护仍在。
2. 已确认：`assertNoPendingRecognition` 抛普通 Error，经状态 API 变成 500。最小改为携带 503/稳定 reason 的既有 HttpError，复用 `accountServerCopy.deleteIncomplete`，不泄露机器异常，不退款/重试模型。原未知回执/R2 不删断言保留，补 HTTP 503 断言。
3. 已确认：`accountRestriction` 的 currentBan 重读少 reason/deleting，直接返回时字段丢失。补完整返回字段；测试查询夹具必须实际按 select 投影，不能无条件返回全行而假通过。验证撤销/改变封禁与正在删除状态保留，不修改账号状态。
4. 已确认：schema-1 GET 的 JSON.parse/validate，PUT 的旧 assets 读取可抛出未处理异常。对已有存储文档的解析和校验显式返回 503 `conversation_document_invalid`，复用既有中英文 conversationInvalid/originalInvalid。无效旧 assets 不得当 [] 继续覆盖；保持哈希、字节上限、身份、图片保留、CAS 与请求侧 400 检查。正常旧会话仍可读取/写回。不猜测修补旧内容，不删除或重写云端数据。队友读取同一处裸 JSON.parse 可一并纳入已有 try，保持既有校验语义。线上周期性 500 的归因未证实，不访问线上日志。

## 文件与限定验收

- 实现仅 `cloudflare/api/account-lifecycle.ts`、`cloudflare/api/studyDomain/lifecycle.ts`、`cloudflare/api/handlers/conversations.ts`。
- 回归：`test/study-domain-lifecycle.test.ts`、`test/account-self-deletion.test.ts`、`test/account-lifecycle.test.js`、`test/learning-memory-d1-lifecycle.test.ts`、`test/scheduled-maintenance.test.ts`、`test/conversation-cloud.test.ts`、`test/teammates-cloud-server.test.ts`。必要时在其中加入小型可注入 HTTP 夹具，不引入线上服务。
- `node --experimental-strip-types --test --test-concurrency=1` 后接以上具体文件。失败只修并复跑受影响文件，保留命令真实退出码与通过数。
- 分别顺序运行 `npm run typecheck:cloudflare`、`npm run typecheck:tests`，以及 `git diff --check`。不跑 verify、npm test、全 test、合并 typecheck、构建或浏览器。
- 不搬模块或改 API 名；如确需抽取内部解析函数，先 rg 旧路径/函数的测试引用，仅加入真正受影响的文件，不无差别扩大。
- 实施前先记录新回归在修复前确实失败；通过后写下准确测试数、差异与限制。子 agent 仅实施、验证，不提交/推送；主 agent 审核后再授权中文提交和普通非 main 推送，主 agent 建 PR。

## 实施记录（2026-10-21，代码验证完成，未合并/上线）

- `accountRestriction` 在读到 `deleting=true` 时返回现有状态，不进入到期封禁清理；永久 deleting fence、旧 ban CAS 与迟到写保护保持不变。新增真实 D1 fence 加账号 HTTP handler 的失败注销→保留期到期→状态查询→重试成功回归。
- `assertNoPendingRecognition` 改抛 `HttpError(503, accountServerCopy.deleteIncomplete, "recognition_billing_pending")`。状态端 HTTP 结构和未结识别页/资料保留均有断言，原 unknown receipt / R2 不删测试保留。
- currentBan 重读补齐 `reason` 与 `deleting`；并发封禁变化测试的 Supabase 夹具按真实 select 字段投影，确认返回包含全部字段。重读若发现相同 ban version 已并发进入 `deleting`，直接返回该完整状态，不尝试 banned CAS。
- schema-1 GET 与 PUT 的已存 R2 正文均捕获 JSON 解析和 `validateConversation` 失败，分别返回 `conversationInvalid` / `originalInvalid` 的 503 `conversation_document_invalid`。Teammate GET 的旧 JSON 解析失败也映射为 503，既有 teammate validator 的错误语义保留。哈希正确但正文 JSON 无效、缺 assets、或 schema 校验失败时，GET 和 PUT 都断言无 R2 写入、无 CAS commit、无覆盖；正常往返、图片、请求 400、哈希与 CAS 回归继续通过。
- 修复前证据：`/tmp/studywam-review-20261021-regressions-before-fix.log`，三文件综合首轮 30 项中 24 pass / 6 fail，真实 `EXIT_CODE=1`；坏 JSON HTTP 500 和 pending recognition HTTP 500 等回归如期失败，currentBan 投影夹具当时缺迁移。补足测试 schema 后 `/tmp/studywam-review-20261021-projection-before-fix.log` 单文件 9 项中 6 pass / 3 fail，真实 `EXIT_CODE=1`，分别复现过期删除状态 500、pending 500、以及 currentBan 缺 `reason` / `deleting`。
- currentBan 同版并发进入 `deleting` 的新回归在 guard 前复现 `cas_miss`：`/tmp/studywam-review-20261021-deleting-reread-before-guard.log`，10 项中 9 pass / 1 fail，真实 `EXIT_CODE=1`；加重读 guard 后 lifecycle 文件 10/10（`/tmp/studywam-review-20261021-study-domain-reread-guard-after.log`，`EXIT_CODE=0`）。
- 修复后七个点名测试共 54 项通过：lifecycle 文件 10/10，其余四个点名文件 23/23（`/tmp/studywam-review-20261021-remaining-targeted.log`，`EXIT_CODE=0`）；conversation 与 teammate 文件在 `/tmp/studywam-review-20261021-regressions-after-fix.log` 中通过。`npm run typecheck:cloudflare`、`npm run typecheck:tests` 均退出 0，最终 `git diff --check` 退出 0。类型检查只保留了工具输出，没有另外写日志文件；Cloudflare 类型检查在本次重读 guard 前执行，tests 类型检查在新增回归后再次执行。
- 未跑完整 `verify`、构建或浏览器；未访问线上日志、未推测或修复线上周期性 500 来源，也未转换或改写云端旧数据。代码验证完成；本分支未合并或上线。
