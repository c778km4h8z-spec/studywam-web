# 登录 / 注册 / 找回密码接入 Cloudflare Turnstile（第 1 期，2026-10-17）

来源：用户提供的实施说明（基于 main `645eca0` 核查）。分支 `claude/turnstile-auth-2026-10-17`。执行规则同 AGENTS.md。

## 决定

- **D1 由 Supabase 原生 CAPTCHA 校验**：
  - 登录、注册、找回密码、重发验证码都是浏览器直连 Supabase Auth，Worker 经手不到，所以 token 作为 `captchaToken` 交给 Supabase，由 Supabase 去 siteverify。
  - **Worker 不改，也不需要 `TURNSTILE_SECRET_KEY`**。
  - 带 token 的调用：`signInWithPassword`、`signUp`、`resetPasswordForEmail`、`resend`。
  - 不带 token：`verifyOtp`（已有 6 位验证码）、`updateUser`（已登录改密码）、会话刷新。
- **D2 组件**：
  - Managed 模式，显式渲染，放在提交按钮上方；`appearance: "interaction-only"`，平时不占位置。
  - 主题跟随日 / 夜，语言用 `zh-CN` / `en`。
  - 每种表单用不同 `action`：`signin` / `signup` / `reset_password` / `resend_otp`。
- **D3 token 只用一次**：每次受保护请求结束（无论成败）都 reset 组件并清空 token。已配置但还没拿到 token 时，提交按钮仍可点，点了显示「正在进行安全验证」，不发请求。
- **D4 未配置 `VITE_TURNSTILE_SITE_KEY` 时行为完全不变**：不加载脚本、不渲染组件、不传 `captchaToken`。本地开发、测试和当前线上构建都属于这种情况。
- **第 2 期（Worker 端 siteverify 保护 AI 接口）不做**，预案见用户说明第 6 节。

## 分批

| 批 | 内容 | 完成标准 |
|---|---|---|
| 1 | 加载器、组件、四个调用带 token、文案、`.env.example` | 单元测试：未配置不带 token；配置后四个调用都带；token 用后清空；captcha 失败显示文案。浏览器驱动：1280 / 390 × 日 / 夜，每次请求换新 token、`verifyOtp` 不带 token |

## 上线顺序（顺序很重要）

1. 用户：Cloudflare 后台 → Turnstile → Add widget，名称 `studywam-auth`，模式 Managed，Hostnames 填 `studywam.com`、`www.studywam.com`（若在用）、`studywam-candidate.<子域>.workers.dev` 和要测试的预览域名。
2. 用户：把 site key 填到 Worker 的**构建环境变量**（Workers Builds → Build variables）`VITE_TURNSTILE_SITE_KEY`。`VITE_` 变量在 `vite build` 时编进前端，放在 `wrangler.jsonc` 的 `vars` 里读不到。
3. 本分支开 PR，不合并（已完成）。
4. 用户审 PR 后合并，自动部署。此时 Supabase 还没开 CAPTCHA，前端多传 token 不影响任何人。
5. 线上确认登录页正常、登录无异常。
6. 用户：Supabase 后台 → Authentication → Attack Protection → Enable CAPTCHA protection → Turnstile → 粘贴 Secret Key → 保存。这是生产开关，由用户本人操作。
7. 线上实测注册、登录、找回密码、重发验证码各一次。
8. 在 ROADMAP 记提交号、Worker 版本号和时间。

**千万不要在第 4 步之前开 Supabase CAPTCHA**，否则现有前端没有 token，所有人都登录不了。
**回退**：在 Supabase 后台关闭 CAPTCHA，立即恢复，前端代码不用回退。
Secret Key 只粘贴到 Supabase 后台，不进仓库、不进 `wrangler.jsonc`、不进聊天。Cloudflare 的测试 key 只能在本地用，不要填进线上 Supabase。

## 实施记录

### 第 1 批（2026-10-17）

- `src/auth/turnstile.ts`：
  - 读取 `VITE_TURNSTILE_SITE_KEY`（去空格）和 `isTurnstileConfigured`；
  - 按需加载 `api.js?render=explicit`，只加载一次，加载失败后下次可重试；
  - `window.turnstile` 的最小类型；
  - `withCaptcha` 只在已配置且有 token 时加 `captchaToken`；
  - `CaptchaSlot` 保存一次性 token，取用即清空。
- `src/auth/authRequests.ts`：四个调用的参数构造函数，`AuthScreen` 和测试共用，保证未配置时参数与原来逐字相同。
- `src/auth/TurnstileWidget.tsx`：
  - 显式渲染，回调对应：过期显示 `captchaExpired`，出错显示 `captchaFailed`，超时自动 reset，脚本加载失败显示 `captchaLoadFailed`；
  - 卸载时 remove，`resetKey` 变化时 reset；
  - 外层 `role="group"` 加 `aria-label`（`captchaLabel`）。
- `src/auth/AuthScreen.tsx`：
  - 登录、注册、找回密码表单和注册验证码页的「重发」上方渲染组件，action 分别是 signin / signup / reset_password / resend_otp；
  - 没拿到 token 时显示 `captchaPending`、不发请求；
  - 每次受保护请求结束后换新 token。
- 文案：`src/copy/auth.ts` 新增 `captchaPending`、`captchaExpired`、`captchaLoadFailed`、`captchaLabel`（中英，与说明一致）。`authErrors.ts` 增加按消息匹配 `captcha`，Supabase 返回「captcha verification process failed」也落到 `captchaFailed`。
- `.env.example`：加注释说明 `VITE_TURNSTILE_SITE_KEY`（公开 key，构建时注入；本地可用测试 key `1x00000000000000000000AA`）。
- 测试：
  - `test/turnstile.test.ts`（4 项）：未配置时参数与原来相同、不带 token；配置后四个调用都带 token；token 用后清空、过期丢弃；captcha 失败按错误码和消息都显示对应文案。
  - 浏览器驱动 `test/browser/turnstile-driver.ts`：用假的 `window.turnstile`（不连 Cloudflare），带完整应用的未登录入口，1280 / 390 × 日 / 夜。检查：
    - 组件在提交按钮上方，参数是 `interaction-only`、对应 action、主题和语言；
    - 登录连续两次请求分别带 tok-1、tok-2，每次请求后都 reset；
    - 没有 token 时显示「正在进行安全验证」且不发请求；
    - 找回密码带 token；注册带 token，重发验证码用 `resend_otp` 的新 token，`verifyOtp` 不带 token。
- 与说明的差异：
  - `account-locale.test.ts` 原来按源码字面匹配 `data: { [ACCOUNT_LOCALE_KEY]: getLocale() }`；注册改用 `signUpArgs` 后，改为匹配传给 `signUpArgs` 的同一对象（放进 `options.data` 由 `turnstile.test.ts` 断言）。
  - 说明里建议 `isTurnstileConfigured` 直接读 `import.meta.env`；这里另外导出了可传入环境对象的 `turnstileSiteKey(env)`，便于测试，行为一样。
  - 「captcha 失败显示中英文案」用当前语言的 `authCopy` 断言；英文文案是否非空、不含中文由 `i18n-copy.test.ts` 保证。
- 未做：真实 Cloudflare 组件只能在线上配好 widget 后验证（上线顺序第 5、7 步）。未合并、未部署，没有改 Supabase 或 Cloudflare 设置。
