# PWA 回退后普通刷新恢复

## 调查与决定（2026-10-28）

P1 调查时，等待中的 worker 必须点横幅才接管；回退后 HTML 与带哈希资源可能不匹配，主脚本加载失败时 React 横幅也无法挂载。P1 因此保留 `skipWaiting: false` / `clientsClaim: false`；恢复入口必须内联到 HTML、先于所有构建资源执行，不能依赖主 bundle。P2 已将配置决定改为 `skipWaiting: true` / `clientsClaim: false`，让新 worker 自动激活，旧页面仍保留原 controller 到下次导航。

| 批次 | 执行者 | 分支 | 状态 |
| --- | --- | --- | --- |
| P1 | Codex 子 agent | fix/pwa-sw-rollback-refresh | 已完成实现与主 agent 审核，本地提交交付 |

## P1 清单

- 文件：`src/pwa/PwaUpdatePrompt.tsx`、新增 `src/pwa/` TypeScript 恢复模块、必要的 `scripts/` PWA 注入插件和 `vite.config.js`；测试 `test/pwa-recovery.test.ts`，必要时补充 `test/router-host.test.js`。
- 构建时用 esbuild 将 TypeScript 恢复入口打包成无外部依赖的内联经典脚本，注入 head 最前面；不引入运行时新域名，不改 API 缓存。
- 启动已有 waiting 自动发送 SKIP_WAITING，激活后最多重载一次。普通刷新时启动检查发现的新安装也应接管；健康运行中后续更新仍显示可关闭横幅，用户点击才接管。
- 同源 `/assets/*` 脚本/样式加载失败、Vite 动态导入失败时，仅受 SW 控制的页面触发恢复：有界 update / 安装等待，waiting 接管；无可用 worker 或激活超时则 unregister 后重载。监听必须先于主脚本执行。
- 所有自动恢复共享持久的单次重载保护，sessionStorage 不可用时仍不能循环；所有等待有界，拒绝及离线错误不能成为未处理异常。不清空账号数据或缓存。
- 验收：模拟 SW 生命周期的独立测试覆盖启动 waiting、运行中 banner、安装竞争、资产失败、update 拒绝/超时、unregister 回退、存储异常及重载保护；插件测试证明内联入口在主脚本前，无 bundle 依赖。
- 文档：修正 `docs/HARNESS_REPLY_PLAN.md` 旧版存活说明；本文件记录实施与安卓影响；`docs/ROADMAP.md` 仅增加本修复状态。

## P2 追补清单（2026-10-28，开工认领）

| 批次 | 执行者 | 分支 | 状态 |
| --- | --- | --- | --- |
| P2 | Codex 子 agent | fix/pwa-sw-rollback-refresh | 主 agent 审核完成，本地提交交付 |

- 调查：P1 的恢复入口不能改写历史缓存 HTML；新 worker 留在 waiting 时，普通刷新仍可能继续使用旧 controller。用户决定主动激活但不主动 claim。
- 文件：`vite.config.js`、`src/pwa/recovery.ts`、`test/pwa-recovery.test.ts`、`test/router-host.test.js`、本文件、`docs/HARNESS_REPLY_PLAN.md`、`docs/ROADMAP.md`。
- 配置与行为：`skipWaiting: true` 配合 `clientsClaim: false`，新 worker 安装后主动激活，打开中的页面保持 controller 到下一次导航。更新就绪包含 waiting 和 active 与 controller 不同；后者恢复直接受保护重载，不注销可用新 worker。
- 生命周期：观察安装到 activated，不能在 installed 就丢掉监听；启动前已有更新且页面受控时自动恢复，普通刷新启动检查发现的更新同样恢复；正常导航新发现更新和健康运行中的更新只提示横幅，首次访问不自动刷新。waiting 仍支持 SKIP_WAITING 兜底。
- 资源失败保留有界 update / 安装等待 / 激活优先，失败才 unregister + 重载；保护、超时、内联恢复与原横幅保留。
- 验收：补 active 不同的启动、刷新安装、普通导航、运行中横幅、资源失败与保护测试，模拟激活不 claim；检查同一 controller 不误判。
- 本批测试：`PATH=/tmp/node22/bin:$PATH node --experimental-strip-types --test test/pwa-recovery.test.ts test/router-host.test.js`、`npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check`。禁止完整 verify、全部测试、聚合 typecheck、构建、浏览器与截图。
- 交付：主 agent 审核 diff 后，原分支上新增一次中文提交，不 amend P1；用户明确禁止推送、建 PR、合并和部署。安卓影响和双端未实测须记入实施记录。

