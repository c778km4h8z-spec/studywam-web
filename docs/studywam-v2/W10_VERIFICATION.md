# W10 验收记录 — 诊断优先学习报告

日期：2026-09-14。基于 HEAD `f20d742` 的未提交工作区。**状态：真实数据模型、报告路由渲染和动作入口通过；AI／Max 真实权限、真实账户数据与真机验收仍未完成。**

## 本包交付

- `src/report/reportModel.ts` 从当前本地错题、历史会话和学习卡片生成最近 30 天观察窗口；日期使用本地日历日，输出实际条目数、复习／卡片分布和可追溯证据。
- 报告信固定为“观察摘要 → 最多三条证据 → 下一步 → 变化 → 分布”。没有独立事件序列时明确写无法比较，不画推算趋势；条目数量不被描述成能力、专注时长或考试诊断。
- 下一步动作复用现有复习、错题本和历史入口；锁定、删除或不可访问的内容不会生成无效按钮。价格、权益、支付和 Max insight 原路径未改写。
- `LearningReportLetter.tsx` 与既有统计图并列呈现，保留数学正文与科学汇总切换；报告内容没有把 AI 推断或学生自述升级为 observed 事实。

## T16 对照

| 条件 | 实际结果 | 证据边界 |
|---|---|---|
| 0 条记录 | 报告以真实空数据为基础，下一步引导回既有页面，不输出能力判断 | `report-model.test.ts` |
| 2／3+ 条证据 | 摘要按窗口内真实条目计算，证据最多三条，顺序稳定 | `report-model.test.ts` |
| 跨年／日期窗口 | 只取以当前本地日期计算的滚动 30 天窗口，未来记录不伪造为近期学习 | `report-model.test.ts` |
| 删除／缺证据 | 无独立历史事件时显示“无法比较”；不存在的事实不进入报告文案 | model assertions |
| 统计与报告 | 既有累计错题、今天待复习、已掌握、近 7 天新增统计继续渲染，报告信使用独立真实输入 | `reports-route-render.test.ts` |
| 后续动作 | 报告按钮调用复习、错题本、历史的既有导航回调，不新增计费或授权旁路 | `ReportPage.jsx` + route props |

## 自动化证据

- `node --experimental-strip-types --test test/report-model.test.ts test/reports-route-render.test.ts`：3/3 通过。
- `npm run typecheck`：app、functions、tests、cloudflare 四套 TypeScript 检查均通过。
- 报告路由测试使用真实 `ReportsRoute`、`ReportPage` 和 `LearningReportLetter` 的 Vite SSR mount，不是静态源码扫描。

## 未完成与回滚

- 尚未在真实 Max／付费账户验证既有 insight provider、实际成本与权限响应；本包不把 `PLAN_CATALOG` 或合成 report entries 当作交付证明。
- 尚未验证真实删除、账号切换、云同步入站后的报告一致性，以及 iOS／Android／平板的长文排版和读屏。
- 如需回滚，隐藏报告信即可回到既有统计；不删除本地记录、不改变历史事件、不撤销复习结果。
- 本包未提交、未推送、未部署。

## 下一步

把做题、复习、我的收束为三主入口；内部聊天、讲题检查、错题本、卡片、历史、报告和备份继续通过明确的上下文或账户入口可达。

## 2026-09-14 审计修复订正

- `reportModel.ts` 现在按当前周期、当前 subject 和可识别记录过滤报告数据；旧日期卡片、未知日期卡片和其他学科不会被写进当前周期的统计。未知日期保留为待确认数量，不伪造当前周期。
- `ReportPage.jsx` 将报告信置于支持性统计之前；信中的证据按钮和下一步行动挂载到真实 `LearningReportLetter`，使用具体记录 ID 发出 redo 动作，且不会改变历史或复习结果。
- 新增／更新的报告模型和路由挂载回归已通过；Max／真实 insight provider、真实账户数据、删除／云同步一致性和长文真机排版仍未验收。
