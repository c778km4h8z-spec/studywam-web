# Netlify 退役计划

2026-09-22。对应 ROADMAP D4；用户授权自主完成可执行部分，需人工/生产权限的步骤跳过。

## 已有状态

Cloudflare 是线上 API，Supabase 继续承载数据库与鉴权，R2 承载大文件。`wrangler.jsonc` 已有每 10 分钟 cron，Worker 已编排六项维护任务；此工作区无法证明它们已在线运行。原 ROADMAP 的“未配置 cron”描述已过期。

## 本批：代码脱离旧部署目录

1. 将 `_lib` 22 个既有服务端模块，以及 Worker 传递依赖的 handler factories 和两项维护核心移到 `cloudflare/compat/`。这里是旧调用协议的服务端兼容实现，不属于浏览器共用纯逻辑，因此不放入 `shared/`。
2. Cloudflare 全部改用迁后模块，要求递归依赖图不再进入 `netlify/`，也不加载 `@netlify/functions`。原 JS 协议实现保持 JS，属于 AGENTS 允许的窄范围兼容迁移；新增护栏测试使用 TS。
3. 原 Netlify 文件保留薄重导出；流式回答仅在旧入口调用 Netlify stream 适配器；两项 scheduled 入口仅保留 Netlify schedule 包装。两边使用同一份业务实现，便于回滚。
4. 不改变 handler factory 参数、鉴权、权益、计费、队列 fence、维护策略、cron 频率、环境变量和存储规则。既有双运行时测试保留，源码断言迁到确切实现，同时新增旧入口同一导出身份和依赖图护栏。
5. 验证现有全套测试、四套类型检查、前端生产构建、Worker 本地 dry-run 打包与 diff 检查。不得进行真实模型调用或线上写操作。

## 后续生产步骤（本轮跳过）

- 在正式仓库基于远端提交应用补丁，授权 push，再按 AGENTS 从已 push 的 cloudflare-migration 部署。
- 查看 Worker cron 日志，确认六项任务实际执行成功，R2 / 队列 / Supabase 环境具备权限；不能只看 scheduled 总体返回成功，要看各任务结果。
- 确认新环境稳定后停用 Netlify 定时任务、删除旧站点；最后再删除薄入口、Netlify 配置/依赖与仅为旧运行时服务的测试。
- 不另定财务日志保留天数，不开启尚未确认的生产清理策略。

回滚：恢复部署前 Worker 版本；本批保留 Netlify 入口且没有修改数据库、生产开关或密钥。

## 本批实施记录

- 迁出 32 个模块（22 个 `_lib`、8 个 handler factory 模块、2 个维护模块）；旧入口保留兼容重导出或平台包装。仅剥离 Netlify stream/schedule 包装，32 份业务实现逐字核对不变，SHA 记录见 `netlify-migration-evidence.json`。
- Worker 的全部本地递归打包依赖不进入 `netlify/`，也不导入 `@netlify/functions`；旧 URL 别名仍保留以兼容现有调用，不等于依赖旧部署。新增两项护栏分别检查打包图和全部兼容入口的导出身份，原双运行时行为测试保留。
- 相关 190 项测试通过；最终 `TZ=Asia/Shanghai npm run verify` 真实退出 0，**1382 / 1382**，四套类型检查、前端构建通过。`wrangler deploy --dry-run` 真实退出 0（仅本地打包，未上传部署），Worker 2863.99 KiB / gzip 541.90 KiB。`git diff --check` 通过。
- 没有改 SQL、生产设置、密钥、计费规则、任务状态机或 cron 频率；未发真实模型请求。
- 用户本轮十项决定同步到路线图和专项计划；这是文档同步，不将 E11、管理员测试商品、退款新政策标成实现完成。A5 的不同 key 前缀在基线已存在，本轮页面回归确认无警告。
- 跳过：线上部署、检查真实 cron 日志、删除 Netlify 站点、删除旧入口与依赖。后者依赖线上接管证据，当前保留可回滚状态。

## 删除旧入口 · 2026-09-24

用户已删除 Netlify 站点，并授权移除旧入口、更新文档、本地提交。

- 删除 `netlify/`（25 个入口 + 22 个 `_lib` 重导出）、`netlify.toml`、`tsconfig.functions.json`、`typecheck:functions` 脚本与 `@netlify/functions` 依赖（lock 只减少 `@netlify/functions`、`@netlify/types`）；`tsconfig.json` / `tsconfig.tests.json` 去掉 `netlify/functions`。
- 保留 `/.netlify/functions/*` URL 路径：它是前端、Worker 内部派发与 `LEGACY_FUNCTION_PREFIX` 在用的协议路径，不是 Netlify 依赖。`cloudflare/compat/` 实现不变。
- 测试：双运行时用例去掉 Netlify 一侧，Cloudflare 一侧不变（account-lifecycle、cloud-backup、max-learning-insights、wrong-book-image-cloud、notebook-server-sync）；ask-claude / study-streaming / thinking-mode 改为直接测 `cloudflare/compat/ask-claude.js`（Worker 的 study-jobs 仍在用它）；product-mode 的云备份改测 Worker handler；router-host 的 SPA fallback 改为断言 `wrangler.jsonc` 的 `single-page-application`。批改定时恢复的判定改测 Worker 自己的 `shouldReconcile`（为此在 `cloudflare/api/jobs/scheduled.ts` 导出，逻辑不变），并补回原先由 Netlify handler 覆盖的「排队超时重新派发 / 刚派发不重复」两条断言；删除只测旧入口的 handler 派发段与「兼容入口重导出同一函数」用例。`claude/diagnostics/study-claim-delayed-response.ts` 与记忆工具 spike 的导入改指 `cloudflare/compat/`。
- 历史记录（`netlify-migration-evidence.json`、`claude/` 下 09-12 的迁移矩阵与验收快照）保持原样，不改写。
- 仍需人工确认：线上 Worker 版本是否带 `*/10 * * * *` cron，六项维护的逐项日志是否成功。Netlify 删除后这是唯一的定时维护来源。
- 验证：`npm run verify` 真实退出码 0，**1356 / 1356**（原 1403；减少的 47 项都是 Netlify 一侧的重复运行和旧入口身份用例，Cloudflare 一侧用例数不变），四套类型检查与生产构建通过；`wrangler deploy --dry-run` 退出 0（仅本地打包，未上传）；`git diff --check` 通过。
