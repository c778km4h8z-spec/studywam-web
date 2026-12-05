# 旧协议服务实现

从 `netlify/functions/` 迁来的现有 handler factories 和 `_lib`。只保留旧 event / return-object 调用协议；不依赖 Netlify 部署目录或 SDK。Cloudflare adapters 提供 Worker 的 Supabase、R2、Queues 和 env 依赖。

这里不是前后端共用代码，不能被 `src/` 或浏览器导入。业务修改只改这一份。Netlify 已于 2026-09-24 退役，旧入口与平台包装已删除，这里是唯一实现。

**例外（2026-10-10 用户决定 D1，`docs/HARNESS_PLAN.md` 第 4 批已收口）**：学习回合的答案处理器、模型调用与消息校验只有一份实现，在 `cloudflare/api/ai/`。这里的 `ask-claude.js`、`_lib/deepseek-billing.js`、`_lib/study-request.js` 只是适配层：转出原生实现，只补旧协议的默认值（`process.env` 凭证、管理端客户端），不得再写逻辑（`test/compat-adapters.test.ts` 限制了它们的长度）。批量找错题、练习、卡片和图片任务处理器照旧从这里导入，拿到的就是原生实现。

既有 JS 文件属于兼容迁移，未借搬迁新增 JS 业务逻辑。退役步骤见 `docs/NETLIFY_RETIREMENT_PLAN.md`；Worker 不依赖 Netlify 目录或 SDK，由 `test/cloudflare-dependency-boundary.test.ts` 保护。
