# SEO 基础清单（2026-10-31）

用户简报：`/workspace/studywam/.codex-briefs/seo-basics.md`。本轮只编辑、测试，不提交、推送或部署。

| 批次 | 执行者 | 分支 | 状态 |
| --- | --- | --- | --- |
| SEO1 | Codex 子 agent；主 agent 审核 | feat/seo-basics | 实施完成，构建受环境权限阻塞 |

## SEO1：静态索引与分享信息

- 文件：`public/sitemap.xml`、`public/robots.txt`、`index.html`、`test/seo-basics.test.ts`。
- Sitemap 仅列 `https://studywam.com/`、`https://studywam.com/privacy`、`https://studywam.com/terms`。法律页采用页面 canonical 和互链中的无扩展名地址，Workers 默认 HTML handling 支持该地址；验收时核对构建产物与本地资产服务。
- `/login` 不在路由表，规范化回首页，不重复列入。`/help` 默认关闭，其余功能需登录。不列 API、付款图片、账号页面。
- robots 严格使用简报的四行内容，不复制 Cloudflare managed block。
- 标题：`StudyWAM｜AI 引导做题、追问与讲题检查`。
- 描述：`StudyWAM 是帮助学生把题目想明白的 AI 学习工具。支持拍照或输入题目，在多轮对话中继续追问、补充图片，查找作业中的错题，并通过讲题检查获得反馈，整理错题与学习卡片。`
- 依据：README「关于拍照录入」及讲题检查描述；public/privacy.html「我们是谁」「学习时产生的内容」。不承诺未有功能、不提价格。
- head 保留原 theme、manifest、icons，增加 description、canonical、OG、Twitter；分享图用现有 icon-512.png（512×512），Twitter summary。静态中文元数据按本次简报明确要求，不新增组件/hook 文案。
- 验收：XML 用 JSDOM XML parser 解析并限制 URL 白名单；HTML 用 DOM 检查唯一元数据、title 与图片尺寸；验证 run_worker_first 通配规则不匹配两项 SEO 资产，并调用 Worker 确认传给 ASSETS。

## 本批测试范围

`node --experimental-strip-types --test test/seo-basics.test.ts test/legal-pages.test.ts test/pwa-recovery.test.ts test/product-mode.test.js test/router-host.test.js test/cloudflare-worker.test.js test/wrangler-production-parity.test.ts test/listen-payment-routing.test.ts`

之后主 agent 按简报运行 `VITE_SUPABASE_URL=https://example.supabase.co VITE_SUPABASE_PUBLISHABLE_KEY=placeholder npm run verify:deploy`（四套 typecheck + 构建），并核对 dist 中 SEO 文件与 head。禁止完整 verify、全量测试、浏览器或截图。子 agent 不运行构建与全量 typecheck。

## 实施记录

实施记录（Codex，feat/seo-basics）：新增只含首页、隐私页、用户协议页的 sitemap 与四行 robots 规则；首页补齐 description、canonical、Open Graph 与 Twitter summary 元数据，分享图使用既有 512×512 图标并声明尺寸。新增 SEO 专项测试验证 XML 根节点/命名空间及精确 URL 白名单、robots 全文、唯一 head 元数据与既有主题色/manifest/icons、PNG 文件头尺寸、`run_worker_first` 不匹配静态资源，以及 Worker 将原 Request 交给 `ASSETS`。主 agent 审阅文件并复跑计划内 8 文件，93/93 通过；`git diff --check` 通过。

补充验证：`scheduled-maintenance`、`frontend-auth-build-guard`、`combined-service-worker` 共 11/11 通过；额外 `mcp-widgets-build` 1 项失败，原仓库生成文件与当前工具生成摘要不同，与 SEO 文件无关。`verify:deploy` 首次发现新测试使用了 TypeScript 7 不再提供的 JSONC API，已改为局部提取数组；最终使用简报指定占位环境变量重跑，四套 typecheck 均通过，Vite 构建因共享 `node_modules/.vite-temp` 只读（EROFS）失败。构建提权请求被用户拒绝，因此未产出/验收 dist，不表示构建成功；prebuild 更新的无关 MCP 生成文件已恢复原样。未跑完整 `npm run verify`、全量单元测试或浏览器。

路由与 head 审核：`/login` 属未知路径，会回 `/`；`/help` 需显式打开构建开关。法律页 canonical 和相互链接均为 `/privacy`、`/terms`；当前资产配置未覆盖 HTML handling。Worker 对 sitemap/robots 请求直通 `ASSETS`，无拦截；仅 HelpPage 临时设置 document.title 并在卸载恢复，主页无 title setter；pwaRecoveryPlugin 仅向 head 注入恢复脚本，不重写元数据。本地 Wrangler HTTP 检查也因日志目录只读且提权请求被拒而未完成，仍需在允许的环境核对 HTTP content-type 与法律页无扩展名地址。

与计划差异仅为上述环境阻塞，未提交、推送或部署。安卓影响：仅静态 head 与公开索引资产，无会话、存储、CSP、service worker 或外部脚本变化；APK 的标题元数据随下一次打包带上。
