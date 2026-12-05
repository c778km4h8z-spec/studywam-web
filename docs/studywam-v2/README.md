# StudyWAM V2 交付计划入口

> **2026-09-18 起，排期与下一步只看 [`docs/ROADMAP.md`](../ROADMAP.md)。** 本目录保留 V2 的产品契约、设计系统和历史验收记录，用来查规则，不再作为排期入口。

> 计划版本：R1 · 2026-09-13。当前已进入代码实施；每包的实际状态与证据见 `Wxx_VERIFICATION.md` / `Wxx_ACCEPTANCE.md`，不从设计稿或计划推断完成。

## 当前执行位置

### 2026-09-16 数据与范围修订（最新）

- 读 [DATA_AMENDMENT_2026-09-16.md](./DATA_AMENDMENT_2026-09-16.md)：P4 完整对话上云（Plus 文字、Pro/Max 文字+图片）、卡点随错题上云、新设备提示只面向免费用户、P6「我自己想出来了」已实施、Wami 删除、P5 待定。它覆盖下面三份 R1 文件和历史文档中冲突的条款。
- P1–P5 另有一套同名编号（2026-09-15/16 的讲题 Context Planner、键盘修复、历史恢复、对话上云、图片性能），记录在 `docs/P4_CONVERSATION_CLOUD.md`、`docs/P5-VERIFICATION.md`，与设计稿里的 P1–P6 产品提案不是一回事。
- 生产环境由 Cloudflare Worker `studywam-candidate`（承载 studywam.com）直接部署，不经 `main` 分支；分支状态不等于线上状态。
- 本地最新证据：`npm run verify` 1141/1141、四套类型检查与生产构建通过（2026-09-16）。真实账号、跨设备、真机验收仍未完成。

- 2026-09-17：`src/` 下全部 JS/JSX 已迁移为 TS/TSX（如 `App.jsx` → `App.tsx`、`cloudStudySync.js` → `cloudStudySync.ts`）。本目录的验收记录与历史规格保留当时的文件名，按同名 `.ts` / `.tsx` 查找即可。

### 2026-09-14 快照

- 用户已确认 W00、W01 收尾，授权持续推进到 W14。
- W05 的代码链路、组件交互与尚缺验收见 [W05_VERIFICATION.md](./W05_VERIFICATION.md)；W06 的代码链路已接通但仍有 T12 环境验收，见 [W06_VERIFICATION.md](./W06_VERIFICATION.md)。
- W07 的统一复习列表与真实控制器已完成代码／合成浏览器验收；W08–W11 的上下文讲题、逐句批注、管理面、报告信和三主入口已完成代码／路由／合成浏览器验收；W12 支持面与 W13 新设备提示也已完成代码检查；W14 已完成统一代码／构建／Chrome 合成矩阵，真实账户、provider、跨设备导入和真机门槛仍保留，见 [W08_VERIFICATION.md](./W08_VERIFICATION.md)、[W09_VERIFICATION.md](./W09_VERIFICATION.md)、[W10_VERIFICATION.md](./W10_VERIFICATION.md)、[W11_VERIFICATION.md](./W11_VERIFICATION.md)、[W12_VERIFICATION.md](./W12_VERIFICATION.md)、[W13_VERIFICATION.md](./W13_VERIFICATION.md)、[W14_VERIFICATION.md](./W14_VERIFICATION.md)。
- W03 的入站隔离、导入往返等遗留问题继续按对应验收记录收口；发现旧缺陷不代表主线退回旧工作包。
- 总目标仍为 W02–W14 全范围交付。局部通过不等于整包完成，当前未提交、未推送、未部署。

### 2026-09-14 审计修复订正

