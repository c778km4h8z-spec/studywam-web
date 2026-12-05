# W07 验收记录 — 合并复习列表与真实练习控制器

日期：2026-09-13。HEAD `f20d742` 上的未提交工作区。**状态：代码与合成浏览器场景通过；T13 的真实账号／设备验收未完成。**

## 本包交付

- `src/review/reviewQueue.ts` 只做派生 view model：从错题和学习卡片两个独立 store 读取，不合并底层记录；按本地日历日分成今天到期、未来待复习、已掌握，并以 `dueAt → wrong → id → createdAt` 稳定排序。
- `src/review/reviewController.ts` 与 `useReviewQueueController.ts` 持有运行期队列游标。开始时冻结可执行项目；评分写入成功后才推进，失败留在当前项目并可重试；重复点击被 pending guard 拦住；跳过不评分；删除移出；同一运行期可暂停／恢复；刷新不伪造精确游标。
- `src/review/ReviewQueuePage.tsx` 与 `reviewQueue.css` 提供四种空态、混合列表、锁定徽标、数量、卡片揭晓／评分、错题真实重做入口、暂停／跳过／删除和全部管理入口。题面沿用 `MathText`，没有把长公式或长中文写入 URL。
- `/review` 已挂入 `routeConfig` 与 React Router，但暂不加入 W11 的三主入口；错题本与学习卡片保留原页面和原评分／删除动作，并增加进入统一复习的可达入口。
- 错题复习从统一队列进入现有 redo session；SM-2 与历史会话的写入仍由原路径负责，只有完成写入成功后才调用控制器的 `markCurrentScored` 并返回队列。

## T13 对照

| 条件 | 实际结果 | 证据边界 |
|---|---|---|
| 50 项不截断 | 视图保留 50 行；没有分页或硬上限 | 合成数据与纯 view-model 测试 |
| 混合排序 | 同日错题在卡片前，id 稳定；两类 action 仍分别为 `wrong-practice`／`card-recall` | `review-queue-view-model.test.ts` |
| 本地日期／时区 | `date-only` 不按 UTC 午夜漂移；timestamp 按传入时区归日 | `review-queue-view-model.test.ts` |
| 权限变化 | locked 继续显示但不进入 badge／开始数量；不先执行再拦截 | view model、controller、浏览器夹具 |
| 评分失败／重试 | 当前卡片不移动，错误可见；成功后才进入下一项 | controller 测试与浏览器夹具 |
| 重复点击 | pending 期间第二次评分返回 `busy`，不会触发第二次持久化 | controller 测试与浏览器夹具 |
| 跳过／删除 | 跳过不进入 `scoredKeys`；删除移出当前队列 | controller 测试 |
| 暂停／恢复 | 同一运行期保留当前项目；刷新只重新建列表，不声称恢复游标 | controller 测试与浏览器夹具 |
| 账号切换 | hook 的 `ownerId` 改变时 reset 队列，不复用旧账号游标 | hook owner guard + 既有 account runtime 测试 |

## 自动化证据

- `node --experimental-strip-types --test test/review-queue-view-model.test.ts`：5/5 通过，覆盖排序、时区、50 项／locked、失败重试／重复点击、暂停／删除／外部错题评分／不插入新项目。
- `node --experimental-strip-types --test test/design-tokens.test.ts test/navigation.test.js test/route-policy.test.js test/router-host.test.js test/review-queue-view-model.test.ts`：46/46 通过。
- `npm test`、四套 TypeScript 检查和生产构建在本包收口时统一重跑；最终数字以本文件更新后的最后一次日志为准。

## 真浏览器证据

- `node --experimental-strip-types test/browser/review-queue-driver.ts` 退出 0；真实 `ReviewQueuePage`、`useReviewQueueController`、`MathText` 与组件样式，使用合成的 10 条锁定错题 + 40 条可执行卡片。
- 覆盖 1280×844／390×844 × day/night 四组：DOM 保留 50 行、10 条 locked、开始数量为 40，数学内容已渲染；首次卡片评分故意失败后重试成功；随后暂停／恢复和跳过均通过；`document.documentElement.scrollWidth` 分别等于 1280／390，无整页横向溢出；浏览器无运行时异常。
- 浏览器只验证合成数据与真实组件事件，不代表登录账号、IndexedDB／StudyDataProvider、实际权益服务、provider 或真机端到端。独立 Chrome 使用临时 profile，测试结束已清理。

## 未完成与回滚

- T13 仍需在真实登录账户／代表性设备上验证 store 写入、刷新重建、失权、账号切换和真实错题重做回队列；这些不能用合成 callback 冒充。
- `/review` 暂为 hidden route，W11 才在三主入口中重新组织；现有错题本／卡片主入口没有被隐藏。
- 如需回滚，只移除统一复习的派生列表、控制器和路由入口；已经成功写入的 SM-2 结果不逆转，两个原 store 与原页面动作保持不变。
- 本包未提交、未推送、未部署。

## 下一步

在保留 W03/W05/W06 遗留项的前提下进入 W08a：从 S5、统一复习项和错题项接入稳定 ID 的上下文讲题，先完成刷新／缺上下文／权限／重试边界，再实现 W08b 批注定位。

## 2026-09-14 审计修复订正

- 原记录保留 W07 的控制器与合成队列证据；本轮没有重写评分／SM-2 逻辑，只补了它与三主入口、上下文讲题入口之间的当前路由映射回归。
- 最新 W07 Chrome 复核仍为 1280／390 × 日／夜 4/4：50 行、10 个 locked、40 项可开始、公式、失败后重试、暂停／恢复／跳过和 `scrollWidth === viewport` 均通过。
- “评分成功但会话完成写失败时不重复推进”的真实 App 桥接、真实 store／权益／账号切换和真机仍属于未关闭门槛；本轮不以合成 callback 扩大结论。
