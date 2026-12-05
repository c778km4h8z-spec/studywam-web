# 给 Codex 的开工提示（体验打磨 P1–P4）

现在可以同时开三条：**P1**（A）、**P3**（B）和 **D1-5**（F，只出方案）。P2（C）在 P1 完成后接着做，P4（D）在 P3 完成后接着做。提示 E 已作废，不要发。
P5、P6 等前面几批合进 main 以后再发（提示写法相同，到时候我再补）。

> 2026-11-01 grokbot 核对（main `4e2ca2d`）：#294–#300 没有改 P1、P2 涉及的文件，A、C 原样可发；
> #295/#298/#299 改了 `src/ui/WorkingLineTranscript.tsx`、`src/solve/conversationParts.tsx`，并新增最后加载的 `src/ui/workingLineFlat.css`，B、D 已按此补充注意事项与测试；F 补了起始分支。

---

## 提示 A：P1（现在发）

```
先读 AGENTS.md，按其中规则执行。

任务：docs/POLISH_2026-10-31_PLAN.md 的 P1（§2「加载占位小而淡；学生计划读取卡住」）。
只读该计划的 §0、§1、§2，以及 §2 列出的文件和测试。

分支：从最新 main 开 codex/polish-p1-shimmer。

测试只跑 §2「测试范围」列出的：
node --experimental-strip-types --test test/student-plan-render.test.ts test/polish-2026-10-25.test.ts test/working-line.test.ts test/design-tokens.test.ts test/i18n-cjk-ratchet.test.ts
npm run typecheck:app && npm run typecheck:tests && git diff --check
禁止：npm run verify、全部 test/*、npm run typecheck（总的）、构建、浏览器驱动或截图。

实施记录写在计划 §2 末尾「实施记录」下：做了什么、测试数、与计划的差异、安卓影响。
一次提交，中文提交信息，不加署名行 / Co-Authored-By。推送分支，不开 PR，不合并。

回报格式：分支、提交号、改动文件、测试数（通过/总数）、与计划的差异、风险。
```

## 提示 B：P3（现在发，和 P1 并行）

```
先读 AGENTS.md，按其中规则执行。

任务：docs/POLISH_2026-10-31_PLAN.md 的 P3（§4「三颗球与全站动效节奏」）。
只读该计划的 §0、§1、§4，以及 §4 列出的文件和测试。
注意：P1 在并行改 src/ui/LoadingShimmer.css，本批不要改这个文件；全站时长只改 src/theme.css 的令牌。
注意（#299 之后）：
- 等待空心点已被 src/ui/workingLineFlat.css（main.tsx 最后加载）连同 .msc-line-margin 一起隐藏，正文 padding-left 已为 0；
  本批仍删掉 WorkingLineTranscript.tsx 里等待行的 .msc-line-pending-glyph 元素（现在约在 708–719 行，计划里写的 661–676 已过时）
  和 src/msc-theme.css 里它的样式；等待行的 .msc-line-margin 删空后一并去掉。
- 不要改 src/ui/workingLineFlat.css（D1-6 再统一删）。三颗球「对齐老师回复正文左边缘」以它生效后的布局为准（正文已顶格）。
- WorkingLineTranscript.tsx 里 D1-3/D1-4 的 marksIndex、onMarkAction 等批改接线不要动。

分支：从最新 main 开 codex/polish-p3-motion。

测试只跑 §4「测试范围」列出的单元测试文件，另加 test/annotation-marks-render.test.ts（node --experimental-strip-types --test <文件…>），
加 npm run typecheck:app && npm run typecheck:tests && git diff --check。
禁止：npm run verify、全部 test/*、npm run typecheck（总的）、构建、浏览器驱动或截图。
断言里写死的旧时长 / 旧映射按计划的新决定更新，保留业务断言，不得删断言绕过失败。

实施记录写在计划 §4 末尾「实施记录」下：最终的阶段→动作映射、各动作循环时长与快慢节奏的具体数值、测试数、与计划的差异。
一次提交，中文提交信息，不加署名行 / Co-Authored-By。推送分支，不开 PR，不合并。

回报格式：分支、提交号、改动文件、测试数（通过/总数）、与计划的差异、风险。
```

## 提示 C：P2（P1 回报后发）

```
先读 AGENTS.md，按其中规则执行。

任务：docs/POLISH_2026-10-31_PLAN.md 的 P2（§3「新手访谈搬进老师对话；新话题先摸底」）。
只读该计划的 §0、§1、§3，docs/STUDENT_ECOSYSTEM_PLAN.md 的 §4.2–§4.5，以及 §3 列出的文件和测试。

分支：在 codex/polish-p1-shimmer 上继续，新开 codex/polish-p2-onboarding-in-chat。
不新增数据库迁移；若老师不能写 onboardedAt，在实施记录写明做法。不调用真实模型。

测试只跑 §3「测试范围」列出的单元测试文件，
另用 rg -l "OnboardingInterview|STUDENT_PLAN_TOOL_RULES|learningStagePrompt" test 找出其余相关测试一起跑（不含 test/browser/）；
加 npm run typecheck:app && npm run typecheck:cloudflare && npm run typecheck:tests && git diff --check。
禁止：npm run verify、全部 test/*、npm run typecheck（总的）、构建、浏览器驱动或截图。

实施记录写在计划 §3 末尾「实施记录」下。
一次提交，中文提交信息，不加署名行 / Co-Authored-By。推送分支，不开 PR，不合并。

回报格式：分支、提交号、改动文件、测试数（通过/总数）、与计划的差异、风险。
```

## 提示 D：P4（P3 回报后发）

