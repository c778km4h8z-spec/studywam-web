# CSP / PWA / Web Analytics 热修

## 调查与决定

线上证据由用户提供：主站 CSP 阻止 head 内联恢复脚本及 Cloudflare Web Analytics。现有 `withStaticSecurityHeaders` 不消费响应流；继续保持。恢复脚本必须保持经典内联、head 内首于 module/modulepreload，保留 `data-pwa-recovery`。不添加 unsafe-inline / unsafe-eval，不给 connect-src 添加 data:。

| 批次 | 执行者 | 分支 | 状态 |
|---|---|---|---|
| CSP hash 与分析域名 | Codex 主审 + 子 agent 实现 | fix/audit-1110-csp-pwa-insights | 本地完成，未推送/发布 |

## 实施清单与验收

1. `scripts/pwaRecoveryPlugin.ts` 抽出同目录 TypeScript helper：沿用当前 esbuild 选项和 script 结束标签转义；统一生成脚本正文及 SHA-256 标准 base64。插件使用 helper，刷新提交到仓库的 `cloudflare/api/pwaRecoveryHash.generated.ts`。单独的 TypeScript 生成入口及 `wrangler.jsonc` custom build 命令保证 Worker 独立打包也重算；运行时仅导入生成常量，不引入 Node/esbuild。
2. `cloudflare/api/securityHeaders.ts` 在 script-src 加生成 hash、static.cloudflareinsights.com，connect-src 加 cloudflareinsights.com。不读 body，不改其他安全头、OAuth 或 vmq 路由，不改生产开关/密钥。
3. `test/security-headers.test.ts` 更新精确 CSP 断言；从插件真实注入的 script 正文独立算 SHA-256 并与生成常量及实际 CSP 比较，直接从源码测试、不要求先完整构建。既有 `test/pwa-recovery.test.ts` 注入契约保留。检查对旧路径/函数名/CSP 的测试引用。
4. 若生成记录落后于源码，测试应失败；Vite/Worker 构建自动重新生成。生成文件已提交，因此独立类型检查无需先构建。

## 本批测试范围

- `node --experimental-strip-types --test test/security-headers.test.ts test/pwa-recovery.test.ts`
- 因涉及 Worker 打包接线，另跑 `node --experimental-strip-types --test test/cloudflare-worker.test.js`；如抽取影响其他架构测试，加入定向范围。
- `npm run typecheck:cloudflare`、`npm run typecheck:tests`、用户明确授权的全量 `npm test`、`git diff --check`。
- 禁止 npm install、npm run verify、npm run build、浏览器；同一失败不重试超过两次。只做一次本地提交，不 push、不开 PR。

## 安卓影响

APK 打包同一份网页。Worker 响应头作用于在线 studywam.com，App 若加载线上页会马上收到新头；内联恢复脚本重新生效影响网页 PWA/SW。此次保留恢复脚本正文与运行行为，只调整构建 hash 生成、Worker CSP 和测试；无需新增前端运行逻辑。未来前端变更须下次 APK 打包才带入。网页/安卓真机未验证，不发布。

## 实施记录

2026-11-10：按清单完成。`scripts/pwaRecoveryHash.ts` 保留原 esbuild 参数和结束标签转义，Vite `buildStart` 与 Wrangler custom build 入口自动刷新生成常量；HTML handler 不落盘，测试不会掩盖过期 hash。当前 hash 为 `sha256-WuQxmMaxrUhba9JmvrylI/9+S9oYbfCY6cXCIkhjugs=`，与用户生产证据一致。新增精确 CSP 放行和实际注入正文 hash 对照，原响应 body 流契约及 OAuth/vmq 回归断言均保留。

验证：

- `node --experimental-strip-types --test test/security-headers.test.ts test/pwa-recovery.test.ts`：54/54。
- `node --experimental-strip-types --test test/cloudflare-worker.test.js test/router-host.test.js`：22/22；因抽取插件逻辑补跑读取 Vite/Wrangler 配置的架构测试。
- `npm run typecheck:cloudflare`、`npm run typecheck:tests`：均通过，无需先构建。
- 用户授权的 `npm test`：退出 1，两批合计 5831 项，5830 通过、1 失败。唯一失败为 `test/mcp-widgets-build.test.ts` 的 `portable widget resource is reproducible, self-contained and within the mobile payload budget`，断言 `Update both widget artifacts after changing the source`。干净 `origin/main d6e7957` 临时 worktree 上单独复现（2 项，1 通过、1 失败），相同生成 digest `e45f4c18…` 对提交 digest `08aa2cd3…`；本批未改 widget 源码或产物，不扩大热修范围。基线临时 worktree 已移除。
- `git diff --check`：通过；未运行 npm run verify、npm run build、浏览器或安卓真机，也未安装依赖。

差异：无产品行为差异；额外加入 router-host 架构测试。恢复脚本运行正文不变，仅前端构建工具抽取与 hash 产物新增，非“只改 Worker 与测试”。安卓影响见上节；网页/安卓均需发布前实际验收。未推送、开 PR、部署、执行迁移或改密钥/生产开关。
