# 测试清理实施记录（2026-11-08）

基线：main `c14496b8997bc657fdf11ddcb1e8b80c996533d7`。分支：`codex/test-cleanup-2026-11-08`。

## 文件与覆盖映射

| 原文件 / 检查 | 处理 | 替代覆盖与保留理由 |
|---|---|---|
| `test/mobile-shell-layout.test.ts` | 合入 `test/active-session-layout.test.ts` 后删除 | 完整保留抽屉位于正文外、MobileDock 退役、安全区、抽屉宽度、固定 shell、页面滚动和 Safari 根节点锁定。共用主题样式读取；两处 tabs 禁用断言合为原 Active Session 更严格的 `/\.msc-tabs/`。 |
| `test/wrong-book-layout.test.js` | 两条测试合入 `test/wrong-book-route-render.test.ts` 后删除 | 完整保留列表卡片、无右侧详情、ActionMenu、宽屏单列和旧双列样式禁止断言。原四条路由渲染测试保持原样，各自独立创建 Vite 服务，不改变模块隔离。 |
| `test/image-compression.test.js` | 一条测试合入 `test/image-compression-pipeline.test.ts` 后删除 | 完整保留横图 720×540、竖图 405×720、小图 320×240 不放大的三组断言；原压缩重试、超标失败、多图并发及 URL 释放继续保留。 |
| `test/desktop-layout.test.ts` 中“App 里没有 sidebarSession 声明” | 删除重复用例 | 同文件“侧栏会话数据源已删除，App 不再构造它”已禁止任何 `sidebarSession` 引用，涵盖该声明。文件不存在、组件类型/用时及实际渲染断言均保留。 |
| `test/keyboard-viewport.test.ts` | 保留不改 | 高度、位置、缩放、清理、独立模式及 Android 行为覆盖，与布局源码检查有独立价值。 |
| `test/self-claim.test.ts`、`test/legacy/*` | 保留不改 | 旧客户端数据兼容保护，不因产品功能退役删除。 |

桌面重复用例原断言：

```ts
assert.equal(source.split("\n").findIndex((line) => line.includes("const sidebarSession")), -1);
```

保留下来的更强断言：

```ts
assert.doesNotMatch(source, /buildSidebarSession|sidebarSession/);
```

受改动根测试文件由 7 个合为 4 个，减少 3 个独立测试进程和一次主题样式读取；只删除 1 个重复测试用例，4 条独立用例全部迁移。未改生产逻辑、测试运行器或安卓目录，也未添加一次性工作流。

## 引用与验证

已用 `rg -n 'mobile-shell-layout|wrong-book-layout|image-compression\.test' test scripts` 搜索被删文件名，无引用；`git diff --check` 通过。

定向范围：`test/active-session-layout.test.ts`（5 条）、`test/desktop-layout.test.ts`（17 条）、`test/keyboard-viewport.test.ts`（11 条）、`test/wrong-book-route-render.test.ts`（6 条）、`test/image-compression-pipeline.test.ts`（4 条）。主任务在隔离副本实际执行，43/43 通过，失败、跳过均为 0；`npm run typecheck:tests` 通过。主任务逐项审核迁移断言，未减弱原行为覆盖。

未跑完整 verify、全量测试、完整 typecheck、生产构建、浏览器或手机验证。安卓源码整合在另一分支进行，本分支不打包、不发布。
