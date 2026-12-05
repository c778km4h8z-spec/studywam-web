# 第 5.6 批界面收尾验证

日期：2026-09-18。起点：439e5d8。范围：NOTEBOOKS_PLAN.md 第 5.6 批全部 5 项。

## 实现与验证

- 卡点：灰纸底、朱色 11px 空心圆节点（SVG，2.5px 描边）、「卡过 · 卡在：」及单行省略。来源仍可由读屏器读取。
- 多选：复选框标签仅对读屏器可见；跨学科说明使用 ink-faint；操作条固定在视口底部，桌面避让 240px 侧栏，手机位于底栏之上。长列表预留底部空间。
- 书本搜索：复用书架底线样式，保留可访问名称，去掉可见说明。
- 桌面书架：隐藏内容区重复标题，保留页头标题和按钮行；手机版标题不变。
- 待整理：保留虚线边框，不应用普通 plain 封面的竖线纹理。

最终 npm run verify 退出码 0：1262 项测试全部通过，无失败、取消或跳过；app / functions / tests / cloudflare 类型检查通过；生产构建通过。git diff --check 通过。新增 2 项回归测试，扩展现有路由渲染测试的搜索和读屏标签断言。首次检查发现节点 CSS 字面圆角不符合令牌检查，改用设计系统规定尺寸的 SVG 描边圆后通过，未放宽测试。

## 浏览器证据

沿用第 5.5 批完整应用本地验收服务：test/browser/notebooks-app-server.ts，127.0.0.1:5197。运行真实 main.tsx、App、路由、侧栏/底栏，认证与 API 使用隔离的合成夹具，不调用 AI 或线上服务。不是独立组件测试页，也不代表真实账号、云同步或真机安全区验收。

检查组合：1280×900 日间，390×844 夜间；各检查书架、书本内页、多选。

- 页面宽度分别为 1280 / 390，无横向溢出。
- 桌面操作条 left=264、bottom=888（视口高 900）；手机 bottom=762（视口高 844），位于底栏上方。滚动前后坐标保持不变。
- 复选框可勾选，读屏名称为「选择：题目名称」；混选两学科后出题禁用，灰色说明可见。
- 卡点手机单行省略，桌面灰纸底与朱色节点正常；搜索为底线输入；待整理无纹理。
- 键盘焦点 2px 实线可见。开发服务首次加载遇到旧模块时间戳失效，刷新后恢复；最终独立验收标签页无控制台 error。
- 使用界面收尾技能进行有限轮次检查，修正了手机操作条与底栏边框轻微重叠。机械设计扫描唯一提示为普通书本的设计稿指定纹理，按计划保留。

按 APP_SPLIT_PLAN.md §7，截图留在临时目录，不提交图片二进制：

- /tmp/studywam-notebooks-5-6/1280-day-shelf.png
- /tmp/studywam-notebooks-5-6/1280-day-book.png
- /tmp/studywam-notebooks-5-6/1280-day-multi.png
- /tmp/studywam-notebooks-5-6/390-night-shelf.png
- /tmp/studywam-notebooks-5-6/390-night-book.png
- /tmp/studywam-notebooks-5-6/390-night-multi.png

## 改动文件

- src/SearchBox.tsx
- src/copy/notebooks.ts
- src/notebooks/NotebookCover.tsx
- src/notebooks/notebooks.css
- src/wrongBook/WrongBookPage.tsx
- src/wrongBook/WrongBookStuckPoint.tsx
- test/notebook-finishing.test.ts
- test/wrong-book-route-render.test.ts
- docs/NOTEBOOKS_PLAN.md
- docs/NOTEBOOKS_5_6_VERIFICATION.md

与计划不一致：无。需要用户决定：无。未 push、未部署、未修改线上数据。
