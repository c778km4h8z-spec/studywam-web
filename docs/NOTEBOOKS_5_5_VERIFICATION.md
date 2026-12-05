# 书本第 5.5 批验证记录

日期：2026-09-18。范围：NOTEBOOKS_PLAN.md 第 5.5 批 A → B → C。

## 完成内容

- A（f27cd62）：迁移书本使用固定时间戳；读取未被用户修改的旧迁移书本时归一化。删除不复活、改名不被覆盖均覆盖本地合并和服务端推送。
- B（25283cd）：完成清单 2–7。封面与文字分离、页头按钮和底线搜索、题目行层级、多选操作条、批量移动、卡片单独移动、空书本及有内容书本的删除弹窗。
- C：完成清单 8–10。讲题遗漏点经选择书本层保存，取消后可重试、确认后才显示已存；六入口契约和真实 DOM 交互测试覆盖该行为。全站可见旧称集中改到 src/copy/notebooks.ts。

## 自动检查

最终 npm run verify：退出码 0；1254 项测试，1254 通过，0 失败，0 取消，0 跳过。app / functions / tests / cloudflare 四套 typecheck 通过，生产 build 通过。git diff --check 通过。

A 阶段 verify 为 1251/1251；B 初次为 1252/1252。B 浏览器修正与 C 合并状态的最终结果为 1254/1254。生产构建仍有既有的大 chunk 提示，本批未扩展到 A1 的按需加载改造。

未限制并发时出现过计时测试和 Vite 模块加载超时。package.json 的 test 仅增加 --test-concurrency=4；未删除测试、跳过测试或放宽断言。

## 完整应用浏览器验收

运行 test/browser/notebooks-app-server.ts，访问 http://127.0.0.1:5197/notebooks。使用产品 main.tsx、App、真实路由、侧栏/底栏和账号隔离存储；不是独立组件测试页。仅在该本地服务中替换认证边界并提供合成账号/内容，API 只返回本地固定响应，生成请求禁用，外部请求阻断。日夜检查仅在测试启动脚本模拟 getHours，不改产品主题规则或系统时间。

| 组合 | 书架 | 书本内页 | 多选 | 选择书本弹层 |
|---|---|---|---|---|
| 1280 × 日间 | [书架](verification/notebooks-5-5/1280-day-shelf.png) | [书本](verification/notebooks-5-5/1280-day-book.png) | [多选](verification/notebooks-5-5/1280-day-multi.png) | [选择书本](verification/notebooks-5-5/1280-day-picker.png) |
| 1280 × 夜间 | [书架](verification/notebooks-5-5/1280-night-shelf.png) | [书本](verification/notebooks-5-5/1280-night-book.png) | [多选](verification/notebooks-5-5/1280-night-multi.png) | [选择书本](verification/notebooks-5-5/1280-night-picker.png) |
| 390 × 日间 | [书架](verification/notebooks-5-5/390-day-shelf.png) | [书本](verification/notebooks-5-5/390-day-book.png) | [多选](verification/notebooks-5-5/390-day-multi.png) | [选择书本](verification/notebooks-5-5/390-day-picker.png) |
| 390 × 夜间 | [书架](verification/notebooks-5-5/390-night-shelf.png) | [书本](verification/notebooks-5-5/390-night-book.png) | [多选](verification/notebooks-5-5/390-night-multi.png) | [选择书本](verification/notebooks-5-5/390-night-picker.png) |

四种组合均未发现横向溢出：scrollWidth 分别为 1280 / 390。桌面侧栏宽 240，封面四列、高 104；390 宽封面两列、167 × 96。书架、书本页和弹层的键盘焦点环可见（2px）；移动弹层覆盖底栏、确认/取消可点。最终独立验收标签页控制台 error 为 0，保留 React Router 现有 future-flag warning。

交互复核：

