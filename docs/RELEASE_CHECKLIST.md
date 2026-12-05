# 发布检查清单（网页 + 安卓）

> 2026-10-23 建立。起因：安卓 0.7.0-preview 带着打不开的登录发布了（见 [ROADMAP.md](ROADMAP.md)「2026-10-23 事故」）。
> 当时的检查只核对了下载、sha256 和更新清单，没人确认「用户能登录」。本清单的硬门槛必须逐项打勾，不能跳过、不能用「环境问题」带过。
> 两个客户端的定义见 [AGENTS.md](../AGENTS.md)「Clients」。

## 一、网页（studywam.com，推送 `main` 即部署）

合并前：

- [ ] PR 描述写明是否涉及登录 / 会话 / Turnstile / CSP / 存储 / service worker / 外部脚本；涉及的写明「安卓影响」。
- [ ] 相关单元测试、`git diff --check` 通过（完整 verify 由 Workers Builds 跑，见 AGENTS.md「验证」）。
- [ ] 需要数据库迁移的，迁移已由用户授权执行并核对（先迁移、后推送）。

合并后：

- [ ] Cloudflare Workers Builds 构建成功；`npx wrangler deployments list` 最新部署为本次版本、流量 **100%**。
- [ ] `https://studywam.com` 返回 200，登录页能渲染。
- [ ] 控制台 Worker 变量 / 密钥没有被部署覆盖（`keep_vars`；对比部署前后的变量名清单）。
- [ ] **登录冒烟**：`npm run smoke:login`（需 `STUDYWAM_SMOKE_EMAIL` / `STUDYWAM_SMOKE_PASSWORD`，见下文「自动登录冒烟」）通过；跑不了的写明原因并手动登录一次。
- [ ] 在 ROADMAP 或计划里记下提交号、Worker 版本号和时间。

## 二、安卓 App（分支 `android/local`，`studywam-android-updates` 发布）

打包前：

- [ ] `android/local` 已合入要带上的 `main` 提交；工程在 GitHub 上（不能只在某台 Mac 上）。
- [ ] `npm run android:verify` **全部通过**。失败必须修好，或在发布记录里逐条写明为什么可以忽略、谁确认的；**不允许笼统写「环境问题」放过**。
- [ ] 本次带上的网页改动里，凡是涉及登录 / Turnstile / CSP / 存储 / service worker / 外部脚本的，已逐条确认在 WebView 里可用。

**硬门槛（任何一项不过就不发布、不更新清单）**——在模拟器或真机上：

- [ ] **全新安装**：卸载后装新 APK → 用测试账号登录成功。
- [ ] **覆盖升级**：先装上一个已发布版本并登录 → 直接覆盖安装新 APK → 仍是登录状态，记录与对话还在。
- [ ] 登录后**发送一条消息**，能收到回答。
- [ ] **彻底关闭 App 再打开**（从最近任务里划掉），仍是登录状态；放置 10 分钟以上再打开，仍是登录状态。
- [ ] 设置里的版本号与本次发布一致。
- [ ] 以上结果（设备 / 系统版本、时间、截图）写进发布记录。

发布后：

- [ ] 更新清单返回新版本号、APK 下载 200、sha256 与大小和清单一致。
- [ ] 登录页的下载链接指向新版。
- [ ] 出问题时的回退：先把更新清单退回上一个可登录的版本，再修。

## 自动登录冒烟（网页）

`test/e2e/login-smoke.ts`：用真实浏览器打开站点、用测试账号登录、断言登录后的主页出现，并在刷新后仍是登录状态。

```bash
STUDYWAM_SMOKE_EMAIL=... STUDYWAM_SMOKE_PASSWORD=... npm run smoke:login
# 可选：STUDYWAM_SMOKE_URL=https://<预览或 staging 地址>（默认 https://studywam.com）
# 可选：STUDYWAM_PLAYWRIGHT_PATH=<playwright 或 playwright-core 入口>，CHROME_PATH=<浏览器路径>
```

- 没有设置这两个环境变量时直接跳过（退出码 0），不会失败。账号和密码**只放环境变量，绝不提交进仓库**。
- 用专门的测试账号，不要用真实用户或管理员账号。
- **限制：Turnstile 可能拦自动化浏览器。** 线上 studywam.com 用的是真实 Turnstile，无头浏览器可能拿不到 token，这时脚本会以「Turnstile 未放行」失败，属于已知限制，不代表登录坏了——此时按上面的清单手动登录一次。
  要让它稳定自动跑，只能对 **staging 配置**跑：一套非生产的前端 + 非生产 Supabase 项目，前端用 Cloudflare 官方测试 site key、Supabase 用对应的测试 secret。
  **不允许**为了测试在生产 Supabase 里关闭 captcha 或给测试账号开后门。
- 这个脚本只覆盖网页。安卓 App 的登录仍以上面的硬门槛人工验证为准。
