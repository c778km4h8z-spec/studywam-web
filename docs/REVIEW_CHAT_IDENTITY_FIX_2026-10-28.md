# 复习题目与对话绑定修复（2026-10-28）

## 范围与决定

用户授权立刻修复审计前两项并开 PR：F2 恢复后旧题按钮给下一题评分；F3 等待下一项内容时切换对话导致串写。
基线 main `5b2789214e2d07aec6b178d0dc9759fa1c4247e7`。
交付前接到最新 main `d466fdd767d9ae3f0798c0b7fa9778c86272fae7`，保留 #223 刷新恢复、#221 隐私/协议静态页和 #225 额度提示的全部改动。
不扩展处理 F1/F4/F5/F6，不改评分算法、计费、数据库或界面样式。为防止串写所需的暂停恢复属于本批。
使用现有 v1 检查点，兼容已有记录；已保存的评分不得因中断再次写入。

| 批次 | 执行者 | 分支 | 状态 |
|---|---|---|---|
| B1 | Codex 子任务（主 agent 审核） | fix/review-chat-identity-2026-10-28 | 已实施，待主 agent 审核交付 |

## B1 实施清单

文件：`src/reviewChat/reviewChatSession.ts`；必要时窄改 `src/reviewChat/useReviewChat.ts`。
新增 `test/review-chat-identity.test.ts`，兼容性需要时仅补 `test/review-chat-flow.test.ts`。实施记录写本文件末尾；主 agent 更新 ROADMAP。

行为：
1. 恢复队列已跳过删除/外部已评分项时，旧消息失去当前项身份。原消息编号、种类与题目编号须与当前队列项一致才可评分。无法确认时保持可继续的暂停状态，继续后展示真正当前项。
2. 每次等待内容或评分后核对操作所属账号与对话。离开原对话后不得向当前新对话追加原复习内容。
3. 评分已保存但下一项读取期间切换时，保留待完成的队列；返回/继续后从下一项恢复，不能重评原项。
4. start 与 restoreCurrent 的异步读取同样不能在切换后污染新操作。使用操作代次等最小保护，避免旧异步完成修改新会话状态。
5. 正常开始、连续评分、暂停/继续、刷新同题继续、完成小结与失败重试保持原有行为。无需新用户文案。

验收：删除当前题后刷新、外部已评分后刷新、卡片/错题同 ID、恢复消息缺失或不匹配；慢读取下一项期间切换对话后继续；start/restoreCurrent 等待期间切换；load 后旧等待返回；正常路径与评分恰好一次。

## 本 PR 验证范围

- `node --experimental-strip-types --test test/review-chat-identity.test.ts test/review-chat-flow.test.ts`
- 如触及 hook，增加相关挂载用例；类型检查采用单独点名配置，或在完整源码可用时仅 `npm run typecheck:app`，不运行总 typecheck。
- `git diff --check`；主 agent 审核 diff 并用 `git merge-tree` 检查。
- 禁止完整 verify、全 test/*、总 typecheck、构建、浏览器、截图、真实模型调用、迁移与部署。
- 网页/安卓共享逻辑：安卓需下一次打包带入，真机交互未在本批验收。

## 实施记录

2026-10-28：B1 只修改 `src/reviewChat/reviewChatSession.ts`，新增纯 TypeScript `test/review-chat-identity.test.ts`；未改 UI、hook、控制器或 v1 检查点格式。

- 消息编号另外绑定 `kind:id`。load 比较协调前后的当前项，跳过删除/外部已评分项时不沿用旧消息；同题刷新仍须 restoreCurrent 校验真实消息的种类、题目编号与未评分状态后才允许评分。缺失或不匹配时暂停，start 可展示真正当前项。
- start、grade、stop、restoreCurrent 的等待链使用账号、对话及操作代次校验；load 递增代次并释放旧 busy 状态。旧内容返回不得填入缓存、推进队列、覆盖新轮状态或经最新 apply 串写其他对话。start 的 apply 允许原 API 主动创建对话，并记录 updater 执行时的目标对话，等待保存后再次核对。
- 评分成功立即清除旧消息绑定并保存已推进的队列与结果，再读取下一项内容；期间切换或下一项 apply 拒绝时保留可继续的暂停状态，不重写已保存评分。最后一题小结 apply 拒绝的既存 F1 行为按范围保留。
- 新增 19 项测试：删除/外部已评分恢复、同 ID 异种类、错误/缺失/已评分消息、同题正常刷新、慢 next/start/restore 切换、load 使三个旧内容读取及旧账号评分失效、延迟 apply updater、下一项 apply 拒绝后继续，以及正常评分/重试/暂停/完成恰好一次。
- 验证：`node --experimental-strip-types --test test/review-chat-identity.test.ts test/review-chat-flow.test.ts`，32/32 通过（新增 19 + 原 flow 13）；`git diff --check` 通过。主 agent 对 `reviewChatSession.ts` 与新 identity 测试做定向类型检查通过（不是完整 app typecheck）；隔离副本使用原 main 的 session 反跑新测试，15 项失败、4 项通过，确认测试能捕获原缺陷。原 flow 在基线也为 13/13 通过。merge-tree 与远端交付由主 agent 完成。未跑完整 verify、全量测试、总 typecheck、构建、浏览器或截图。
- 安卓影响：网页与安卓共用该复习会话逻辑；安卓须下一次打包带入。本批只验证纯逻辑与既有渲染测试，未做真机交互验收。无需数据库迁移。

推送仅此非 main 分支，由主 agent 通过 GitHub 连接器统一提交并开 PR；不合并，不部署。未在子任务内提交或推送。

主 agent 最终审阅：在最新 main 上重跑上述两份测试，仍为 32/32；点名严格类型检查通过。ROADMAP 保留新合入的三份记录，并新增本批状态；git merge-tree 验证由本分支直接接在最新 main 上，不覆盖其他功能。仅推送本修复分支，Worker 无部署版本变更。
