# 浏览器驱动修复清单 · 2026-10-31

执行分支：`grok/fix-teammate-drivers`，基线 `af19aba2`。首轮用户禁止提交、推送、PR、产品代码修改、外网请求、付费调用，并授权浏览器验证；续修时已授权提交、推送非 main 分支、开 PR（禁止合并），详见末节。浏览器始终仅访问本地合成后端，GitHub 仅用于交付。

| 范围 | 执行者 | 文件 |
| --- | --- | --- |
| 队友页与云同步 | Codex 子 agent | `test/browser/teammates-page-driver.ts`、`teammates-cloud-driver.ts` |
| 题内群聊 | Codex 子 agent | `test/browser/teammates-group-driver.ts` |
| 主页截图与滚动 | Codex 子 agent | `test/browser/home-page-driver.ts`，必要时测试 fixture |
| 审核与实施记录 | Codex 主 agent | 本清单、`docs/HOME_TEACHER_PLAN.md`、`.shots/summary.json` |

1. page/cloud：改由主页进入队友，侧栏按 F20 的主页 / 书架 / 我的检查。老师独立主页窗格，不再是队友私聊；按 H7 #258 和 U8 取消独立老师队友行的旧断言需逐条列明；队友状态、群聊、跨设备文本图片同步断言保留。
2. group：源码哈希只读当前存在的受版本控制文件，不能读历史删除路径；主页新建队友后手机先进入老师。题内队友通道仍按现有产品代码验证，真实失败保留并报告。
3. home：修复 pending 合成响应，使用测试 fixture 制造 needs_reconcile；截图「再查一次」行。长老师回复滚至中段，切队友再切回，记录 scrollTop/scrollHeight/clientHeight 并断言未跳底。保留原截图场景，1280/390 日间必须覆盖。

验收：四个驱动各跑至通过或确认为真实产品问题；所有业务断言保留（产品决定废弃者明确记录）；所有产物输出 `.shots/`，汇总图名、内容、关键文字与滚动数据。无产品代码修改。

验证范围：四个指定浏览器驱动，`npm run typecheck:tests`、`git diff --check`；不跑 verify、全量测试、构建。驱动使用固定本地端口 5240，串行执行。实施结果由主 agent 统一写入 HOME_TEACHER_PLAN 末尾。

调查补充：H7 #258 已删除题内「老师 | 队友」通道。group 驱动改验收主页的三人群聊；串行发言、mention、记忆、离开恢复、停止删除等映射到现有主页群聊保留，题目上下文/引用选择器等专属旧入口的断言按 H7 逐条注明替代或失效依据。

## 继续修复与交付（用户新授权）

用户现授权：若 page 列表进行中状态确认为产品 bug，可修产品；本批验证后提交、推送 `grok/fix-teammate-drivers`、开 PR 到 main 给 Albert 审，禁止合并。截图最终复制到 `/workspace/teammate-shots/{teammates-page,teammates-group,teammates-cloud}/`。此前「不提交/不改产品」限制由此新授权在本次范围内覆盖；仍不跑 verify、不调用模型、不部署。

- page 判定清单：`TeammateChat.run` 先 setRound(thinking)，随后 await beginContribution，再 sync(next) 推送 pending 到列表。现驱动在 thinking 出现后立即读行，有时序窗口。先记录立即读取的行、backend held job 已存在后的行、存储 pending，并在 held 阶段等待正确状态；若 held 后仍不出现必须调查产品 stale load，禁止删除断言。
- group：`MemoryPage.BlockRow` 只在 open 时渲染 children（MemoryPage.tsx:65），先按包含新增记忆摘要的 `.msc-memory-block-head` 展开，再验证 evidence、编辑、删除，保留所有业务断言。
- 执行者：page/cloud 由子 agent 负责两个驱动；group 子 agent 只负责 group 驱动；主 agent 负责审核、记录与一次提交/PR。共用现 worktree 不重叠文件，不提交其他人的临时文件。子 agent 不提交推送，由主 agent 执行本批交付。
- 验证：page、group、cloud 浏览器串行跑；`npm run typecheck:tests`、`git diff --check`。若产品代码需改，先回报证据及对应单元测试清单，由主 agent明确范围后实施。

实施结果：page 8/8、group 8/8、cloud 3/3，typecheck:tests 与 diff 检查通过；相关单元测试 27/27。page 为已复现的测试时序，group 为折叠分块入口过时，均未修改产品。完整证据与旧断言调整依据见 HOME_TEACHER_PLAN 末尾。
