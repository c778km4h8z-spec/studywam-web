# 复习可靠保存与防重修复（2026-10-28）

## 范围、基线与分工

用户授权修复审计中三项中等问题并开 PR：F1 下一题/最终小结写入失败仍推进；F4 数据变更未同步控制器导致重复评分；F6 对话保存失败仍返回成功。
接在 PR #226 的 `e47eec31966d80cc0286b3c31aecaba38b6226f6` 源码树上（本地同树提交 8d0b126）。#226 已压缩合入 main `d2aa24d`；#227 同步该主分支历史，不合并 PR、不部署。
保留 #226 的消息身份和异步所属会话保护。不处理低优先级空侧栏，不改评分算法、计费、云端格式或数据库。

| 批次 | 执行者 | 分支 | 状态 |
|---|---|---|---|
| B1 | Codex 子任务，主 agent 审核 | fix/review-chat-recovery-2026-10-28 | 已开 PR #227，修复压缩合并后的历史冲突 |

## 文件与行为规则

主要文件：src/reviewChat/reviewChatSession.ts、useReviewChat.ts、ReviewChatBar.tsx、src/copy/reviewChat.ts、src/solve/useSolveSession.ts、SolvePage.tsx。
必要时可窄改 ReviewChatItemActions.tsx、reviewController.ts / restoreReviewQueue.ts；不扩展 App.tsx。
新增 test/review-chat-recovery.test.ts；F6 通过 test/review-chat-persistence.test.ts 的真实挂载验证，或直接补到已有 review-chat-entry.test.ts 的真实 hook harness。不靠复写业务函数证明修复。

1. F1：评分已保存后，消息展示/保存是独立的可重试步骤。插入下一项或最终小结失败必须保留可恢复状态及可见重试入口；重试只完成消息，不重评分。最后一项的小结真正保存前，不清空整轮和结果。
2. 页面写入可能返回 false 但消息已在内存显示（历史保存失败），也可能完全未插入（忙碌）。重试必须使用稳定消息编号并幂等合并，不能重复追加下一题、小结、开始/暂停提示；重试多次和刷新后继续均不重复评分。
3. 可在 v1 本机检查点增加可选待完成记录，旧检查点仍可读取。不要把大体积图片复制到 localStorage；持久化最小描述与稳定编号，内容仍复用现有读取。pending 为最后小结时须允许 complete 队列恢复。只有待完成写入真正成功才清理。
4. F4：学习数据变化时刷新控制器；点击评分前也读取最新可用项，防止 effect 尚未执行。已在外部完成/删除的当前项要与消息一起失效并暂停/重建，避免旧题给新题记分。不取消本轮已经发起的评分，不在 own-save 回调中误删下一项。范围只保证已同步到本页的外部变更不再重复写，不引入跨设备数据库锁。
5. F6：applyPageMessages 只有 persistSnapshot 明确返回 true 且仍属原账号/对话时才返回 true；返回 false、抛异常、失去所属关系均为失败。可保留内存消息，但上层必须可安全重试。开始、评分推进、暂停、结束都要正确处理写入失败。
6. 保留 #226 的 start/grade/restoreCurrent 操作代次与目标对话检查。待写入重试不得向后来切换的对话写消息。依照原数据继续，不能重新打分。
7. 复用现有重试按钮；新增错误文字写进 copy 模块，中英同时提供。失败状态在最终项或已评分旧项之后也要可见，不能只藏在 isCurrent 评分区。

## 验证范围