## P3 API / OAuth 导航排除清单（2026-11-09）

| 批次 | 执行者 | 分支 | 状态 |
| --- | --- | --- | --- |
| P3 | Codex 子 agent | fix/sw-api-navigate-denylist | 实施与主审完成，本地提交交付 |

- 调查与决定：`/api/notion/callback` 是服务端 OAuth 回调；Worker 还将 `/oauth/*` 与 `/.well-known/oauth-*` 交给 MCP OAuth handler。它们均不能由 NavigationRoute 返回 SPA 外壳；排除 `/api/`、`/oauth/`、`/.well-known/` 三个前缀。
- 文件与规则：仅修改 `vite.config.js` 的 denylist 和中文用途注释；保持 `runtimeCaching: []`、`skipWaiting`、`clientsClaim`。在 `test/router-host.test.js` 原有 PWA 测试补同风格源码断言，保留 netlify/privacy/terms 断言。可从数组源码提取正则，验证服务端路径命中而 `/account` 不命中。
- 文档与验收：本节写实施记录，`docs/ROADMAP.md`「现在在哪」表格下、最新日期条目前补待合并部署记录，版本号待主 agent 合并后核对。
- 本 PR 测试范围：`node --experimental-strip-types --test test/router-host.test.js`、`npm run build`（缺配置时用仓库已记录的离线公开配置）、检查 `dist/sw.js` 实际 denylist、`git diff --check`。无需额外 typecheck；禁止完整 verify、全量测试、浏览器和截图。
- 交付：一次中文本地提交，不推送、不开 PR、不合并；不改密钥、生产开关、数据库。安卓共享 PWA，下次 APK 才带入；网页与安卓真实 OAuth 待验收。

### P3 实施记录

- 配置补齐 `/api/`、`/oauth/`、`/.well-known/` 排除规则与中文注释；原 netlify/privacy/terms 排除、空 runtimeCaching 与 SW 生命周期配置保持原值。另核对 `src/auth/supabase.ts` 的登录回跳为当前 SPA pathname，保留 SPA fallback。
- 既有 PWA 测试新增同风格源码断言，并提取完整 denylist 数组构造正则：Notion callback（含 query）、OAuth authorize/token/revoke-all 与两类元数据均命中，`/account` 不命中。
- 验证：Node v24.22.1，`node --experimental-strip-types --test test/router-host.test.js` **13/13**（主 agent 独立复跑通过）；`npm run build` 成功，实际 `dist/sw.js` 的 NavigationRoute denylist 含三个新前缀；`git diff --check` 通过。构建沿用 `VERIFY_2026-11-05_RESULT.md` 已记录的公开离线配置（`https://studywam-build.invalid`、`sb_publishable_local_verification_not_a_credential`），仅供构建验证，产物不用于部署。无安装依赖、无额外类型检查，未跑完整 verify、全量测试、浏览器或截图。
- 与清单差异：无；无迁移、密钥或生产开关变更。已审核完整 diff，仅本地交付，ROADMAP 保留待合并部署草稿，Worker 版本由主 agent 合并后补核。
- 风险与安卓影响：已安装的旧 SW 须发现并激活新版本后才生效；真实网页 OAuth 与安卓尚未验收。共享 PWA 修复在下次 APK 打包时带入，发布前仍需双端验证，安卓版需全新安装与覆盖升级登录验收。

## P1 验证约束（历史）