- 混选物理与数学两题：出题禁用并显示原因，多选操作条在长列表底部可见。
- 批量移动两题：原书本由 9 道变成 7 道，目标书本由 0 道变成 2 道；移动后选择清空。
- 卡片移动：原书本由 1 张变成 0 张，目标书本变成 1 张，并已移回。
- 单科选题后点击出题，视口与焦点进入下方生成区；未调用 AI。
- 存题选择层取消后不新增记录，题目草稿保留，可再次打开。
- [空书本删除确认](verification/notebooks-5-5/1280-day-delete-empty.png)与[有内容书本单选处理](verification/notebooks-5-5/1280-day-delete-content.png)已实际打开；未执行最终删除。
- [卡片移动弹层](verification/notebooks-5-5/1280-day-card-move.png)、[出题入口](verification/notebooks-5-5/390-night-practice.png)有附加截图。

## 验收发现与修正

完整应用中发现次要按钮未定义样式、同级组件 key 重复、父组件状态更新函数中更新子组件状态、选择书本弹层被底栏覆盖。均已修复；书本弹层通过 NotebookOverlay 挂到应用顶层并继承日夜主题。补充层叠位置回归测试。手动存题取消时不再清空输入。以上是验收所需修正，无产品决定变更。

设计规则扫描提示封面有网格线纹理；这是 §3.1 指定的封面纹样，按计划保留。git grep -n "错题本" -- src 结果仅余注释和 localStudyMigration 的旧数据识别文案。

本次证据不代表真实账号认证、云端同步、跨设备或真机安全区验收；这些仍属第 6 批。未 push、未部署，未修改线上数据。

需要用户决定的问题：无。

## 文件列表

### A

- `src/notebooks/notebookMigration.ts`
- `src/notebooks/notebookModel.ts`
- `src/notebooks/notebookStore.ts`
- `test/notebook-backup.test.ts`
- `test/notebook-migration.test.ts`
- `test/notebook-server-sync.test.ts`
- `test/notebook-store.test.ts`
- `test/notebook-sync.test.ts`

### B

- `src/App.tsx`
- `src/copy/notebooks.ts`
- `src/flashcards/CardsRoute.tsx`
- `src/flashcards/FlashcardsPage.tsx`
- `src/flashcards/useCardSourceSelection.ts`
- `src/msc-theme.css`
- `src/notebooks/NotebookCover.tsx`
- `src/notebooks/NotebookEditor.tsx`
- `src/notebooks/NotebookOverlay.tsx`
- `src/notebooks/NotebookPicker.tsx`
- `src/notebooks/NotebookRoute.tsx`
- `src/notebooks/NotebookShelfPage.tsx`
- `src/notebooks/notebooks.css`
- `src/wrongBook/PracticeGenerator.tsx`
- `src/wrongBook/WrongBookEntryCard.tsx`
- `src/wrongBook/WrongBookPage.tsx`
- `src/wrongBook/WrongBookStuckPoint.tsx`
- `test/browser/notebooks-driver.ts`
- `test/card-source-selection.test.ts`
- `test/cards-route-render.test.ts`
- `test/notebook-picker.test.ts`
- `test/wrong-book-route-render.test.ts`

### C 与验收材料

- `package.json`
- `src/App.tsx`
- `src/auth/AuthScreen.tsx`
- `src/backup/BackupPage.tsx`
- `src/copy/notebooks.ts`
- `src/explain/ExplainPage.tsx`
- `src/explain/ExplainRoute.tsx`
- `src/flashcards/CardGenerator.tsx`
- `src/report/ReportPage.tsx`
- `src/solve/RedoPreparation.tsx`
- `src/solve/SolvePage.tsx`
- `src/studyBackup.ts`
- `src/subscription/SubscriptionPage.tsx`
- `src/ui/statusPhrases.ts`
- `src/wrongBook/usePracticeController.ts`
- `test/browser/active-session-driver.ts`
- `test/browser/explain-context-driver.ts`
- `test/browser/session-end-driver.ts`
- `test/cards-route-render.test.ts`
- `test/notebook-picker.test.ts`
- `test/wrong-book-delete-actions.test.ts`
- `test/browser/notebooks-app-auth.ts`
- `test/browser/notebooks-app-bootstrap.ts`
- `test/browser/notebooks-app-server.ts`
- `docs/NOTEBOOKS_PLAN.md`
- `docs/NOTEBOOKS_5_5_VERIFICATION.md`
- `docs/verification/notebooks-5-5/*.png`
