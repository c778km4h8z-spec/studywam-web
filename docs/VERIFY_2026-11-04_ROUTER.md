# 2026-11-04 导航验证补漏记录

分支：`codex/verify-20261104-router`。基线：`d61fd14`。

## 调查结论

首轮 `router-navigation` 的 3 项中有 2 项失败，均为主页选中入口计数 `0 !== 1`。核对 `AppShell.tsx` 和现有 `home-workspace-navigation.test.ts` 后，确认当前主页会移除常驻侧栏，导航入口在用户打开菜单抽屉后出现。旧测试只读取关闭抽屉时的服务端快照，因此看不到入口。本次未发现产品导航回归。

## 实施

- 只修改 `test/router-navigation.test.ts` 和本记录，不改产品源码。
- 测试使用现有 DOM 挂载工具，在真实 `MemoryRouter` 地址下渲染真实 `AppShell`。主页先断言侧栏不存在、抽屉初始关闭，再点击真实菜单，检查实际抽屉中的主导航；其它页面继续检查常驻侧栏。
- 选中状态读取导航按钮的 `aria-current="page"` 和标签元素，避免图标、角标混入入口名称。
- 保留全部 canonical 地址的落地页、标题及所有主入口选中/未选中断言；保留别名落地页、未知地址回主页、重复解析一致和 query/hash 不改变选页的断言。另为每条别名补上标题及全部主入口选中状态检查。
- 使用关闭文件监听和自动依赖发现的 Vite 测试实例，不加载生产构建配置。

## 验证

以下 5 份定向测试通过，共 **54/54**：

```sh
node --experimental-strip-types --test \
  test/router-navigation.test.ts \
  test/router-host.test.js \
  test/desktop-layout.test.ts \
  test/home-workspace-navigation.test.ts \
  test/notion-ui.test.ts
```

计划提到的 `home-rail-nav-reset` 文件在该基线不存在，按实际文件名运行对应的 `home-workspace-navigation.test.ts`，覆盖主页菜单打开、导航后关闭、宽屏切换、Escape、遮罩与焦点返回。

- `npm run typecheck:tests`：通过。
- `git diff --check`：通过。

## 差异与风险

本次仅更新测试的挂载和定位方式，没有减少导航业务断言。DOM 测试可检查实际点击与组件状态，未验证真实浏览器布局或安卓手势。未改网页或安卓运行代码，无新增迁移或打包要求。

未运行完整 verify、全部测试、构建、浏览器；未 push、开 PR、合并或发布。所在审计分支仍受尚未在线上执行的新迁移限制，由主审继续整合和发布核对。
