# 2026-11-10 审计 PR2：主站安全响应头

## 分工与范围

| 批次 | 执行者 | 分支 | 状态 |
|---|---|---|---|
| PR2 | Codex 子 agent 实现、主 agent 审核 | `fix/audit-1110-security-headers` | 本地实现完成；全量存在基线/环境失败，未发布 |

基线：`origin/main` `717253f`。用户要求一次提交，不推送、不开 PR。

## 调查与决定

- Worker 静态兜底目前直接返回 `env.ASSETS.fetch`；OAuth 同意页另有 DENY / frame-ancestors，保持其现有保护。
- `wrangler.jsonc` 的 `run_worker_first` 只包含 API 等路径，真实静态资源会绕过 Worker。改成 `true`，确保所有静态响应经过统一安全头模块。会增加 Worker 请求量；现有 Smart Placement 可能增加静态请求延迟。依据：https://developers.cloudflare.com/workers/static-assets/binding/ 。
- `index.html` 无内联入口脚本；Turnstile 从 challenges.cloudflare.com 加载。生产 CSP enforce，不加 unsafe-eval 或脚本 unsafe-inline，不采用 Report-Only。
- `style-src 'self' 'unsafe-inline'`；图片 self/data/blob/https，字体 self/data，worker self/blob；connect self + HTTPS/WSS Supabase + Turnstile；frame 仅 Turnstile；default self，object none，base self，form self，frame-ancestors none。保留同源媒体及 blob 媒体以兼容本地录音回放。

## 文件、规则与验收

1. `cloudflare/api/securityHeaders.ts`：纯响应包装函数，复制 Headers，保留 body/status/statusText/cache/etag/content-type；所有静态资源 nosniff，按媒体类型精确识别 HTML，添加完整 CSP、DENY、strict-origin-when-cross-origin。
2. `cloudflare/worker.ts`：只包装静态兜底，不触碰 API、vmq、OAuth 或 MCP 返回逻辑。
3. `wrangler.jsonc`：静态资源先经过 Worker；维持 SPA fallback 与已有绑定。
4. `test/security-headers.test.ts`：验证完整指令、允许域与禁止项、静态 HTML/非 HTML/HEAD/304 的正文和元数据保留、API JSON、vmq 文本、OAuth DENY。
5. `test/seo-basics.test.ts`：将旧的「SEO 不经过 Worker」断言更新为全部资产先过 Worker，保留 sitemap/robots 的内容类型、正文、缓存委托断言。

## 每个 PR 的测试范围

- `node --experimental-strip-types --test test/security-headers.test.ts test/cloudflare-worker.test.js test/seo-basics.test.ts test/router-host.test.js test/wrangler-production-parity.test.ts`
- `npm run typecheck:cloudflare`、`npm run typecheck:tests`
- 用户本轮明确授权 `npm test` 全量单元测试。
- `git diff --check`。禁止 verify、build、浏览器驱动、付费模型调用。

## 安卓影响与发布验收

APK 打包同一份网页，WebView 主机名同样是 studywam.com；Worker 头作用于在线 studywam.com。登录、Turnstile、存储、SW/PWA 都可能受 CSP 影响。网页需硬刷新并确认旧 SW 缓存已更新；安卓要下次打包才带上网页更新，若 App 加载线上页则会马上收到响应头。本次仅本地交付，不代表网页或安卓实际验收通过；发布前两边应验证登录/Turnstile、公式/示意图/内联样式、支付、存储与 SW/PWA，安卓全新安装和覆盖升级登录待真机验收。

## 实施记录

- 已新增 `cloudflare/api/securityHeaders.ts`，复制静态响应 Headers、复用 body stream 并保留 status/statusText、Content-Type、Cache-Control、ETag 等元数据。所有静态响应补 nosniff；仅精确 HTML 媒体类型（text/html、application/xhtml+xml，忽略大小写和参数）增加 enforce CSP、DENY、strict-origin-when-cross-origin。
- Worker 只包装最后的 Static Assets fallback；`run_worker_first` 改为 true，保留 SPA fallback 和其他绑定。API、vmq、OAuth 和 MCP 分支不改；OAuth 同意页原有 DENY / frame-ancestors / no-referrer / no-store 原样保留。
- 新增 15 项安全头测试，覆盖完整 CSP 指令与许可域、禁止 unsafe-eval/脚本 unsafe-inline、静态 HTML/非 HTML/HEAD/304 的正文和元数据保留、API JSON、四个 vmq 文本入口和 OAuth DENY。SEO 测试改为所有资产先经过 Worker，保留并加强 sitemap/robots 正文、MIME、Cache-Control、ETag 与资产委托断言。
- 相关测试：`node --experimental-strip-types --test test/security-headers.test.ts test/cloudflare-worker.test.js test/seo-basics.test.ts test/router-host.test.js test/wrangler-production-parity.test.ts`，44/44 通过；`git diff --check` 通过。`npm run typecheck:cloudflare` 与 `npm run typecheck:tests` 均退出 0；用户授权的 `npm test` 退出 1：资源密集批次 12/12，普通批次 5770/5774（合计 5782/5786）；未跑 verify、build 或浏览器。
- 与初始清单差异：connect-src 最小补充 `wss://studywam.com`，兼容主 agent 核对的同源联机 WebSocket；[MDN connect-src](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/connect-src) 说明 `'self'` 在部分浏览器不会匹配 WebSocket scheme。除此之外按清单实现，无迁移、生产开关或密钥变更。
- 安卓影响：仅完成代码层验证，网页及安卓登录/Turnstile、公式/示意图/内联样式、支付、存储和 SW/PWA，以及安卓全新安装/覆盖升级仍待发布前实测；所有静态请求进入 Worker 后的调用量与 Smart Placement 延迟影响尚未实测。本次按用户要求一次本地提交，不推送、不开 PR。

- 全量测试环境核对：共享 Vite 8.2.2 / esbuild 0.28.1 与基线 lock 的 8.3.7 / 0.28.2 不一致。widget 构建一致性失败已在未改动的 `717253f` 临时副本复现，actual digest 同为 `e45f4c18`，expected `08aa2cd3`；未重新生成 widget、未安装或改动共享依赖。原始日志位于工作区外 `../logs/pr2-baseline-widget-test.log`。

- 全量其余失败：`multiplayer-rooms.test.ts`、`teammates-cloud-server.test.ts`、`teammates-cloud-sync.test.ts` 三个文件进程被 SIGKILL 终止，无断言错误。全量结束后用 `node --experimental-strip-types --test --test-concurrency=1 test/multiplayer-rooms.test.ts test/teammates-cloud-server.test.ts test/teammates-cloud-sync.test.ts` 串行复跑一次：34/35，后两文件全部通过，multiplayer-rooms 再次进程级失败（非断言失败）。其原因未确认，不宣称全量通过；没有继续重试或扩大修复。日志 `../logs/pr2-npm-test.log`、`../logs/pr2-killed-files-rerun.log`。安全头相关 44/44 与两套类型检查均通过；本批改动不涉及上述三个测试的业务实现。
- 主 agent 完成 diff 主审，保留全部既有业务断言；只将旧静态绕过 Worker 的配置断言改为确保安全头真正执行。依赖以本 worktree 本地目录链接共享顶层包，Vite 缓存留在本地；未 npm install、未写共享 node_modules。未跑完整 verify、生产 build 或浏览器 / 安卓实测。
