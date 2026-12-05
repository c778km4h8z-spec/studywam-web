# 主页侧栏切换修复（2026-11-10）

用户已核实：页面内部 replace 沿用主导航的 `primaryNav` 戳，触发 `locationReaction` 重置老师窗格。本批只清理内部 replace 的戳，保持真正主导航重选与手机列表 push 的语义。

| 批次 | 执行者 | 分支 | 状态 |
|---|---|---|---|
| 1 | Codex 子 agent 实现，主 agent 审核 | `fix/home-pane-switch-primarynav`（基线 `9096732`） | 已完成本地实现与审核 |

## 实施清单与验收

- `src/teammates/paneHistory.ts`：仅 replace 时移除 `PRIMARY_NAV_KEY`，保留其他字段；移除后空对象用 `null`，不修改输入对象。push 仍只带 `matesPane: true`，不改 `locationReaction`。
- `test/teammates-pane-history.test.ts`：先红后绿覆盖宽屏仅有主导航戳、单栏窗格切换保留 `matesPane`；保留手机 push 与真正主导航 PUSH/REPLACE reset 断言。
- `test/home-page.test.ts`：1024px 宽屏，先 `seed(FULL)` / `open("/")`，以带戳 replace 模拟点击主页，再按 Lin → Weekend → 老师点击，检查高亮、老师 hidden、聊天成员/群与地址。
- 手机返回键/浏览器后退、页内返回按钮、菜单重选主页由本文件指定的既有主页测试覆盖，保持全部通过。安卓共享此纯历史逻辑；本批不打包、不做真机验收。

## 本批测试范围

只运行 `node --experimental-strip-types --test test/teammates-pane-history.test.ts test/home-page.test.ts` 和 `git diff --check`。先添加测试并记录红灯，再修复、运行相同测试。禁止完整 verify、构建、浏览器/e2e 与全部类型检查。

只在当前分支工作，最终由主 agent 审核并本地提交一次；不推送、不开 PR、不合并、不部署、不迁移、不读取或修改密钥。

## 实施记录

先新增 pane 与主页回归用例。首次运行因仓库没有 React 依赖而未能加载 `home-page.test.ts`；随后复用 `/home/box/work/studywam-socratic/repo/node_modules`（package-lock SHA-256 相同：`41e75242…`），未改依赖或 lockfile。依赖补齐后，在原实现上真实先红：44 项中 42 通过、2 失败。主页用例失败于菜单主导航 replace 后点击 Lin 仍选中「老师」；pane 用例失败于 replace 原样保留 `{ primaryNav: 9 }`，而期望 `null`。红灯完整日志：`/tmp/home-pane-switch-primarynav-red.log`。

修复仅在 `openNavigation` 的 replace 分支复制 state 并删除 `primaryNav`，其余字段保留；删后空对象返回 `null`，不修改输入对象。手机列表进入窗格的 push 仍只写 `{ matesPane: true }`，`locationReaction` 未改。新增用例还覆盖单栏 `{ primaryNav: 9, matesPane: true }` 保留 `matesPane`、输入对象未突变，以及带主导航戳时手机列表 push 不变。主页集成用例覆盖 1024px 下主导航重选后 Lin → Weekend → 老师，检查选中项、窗格显隐、聊天成员/群组和地址。

实现后同一命令通过：44 项全部通过，完整日志：`/tmp/home-pane-switch-primarynav-final.log`。手机返回键/浏览器历史、页内返回按钮和菜单「主页」重选由原有主页测试覆盖并通过。`git diff --check` 通过。未跑完整 verify、类型检查、构建或浏览器/e2e。差异与风险：无计划差异；运行中 React DOM 在既有输入交互处输出 `attachEvent` / `detachEvent` 环境警告，但测试进程最终 44/44 通过。

主 agent 已审核全部代码与测试 diff，并独立重跑指定命令，结果 44/44、退出码 0；额外按仓库约定更新本清单和 ROADMAP。未进行网页 / 安卓真机验收。
