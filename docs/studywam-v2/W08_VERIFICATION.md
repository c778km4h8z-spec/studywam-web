# W08 验收记录 — 上下文讲题与逐句批注

日期：2026-09-14。基于 HEAD `f20d742` 的未提交工作区。**状态：W08a/W08b 的代码、纯逻辑测试和合成浏览器场景通过；T14/T15 的真实登录账户、实际权益请求、跨设备恢复与真机验收未完成。**

## 本包交付

- `src/explain/explainContext.ts` 将 S5 结束页、统一复习项和错题本入口归一为稳定的 `{ kind, id }` 目标。路由 state 只携带临时上下文，URL 只保留不含正文的类型与 ID；没有上下文时 `/explain` 仍保持空白讲题入口。
- 上下文优先从当前账号的本地错题、卡片和历史会话查找，并单独处理题目、学生解释、历史参考、卡点与图片；`summaryOnly`、缺图、图片题和超长上下文都有明确降级文案或省略标记。
- Explain 会话保留原有权益／用量入口和 401 刷新、403 业务错误边界；请求、切题、切账号和异步恢复均带 context key 守卫，旧结果不能回写新会话。
- `src/explain/annotationModel.ts` 对 AI 批注候选执行 schema、真实 session/message/revision 绑定、UTF-16 偏移、quote 精确匹配、重复范围去重和数量上限校验。无法定位的候选不会被画到原文上，普通反馈仍完整可读。
- `ExplainAnnotationPanel.tsx` 把原文 `<pre>` 与数学预览分离；桌面为原文／批注两栏，移动为可聚焦标记和批注卡片，颜色不是唯一联系；“按批注再想一次”保留旧修订并创建新的 revision。
- 本地历史可选保存 `revisions` 与上下文关联；云端出站继续剥离 `contextTarget`／`explainContext` 等本地证据字段，不上传图片。

## T14/T15 对照

| 条件 | 实际结果 | 证据边界 |
|---|---|---|
| 三个入口 | S5 会话结束页、统一复习卡片、错题本均生成目标并带入真实 ExplainRoute | 真实组件 + 合成本地记录浏览器夹具 |
| 深链／刷新 | query 仅包含 kind/id；无正文；无 state 时由账号本地记录按 ID 恢复，缺记录显示明确重新选择降级 | route helper、context resolver、合成浏览器夹具；未接真实账号 |
| 输入边界 | 题目、学生解释、历史参考、卡点和图片分栏进入 prompt；长上下文使用省略标记，不把省略冒充完整 | `explain-context.test.ts` |
| summaryOnly／缺图 | 保留文字摘要，分别提示原设备图片或无法恢复，不绑定上一题 | `explain-context.test.ts` |
| 批注引用 | 中文、标点、emoji、LaTeX、换行、重复句和错误 quote 均按 JS UTF-16 偏移校验；无效候选不划线 | `explain-annotations.test.ts` |
| 部分失败 | 局部无效批注被剔除并告知；全部无效时普通反馈仍可读 | `explain-annotations.test.ts`、Explain 页面渲染测试 |
| 修订历史 | 新 revision 使用新的 explanation message ID；上一版原文与批注只读保留，不能原地改写 | `explain-annotations.test.ts`、`explain-session-history.test.ts` |
| 云同步边界 | 本地上下文关联不进入 cloud study payload；历史文字规则保持不变 | `cloud-study-sync.test.js` |

## 自动化证据

- `node --experimental-strip-types --test test/explain-context.test.ts test/explain-session-history.test.ts test/chat-explain-route-render.test.ts test/review-queue-view-model.test.ts test/router-navigation.test.ts`：31/31 通过。
- `node --experimental-strip-types --test test/chat-explain-route-render.test.ts test/explain-annotations.test.ts test/cloud-study-sync.test.js test/explain-session-history.test.ts`：51/51 通过。
- `node --experimental-strip-types --test test/explain-session-history.test.ts test/explain-annotations.test.ts`：15/15 通过。
- `npm run typecheck`：app、functions、tests、cloudflare 四套 TypeScript 检查均通过。

## 真浏览器证据

- `node --experimental-strip-types test/browser/explain-context-driver.ts` 退出 0；使用真实 `ExplainRoute`、`ExplainPage`、`MathText`、上下文解析和批注面板，数据为隔离临时 Chrome profile 中的合成账号记录。
- 覆盖 1280×844／390×844 × day/night 四组：S5／复习／错题本三个入口均显示正确上下文；批注原文、批注卡片和数学预览可见；URL 只保留 `?theme=...`，题目正文不在地址栏；`document.documentElement.scrollWidth` 等于视口宽度；浏览器无运行时异常。
- 该浏览器夹具证明真实 DOM、事件与响应式布局，但不证明已登录账户、IndexedDB／StudyDataProvider、实际 Storage 图片、provider、真实 401/403 或真机软键盘／安全区行为。

## 未完成与回滚

- T14/T15 的真实账户验收仍需覆盖：三入口从真实 S5／复习／错题数据进入、刷新／新标签、权限变化、401/403、取消／重试、图片可读与缺失、历史删除后的引用失效，以及真实登录账户隔离。
- 真机（iOS Safari/PWA、Android Chrome、平板）批注标记展开、键盘／读屏、软键盘和安全区尚未验收。
- 如需回滚，可关闭批注面板和 revision 操作，保留普通 Explain 反馈、历史文字和本地字段出站隔离；不删除已经保存的可选 revision 数据。
- 本包未提交、未推送、未部署。

## 下一步

在保留 W03/W05/W06/W07 遗留验收的前提下，先收口 W09 管理面，再补 W10 报告证据和后续三入口整合；W08 的局部通过不解除真实环境门槛。

## 2026-09-14 审计修复订正

- `src/explain/explainContext.ts` 现在以当前账号、当前同 ID 本地记录和版本字段为准；旧 owner 的显式状态及当前记录已删除后的旧导航快照不会重新提供题目正文。ownerless 状态只在 App 已经提供账号隔离集合时接受。
- 新增回归覆盖同 ID 新旧记录、混合 owner、删除后不复活和旧 ownerless 状态；三类入口的真实 `kind/id` 解析与当前主导航映射也有行为断言。
- `ExplainAnnotationPanel.tsx` 与其样式已补移动批注编号、`aria-controls` 双向关联、46px 命中区和点击后原文／卡片定位；学生原话没有被截短或加方向性“左侧”假设。Chrome 4/4 矩阵已复核，真实账户、图片 Storage、权限、读屏和真机仍未验收。
