# 主页双栏布局

## 用户决定（2026-10-30）

进入主页默认折叠全局导航，现有中间对话列表成为最左栏，右侧为当前对话。书架、我的等仍是独立页面。通过菜单临时展开全局导航，不把三栏常驻并排。保留手绘风格及现有对话内容、编辑器与移动端单窗格逻辑。本批不重排头像、不改首页业务卡片和输入行为。

## 分工与清单

| 批次 | 执行者 | 分支 | 文件 | 验收标准 |
| --- | --- | --- | --- | --- |
| N1 | Codex 子任务 | feat/home-two-pane-navigation | src/app/AppShell.tsx、src/home/home.css、test/home-workspace-navigation.test.ts | 主页不渲染常驻 DesktopSidebar；宽屏菜单可用且活动会话时仍可见；全局导航为抽屉，选导航项关闭，Escape/遮罩沿用原行为；离开主页恢复原导航；手机单窗格不变 |

实施细节：以 tab === "solve" 决定主页外壳，使用显式 data-home-workspace 标识；复用 MobileDrawer，避免第二份导航状态。resize 关闭抽屉的旧逻辑只用于非主页宽屏。主页完整可用宽度分给对话列表和当前对话；保留安全区与键盘高度变量；所有 CSS 仅作用于主页宽屏。标题、权限、角标与中英文沿用现有实现。不得扩大 App.tsx。

## 验证范围

- node --experimental-strip-types --test test/home-workspace-navigation.test.ts
- 对现有 test/home-page.test.ts、test/app-shell-nav-a11y.test.ts、test/mobile-shell-layout.test.ts、test/active-session-layout.test.ts 做影响审查；可用依赖齐全时运行相关测试。
- git diff --check。禁止 npm run verify、全套测试、全套 typecheck、构建或浏览器驱动。
- 当前工作区通过 GitHub 连接器按 main f4039460 读取；本地不能直接克隆私有仓库，主 agent 负责补齐所需文件、远端分支及 PR，不覆盖未读取文件。
- 浏览器与截图按 AGENTS.md 需另获用户授权；本批先完成代码与针对性验证，不声称真机已验收。

## 实施记录

### N1（2026-10-30）

- 执行者：Codex 子任务；分支：`feat/home-two-pane-navigation`。
- `AppShell` 根据 `tab === "solve"` 标记 `data-home-workspace`，主页首帧不挂常驻全局侧栏；宽屏菜单和新建按钮可用。复用原抽屉、导航权限/角标与中英 copy。老师、队友、群聊都留在同一主页外壳。
- 抽屉在任何 tab 变化时关闭；主页跨宽屏断点保留已打开的抽屉，其他页面维持宽屏关闭抽屉规则。书架、我的等独立页面恢复常驻导航。
- 主页宽屏主区域占用收回的侧栏宽度，列表靠左，右侧对话使用剩余空间；覆盖活动老师会话隐藏顶栏的全局选择器，菜单始终可达。未修改头像、业务卡片、编辑器尺寸与手机单窗格/老师隐藏保留挂载规则。
- 与计划的细节差异：由 `AppShell` 静态引入 `home.css`，确保懒加载主页内容前菜单样式已可用；主页判断仍由外壳显式标记决定。
- 验证：`node --experimental-strip-types --test test/home-workspace-navigation.test.ts` 5/5，通过真实 AppShell / MobileDrawer 挂载验证默认折叠、切页、resize、Escape、遮罩和焦点返回，并检查宽屏样式范围；`git diff --check` 通过。审查既有 home-page、app-shell-nav-a11y、mobile-shell-layout、active-session-layout 测试，本批保留其挂载、导航语义与手机约束；主 agent 核验既有 mobile-drawer、active-session-layout、mobile-shell-layout、paper-solve-navigation、home-page、app-shell-nav-a11y、desktop-layout、teammates-page-no-teacher 共 56/56，加本批新测试合计 61/61；单独 `typecheck:app` 通过。
- 未运行完整 verify、构建、全量 typecheck 或浏览器/截图；1280/390 日夜视觉及真机尚未验收。安卓影响：同一网页导航随下次 APK 打包带入，不涉及登录、存储、权限或付费变更。

- 远端集成记录：PR #271，初始代码提交 `32bfed2afe6cf4cb84888f7bf31cb990891fd568`，2026-10-30 台北时间；主 agent 已审阅 diff，精确还原远端 main 树后用 `git merge-tree` 确认无冲突。Worker 版本号尚未取得，未声明线上部署完成；生产构建由既有 Workers Builds 在合并后执行。