- 已按 [V2 当前改动验收与 lun 修复任务清单](./V2_ACCEPTANCE_AUDIT_AND_LUN_TASKS_2026-09-14.md) 对 L01–L08 做增量修复和复核；该文件前半部分保留的是修复前快照，末尾的“本轮修复记录”才是当前证据入口。
- 本轮实际收口了旧请求切会话的竞态、同 ID 导入补全与失败回滚、讲题上下文的当前账号／版本边界、报告周期与题目级行动、三主入口高亮、批注移动端关联，以及浏览器夹具的 CSS／KaTeX／可见态测量；已经成熟的 W06 Working Line、数学渲染、复习控制器和权限边界未重做。
- 最新本地证据是 `npm run verify` 的 933/933 测试、四套类型检查和生产构建，以及 W06/W07 与支持面／新设备／讲题批注的 1280／390 × 日／夜 Chrome 合成矩阵；这仍不等于真实账户、provider、云端数据、跨标签或 iOS／iPadOS／Android 真机验收。
- 当前仍为未提交、未推送、未部署的候选工作区；W03/W05 的真实存储、云同步与设备门槛继续按各自记录追踪。

## 从这里开始

- 2026-09-14 恢复专项：[同组已开始题目往返／历史继续对话修复](./QUESTION_WORKSPACE_HISTORY_RESUME_2026-09-14.md)。本轮用户追加了返回已开始题接着聊的要求，覆盖上一份图片专项中对应的旧范围限制；不涉及部署或重新设计识图。

- 2026-09-14 图片引导专项：[原生识图、选题往返与速度审计／lun 后续任务](./GUIDED_IMAGE_NATIVE_VISION_AUDIT_2026-09-14.md)。按用户最新要求：N≥2先选题，返回原清单继续选；目录不替代题干，引导保留原图。联网搜索暂缓。该专项不改变 W03/W05/真机等尚缺验收的状态。

0. [DATA_AMENDMENT_2026-09-16.md](./DATA_AMENDMENT_2026-09-16.md)：最新的数据与范围修订，冲突时优先。
1. [DELIVERY_PLAN.md](./DELIVERY_PLAN.md)：范围、决策、工作包、依赖、交付和回滚门槛。
2. [CAPABILITY_ACCEPTANCE.md](./CAPABILITY_ACCEPTANCE.md)：页面迁移矩阵、旧能力保全、场景验收与证据记录。
3. [DATA_LIFECYCLE.md](./DATA_LIFECYCLE.md)：身份、评价、卡点、批注、同步隔离、导入、删除和失效。
4. [DESIGN_SYSTEM.md](./DESIGN_SYSTEM.md)：沿用的视觉参考；与 R1 的澄清冲突时，以 R1 为准。

## 文档权限与优先级

- 用户最新明确指令优先；其次是 `DATA_AMENDMENT_2026-09-16.md`。计划中的建议不是用户已批准的产品决策，也不授予提交、部署、收费或外部数据写入权限。
- R1 是当前实施计划；三个 R1 文件各管范围、验收、数据，不重复维护状态。如果三者出现冲突，停在受影响工作包，先修正规格，不能自行选择较宽松的一条。
- `PRODUCT_CONTRACT.md` 为早期语义来源；R1 明确保留的约束继续生效，过时现状、冲突字段和旧分期不再直接执行。
- `IMPLEMENTATION_PLAN.md`、`REMAINING_WORK.md`、`PHASE3_4A_SPEC.md`、`NEW_DEVICE_IMPORT_SPEC.md` 为历史方案。保留原文供追溯，不可与 R1 同时作为执行规范。
- `docs/v2-redesign-checklist.md` 已废弃。仓库外 `v2/v2-redesign-checklist.md` 也仅作历史参考，本次未修改仓库外文件。
- `.dc.html` 和 `support.js` 是设计参考，不是生产运行时，也不构成实施授权。

## 重规划时的历史快照（不作当前执行状态）

- 重规划读取的 HEAD：`f159dba`；存在消息 ID 相关的用户未提交代码和测试，必须保留并核验，不得按旧文档的“未开始”重写覆盖。
- 前几轮报告的 836 项测试通过不是本轮重新运行的结果。
- 所有工作包初始状态为“待核验／待执行”，已有代码不自动计为验收完成。
- 本次只写文档，不提交、不 push、不部署、不改生产代码、不改个人浏览器资料。

## 每次继续工作的最小入口

读本页 → 读 DELIVERY_PLAN 与当前工作包验收记录 → 检查实际 Git 状态 → 阅读对应验收与数据条款 → 推进已授权工作 → 留证据并继续后续依赖。未测项目保持未完成；提交与部署遵守独立授权。
