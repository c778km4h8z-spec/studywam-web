# PR4：MCP widget 静态资源按需加载

## 分工与决定

| 批次 | 执行者 | 分支 | 状态 |
| --- | --- | --- | --- |
| PR4 | Codex 子 agent 实现、主 agent 审核 | fix/audit-1110-mcp-widget-lazy | 主 agent 审核及验证通过，本地完成 |

基于 main 717253f。widgetTools.ts 静态导入约 620KB 的生成模块，开关关闭仍进入 Worker。改用 ASSETS 静态 HTML；不采用本地动态 import。默认开关保持关闭，不改 CSP、权限或存储协议。静态 HTML 无用户数据与密钥。只本地提交，不推送。

## 文件、规则与验收清单

1. scripts/mcp/buildWidgets.ts：同一 HTML 同时输出 cloudflare/api/mcp/widgets.generated.ts 与 public/mcp-review-widget.txt；保留 SHA256、外部依赖拒绝与 512KiB 预算。保持现有生成 API 或清晰调整其测试。不得运行项目 build/verify；仅允许通过已有 widget 单测执行生成逻辑，写出生成产物。
2. cloudflare/api/mcp/widgetTools.ts：删除生成模块导入，WidgetAccess 加异步 loadHtml。只在 resources/read 通过开关、scope、beforeCall 及再次开关检查后加载，保留原有 CSP meta、403 与 resources/list。
3. cloudflare/api/mcp/server.ts：注入 env.ASSETS.fetch loader，loader 内再次检查 enabled。使用静态路径 /mcp-review-widget.txt（避免 HTML 规范化重定向）；拒绝非成功响应，不能返回错误页作为 HTML。
4. test/mcp-widgets-build.test.ts、test/mcp-widgets.test.ts、test/helpers/mcpWidgetHarness.ts 及搜索到的相关引用：协议测试使用短 stub HTML；检查 disabled/list/tools 不读 ASSETS、read 才读、缺失资源失败、关闭与缺 scope 不读；生成测试检查两份产物一致、digest、CSP 与预算，并防止 Worker 再引入 generated。可用单测显式环境开关更新产物，不在普通测试里自动修改。
5. docs/ROADMAP.md：现在在哪加本地完成状态与本计划链接。本计划末尾补实施记录、测试结果、偏差、安卓影响（仅 MCP 服务端资源装配，不改 App CSP/登录/存储）。

## 测试范围

先搜索所有 widgets.generated / WidgetAccess / widgetTools / buildWidgets 引用；相关 mcp-widget 测试、npm test（用户本次明确授权全量）、npm run typecheck:cloudflare、npm run typecheck:tests、git diff --check。禁止 npm run verify、npm run build、npm run typecheck、浏览器、npm install。相同失败最多重试两次。主 agent 复核 diff 与测试后做一次指定中文本地提交，报告写到工作区外指定 logs/pr4-widgets-report.md。不 push、不 PR、不合并、不部署。

## 实施记录

2026-11-10（Codex 子 agent，本地实现）：

- `buildWidgets()` 明确返回同次生成的 `module`、`html` 和 `digest`，CLI 通过 `writeWidgetArtifacts()` 写出两份产物；生成测试仅在 `UPDATE_MCP_WIDGETS=1` 时显式写文件。保留 512KiB 预算、SHA256、自包含与外部资源拒绝检查；既有 `widgets.generated.ts` 重新生成后字节一致。
- Worker 入口和 widgetTools 不再导入 generated；`WidgetAccess.loadHtml` 只在 resources/read 通过 enabled、scope、rate admission 和 enabled 再检查之后调用，ASSETS loader 本身再检查 enabled。非成功响应、重定向、非 `text/plain` 或 fetch 异常均失败，不返回错误页。resources/list、tools/list 与 tools/call 不读资源；原 MCP mimeType / CSP metadata 保持一致。
- 协议测试改短 HTML stub，新增 scope / rate / admission 后关闭不加载、缺资源 / 重定向 / 错误 MIME / fetch 失败，以及 Worker 不导入 generated 的架构断言。
- 定向测试：`node --experimental-strip-types --test test/mcp-widgets-build.test.ts test/mcp-widgets.test.ts test/mcp-widget-ui.test.ts test/mcp-widget-sync.test.ts test/mcp-widget-nodes.test.ts`，**40/40 通过**。`npm run typecheck:cloudflare`、`npm run typecheck:tests` 通过；主 agent 全量 `npm test` **5793/5793 通过**（资源密集批次 12，普通批次 5781），退出 0。未跑完整 verify、构建命令、浏览器、安装依赖。
- 生成步骤：`UPDATE_MCP_WIDGETS=1 node --experimental-strip-types --test test/mcp-widgets-build.test.ts`；本次在五份定向测试上使用该开关执行，新增静态资源与 generated 模块解码 HTML 完全一致。
- 与初版清单差异：采用 `.txt` 保存完整 HTML，ASSETS 路径为 `/mcp-review-widget.txt`。主 agent 核对现有 Workbox 会预缓存所有 HTML，选择 txt 可避免默认关闭的 widget 进入 App 预缓存，也避开 Cloudflare HTML 路径规范化；MCP 返回的 mimeType 仍为 `text/html;profile=mcp-app`。不修改 PWA 配置。
- 安卓影响：仅 MCP 服务端资源装配，未改 App CSP、登录、存储、service worker 或外部域名；无 APK 行为变更，无数据库迁移或生产开关变更。未发布、推送、开 PR 或部署，真实 MCP 宿主验收待后续授权。

主审收尾：核对所有 Worker 源码均无 generated 引用，静态文件 SHA256 与原 digest 一致。资源异常使用错误代码 `mcp_widget_asset_unavailable`；改后协议测试 **12/12** 通过。暂存全部九份文件后 `git diff --cached --check` 通过。未构建或测量最终 Worker bundle，包内无 HTML 的结论依据源码依赖断开与架构回归测试。
