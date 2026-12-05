# DS-Bot 0.2.4 E：侧栏与插话实施记录

2026-10-30。分支 `codex/dsbot-layout`，执行者 Codex。对应 `DSBOT_024_ADOPTION_PLAN.md` E；基线包含主页隐藏常驻全局导航、功能页保留全局导航的既有修复，不恢复已删除旧组件。

## 已实现

- `workspaceLayout.ts` 把侧栏约束与键盘调整抽成纯函数：宽度 220–420px，优先保留 420px 聊天区；空间不足先隐藏辅助问题面板，主页在 1024px 以下切换列表/聊天单窗格。主页与功能导航各自仅在本次 React 应用会话记住宽度，没有新增 localStorage/IndexedDB 格式。
- `AppShell` 真正挂载可聚焦的 separator，支持方向键、Shift 大步长、Home/End、pointer capture 拖动与取消。窄屏移除拖动条并把焦点交回菜单；已有抽屉 Escape、遮罩关闭与焦点返回继续复用，无宽度动画。主页仍不挂载常驻全局导航，功能页仍保留。
- `TeammatesPage` 的窄屏监听按场景使用断点：主页 1023px、独立队友页 767px。老师可见状态与单窗格布局同步，隐藏老师窗格不会继续被当作可见。
- 插话先在本机聚合文本、图片与引用；仍能撤回并合回较新的草稿，包含 dispatch 计时器已安排但尚未发送的边界。发送失败或停止恢复未送达内容，不丢图片、不重复发送；失败后的“正在发送”状态会清除。
- 服务端新增 `stop=after-active`：条件写入 R2 内部 `stopAfterActive` 标记，保留当前生成，不取消当前付费任务；runner 完成并保存当前回复/私问后停止，不提交剩余发言或新规划的私问。普通 `stop=1` 继续立即取消，停止后的迟到结果不合入。
- 客户端立即请求暂停旧讨论，但 `running` 仅说明仍在运行：继续轮询到旧回合结束（stopped/done）才发送插话；失败时恢复草稿。文案分别说明本机排队、已请求暂停、发送中、已加入会话，均不冒充模型已阅读。
- `stopAfterActive` 仅作服务端 R2 内部状态。GET、两种 stop、已停止及条件写入重试结束的公开 round 响应均剥离该字段，继续返回原 v1 形状；客户端不读取它，旧 APK 的严格 `validRoundJob` 不会因新字段拒绝整个 round。POST 拒绝伪造该标记。连续条件写入冲突而未记录暂停时返回 409，避免假确认。

## 验证

以下定向测试合计 **102 项通过、0 失败**：

```sh
node --experimental-strip-types --test \
  test/workspace-layout.test.ts \
  test/home-workspace-navigation.test.ts \
  test/app-shell-nav-a11y.test.ts \
  test/teammate-queued-draft.test.ts \
  test/teammates-group.test.ts \
  test/teammate-round-runner.test.ts \
  test/teammate-rounds-handler.test.ts \
  test/home-page.test.ts \
  test/teammate-image-queue-ui.test.ts \
  test/teammate-server-round-client.test.ts
```

- 真实 AppShell 的键盘/指针/取消与路由宽度记忆、主页导航、抽屉焦点回归通过。
- 真实 composer 测试验证 stop 返回 running 后不提前派发，GET 确认 stopped 后只提交新稿；撤回恢复文本与图片，切换账号/会话及失败不重复发送。
- runner 覆盖保留当前回复、私问规划被抑制、既有任务重连且不新增任务、普通停止忽略迟到结果；handler 覆盖内部标记持久化、所有公开响应剥离与冲突拒绝。
- `npm run typecheck:app`、`npm run typecheck:cloudflare`、`git diff --check` 通过。最后一处失败状态清理后重跑 composer 组（12 项）与 app 类型检查通过。
- 未跑完整 verify、全量测试、构建、浏览器驱动或截图；没有生产数据、线上迁移、开关、密钥或付费模型调用。

## 差异与风险

- 原清单仅点名 runner；为落实“当前回复结束后停止旧讨论”增加了窄范围 handler/runner 协议，不改计费路径。为验证真实排队与断点接线，额外纳入既有 home-page、image-queue-ui 与 server-round-client 测试。
- 来源为清单所列 DS-Bot v0.2.4 `frame-layout.js` 几何思路，纯 TS 模块已注明 Apache-2.0；许可与来源总登记由主 agent 统一更新。
- 安卓影响：无浏览器存储迁移、登录/CSP/PWA/密钥改动。服务端公开协议保持旧 APK 可解析；新的拖动、窄屏及插话交互需下一次 APK 打包才进入安卓。尚未进行真机/模拟器视觉及手势验收，1280/390 × 日夜、平板断点、安卓 WebView pointer capture 与安全区仍需人工确认。
- 服务端内部 R2 记录新增可选标记，无数据库迁移；前端与服务端应作为同一发布单元。撤回恢复的是尚未发送的新稿，已提交的旧讨论暂停请求不撤销。排队草稿只在当前组件会话中，刷新/退出前撤回以保留编辑内容；不展示虚假跨设备送达或模型已读。
- 本批仅本地提交，不推送、不开 PR、不合并。
