# 2026-10-03 Mac 与云端六提交本地合并记录

## 范围与历史

用户授权将云端六个提交以普通 merge 合入 Mac StudyWAM，本批只做合并、回归、记录和本地提交。未推送、未部署、未执行线上 SQL、未调用付费模型、未读取密钥或改变生产配置；识题→讲题流程保持原设计。原仓库为 `~/Documents/Codex/Claude code/StudyWAM`，开工 main 干净，HEAD 为 `d4f1f4389a61fef8895813d6afb63ac4f6dd0405`，包含 `a668a9f`。

Library 文件 `libfile_7393fb61339881919ea9d45a401e8ca5` 通过当前 Library materialize helper 下载到本机，再安全解压；没有依赖云端路径。

- ZIP SHA-256：`e020ac329b27bc81ecac638d29a241ff5268bde8bf20a365681703242f272253`
- bundle SHA-256：`815c2fe1f83d3c5280dfc76354cf8eaddc323ec8cca7178b567822e78575c668`
- 必需 base：`2827654ed3d87c51f67a9409732e949f75a71203`
- 云端 HEAD：`7c33ff6b0756728f16df38a85dc268ae2a48ff18`
- SHA256SUMS、bundle verify、完整六提交序列与 MANIFEST 一致。

隔离分支 `integration/overnight-2026-10-03` 从 Mac HEAD 创建，备份分支 `backup/mac-before-overnight-2026-10-03` 保留原 HEAD。导入分支 `import/studywam-cloud-2026-10-02` 保留云端 HEAD；使用 `merge --no-ff --no-commit`，没有 squash/cherry-pick 或改写历史。原始六提交：

1. `e50f38aaeb83370c1ee3ae3bdbc99f1012fda30c`
2. `0371a194484976345572f419c4be64417a580d32`
3. `ac6b420393f1093757a0e413fc15ef6523fdae2a`
4. `0b06deb3003c67a545a7db74c8043e530ed5b231`
5. `cb9429bda39cc09a03ed9e7ecedeb4e82baf86a0`
6. `7c33ff6b0756728f16df38a85dc268ae2a48ff18`

唯一文本冲突在 ROADMAP「现在在哪」，保留 Mac 两批修复与云端续作三条记录。WorkingLineTranscript 自动合并后逐项审阅：保留橙色批注/编辑预览的安全 MathText 与 annotationMathText，同时保留 cloud 的 reduced-motion、首正文/学生入场、Presence 等待退场。PaperSolveSidebar、裸公式适配、提示词修正、中英文历史和 a668a9f 节点/流中断修复均保留。没有额外产品开发。

## 本机验证

- 专项 38 项通过：真实 MathText、节点批注、conversation/motion/presence/list、MCP learning writes。
- 完整 `npm run verify` 退出码 **0**：**1649/1649** 测试、app/tests/cloudflare/symphony 四套类型检查与生产构建。未复制或读取原仓库 .env；构建使用 `VITE_SUPABASE_URL=https://local-verification.invalid` 和合成 publishable key，仅证明构建，不证明生产配置。保留既有大 chunk 提示，未为合并扩大优化范围。
- `git diff --check` 与 staged diff 检查通过。
- 批注完整应用 1280/390 × 日/夜 × 中/英 **8 组**通过：三个公式源与符号一致，2 的实际字形在基线上方；侧栏/底栏、溢出、富文本嵌套、历史重开及切语言通过，无重新调用模型。单元测试另外覆盖下标、分数、根号、HTML/XSS、代码、残缺公式和 120 字边界。
- 动效完整应用同样 **8 组双语**通过：新书本弹窗焦点、Escape/遮罩退出、退出 inert/pointer-events、快速重开、菜单与主区页面切换；另四象限覆盖主题短暂过渡、等待→首正文、持续流式不重播、列表增删、混合复习、存储失败后恢复、重复评分与即时存储。减少动态效果立即退出且无运行中的动画。
- 长对话真 Chrome 测量：追加、展开、收起、上方阅读时新内容的可见锚点漂移均 **0 CSS px**；前后都检查为同一可见行，底部跟随通过。原旧驱动两项自动探针落在视口外，临时加强验收前置条件后重测通过；产品代码未改。继续展开场景因本页未超过 20 行而不适用，已有 transcript 回归覆盖。
- 写回验证使用 PGlite 内存数据库与本机 workerd/HTTP fixture：OAuth 账号归属、study:write/Max/封禁/撤销、字段白名单、事务回滚、丢响应与并发重试、同 ID 异参数拒绝、版本冲突、删除墓碑/清除备注不恢复、service-role 权限与浏览器拒绝均通过。技能/工具文案明确要求学生逐项同意内容和目的地；真实宿主是否逐次征求同意需要发布后人工验收，服务端不能独立证明人类同意。

[本批新截图与断言数据](verification/mac-cloud-merge-2026-10-03/) 与云端旧证据分开保留，均为合成测试内容。本地完整日志位于本次工作目录的 `overnight-verify.log`、`overnight-targeted.log` 和 `overnight-*.log`。Chrome 及服务首次遇到测试 fixture 不匹配/执行器断连，已改用现有完整 A4 fixture 重跑；临时 mock 补丁撤回，没有产品修补遗留。

## 原仓库与后续发布门槛

验证后的 merge commit 保留两个父提交：Mac `d4f1f43` 与 cloud `7c33ff6`。原仓库 main 只有在重新确认干净、仍为 d4f1f43 后，建立同名原 HEAD 备份分支并从隔离 integration 本地 fetch、`merge --ff-only`；不改远端。最终提交编号以 `git log -1` 和交付信息为准，避免自引用提交号。

`supabase_mcp_learning_writes.sql` **未在生产执行**。用户后续发布前，先按 [AI_PLATFORM_PLAN 第 3 批](AI_PLATFORM_PLAN.md) 执行并核对迁移：既有 cloud-backup/notebooks schema、RPC 存在、service_role EXECUTE 为 true、authenticated EXECUTE/表 SELECT 为 false、RLS 与 user_id 删除级联。内存 SQL 测试不满足生产前置条件。main 推送会自动部署，本批不进行推送。

真实 ChatGPT/Claude 的技能导入、同意行为、线上同步、模型效果和 iOS/iPadOS 真机仍未测。本批不继续路线图开发，也不修改延迟埋点或识题流程；批注修复原记录中的延迟证据限制继续有效。
