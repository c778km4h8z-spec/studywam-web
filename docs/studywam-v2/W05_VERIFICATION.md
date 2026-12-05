# W05 验收记录 — P1 卡点建议、确认、编辑、清除

对应 `DELIVERY_PLAN.md` W05、`CAPABILITY_ACCEPTANCE.md` T11 和 `DATA_LIFECYCLE.md` §5。

状态：**代码链路部分完成，T11 尚未完整验收**。

记录日期：2026-09-13。当前工作区存在未提交改动；本记录不是提交或发布声明。

## 本轮已接通

- `solve` 的 Netlify／Cloudflare 教学提示词可以在学生已有实质回答、且模型能够判断时返回可选节点证据；首次提交题目、只有图片、未问过问题时不应生成证据。
- `parseSolveReply` 只接受请求绑定的目标学生消息；模型附带的目标 ID 不具备权威性，目标不匹配、格式损坏或没有客户端绑定时安全降级，正文继续可读。
- 新学生消息使用稳定本地 `msg-*` 身份和内容版本；`legacy:*` 兼容 ID 不具备卡点证据资格。
- 卡点候选只从真实的、非开场题目学生回答提取；最新评价具有优先级，`got_it`、错目标、缺卡点、超过 120 字和损坏的最新评价不会回收更早候选。
- `addEntry` 对 AI 候选再次验证题目内容版本、消息引用和来源；候选无效不会阻塞原题保存。学生手写卡点不依赖 AI 证据，并保留为独立来源。
- 错题卡点已经拆到 `src/wrongBook/WrongBookStuckPoint.tsx`，具备 AI 建议／学生记录的来源区分、确认、编辑、清除和旧 AI 建议证据缺失提示；题目正文被改写时旧 AI 建议会失效。
- 当前实现没有新增隐式 AI 请求或 lazy backfill，也没有改变既有聊天、停止、中断、重试、图片或付费路径。

## 自动化证据

本次工作区实际结果：

- `npm run verify` → 退出码 0；882 tests / 882 pass / 0 fail；`typecheck:app`、`typecheck:functions`、`typecheck:tests`、`typecheck:cloudflare` 全部通过；生产构建通过。
- 定向 W05：`node --experimental-strip-types --test test/wrong-book-stuck-point-render.test.ts test/stuck-point.test.ts test/node-evidence.test.ts test/solve-reply.test.js` → 25 tests / 25 pass / 0 fail。
- 其中 `test/wrong-book-stuck-point-render.test.ts` 走 JSDOM + React 挂载与真实点击，覆盖可靠建议确认／清除、旧建议降级、保存失败保留编辑态；其余用例覆盖协议、证据绑定和持久化边界。
- `npm run typecheck:tests` → 退出码 0；`git diff --check` → 退出码 0。

测试中可能出现的 `Port 24678 is already in use` WebSocket 提示和 React SSR `useLayoutEffect` 警告，若进程仍以退出码 0 完成，应与测试失败分开记录；它们不能被写成浏览器验收通过。

## 尚未完成，不能宣称 T11 通过

- 没有真实模型样本证明 provider 总能遵守可选标记；提示词和解析回归不等于线上模型链路验收。
- 没有真实浏览器／登录态逐屏验收卡点显示、确认、编辑、清除和刷新恢复；组件测试不替代桌面、手机和双主题检查。
- 没有完整证明“迟到 AI 建议”会在真实异步写入者中被拒绝：当前没有第二次 AI 请求或后台回写者，只有可供未来异步调用复用的 `acceptAiStuckPointCandidate` 写保护。
- 刷新后学生卡点持久化、原题保存失败恢复、重复点击／重复写入仍需接实际存储路径验证。
- 导入／云同步往返、删除／裁剪后的引用失效仍受 W03 未完成项约束；W05 不把它们提前写成通过。
- 当前界面展示了来源和证据缺失说明，但还没有可点击回到具体回答消息的证据查看器；“来源和引用如实”仍需在 W08 及跨历史恢复中完成。
- 当前卡点采用本地兼容 envelope；在 W08 前仍需明确 flat canonical 字段适配与导入／出站映射，不能引入旧的 `stuckPointEvidenceTurnId`。

## 与 W03 发现的关系

本轮发现的云端入站本地证据隔离缺陷是有价值的回归发现，继续作为 W03 待收口项处理；它不是 W05 的失败，也不能因为 W05 的测试通过就被标记为已解决。

## 回滚边界

如 W05 新 UI 或 provider 标记需要暂时关闭，可隐藏卡点建议／编辑入口，保留本地字段的安全读取、出站过滤和无效候选降级；不清理已有数据，不回退稳定消息身份，不影响原有聊天、停止、中断、重试、复习和错题保存。
