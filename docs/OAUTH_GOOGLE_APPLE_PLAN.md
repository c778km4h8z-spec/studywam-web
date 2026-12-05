# 网页 Google / Apple 登录

## 分工与范围

| 批次 | 执行者 | 分支 | 状态 |
| --- | --- | --- | --- |
| O1 | Codex 子 agent 实现，主 agent 审核 | `feat/oauth-google-apple` | 已推送并开 PR，待合并 |

本批推送非 main 分支并开 PR，不合并、不部署。无迁移、密钥或生产配置变更。Capacitor 原生 SDK 不在范围。

## O1 实施清单

- `src/auth/authRequests.ts`：新增只接受 google / apple 的参数函数，包含 redirectTo、skipBrowserRedirect: false，不含验证码。
- `src/auth/AuthScreen.tsx`：仅非管理员 signin / signup 显示 Google、Apple 按钮和邮箱分隔文案；type=button，沿用 busy、showAuthError、authRedirectUrl，不调用 takeCaptcha。保留邮箱密码、OTP 和恢复流程。
- `src/auth/authErrors.ts`：优先识别禁用 / 未配置、取消和常见登录失败；validation_failed 只有包含禁用登录方式语义时才覆盖原校验提示；不显示原始服务消息。诊断操作允许 oauth。
- `src/copy/auth.ts`：中英按钮、分隔和错误文案；使用 CopyShape；用户文案无内部术语。
- `src/auth/paperAuth.css`：沿用纸张卡片和次级按钮，纵向布局与分隔，使用现有主题变量。
- `.env.example`：说明在 Supabase 控制台启用 Google / Apple，基本登录无新增 VITE 密钥。
- `test/oauth-auth-requests.test.ts`、`test/auth-errors.test.ts`：覆盖两个登录方式的精确参数、无 captchaToken、中英文文案非空、错误代码和旧消息映射、不泄露原始消息。可补充针对页面显示条件与调用隔离的定向断言。

## 每批测试范围

运行 `node --experimental-strip-types --test test/oauth-auth-requests.test.ts test/turnstile.test.ts test/auth-errors.test.ts`、`npx tsc -p tsconfig.app.json`、`git diff --check`。补充 i18n 两份定向检查可以单独运行。不跑完整 verify、全套测试、全局 typecheck、构建、浏览器或截图，不连接真实 Google / Apple / Supabase 登录。

## 调查与决定

现有 supabase.ts 已启用 detectSessionInUrl，authRedirectUrl 返回 origin + pathname；均不修改。AuthScreen 已直接导入 paperAuth.css。OAuth 异常经既有错误面板显示，取消使用柔和文案，通用失败复用 serviceFailed。异步跳转返回后的 SDK 会话处理保持现状，不另造回调协议。

安卓影响：共享登录页下次打包会包含按钮；Capacitor 原生 SDK、回调桥接与 APK 打包不在本批范围。网页及安卓真实登录均未验收，本批仅本地交付，不代表可以发布安卓版本。

## O1 实施记录

2026-10-26：已在 `src/auth/authRequests.ts` 增加 Google / Apple OAuth 参数函数，`AuthScreen.tsx` 的非管理员登录 / 注册页增加按钮和邮箱分隔线；OAuth 沿用 `busy` 与错误面板，不消耗或重置 Turnstile token。`authErrors.ts` 识别禁用、未配置与用户取消，保留普通 `validation_failed` 的邮箱提示；`src/copy/auth.ts` 增加中英双语文案，`paperAuth.css` 增加布局，`.env.example` 说明控制台配置与无新增前端密钥。新增 `test/oauth-auth-requests.test.ts`，扩充 `test/auth-errors.test.ts`。

验证：Node 24 的 `--experimental-strip-types --test` 跑 OAuth、Turnstile、auth errors 3 个文件（3/3 通过），另跑 i18n copy 与 CJK ratchet 2 个文件（2/2 通过）；`npx tsc -p tsconfig.app.json` 和 `git diff --check` 通过。环境默认 Node 20 不支持该测试参数，因此使用本机 Node 24。未跑完整 verify、全套测试、构建、浏览器或真实 OAuth。与计划无差异。

安卓影响：共享登录页下次打包会出现 Google / Apple 按钮；本批未加入 Capacitor 原生 SDK 或回调桥接。网页与安卓真实登录尚未验证，发布前需两端验收，安卓仍需满足 `docs/RELEASE_CHECKLIST.md` 的全新安装与覆盖升级登录门槛。
