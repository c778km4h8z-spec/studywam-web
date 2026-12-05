# StudyWAM in ChatGPT — B 阶段文本预览

2026-09-16。基线 `cc364e5`，未提交。产品边界由用户明确确认：当前 ChatGPT 教学，保存每轮实际提交内容；不是 ChatGPT 整场对话自动逐字备份。

## 实际实现

- `cloudflare/api/mcp/server.ts`：官方 MCP SDK 1.30 的无状态 Streamable HTTP `/mcp`，每次请求独立实例、验证授权；显式输出每个工具的顶层 securitySchemes 及兼容 _meta。SDK 原生传输已在 workerd 运行。
- `cloudflare/api/mcp/oauth.ts` + `supabase_mcp.sql`：预注册公共 OAuth 客户端、PKCE S256、精确回调与 resource 校验、授权发现。复用网站原登录和封禁检查，不修改登录方式。五分钟单次授权码、一小时不透明访问令牌；数据库只保存哈希，按 issuer/audience/client/scope/expiry 校验。访问令牌到期后使用可撤销的 `refresh_token` grant 自动续期；普通账号刷新令牌 30 天有效，只有服务端 allowlist 中的个人账号才使用无过期刷新令牌。撤销、封禁或账号注销仍会立即失效。
- 授权页在 `/oauth/authorize` 加载网站现有登录与独立同意页；frame-ancestors none、X-Frame-Options DENY、no-store、no-referrer。登录本身不会自动同意授权；访问令牌一小时并不等于需要用户每小时重新输入密码。
- `/?studywam-connections=1` 可撤销本人所有 MCP 授权。撤销与授权码兑换在数据库内使用同一个账号锁，账号注销通过外键级联清除新授权数据。
- 每账号每分钟 10 次授权操作、60 次工具操作，使用数据库计数，不是每实例内存计数。授权、权益、存储失败均关闭写入；不涉及模型计费。
- `cloudflare/api/mcp/learning.ts`：直接调用现有 P4 handler；不调用任何 provider、生成路由、模型预扣或结算函数。
- `shared/chatgptSubmission.ts` 与 canonical 消息的 `submission` 字段：标注来源、operationId、输入 hash、保存 revision、model_submitted、not_verified。没有“已展示”状态。已有网站消息不被改标为 ChatGPT。
- `src/chatgpt/ChatgptEntry.tsx`：授权页、指定会话存档读回、保存详情与撤销入口。403 保留业务错误，只有 401 刷新会话。独立存档入口只读取；继续原对话使用已有学习历史入口。
- `plugins/studywam/`：可移植 plugin.json、mcp.json、教学 skill 和参考资源。首次实现时尚未安装到用户 ChatGPT；后续实际安装记录与真实技术 ID 见文末。

### 工具

| 工具 | 行为 | Scope |
| --- | --- | --- |
| start_learning_session | 首轮完整学生文字及准备好的教学正文一起保存，返回稳定会话 ID | study:write |
| append_learning_turn | 向同一个 ID 追加一轮完整文字，以 expectedRevision 保护并发 | study:write |
| list_learning_sessions | 按既有云权益读取索引 | study:read |
| read_learning_session | 原样读取文档、revision 和 provenance | study:read |

新题 ID 由稳定 operationId 派生；每轮消息 ID 由 operationId 派生。成功后再次提交同一份输入，只返回该轮原保存 revision，并另给 currentRevision。ID 对应不同内容则拒绝。

P4 存储回执丢失时，重试会从已校验的 canonical 文档中识别原提交。R2/HEAD/数据库失败不能产生成功回执；旧 revision 不覆盖新数据。并发相同请求可能先得到冲突，重试同一请求后识别已保存内容，不需要新生成教学正文。

## 存储与展示边界

正常回执文案为“本轮提交内容已保存”。存档详情解释：用户文字与教学正文都是模型通过工具转交的内容；服务端保证实际收到的正文原样持久化与读回，不能认证其等同平台原始消息或最终展示。

skill 规定：准备正文 → 保存 → 等回执 → 按提交正文展示。失败保留完全相同的输入和操作 ID，最多即时重试一次，仍失败明确未确认。最后一轮在结束前同样等待回执，不依赖下轮补存。

服务端无法发现没有收到的轮次；不能仅凭 skill 宣称每轮必调、展示一致或用户已经阅读。取消授权或拒绝写入不会保存该轮。

