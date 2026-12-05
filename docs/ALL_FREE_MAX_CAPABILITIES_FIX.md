# 内测全员 Max 能力修复清单

2026-10-27，用户明确授权的小范围修复；只提交当前分支，不推送、不开 PR、不部署。

| 批次 | 执行者 | 分支 | 状态 |
| --- | --- | --- | --- |
| B1 | Codex 子任务实现，主 agent 审核 | fix/all-free-grants-max-capabilities | 已审核，本地提交完成 |

## 决定与范围

- 内测模式返回五种 plan key 均为 max，功能、模型列表、图片上限与 Max 一致；云错题图片开放。配额仍无限，accessMode site_free、productMode all_free、原 planLabel 保留。
- 同步 cloudflare/api/entitlement.ts 与 cloudflare/compat/check-usage.js；用 Max resolver 保持 modelAvailability 一致。不改数据库中的真实订阅。
- src/account/EntitlementProvider.tsx 的 wrongBookImageCloudEntitled 显式包含 allFreeMode；此标记也控制对话与队友图片。
- cloudflare/api/handlers/wrong-book-images.ts 内测直接授权，避免读取真实套餐或礼物投影阻塞；conversations.ts 的 conversationAccess、multiplayer-rooms.ts 的 multiplayerRetention 显式读取产品模式，在内测授权 Max 能力，订阅模式照旧。
- cloudflare/compat/_lib/feature-access.ts 与 cloudflare/api/handlers/cloud-backup.ts 内测返回的套餐元数据同步 max。
- `cloudflare/api/mcp/access.ts`、`cloudflare/api/memory/service.ts`、`cloudflare/api/notebookStudy/settings.ts` 的功能授权原本直接读取真实付费套餐；内测模式需绕过该套餐门槛，分别开放 MCP 学习写入、Max 记忆上限和书本设置写入。关闭内测后仍读取真实权益。
- `src/account/EntitlementProvider.tsx` 移除图片权限计算中残留的 `!allFreeMode` 排除；`cloudflare/api/entitlement.ts` 与 `cloudflare/compat/check-usage.js` 的两份结果在运行时严格一致。保留原有 `site_free`、`all_free` 和内测显示名。
- 本次保留原文案，避免扩大范围。付款、订阅入口与 Max Gift 仍保持内测禁用规则。

## 文件与行为验收

| 文件 | 行为与验收 |
| --- | --- |
| `cloudflare/api/entitlement.ts`、`cloudflare/compat/check-usage.js` | 五种 plan key 均为 Max；features、models、modelAvailability、图片上限与 Max resolver 一致，云错题图片可用，额度无限；两个 helper 深度相同。 |
| `src/account/EntitlementProvider.tsx` | 内测图片云权限打开，供对话与队友图片共用；关闭后按真实权益。Max Gift provider 在内测禁用。 |
| `cloudflare/api/handlers/{cloud-backup,conversations,multiplayer-rooms,wrong-book-images}.ts`、`cloudflare/compat/_lib/feature-access.ts` | 免费账号内测获得 Max 对应云能力及 90 天联机保留期；关闭后原套餐门槛恢复。 |
| `cloudflare/api/{mcp/access,memory/service,notebookStudy/settings}.ts` | 免费账号内测通过 MCP 和书本设置门槛，记忆上限按 Max；关闭后原套餐门槛恢复。 |
| `test/product-mode.test.js`、`test/wrong-book-image-cloud.test.js`、`test/notebook-study-access.test.ts`、`test/notebook-study-contract.test.ts`、`test/mcp-claude-client.test.ts`、`test/helpers/mcpHarness.ts`、新增 `test/all-free-max-capabilities.test.ts`、本清单、`docs/ROADMAP.md` | 测试覆盖开关正反向、付费与 Gift 门槛、无额度 RPC；旧夹具的产品模式读取与免费账号投影同步；实施记录和路线状态可核对。 |

## 验收与测试范围

- test/product-mode.test.js 覆盖五种 key、Max features/models/images、无限配额、付款暂停、订阅隐藏、Max Gift 关闭、不读付费行/不调用额度 RPC。
- 在既有相关测试或新增 .test.ts 内覆盖原生/compat helper 完全一致、真实免费账号的内测错题图片/对话图片与队友写入/90 天联机保留期，以及关闭开关恢复原行为。
- 测试文件：test/product-mode.test.js、test/account-usage.test.js、test/feature-access.test.js、test/cloud-backup.test.js、test/wrong-book-image-cloud.test.js、test/conversation-cloud.test.ts、test/multiplayer-rooms.test.ts、test/memory-settings-server.test.ts、test/learning-memory-injection.test.ts、test/learning-memory-tools.test.ts、test/notebook-study-access.test.ts、test/notebook-study-contract.test.ts、test/mcp-learning-write-gate.test.ts、test/mcp-claude-client.test.ts、test/max-gift-api.test.ts、test/max-gift-visibility.test.ts、test/all-free-max-capabilities.test.ts。
- 类型检查仅 npm run typecheck:app 与 npm run typecheck:cloudflare（新增 TS 测试时加 typecheck:tests）。运行 git diff --check。
- 禁止完整 verify、全部 test/*、总 typecheck、构建、浏览器驱动/截图；无付费调用、生产配置修改或迁移。

## 实施记录

2026-10-27，B1 已审核、本地提交完成：两份内测权益 helper 改为统一显示 Max 的五种 plan key、模型权限、功能、图片上限及错题图片云权限，继续返回 `site_free`、`all_free`、原内测显示名与无限额度。前端图片云权限开放；云备份、完整对话及队友图片、联机保留期、MCP、记忆和书本设置的服务端门槛均按内测模式开放。付款暂停、订阅入口隐藏、Max Gift 前端 provider 禁用规则保留。

直接新增 TS 运行时测试核对两份 helper 深度一致，并以真实 Free 套餐行验证内测时对话图片和队友写入、90 天联机保留、Max 记忆上限、MCP 与书本权限，以及关闭后恢复。既有测试更新错题图片和书本内测预期；产品模式测试增加五种 key、云图片与 Gift 禁用断言。旧模拟客户端补齐新 `app_settings` 读取和免费账号投影协议，未吞掉数据库错误。无数据库迁移、生产开关或文案改动。

点名 17 个测试文件，152/152 通过（完整日志 `/tmp/studywam-all-free-max-targeted.log`）；`typecheck:app`、`typecheck:cloudflare`、`typecheck:tests` 与 `git diff --check` 通过。未跑完整 verify、构建、浏览器或付费调用。安卓影响：共享页面权限显示要到下次 APK 打包才生效，共享服务端授权上线后会同时影响网页与安卓；本批无真机验收，发布前需按安卓清单验证。剩余风险：本地测试未覆盖两端真实登录、R2 图片上传及生产模式切换；本分支未推送、不开 PR、不部署。
