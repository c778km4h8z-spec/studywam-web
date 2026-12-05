# 代码审查修复清单（2026-11-02）

执行者：Codex；分支：codex/review-fixes-20261102；基于 GitHub main a06c2cf（本地可用基线 26f7d95，提交 PR 时在远端 main 上应用）。

1. 批改显示：`src/annotation/transcriptMarks.ts`、`test/annotation-marks-render.test.ts`。索引应使用与消息规范化一致的原文，兼容 displayText、text、content；真实消息及旧 text 数据应显示批改和订正结果。避免改动协议及存储。
2. 测试修复：`test/notebook-message-material.test.ts` 的旧 overlay 全 HTML 对照改为检验当前组件默认及附件目标行为；`test/break-state.test.ts` 的长消息断言改成实际折叠与展开行为。保留实际产品行为断言。
3. 旧节点渲染：`src/ui/WorkingLineTranscript.tsx`、`src/ui/PencilSpine.tsx`、`test/working-line.test.ts`。删除隐藏的脊线和序号输出，保留节点状态、批注与读屏语义。旧节点样式及完整 D1-6 拆除留待后续。

测试范围：`test/annotation-marks-render.test.ts`、`test/annotation-marks.test.ts`、`test/notebook-message-material.test.ts`、`test/break-state.test.ts`、`test/message-fold.test.ts`、`test/working-line.test.ts`、`test/desktop-layout.test.ts`；运行 app/tests 类型检查和 git diff --check。不运行完整 verify、构建或浏览器。PR 写明网页 / 安卓影响。

## 实施记录
批改索引使用统一消息规范化，兼容 displayText、text、content 和历史记录；对未知角色保持忽略。重写过期测试，以实际附件行为、长消息展开和现行节点隐藏规则验证。删除隐藏的脊线组件及序号渲染，保留节点与学习状态。合并后七个定向测试文件 161/161 通过，app/tests 类型检查和 git diff --check 通过；未运行完整 verify、构建、浏览器或真机。网页会修复批改显示，安卓需下次打包才会带入；未做安卓验收。旧节点其余样式与完整 D1-6 清理、批改同步持久重试留待后续。