```
先读 AGENTS.md，按其中规则执行。

任务：docs/POLISH_2026-10-31_PLAN.md 的 P4（§5「删除『我自己想出来了』」）。
只读该计划的 §0、§1、§5，以及 §5 列出的文件和测试。

分支：在 codex/polish-p3-motion 上继续，新开 codex/polish-p4-remove-self-claim。
shared/conversationCloud.ts 白名单保留接受 selfClaim（旧安卓 APK 还会写），读取时忽略。
skills.generated.ts 若由脚本生成，改源文件后重新生成，不手改。
同时按 §5 第 6 条修改 AGENTS.md「不可回归的产品约束」里 P6 那一条。
注意（#298/#299 之后）：
- WorkingLineTranscript.tsx、conversationParts.tsx 里新加的批改接线（marksIndex、onMarkAction → onChooseChoice）保留不动。
- selfClaimLocked 不只锁「我自己想出来了」：它还决定最后一轮的 assistantLive，并锁住 NodeAnnotationControl。
  删 selfClaim 时把它改名为表示「老师正在回答」的属性（如 aiBusy）并保留这两处行为，不要直接删掉。

测试只跑 §5「测试范围」列出的单元测试文件（不含 test/browser/），
加 npm run typecheck:app && npm run typecheck:cloudflare && npm run typecheck:tests && git diff --check。
另加 test/annotation-marks-render.test.ts。
test/self-claim.test.ts 改为验证「旧字段被忽略」，不整文件删除。
禁止：npm run verify、全部 test/*、npm run typecheck（总的）、构建、浏览器驱动或截图。

实施记录写在计划 §5 末尾「实施记录」下，写明安卓影响。
一次提交，中文提交信息，不加署名行 / Co-Authored-By。推送分支，不开 PR，不合并。

回报格式：分支、提交号、改动文件、测试数（通过/总数）、与计划的差异、风险。
```

## 提示 E：D1-2 老师提示词 + 服务端写出批改（**作废**：用户 2026-11-01 改由 Claude 完成，见计划 §6.4；不要发给 Codex）

```
先读 AGENTS.md，按其中规则执行。

任务：docs/POLISH_2026-10-31_PLAN.md 的 D1-2（§6.1「D1-2 老师提示词 + 服务端：写出批改」）。
只读该计划的 §6、§6.1、§6.2、§6.3，shared/annotationMarks.ts（协议，不得修改；要改先报主 agent），
以及 §6.1 D1-2 列出的文件和测试。

重点（用户 2026-11-01 原话：「不要每次都把学生原话批改了，有时候不必要，有时候需要」）：
默认不批。只有学生这一条交了自己的解题过程、答案或解释，且其中有值得指出的对错时才写批改；
闲聊、提问、「嗯 / 懂了」之类不批；完全正确又没什么可强调的，直接往下讲，不硬画勾。
提示词测试里要有「不该批」的用例。

分支：从最新 main 开 codex/d1-2-marks-prompt。
新增服务端开关 STUDY_ANNOTATION_MARKS_ENABLED（默认关，wrangler.jsonc 只加默认关的变量），关时提示词不含批改规则。
不调用真实模型；不新增数据库迁移；不写学习记录（D1-5 做）。

测试只跑 §6.1 D1-2 列出的：test/annotation-marks.test.ts、提示词快照相关测试
（rg -l "getStudySystemPrompt|STUDY_PROMPT" test）、改到的标题 / 摘要模块的测试，
加 npm run typecheck:cloudflare && npm run typecheck:tests && git diff --check。
禁止：npm run verify、全部 test/*、npm run typecheck（总的）、构建、浏览器驱动或截图。

实施记录写在计划 §6.1 D1-2 小节末尾新增的「实施记录」下。
一次提交，中文提交信息，不加署名行 / Co-Authored-By。推送分支，不开 PR，不合并。

回报格式：分支、提交号、改动文件、测试数（通过/总数）、与计划的差异、风险。
```

## 提示 F：D1-5 学习记录从批改推出（现在可发；先出方案，不直接改）

```
先读 AGENTS.md，按其中规则执行。再读 docs/HANDOFF_2026-11-01.md。

任务：docs/POLISH_2026-10-31_PLAN.md 的 D1-5（§6.1「D1-5 学习记录从批改推出」）。
只读该计划的 §6、§6.1、§6.4、§6.6，shared/annotationMarks.ts（markEffect、resolve），src/annotation/transcriptMarks.ts，
以及现在节点四态如何变成卡点 / 复习 / 错题本的代码（从 src/study/stuckPoint.ts、src/solve/sessionReview.ts、
src/review/reviewCardSource.ts 查起，rg -n "stuckPoint|evaluation" src/study src/solve src/review）。

分支：从最新 main 开 codex/d1-5-marks-learning（与 P1/P3 并行；只改计划 §6.1 D1-5 小节，不碰 §2/§4）。

第一步只调查、不改代码：写一份方案追加到计划 §6.1 D1-5 小节，说明——
1. 现在节点评价如何进卡点、复习卡片、错题本、学习报告（文件与函数）；
2. 批改怎样接上：错 / 漏 → 卡点 + 复习，对 → 进步，连带错不记，订正 fixed → 卡点解除，retracted → 撤销这一处的记录；
3. 老数据（节点四态）照常显示、不迁移；新旧并存的规则；
4. 是否需要新表、新字段或云端白名单改动——需要就停在这里，写明哪份迁移、为什么，等主 agent 和用户决定（先迁移、后推送）。
方案写完一次提交，中文提交信息，不加署名行 / Co-Authored-By。推送分支 codex/d1-5-marks-learning，不开 PR，不合并。
禁止：npm run verify、全部 test/*、npm run typecheck（总的）、构建、浏览器驱动或截图。

回报格式：分支、提交号、方案要点、是否需要迁移、风险。
```