## B 阶段范围与顺序

本地文本协议闭环已实现。**真实 ChatGPT 的授权、三轮工具选择、展示差异、等待时长仍待验收。**

依照用户要求，暂不开放图片、青朱节点、错题关联工具，不使用额外模型。未知文件字段被 schema 拒绝；不会漏图后返回“附件已保存”。这不是首版全部功能的最终交付；文本真实闭环成立后再继续 C 阶段。

Plus 仍只可写文字，Pro / Max / Developer 等权益仍由 `conversationAccess` 解析。追加到含旧图片的文档时保留已有资产引用，不下载或上传新图片、不删除旧图。原索引窗口与生命周期不变。

`STUDY_IMAGE_STREAM_ENABLED=1`、`STUDY_IMAGE_REUSE_ENABLED=1` 保留。MCP 生产入口已启用；真实 ChatGPT 的账号授权、逐轮工具选择与展示差异仍须按下文验收。

## 本地验证及实际边界

- `test/chatgpt-integration.test.ts`：SDK 工具调用、P4 handler、PGlite 实际迁移 SQL 与 CAS；授权发现、现有身份、PKCE/错误回调、一次性授权码、过期/错误 issuer/audience/scope、封禁、撤销、RLS；三轮中文/公式/空格原样读回、最后一轮立即结束、丢回执重试、旧版本/不同内容/跨账号拒绝、R2 put/HEAD/数据库失败、套餐拒绝、并发竞争。
- `test/chatgpt-worker.test.ts`：实际 Worker 在本地 workerd 运行；真实 HTTP MCP 初始化、顶层 OAuth 工具声明、三轮调用，经本地 R2 binding 写入并独立取回对象。数据库请求接到 PGlite 边界；任何 provider、计费 RPC 或意外外网请求都失败。
- `test/chatgpt-ui.test.ts`：实际挂载授权/存档组件，验证无自动授权，点击才发授权请求，403 不刷新，存档正文/详情可见，仅执行读取。
- Skill Creator 的 quick_validate 检查通过；这只证明技能文件格式有效，不能证明已加载或真实教学效果。

上述测试是本地受控输入，**不是**真实 ChatGPT 模型产生三轮工具调用、不是生产 R2 或账号验收，也不能测量真实 ChatGPT 等待时间。

## 下一步所需的最小发布授权

当前 `studywam-candidate` 承载 `studywam.com`，以下是本阶段正在执行的生产修改；以文末发布记录为准：

1. 审查并执行 `supabase_mcp.sql`。它只新增三张私有授权/限流表和三个服务端函数，不迁移已有对话或模型账本；可重复执行。
2. 发布本轮 Worker 与前端。Worker 新入口为 `/mcp`、`/oauth/*` 和两个 OAuth discovery URL；前端新增授权及存档详情组件。wrangler 仅补充这些路径的 Worker 优先路由，保留 P5 开关和原有绑定。
3. 配置 `STUDY_MCP_ENABLED=1`、`STUDY_MCP_ORIGIN=https://studywam.com`、`STUDY_MCP_CLIENT_ID=https://chatgpt.com/oauth/client.json`，以及 `STUDY_MCP_REDIRECT_URIS=["https://chatgpt.com/connector_platform_oauth_redirect"]`。这是满足 issuer identification 时官方当前稳定客户端身份与回调地址，不使用旧 `/connector_platform/oauth/callback` 写法或通配符。没有新的模型 API key、第二套账号或新 R2 bucket。
4. 原 Supabase service_role 仍只在 Worker 中，不能粘贴进 ChatGPT。新 OAuth scope 仅 `study:read study:write`。MCP 令牌不作为网站登录令牌使用。

回退：先停用新 MCP 入口并通过授权管理撤销令牌，再恢复发布前核对的 Worker/前端版本。保留已经保存的 P4 学习记录；不要删除 R2 或回滚已有业务数据库。新表可保留以避免破坏性回退。未获得发布授权前不读取或调整生产变量。

## 发布后用户操作与真实验收