- node --experimental-strip-types --test test/review-chat-recovery.test.ts test/review-chat-identity.test.ts test/review-chat-flow.test.ts test/review-chat-persistence.test.ts
- 若将 F6 补进 entry，则用 test/review-chat-entry.test.ts 替代 persistence；按实际修改检查相关源路径断言并运行，保留原业务断言。
- 新增中英文文案运行 test/i18n-copy.test.ts（需要的源码由主 agent准备），以及相关文案键检查；不更新中文基线放行新增字面量。
- 主 agent 做点名严格类型检查，必要时仅独立 app 类型检查；git diff --check、git merge-tree。
- 禁止 npm run verify、全部 test/*、总 typecheck、生产构建、浏览器/截图、模型调用、迁移、生产读写和部署。

## 实施记录

- F1：v1 检查点新增可选 `pending` 最小描述，先保存已评分结果与推进后的队列，再独立写下一项/最终小结；完整队列有待写小结时仍可恢复。开始/暂停的学生消息与页面提示也使用稳定编号重试，历史保存 false/抛错但内存已显示时不重复追加；重试不调用评分。仅写入成功才清理 pending/最终结果，图片仍从既有内容读取，不放入 localStorage。
- F4：`useReviewChat` 在学习数据变化时刷新控制器，评分前再同步校对最新数据；外部已评分、删除、掌握的当前项使原消息身份失效并暂停/重建。自己评分的在途回调不重整控制器；每个仍属于当前代次的操作在 finally 释放 busy 后立即刷新，补上忙碌期间被跳过的数据 effect。待写目标经恢复协调从 B 变 C/小结时换新稳定编号，且合并时校验已有消息正文/review 身份，避免旧 B 被绑定给 C；损坏 pending 做最小结构校验后忽略。
- F6：真实 `useSolveSession.applyPageMessages` 仅在 `persistSnapshot === true` 且仍属原账号、对话和操作代次、组件仍挂载时成功；false、undefined、抛错或失去所属均失败。新增页面消息保存互斥，失败保留内存消息供上层稳定编号重试。复习条在最终项/已评分旧项之后也显示失败和重试；空队列错误条不显示无效进度。新增错误文案中英齐全。
- 验证：`node --experimental-strip-types --test test/review-chat-recovery.test.ts test/review-chat-persistence.test.ts test/review-chat-identity.test.ts test/review-chat-flow.test.ts test/review-chat-entry.test.ts test/i18n-copy.test.ts`，首轮80/80；收尾重跑 recovery/persistence/identity/flow 四份64/64，合并此前入口12与文案5累计81/81（恢复21、真实hook持久化11、原身份19、原流程13、入口12、文案5）；`git diff --check` 通过。真实挂载用例覆盖开始/推进/暂停/结束保存失败、实际历史返回值、账号/对话/卸载失属、数据 effect、在途保存结束后自动补同步与空队列提示；在途用例保持 items/dueItems 引用稳定，确保不是下一轮 effect 偶然补同步。未运行完整 verify、全套测试、总 typecheck、构建、浏览器/截图或模型调用；主 agent 另做点名严格类型检查和合并检查。
- 差异：额外覆盖入口原测试和 `undefined` 返回值；没有修改控制器、云端协议、评分算法、计费、数据库或 App.tsx。最终提交与推送/PR 由主 agent 统一完成；先合 #226，不合并、不部署。
- 已知限制与安卓影响：只保证本页已同步的外部变更不重复写，不提供跨设备锁；本机存储不可用时仍沿用既有仅本次访问恢复能力。安卓使用共享代码，检查点字段向后兼容，需下一次 APK 打包带入；本次未做网页浏览器及手机/平板/安卓真机验收。

主 agent 最终验证：六份点名测试在最终代码上统一重跑 81/81；修改模块与两份新增测试的严格定向类型检查通过。隔离副本恢复为 PR #226 的原实现后，新增 32 项里 29 项失败、3 项通过，确认新测试覆盖原缺陷。diff 检查通过，提交前核对合并树；仅交付非 main 分支与 PR，无迁移或 Worker 部署版本变更。

## PR #227 冲突修复（2026-10-28）

- 原因：#226 压缩合并为 main `d2aa24d`，其源码树与原提交 `e47eec3` 完全一致，但原提交不在 main 的祖先链中。#227 的后续修改因此在 ROADMAP 与 reviewChatSession 发生三方合并冲突。
- 处理：在 #227 原分支创建双父合并提交，纳入 main 的历史；代码与测试保留 #227 已验证版本，仅更新本记录与 ROADMAP 的依赖状态。不得强制推送或改动 main。
- 验证：原六份点名测试重跑 81/81，diff 检查通过；src/test/shared 与 #227 原提交无差异，main 与 #226 原提交整棵树完全一致。双父提交后再检查合并树与 GitHub 可合并状态。未跑完整 verify、构建、浏览器或真机验证。
