# W09 验收记录 — 错题、卡片、历史管理 UI

日期：2026-09-14。基于 HEAD `f20d742` 的未提交工作区。**状态：管理面代码、真实路由渲染和既有行为回归通过；真实登录账户、实际云数据与真机验收仍未完成。**

## 本包交付

- 错题本继续承载搜索、分页、科目／状态视图、快速添加、分类编辑、文字编辑、图片管理、删除和针对性练习；卡点编辑与上下文讲题入口均保留在条目操作内。
- 学习卡片继续承载来源选择、手动添加、搜索、揭晓／复习／删除、生成记录管理；生成记录与已保存卡片副本保持独立，卡片可进入统一复习队列。
- 历史页继续承载综合、做题、讲题、聊天分类、搜索、分页、继续会话、改名、加入错题本和清空；历史恢复未完成时显示读取态，不提前报空。
- 卡片生成来源列表保持简洁纯文本截取，避免管理表单中把来源正文误当成可编辑富文本；主题内容仍在卡片正文处使用既有数学渲染器。
- 所有管理页面仍在账号运行时与 Router 分层之下；切页不会重启错题图片云同步、历史恢复、生成任务或卡片来源草稿。

## S04/S05/S09 与 F07–F09 对照

| 条件 | 实际结果 | 证据边界 |
|---|---|---|
| 错题列表与搜索 | 列表、搜索、分页、分类和长内容入口均保留，空列表不是白屏 | `wrong-book-route-render`、layout/paging/title tests |
| 错题编辑与删除 | 文字不能为空；图片受权限与四张上限约束；确认后本地写入并触发云端删除边界 | `wrong-book-content-edit`、`wrong-book-delete-actions`、image boundary tests |
| 卡点与讲题 | 无可靠证据不冒充 AI 卡点；有效卡点可确认／编辑／清除，错题项可带稳定上下文进入 Explain | `wrong-book-stuck-point-render`、W08 浏览器夹具 |
| 卡片来源与生成记录 | 来源可确认／取消／换科目清理；领取不重复；生成记录可分页、删除和清空而不删除已保存副本 | `card-source-selection`、`card-generation` |
| 卡片复习 | 待复习、未到时间、已掌握三组分别显示；揭晓后才出现三档评分 | `cards-route-render` |
| 历史管理 | 综合与分类视图、搜索、清空、继续和恢复读取态均真实挂在 `/history` | `history-route-render`、`history.test.js`、`history-persistence` |
| 图片与云端 | 云端继续只处理错题本私有图片；做题／讲题历史图片仍不上传 | cloud/image boundary tests；未做真实账户上传验收 |

## 自动化证据

- `node --experimental-strip-types --test test/wrong-book-route-render.test.ts test/wrong-book-stuck-point-render.test.ts test/wrong-book-image-route-boundary.test.ts test/wrong-book-delete-actions.test.ts test/wrong-book-content-edit.test.js test/wrong-book-layout.test.js test/wrong-book-paging.test.js test/wrong-book-title.test.js test/cards-route-render.test.ts test/card-source-selection.test.ts test/card-generation.test.js test/history-route-render.test.ts test/history-persistence.test.js test/history.test.js`：64/64 通过。
- 该集合覆盖错题、卡片和历史的真实 React Router SSR mount；执行时 Vite 输出的 `Port 24678 is already in use` 是测试开发服务器的 HMR 辅助端口提示，不影响退出码或断言结果。

## 未完成与回滚

- 仍需在真实登录账户上验证同账号多标签、账号切换、真实 IndexedDB／StudyDataProvider、云端图片授权／删除和离线恢复；本记录不把合成 callback 或 SSR 当成这些证明。
- W11 已将这些页面从常驻主 Dock 收进上下文入口，但 `/wrong-book`、`/cards`、`/history` canonical path 与既有 aliases 仍保留；W11 的发现性验收单独记录。
- 如需回滚，可按页面恢复旧导航呈现和管理布局；不回滚已完成的分类、复习、删除、图片或历史数据操作。
- 本包未提交、未推送、未部署。

## 下一步

进入 W10 报告信与 W11 三主入口整合；继续保留 W03/W05/W06/W07/W08 的真实环境门槛。