`node --experimental-strip-types --test test/pwa-recovery.test.ts`、`node --test test/router-host.test.js`、`npm run typecheck:app`、必要的 `npm run typecheck:tests`、`git diff --check`。用 rg 检查抽取逻辑的旧路径引用，纳入相关测试。禁止完整 verify、全部 test/*、聚合 typecheck、生产构建、浏览器驱动和截图。本任务仅本地提交，不推送、不建 PR、不合并、不部署。

## 实施记录

2026-10-28，P1 实现与主 agent 审核完成，按本批本地提交交付；本批不推送、不建 PR、不部署。

- 新增无依赖 `src/pwa/recovery.ts` 与 `recoveryEntry.ts`；`scripts/pwaRecoveryPlugin.ts` 用 esbuild 打包为内联经典脚本，在构建 HTML 的 head 最前面执行，先于 Vite 主入口和 preload。React 横幅只订阅共享单例及发出用户更新动作，不再注册另一套 worker / 监听器。
- 启动已有 waiting 自动接管；本次普通刷新（Navigation Timing 的 `reload`）检查发现的安装等待完成后接管。正常导航和运行中发现的更新保留可关闭横幅；初次安装不打断用户。P1 当时保留 `skipWaiting: false`、`clientsClaim: false` 和空 runtimeCaching；P2 已取代前一项配置决定。
- 主脚本之前捕获受 SW 控制页面的同源带哈希 `/assets/` 脚本 / 样式错误与 Vite preload 错误。优先 update / 安装 / 激活；失败则仅 unregister 当前注册，再导航重载。各异步恢复步骤最多等待 8 秒，拒绝和同步异常均消化；安装观察器最多保留当前一个 worker，终态或页面 dispose 清理，慢安装仍能显示横幅。
- 自动启动及错误恢复共享 60 秒冷却保护，sessionStorage 和 URL 时间戳 `__sw_recovery` 同时记下；存储被禁用也不循环；启动 URL 时间戳会在内存中保留到过期，应用清理查询参数后仍受保护，过期允许后续部署恢复。重载保留原查询参数及 hash；不删除账号存储、IndexedDB 或 CacheStorage。
- 验证：`node --experimental-strip-types --test test/pwa-recovery.test.ts` 29/29，`node --experimental-strip-types --test test/router-host.test.js` 13/13，共 42/42（主 agent 独立复跑通过）；`npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check` 通过。插件测试实际调用 esbuild 输出、检查 head 次序，并在假 window 中执行 IIFE；未跑生产构建。使用 Node 22（`PATH=/tmp/node22/bin:$PATH`）；router 测试依赖 TS helper，因此显式添加 strip-types。rg 已检查原组件、注册及接管逻辑的测试引用，相关既有源码约束只在 router-host。
- 与清单差异：为避免正常进入页面后中途刷新，只有普通刷新会自动应用本次启动新安装；启动前已有 waiting 不受此限制。手动更新仍可由用户发起。无新增文案、网络域名、数据库迁移或生产配置。
- 限制：修复不能追溯改写缺少恢复入口的历史缓存 HTML；此类客户端首次拿到新 HTML 前仍可能需要原有更新入口或浏览器处理。恢复失败并触发保护后保留原有错误处理，不无限重试。未跑完整 verify、浏览器驱动、截图或真机。

安卓影响：共享 PWA、sessionStorage 和 URL 恢复逻辑将在下次 APK 打包时带入；网页及安卓真机尚未验证，发布前两端均需验收；安卓版仍需全新安装与覆盖升级登录验收。

## P2 实施记录（2026-10-28，主 agent 审核完成）

- 配置改为 `skipWaiting: true` / `clientsClaim: false`；新 worker 安装后主动激活，当前页面仍由旧 controller 控制到导航。恢复模块把 waiting 或已激活的不同 active 视为可用更新：启动前已有更新自动恢复；刷新启动检查发现的更新在 activated 后恢复；正常导航或健康运行中发现的更新只显示横幅。首次安装与 active 等于 controller 不触发横幅或重载。
- 安装观察器保留到 activated / redundant，不在 installed 时撤掉；恢复会等待 activating 完成。用户点击更新与资源失败遇到已激活新 worker 时直接受保护重载，不注销该 worker。waiting 仍发送 `SKIP_WAITING` 作为兜底；找不到可用新 worker 或激活超时的资源失败路径保留注销当前注册再重载。原 8 秒等待与 60 秒单次重载保护仍在。
- 验证：指定两份测试 51/51，通过 `npm run typecheck:app`、`npm run typecheck:tests` 和 `git diff --check`（Node 22）；未跑完整 verify、构建、浏览器驱动或截图。
- 与清单差异：无行为范围差异。P1 的 `skipWaiting: false` 仅保留为历史实施记录；配置与当前行为以 P2 为准。即使旧缓存 HTML 缺少恢复入口，浏览器发现并安装本次新 SW 后，它也会自动激活，后续导航或刷新可使用新 SW 的预缓存；修复仍不能保证旧客户端在固定时间内淘汰。主 agent 已审核 diff，本批单独本地提交交付。
- 安卓影响：共享 PWA 代码在下次 APK 打包时带入。网页与安卓真机均未验证，发布前须在两端验收；安卓版仍须按发布清单完成全新安装与覆盖升级登录验收。历史缓存 HTML 不能被此修复追溯改写。