官方步骤参考：[Connect and test](https://developers.openai.com/plugins/deploy/connect-chatgpt)、[Package your plugin](https://developers.openai.com/plugins/build/plugins)。

1. 在支持的 ChatGPT 网页/桌面打开 Settings → Security and login → Developer mode。若账号没有该开关，记录实际入口与限制，停止声称该客户端可接入。
2. 打开 ChatGPT Plugins，用加号创建 HTTPS MCP 连接 `https://studywam.com/mcp`，选择 OAuth 并使用已配置的预注册客户端 ID（公共客户端，不填 service_role 或网站密码为 client secret）。实际字段以账号显示为准。
3. 在 StudyWAM 授权页用现有密码账号登录，核对账号与读写范围后同意。注册流程仍按原六位码邮箱验证。
4. 记录实际连接的技术 ID（如 plugin_asdk_app...）。如 Chat 所在安装入口要求已注册连接映射，将此真实 ID 配入插件 .app.json 和 OpenAI manifest extension，再打包/刷新安装；不得编造 ID。个人 marketplace 的可用性需实测，不以 Codex 安装代替 Chat 安装。
5. 安装完整 skill + MCP 包，启动新会话，通过 @StudyWAM 发纯文字题。确认技能确实被加载并调用这四个工具；若只连 MCP 未加载 skill，先解决安装，不宣布教学闭环通过。
6. 连续三轮教学，每轮记录工具名、操作 ID、revision、实际保存的消息 ID；核对提交正文与 ChatGPT 展示有无差异。以人工或允许的宿主检查核验，不能让模型口头自证。
7. 第三轮成功回执后立即离开。通过返回的存档链接查看完整六条消息，重新进入 ChatGPT 读取同一 ID 并继续；不允许用第四轮写入来掩盖第三轮未存。
8. 记录每轮等待时间及是否明显变慢、一次拒绝写入和一次失败重试的结果。保存状态以回执为准。

分别填写 Chat 网页、Chat 桌面、Work 网页/桌面、iPhone/iPad 的结果。当前全部标为“待真实验收”；具体模型名称只记录客户端实际提供的值。

## 最终本地检查

- `npm run verify` 最新退出码 0：1147/1147 测试通过，0 失败、0 跳过；四项 TypeScript 检查、生产构建通过。
- `git diff --check` 通过。技能格式验证及预览 ZIP 完整性检查通过。
- 中间一次全量运行因新页面测试残留认证定时器未退出而被停止，随后拆分展示组件修复；另一次发现 Miniflare 测试代理的类型声明问题，补运行时能力检查后重新完整 verify 通过。没有将中间失败记成成功。
- 构建仍有 chunk 大小提示；测试中的既有 React SSR / Vite 端口提示未阻止最终通过。
- 本轮没有 commit、push 或付费模型调用，仍未开始图片与学习状态阶段。可建立“B 阶段文本预览发布并等待真实 ChatGPT 验收”的 Git 检查点；尚未提交。

## 2026-09-16 生产发布记录

- 通过 Supabase CLI 对项目 `wmsabxokdcmjahqxmbar` 执行 `supabase_mcp.sql`，退出码 0。发布后只读核验三张表均启用 RLS；`anon` / `authenticated` 无直接读取权限，`service_role` 具备 CRUD；三个函数仅 `service_role` 可执行。
- Wrangler 以 `--keep-vars` 发布成功，保留原 Queue、R2、Supabase 与 P5 开关。Cloudflare Worker 版本 45，ID `a26b1a9b-7b70-4d0e-bd34-b45be0895d8c`，消息 `StudyWAM ChatGPT text preview`。
- 生产 smoke：`https://studywam.com/` 返回 200；OAuth protected-resource 与 authorization-server metadata 返回预期 issuer、resource、scope、PKCE S256 和精确端点；未授权调用 `/mcp` 返回 401 与 `WWW-Authenticate` resource metadata challenge。
- 这些证据证明生产服务端入口和存储授权边界已发布，不证明 ChatGPT 已连接、逐轮调用、最终展示一致或用户已看到回复。下一项必须是现有 StudyWAM 账号的真实 OAuth 连接和一题三轮验收。

## 2026-09-16 ChatGPT OAuth 连接记录

- 在用户明确确认后，于常规 ChatGPT Pro 网页端创建自定义插件 `StudyWAM`；Developer mode 已开启。真实技术 ID 为 `asdk_app_6aaa82ac9aec8191b5a4001f3e5d897c`。
- ChatGPT 从生产 discovery 自动识别 `https://studywam.com/oauth/authorize`、`https://studywam.com/oauth/token`、resource `https://studywam.com/mcp`、PKCE 公共客户端以及 `study:read` / `study:write`。客户端 ID 使用 `https://chatgpt.com/oauth/client.json`，未配置 client secret。
- 浏览器首次阻止 OAuth 弹窗；允许 `studywam.com` 弹窗后，首次打开落到带完整 OAuth 参数的站点根路径。人工保留全部原参数并改正为 `/oauth/authorize` 后，页面显示当前 StudyWAM 账号和完整存储/展示边界，随后用户已授权的“同意并关联”动作成功完成。为避免重新授权时依赖人工改地址，前端现会在根路径只有完整 authorization-code + PKCE 参数时进入同一授权页；缺字段、非 S256 或其他路径不会触发。专项 UI 测试、全部 TypeScript 检查、构建及差异检查通过。
- 数据库只读核验显示授权码已消费且存在一个未过期 token；ChatGPT 插件页的 Installed 区已显示 `StudyWAM`。这证明 OAuth 连接成功，不证明工具在真实聊天中已被选择或每轮正文已保存。
- 下一步为重新授权一次以领取刷新令牌，再安装/加载教学 skill 并执行一题三轮真实聊天验收。旧连接没有保存刷新令牌，发布刷新支持后必须重新关联一次；不得把连接成功写成文本教学闭环通过。
- 根路径兼容修复已发布为 Worker 版本 `6db9b175-032f-4f4d-aee8-e483c9d48705`，发布消息 `Handle ChatGPT OAuth root fallback`；它不改变 OAuth scope、token 生命周期或存储权限。

## 2026-09-16 ChatGPT Skill 安装记录

- ChatGPT Skills 页面已实际显示 `studywam teaching`，同时列于 `Installed` 与 `Created by me`；其描述明确当前文字预览的教学、逐轮提交和图片/学习节点/错题限制。
- StudyWAM 插件详情页已实际显示 `start_learning_session`、`append_learning_turn`、`list_learning_sessions`、`read_learning_session` 四个动作。安装与动作可见只证明账号配置完成，仍不证明真实聊天会逐轮选择工具。
- 下一步只剩真实一题三轮验收：记录每轮实际工具调用与回执、提交正文与最终展示差异、等待时长，并在第三轮后立即离开再从 StudyWAM 原样读回。完成前继续标记为待验收。

## 2026-09-17 OAuth 刷新修复（已部署，待真实重连验收）

- 访问令牌仍只有 1 小时；新增标准 `refresh_token` grant。普通账号的刷新令牌有效 30 天，刷新后仍会检查账号封禁、scope、issuer、audience 和撤销状态。
- 服务端 allowlist 通过 `STUDY_MCP_PERSISTENT_USER_IDS` 或 `STUDY_MCP_PERSISTENT_USER_EMAILS` 配置。只有 allowlist 中的账号获得无过期刷新令牌；这不是无过期 bearer access token，访问令牌仍每小时轮换。
- 已对 Supabase 项目 `wmsabxokdcmjahqxmbar` 执行幂等迁移并读回核对授权表 RLS 与三个服务端函数；Cloudflare Worker `studywam-candidate` 已发布版本 `db057e50-c3f8-4e3c-9192-fd29f73860e8`，并配置 `STUDY_MCP_PERSISTENT_USER_EMAILS` secret（值不写入仓库）。
- 现有连接没有保存刷新令牌。需要重新关联一次 ChatGPT StudyWAM 连接；之后才会收到新的刷新令牌。访问令牌自动续期不等于已展示或已读回，仍需真实 ChatGPT 一题三轮验收。
- 本次发布输出已确认 Worker 版本与 secret 名称；本机浏览器的既有 PWA service worker 会把 discovery 导航缓存成首页，因此没有把该缓存页面冒充为新版本 discovery 原文，生产 discovery 与真实连接仍待在 ChatGPT 重新关联时核验。
- 本轮 OAuth 专项 7/7 测试、Cloudflare 类型检查和差异检查通过。当前工作区完整 `npm run verify` 的 1241 个测试中 1239 通过，剩余 2 个失败来自未提交的 `src/notebooks/notebooks.css` 设计令牌（装饰性阴影和未定义 `--paper-raised`），未改动该用户文件。
