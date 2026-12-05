# StudyWAM in ChatGPT — 接入能力审计与明确阻断

审计日期：2026-09-16。基线 HEAD：`cc364e5`。开始时仅 `docs/APP_SPLIT_PLAN.md` 未跟踪；未修改该文件。

当前状态更新：用户已确认“当前 ChatGPT 教学，保存每轮实际提交内容”的首版边界。B 阶段文本实现与本地验证见 [CHATGPT_TEXT_PREVIEW.md](./CHATGPT_TEXT_PREVIEW.md)。下面保留 A 阶段的能力证据与当时待确认问题，不能把它们当成当前实施状态。未部署、未迁移、未修改生产变量、未调用模型。

## 1. 关键平台结论

已读取用户指定的六篇官方文档，并补读打包、Hooks 与插件客户端说明：

- [Plugin architecture](https://developers.openai.com/plugins/concepts/plugins)
- [Build skills](https://developers.openai.com/plugins/build/skills)
- [Build MCP server](https://developers.openai.com/plugins/build/mcp-server)
- [Authentication](https://developers.openai.com/plugins/build/auth)
- [Reference](https://developers.openai.com/plugins/reference)
- [Connect and test](https://developers.openai.com/plugins/deploy/connect-chatgpt)
- [Package your plugin](https://developers.openai.com/plugins/build/plugins)
- [Plugins on supported surfaces](https://learn.chatgpt.com/docs/plugins)
- [Hooks](https://learn.chatgpt.com/docs/hooks)

当前插件可以组合 skill 与 MCP。新的可移植包使用根目录 `plugin.json`、`skills/`、`mcp.json`；OpenAI 专用映射放在 `extensions.com.openai`，旧 `.codex-plugin/plugin.json` 仍是兼容方式。不要使用旧 ChatGPT Plugins manifest。

官方文档说明插件可用于 Chat / Work 的网页、桌面和移动端；仅桌面插件有例外。自定义开发模式、个人 marketplace、技能加载、模型能否执行写入和附件授权必须按账号与客户端分别验证。不能从订阅名称或本次 Codex 工具权限推导结果。

开发模式入口：Settings → Security and login → Developer mode；随后 ChatGPT Plugins 的加号添加 MCP。官方说明该功能受账号及工作区政策影响。当前没有运行用户 ChatGPT 账号验证，不能声称此账号可以安装。

完整插件技能必须随安装包加载，或通过提交门户 Scan Tools 导入 MCP 提供的静态技能快照。MCP 工具连通不能证明 skill 已加载。仅向仓库添加 SKILL.md 不构成完成安装。

## 2. 完整原文与最后一条回复的阻断

MCP 服务端取得的是工具调用参数，而不是完整聊天转录。已读官方插件协议没有给出普通 Chat 的“最终回复展示完成后，自动将该消息原文回调给 MCP”接口。此结论是当前文档下未建立的保证，不是宣称所有未来客户端都不可能支持。

| 必须证明的事情 | 当前证据边界 |
| --- | --- |
| 本轮用户原文 | 可以要求当前模型提交其上下文中可见的原文，但这不是宿主提供的原始消息快照；不能自行认证逐字一致 |
| 助手可见回复 | 在最终回复前调用 MCP 时只能提交待展示正文 |
| 最终回复与存档一致 | skill 可要求原样展示，但没有独立展示回执；模型后续改写不能由 MCP 发现 |
| 最后一轮退出后仍保存 | 提前保存成功的正文已存在；不等于最终展示文本已保存 |
| 未调工具或拒绝写入 | 服务端不知道缺失的一轮，不能证明自动检测；旧回执只能代表旧版本 |
| 失败状态 | 调用发生且失败时可返回明确未同步；不能用 skill 保证每次都调用或显示提示 |

Work/Codex 的 hooks 是可调查的独立路线。官方 Stop 事件可带 `last_assistant_message`，也有可能为空；`transcript_path` 可为空且转录格式不是稳定接口。插件 hooks 需要执行环境中的脚本与明确的信任操作。它们不证明普通 Chat 或所有移动端具备相同机制，不能偷偷用 Work 替代 Chat。

### 待用户确认的具体交互

每轮由当前 ChatGPT 读取已授权学习上下文，提交用户本轮文字、待展示教学正文及可见学习结论；服务端可靠保存，返回具体消息 ID / 附件 / revision 回执，然后要求 ChatGPT 原样展示教学正文。

明确显示：**工具提交文本已保存，平台展示原文未独立核验**。图片失败、Plus 无图权限分别报告。若工具未调用或被拒绝，不能表示本轮已保存。教学正文仍来自当前 ChatGPT，不是摘要，也不调用第二个模型。

这条路线不靠下一轮补存，但仍不满足“宿主保证已展示原文全自动同步”。未经确认不把此路线当作用户已接受的需求。

## 3. 当前仓库可复用内容与缺口

| 范围 | 当前实现 | 新入口仍需处理 |
| --- | --- | --- |
| Canonical 对话 | `shared/conversationCloud.ts` 白名单、消息顺序、图片关联、4 MiB 文档 / 12 MiB 图片上限 | 来源与原文证据类型需要明确 schema；现有白名单没有 ChatGPT 来源字段，不能随意塞入 |
| 存储 | `cloudflare/api/handlers/conversations.ts` + `supabase_conversations.sql`，R2 文档/图片、DB 索引、事务 CAS 与幂等回执 | MCP 追加适配必须基于已有 revision，不允许旧文档覆盖；不能绕过现有确认过程 |
| 幂等 | operationId 由 conversationId、expectedRevision、内容 hash 确定 | 追加工具需要保留请求身份和成功回执，不能每次重试生成新消息 |
| 套餐 | `conversationAccess` 复用权益与管理员身份；Plus 文字，Pro/Max/lifetime/developer 图片 | 每次 MCP 操作重新核验权益，ChatGPT Pro 不构成 StudyWAM 权益 |
| 读取窗口 | 有图片权益索引最近 30；现有旧对象没有因此删除 | 不引入新 TTL 或自动删除策略 |
| 身份 | `cloudflare/api/supabase.ts` 验证 Supabase 用户并检查封禁 | 未发现 MCP OAuth 路由/授权迁移；既有 JWT 校验不等于 OAuth 授权服务器 |
| 六位验证码 | `src/auth/AuthScreen.tsx` 的 `signup-otp` 调用 verifyOtp；常规 signin 使用密码 | 用户所述六位码登录不是当前完整登录流程；需复用原用户身份补充登录入口，不创建新账号系统 |
| 学习状态 | `src/ui/nodeEvidence.ts`、`src/ui/workingLineModel.ts`、现有 node evaluation prompt | 服务端必须校验评价指向实际学生回答及对应反馈，拒绝跨会话证据 |
| 教学原则 | `netlify/functions/_lib/study-prompts.js`、`src/explain/prompts.ts` | 提炼为 skill，保留一步一问、逐级支持、按真实回答判断、看不清不猜、原历史衔接 |
| 历史与错题 | 既有历史恢复与错题模块 | 需验证新来源完整恢复、只打开不生成；错题关联路径尚待完整实现审计 |

已检查 `wrangler.jsonc`：`STUDY_IMAGE_STREAM_ENABLED=1` 与 `STUDY_IMAGE_REUSE_ENABLED=1`，保持原样。`studywam-candidate` 不能作为隔离环境使用。

网站 prompt、provider 和计费路径保持封板。新服务只能访问授权、存储、权益与错题逻辑，不调用现有生成接口；保存/读取不能记模型 usage 或触发预扣结算。

## 4. 确认交互后拟采用的最小协议

工具按独立动作拆分：创建、列出、读取、追加轮次、关联错题。标注真实 readOnlyHint / destructiveHint / openWorldHint，写入绝不伪装成读取。

- 每次写入返回 conversationId、消息/附件 ID、revision、实际存储状态；StudyWAM 打开链接需要核对现有路由，不能先编造。
- OAuth 2.1：protected-resource discovery、授权服务器 metadata、PKCE S256、resource/audience、严格回调匹配、scope 与令牌生命周期。复用现有 Supabase 账号身份，不把 service_role 或登录令牌透传给不适当资源。
- 图片采用 `_meta["openai/fileParams"]` 顶层字段。每个对象声明 `download_url`、`file_id`、`mime_type`、`file_name`，只要求前两个字段。下载凭证只用于本次取真实字节，不进入历史。
- 图片下载须限制允许源、端口、重定向和私网访问，流式限定大小，验证实际类型，再复用 R2 确认路径；具体下载域名须以真实官方附件输入验证，不猜通配允许范围。
- 无内部视觉处理副本保证。Plus 不下载/上传新图片，文字可保存并明确图片未同步。
- 评价只保存可见学习结论及目标消息证据，不保存隐藏推理；未判断为 open，系统故障不写 stuck，后续 got_it 不重写旧 stuck。
- 不记录正文、图片、临时下载 URL、令牌或无关个人信息到日志。

## 5. 验收与发布门槛

本轮没有已安装插件、MCP endpoint、OAuth 授权、真实 R2 写入或 ChatGPT 三轮验收证据。不能用 A 阶段审计代替首版交付。

确认交互后按 B → C → D 顺序执行；实现后先跑协议/授权/存储/教学流程的针对性测试，再完整 verify。所有 mock 与实际 Chat / Work / iPhone / iPad 测试分开记录。

发布前应给用户审查实际 diff、所需 OAuth schema/配置、Worker 和必要前端范围；取得部署和线上迁移授权后才执行。回退应停用新入口并撤销相关授权，恢复上一 Worker 版本，保留已经保存的学习数据；具体版本待发布前查验，不能现在虚构。

### 本轮基线验证结果

- `npm run verify` 退出码 0：1141/1141 测试通过，0 失败、0 跳过；四项 TypeScript 检查与生产构建通过。
- `git diff --check` 退出码 0。新增审计文件单独人工检查；没有产品代码变更。
- 日志出现测试中的 React SSR / Vite 端口提示与构建 chunk 大小提示，未导致验证失败。
- 以上只证明当前仓库基线通过，不是新 MCP/OAuth 协议测试，不是插件端到端验收。
