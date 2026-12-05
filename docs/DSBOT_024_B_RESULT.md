# DS-Bot 0.2.4 B：长对话保留原话

2026-10-30。执行分支 `codex/dsbot-context`，计划起点 `67ed08d`；最终复核和验证基于源码校正后的 `29d00b7`。

## 实现

- 参考 DS-Bot v0.2.4 `src/host/steward.js` 的 `checkpointText` / `CHECKPOINT_PROMPT` 与 `parts.js` 的 `keptMessages`，改写为独立 TypeScript 模块 `shared/historyVerbatim.ts`。新近消息优先选取、按原时间顺序输出；学生文字完整保留，单条超过 1,200 估算 token 则整条跳过，原话总预算为 1,500 估算 token（JSON 编码和索引也计入选取成本）。说明文字另计入总请求预算，明确整条省略，不硬截公式、代码、条件或表情。
- `historyContext` 已真正接入原话选择，`historyRequest` 的首次规划、摘要成功后的重新规划和缓存重用均使用此路径。保持第一题与现有近期窗口优先，只用剩余预算补入已被摘要覆盖的学生文字；不重复头尾，不把旧图片带入原话段。
- 头部、摘要、说明、原话和近期窗口均纳入既有总请求 token 预算。当前单条或第一题加当前单条本身已超过硬预算时，在请求前报 `conversation_context_large`，不截断条件后继续发送超限请求。
- 摘要提示明确最新纠正替换旧断言、保留拒绝项和原因、请求/计划/承诺不等于完成，不替学生完成剩余工作。主请求附注也要求后续原文纠正优先。
- `summaryMessages` 与群聊 `archiveInput` 遇到超过摘要单条字符限制的消息时，停在上一条覆盖游标，保留原文窗口回退，不把半条公式送入摘要。
- 群聊原话在必要下游 `shared/teammates.ts` 的 `teammateInput` 中接入：仅从当前房间有效归档覆盖区选学生消息，不读取其他房间或私聊数据，不把私聊参与者 `from` 提问当成学生原话，不重复原题、课程引用或近期区。总字符预算紧张时先移除可选旧原话，保留现有近期讨论。
- 未新增存储格式、模型调用、重试次数、计费路径或生产开关；未修改数据库。

## 验证

```sh
node --experimental-strip-types --test test/history-verbatim.test.ts test/history-context.test.ts test/conversation-context-window.test.ts test/context-summary-api.test.ts test/teammate-discussion-archive.test.ts
```

29 项通过：新增 `history-verbatim` 8 项，既有回归 21 项。覆盖完整公式/代码/表情、超单条整条跳过、新近优先/时间顺序、头尾去重、图片不重复、总预算、真实 `historyRequest` 成功/缓存/失败、群聊当前房间隔离与极限字符预算。摘要 API 既有测试还验证实际传给替身模型的纠正/拒绝/剩余工作指令。

源码基线校正后已重新运行以上全部定向测试，29/29 通过；`npm run typecheck:app` 与 `git diff --check` 均通过。

未运行完整 verify、全量测试、构建、浏览器、生产请求或付费模型调用。

## 差异、限制与安卓影响

- 为覆盖前端和后台群聊真正的请求构造，除清单点名文件外，窄改必要下游 `shared/teammates.ts`；不修改归档存储或后台任务协议。
- 摘要内容的语义准确性受模型输出影响；测试验证实际指令与预算、调用路径，不把替身响应等同于真实模型行为。
- 极长的单条历史文字超过摘要单条上限时，此批会停在它之前；后续仍走现有有界原文窗口，可能再次尝试同一摘要边界。没有为了跨越它而丢弃条件或额外调用模型。
- token 成本复用项目现有估算器与窗口预算，并非引入 provider tokenizer。
- 安卓影响：共享请求逻辑在下次 APK 打包后生效；没有新增账号、持久化、认证、外部域名或安全策略改动，无额外双端存储迁移门槛。本批未进行真机验证。
- 来源许可登记由主 agent 按总验收统一写入 `third_party/ai-teammates/SOURCES.md`。
