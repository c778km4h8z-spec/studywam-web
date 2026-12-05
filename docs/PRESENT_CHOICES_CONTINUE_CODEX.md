# present_choices 续完接线清单（2026-10-25）

WIP salvage 自取消的 CloudAgent 草稿（e8c22e98），Codex 续完接线，不重做既有核心。

| 批次 | 执行者 | 分支 | 状态 |
| --- | --- | --- | --- |
| 接线与定向验证 | Codex 子 agent 实现，主 agent 审核 | cursor/teacher-present-choices-e0d6 | 本地实现、定向验证及主 agent 审核完成；未推送 |

## 本批文件、行为与验收

1. `cloudflare/api/studentPlan/teacherTools.ts`：固定末尾追加 choice session，所有账号均注册；现有规则 join 后由 teacherToolRulesWithChoices 包裹。保持既有 schema 顺序，规则在 resolvedSystem 固定策略区，不带动态数据。
2. `shared/studyStreamEvents.ts`、`studyStreaming.ts`、`collectStudyStream.ts`、`studyJobStream.ts`、`cloudflare/api/ai/studyTools.ts`：choices 编解码与直播；非法装饰事件忽略；metadata 在 kind 分支外提取；不新增 teacher kind，不进 progress/DB。
3. `src/copy/teacherChoices.ts`、`src/teacherTools/teacherTurn.ts` / store、`src/solve/TeacherToolActions.tsx` / conversationParts、Chat/Solve 页面与 hook、`src/ai/studyApi.ts`：内存状态，新卡替旧卡；offer 下方 2–4 按钮；点选发送准确 label，不带 consent；只在 start 后 done 前接收。文案中英，复用按钮样式。
4. `test/teacher-choice-tool.test.ts` 及相关既有测试：解析边界、泄漏防护、Free 注册、schema 顺序稳定、单卡与 endsAnswer、stream 到 UI、点击仅 label、无内部名称泄漏；同步规则全等断言与新增必填 view 字段 fixture。
5. `docs/TEACHER_TOOLS_PLAN.md`、ROADMAP：记录本地完成/待父 agent 推送 PR，不声称部署。结果文件在仓库外 `/workspace/present-choices-continue-codex-done.md`。

## 本批测试范围

按用户指定运行 teacher-choice-tool、teacher-tool-events、study-stream-wire、teacher-tool-actions、teacher-durable-stream、i18n-copy、i18n-cjk-ratchet、teacher-insight-tools、teacher-generate-tools、teacher-explain-skill；按接线需要补 teacher-tool-client-hooks / tool-loop 定向测试。使用 Node v22，`--experimental-strip-types --no-warnings --test`；独立 typecheck:app、typecheck:tests、typecheck:cloudflare 与 git diff --check。

禁止 verify、全量测试、聚合 typecheck、构建、浏览器、付费调用。只本地中文提交；不推送、不开 PR、不合并、不部署、不改 wrangler/密钥/生产开关。无迁移。安卓 UI 下次 APK 打包生效，旧版跳过 choices；实际网页与安卓交互留待验收。

## 主 agent 审核

已核对全链路 diff、Free 注册、schema 末尾追加、固定规则位置、CSS 实际导入、Chat/Solve label 发送及 durable 直播不入库断言。12 文件 175/175；泄漏过滤最小修复后相关 4 文件 33/33；三套独立类型检查通过。仅本地交付，未推送或开 PR。
