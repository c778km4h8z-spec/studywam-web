# V2 当前改动验收与 lun 修复任务清单

日期：2026-09-14。审计基线：HEAD `f20d742` 加当前全部已暂存、未暂存及未跟踪改动。文中行号为本次快照定位，后续修改后须重新核对。

**结论：保留现有 V2 方向与已成立的能力，进行有边界的补缺；当前不能判定 W02–W14 完整验收通过。** 当前工作区已经不止最初小结中的 W06，也包含 W07–W14 的在途实现。下列发现针对当前代码，而不是根据旧小结推断。

本次只审计、运行隔离诊断和生成本文件，未修产品源码、未改变原验收记录、未提交、未推送、未部署。文档中的实施步骤供用户交给 lun 后执行，不构成外部写入、收费或部署授权。

## 1. 判定基准与证据范围

- 视觉与产品意图：仓库外 `v2/StudyWAM Direction V2.dc.html`、`v2/StudyWAM Screens V2.dc.html`。
- 实施口径：仓库内 R1 的 DELIVERY_PLAN、CAPABILITY_ACCEPTANCE、DATA_LIFECYCLE；与旧稿冲突时遵守 R1 澄清。仓库外 checklist 只是历史参考。
- 不照搬旧稿的 20 项硬上限、学生原话截断、不可读图片一律归断点、首次空库青色庆祝、30% 转化回滚常量。也不擅自加入 Wami、分享回执、自我认领、官网或新 onboarding。
- 已重新运行 `npm run verify`，退出码 0，测试、四套类型检查和生产构建通过；`git diff --check` 通过。测试全绿不能覆盖本次补充复现出的缺陷。
- 隔离 Node + fake-indexeddb 运行了真实存储合并函数；JSDOM + React 挂载真实 useSolveSession，网络使用可控假 fetch，没有调用 provider。
- 内置浏览器抽查了真实组件夹具：390×844 日间讲题批注、新设备提示；1440×900 夜间讲题批注。不是登录态 App 验收，也没有重跑旧记录中的完整 Chrome 矩阵。
- 未验证真实账户/支付/provider/云存储、物理设备、完整读屏、200% 文字和所有页面。这里不计算“全产品通过率”。

### 参考与源码快捷入口

- [V2 Direction](<~/Documents/Codex/Claude code/v2/StudyWAM Direction V2.dc.html>)、[V2 Screens](<~/Documents/Codex/Claude code/v2/StudyWAM Screens V2.dc.html>)。
- [R1 交付计划](<~/Documents/Codex/Claude code/StudyWAM/docs/studywam-v2/DELIVERY_PLAN.md>)、[能力验收矩阵](<~/Documents/Codex/Claude code/StudyWAM/docs/studywam-v2/CAPABILITY_ACCEPTANCE.md>)、[数据生命周期](<~/Documents/Codex/Claude code/StudyWAM/docs/studywam-v2/DATA_LIFECYCLE.md>)。
- L01：[请求取消分支](<~/Documents/Codex/Claude code/StudyWAM/src/solve/useSolveSession.ts:723>)。
- L02：[备份集合合并](<~/Documents/Codex/Claude code/StudyWAM/src/studyBackup.js:227>)、[IndexedDB 历史合并](<~/Documents/Codex/Claude code/StudyWAM/src/localStudyStorage.js:664>)、[导入编排](<~/Documents/Codex/Claude code/StudyWAM/src/App.jsx:1267>)。
- L03：[讲题上下文解析](<~/Documents/Codex/Claude code/StudyWAM/src/explain/explainContext.ts>)、[上下文 hydration](<~/Documents/Codex/Claude code/StudyWAM/src/App.jsx:1896>)。
- L04：[报告模型](<~/Documents/Codex/Claude code/StudyWAM/src/report/reportModel.ts>)、[报告页面](<~/Documents/Codex/Claude code/StudyWAM/src/report/ReportPage.jsx>)。
- L05：[新设备判定](<~/Documents/Codex/Claude code/StudyWAM/src/backup/newDeviceRecovery.ts>)。
- L06：[导航归属](<~/Documents/Codex/Claude code/StudyWAM/src/app/AppShell.jsx:154>)。
- L07：[批注展示](<~/Documents/Codex/Claude code/StudyWAM/src/explain/ExplainAnnotationPanel.tsx>)。
- L08：[讲题夹具](<~/Documents/Codex/Claude code/StudyWAM/test/browser/explain-context.html>)、[正式样式加载顺序](<~/Documents/Codex/Claude code/StudyWAM/src/main.jsx:16>)。

### 本次可重复的关键结果

| 编号 | 操作 | 当前实际结果 | 结论 |
|---|---|---|---|
| E1 | 旧题发请求 → 恢复 new-session → 等待 AbortError 完全处理 | sessionId 变为空串，conversation 变为 [] | 新会话被旧请求取消收尾清空，已复现 |
| E2 | fake-indexeddb 保存同 ID 摘要；导入相同 updatedAt 的完整 messages | historyUpdated=0，summaryOnly=true，messages=[] | 同 ID 摘要补全失败，已复现 |
| E3 | 同 ID 错题本机无 stuckPoint；备份包含对应字段 | mergeStudyBackupData 返回本机旧对象，无 stuckPoint | 同 ID 缺失证据未补入，已复现 |
| E4 | 新设备本机/云历史数量均为 1，数据均就绪 | show=false，reason=not-enough-evidence；输入不包含摘要完整性 | 数量之外的完整性信号未实现 |
| E5 | report 输入一张 createdAt=2020-01-01 的卡片，now=2026-09-14 | 文案说“本周期保存了…1 张学习卡片” | 周期统计混入全部卡片，已复现 |
| E6 | Explain state 保留 OLD QUESTION，本地同 ID 已为 NEW QUESTION | resolver 仍返回 OLD QUESTION；本地删除后也保留旧题正文 | 导航快照优先于当前记录，已复现 |
| E7 | 手机端批注原文交互元素测量 | 80×24.5 CSS px，无可见编号，无 aria-controls | 未达到本项目 46px 命中区与移动编号关联目标 |
| E8 | 讲题夹具夜间主按钮测量 | 白字/浅背景，对比约 1.20:1 | **先归验收夹具缺陷，不能直接归生产主题缺陷** |

E8 根因已核对：正式 main.jsx 先加载 app-base.css，再加载 msc-theme.css；夹具顺序相反，旧 `color: #fff` 覆盖正确 `var(--action-ink)`。正式 App.jsx 加载 KaTeX CSS，而此夹具未加载。既有 `.katex` 元素存在断言不证明数学实际排版正确。

## 2. 明确保留，不安排重做

以下是“当前已成立的实现/局部证据”，不是对其全部真实环境验收盖章。

| 保留项 | 为什么保留 | 后续只补什么 |
|---|---|---|
| 纸/灰纸/墨与现有字标、主题 token | 符合 V2 方向；正式主按钮已有 action/action-ink | 只修实际复现的局部偏差，不换配色、字体系统或字标 |
| Working Line、稳定消息/turn 身份、legacy 降级 | 已有模型与回归覆盖，不必另造一套节点 | 修复生命周期时保留身份与阅读位置 |
| S5 结束回顾、真实回答轮数、有效评价、继续/存错题/换题 | opener 不计回答；completed 不等于 mastered；完成失败重试已有行为测试 | 补生成请求切会话的缺口，不推翻结束面板 |
| 公式渲染器与局部横向滚动能力 | 已有真实数学组件及相关测试 | 先修夹具依赖，不另写数学渲染器 |
| 统一复习的两个 store、稳定排序、无 20 项截断、locked 排除 | 模型/控制器已建立，评分成功才推进、失败重试已有测试 | 补 App 级连接与真实存储场景，不改 SM-2 |
| Explain 稳定 ID 深链、正文不放 URL、上下文与学生解释分开 | 基础协议方向正确，三类上下文入口已接线 | 只补当前版本/owner 校验、入口可达和完整交互验证 |
| 批注严格 quote/range 校验、UTF-16 统一、旧修订保留、普通反馈降级 | 比按第一处字符串随意划线可靠 | 保留数据模型，局部修手机关联与文案 |
| 本地字段出站过滤、云入站保留已有本地字段 | 当前 cloudStudySync 及测试已包含隔离逻辑 | 不照旧 W05 文字再重做已修复的普通入站保留；补导入/失效真实路径 |
| 无事件序列就不画趋势、不假装能力诊断 | 正确的证据边界 | 报告补题目级证据与动作，不能为了“更像设计稿”编趋势 |
| 已拆出的 TS/TSX feature 文件、现有旧路由兼容 | 结构方向正确，避免进一步堆 App | 新修复逻辑仍独立；App 只留接线，不全仓重构 |

## 3. 执行总边界

1. 开工先读 AGENTS.md、当前 Git 状态/最新提交、本清单、对应模块及测试。当前有大量混合在途改动；不能 reset、restore、checkout、stash 清理，不能全文件覆盖其他人的工作。
2. 本清单是修复清单，不是重做 W00–W14。若某项在 lun 开工前已经被其他人修好，复核相关证据后记为“已满足，跳过”，不要制造等价改动。
3. 新逻辑、组件、测试必须 TS/TSX。保留旧 JS/JSX 的窄接线；新的合并/请求身份/报告模型不要继续写进 App.jsx。
4. 不改价格、权益、401/403 语义、计费/退款、provider 路由、云 schema、图片 policy、后台队列协议、SM-2 参数、历史 30 条裁剪规则。
5. 不新增 AI 自动调用或 lazy backfill；不扩大上传内容；不把修正验收作为真实付费调用、支付、生产写入或部署授权。
6. 每包先加能击中缺陷的测试，再最小修复，再定向验证。包末及最终按项目约定 verify/diff check；不要因为多跑测试就扩大通过声明。
7. 对“需要先验证”的风险，先复现再改。不把潜在风险写成已发生泄漏/损坏，也不把“未复现”当作所有情况通过。

### 优先级与顺序

P1 表示阻断 V2 验收的重要缺口；P2 表示存在可用替代但应修复的局部问题。未把尚未真实复现的跨账号风险定成已经发生的 P0 事故。

执行顺序：L00 → L01 → L02 → L03 → L04 → L05 → L06 → L07 → L08。L08 的夹具修正应在所有 UI 包取证之前先完成；完整矩阵留到最后。L02/L03/L04 均触及 App 接线，顺序做，不并发写同一文件。

## L00 — 校准台账与范围，不扩大产品 [验收前置]

**现状**：README/W10/W13/W14 的部分描述把局部代码/回调覆盖写得过满。W00 仍把 R01–R09 中多项记为待确认；本次未在本地记录中找到完整的后续逐项批准登记。这不等于断言用户从未在其他对话批准。

**允许改动**：本目录验收记录、README 中受本次发现影响的状态行；不要重写原设计参考。

- [ ] 根据当前工作区校准 W01/W03/W08/W10/W11/W13/W14 的“已接线/局部通过/存在代码缺口/真实环境待验”状态。
- [ ] 将本清单 E1–E8 链到对应验收项；W03 不再只写“差 IndexedDB 测试”，要如实登记已经复现的补全失败。
- [ ] 查已有批准记录并补来源/日期；只有确实找不到、且将影响业务规则的具体决策才向用户提出。安全回归测试和隔离修复可继续，不用等可选功能决策。
- [ ] Wami/P5/P6/官网/onboarding 未有明确纳入记录前不实现；也不得为了 W14 结案自行填写“用户批准排除”。

**完成标准**：台账准确表达缺口，不再以“还差真机”掩盖可在本地修的代码问题。历史证据保留，追加订正而非抹掉。

## L01 — 旧请求不得清空恢复后的新会话 [P1，先做]

**证据位置**：useSolveSession.ts:622 的 requestAssistantReply、:723 的 abort catch、:822 的 resumeHistorySession；session-stop-behavior.test.ts:204 附近现有切会话测试只检查 aborted，并在旧请求处理完成前卸载。

**允许改动**：solve/useSolveSession.ts、必要的独立请求身份 helper、对应 session-stop 行为测试。chat/useChatThread.js 只作为对照；有相同复现再做同类窄修。

- [ ] 为一次请求记录 owner/session/request 身份；切会话、reset、重做和卸载时使旧请求失效。
- [ ] 在成功、错误、进度、abort catch、持久化和 finally 的相关写入处检查身份。不能只在 finally 检查 controller。
- [ ] 区分“当前会话主动停止”和“请求因切会话失效”：前者按既有规则撤回本轮；后者不能撤回新会话的文字或清空 sessionRef。
- [ ] 持久化绑定发起请求时的 session，不在旧请求结束时临时读取新 sessionRef；不改变扣量/退款语义。
- [ ] 保留 S5 完成保存期间切会话的现有保护，不把它与生成请求的保护混为一谈。

**必须通过的场景**：旧题 pending → 恢复新题 → AbortError；旧题 pending → 切题 → 迟到成功；旧落盘 pending → 新请求开始；当前请求主动停止；连续重试；退出/换账号/卸载。断言不仅看 signal，还要等所有旧 promise settle 后检查新 sessionId、完整消息、busy、错误、历史写入目标与次数。

**禁止**：删掉停止入口、禁用历史恢复、把所有切页都当终止学习、通过丢弃新题掩盖竞态。

## L02 — 真正实现同 ID 补全与可重试导入 [P1]

**证据位置**：studyBackup.js:227 按已知 ID 直接跳过；localStudyStorage.js:664–693 仅导入 updatedAt 更大的历史；App.jsx:1267–1335 导入编排。对应 R1 W03/W13、T08/T09。

**允许改动**：新 TS 合并/导入协调模块；studyBackup.js/localStudyStorage.js 必要接线；备份页结果展示；App 导入接线；真实 fake-indexeddb 测试。

- [ ] 先建立导入计划，区分新增、补全、保留本机、冲突、拒绝、缺图；不能只返回 added 数。
- [ ] 同 ID 本机摘要 + 备份完整历史，无论时间戳相等或备份较旧，都可在内容对应时补缺失 messages/版本/批注/时长；不得整记录覆盖本机较新公共编辑。
- [ ] 同 ID 错题/卡片只补缺失且可验证的本地字段；confirmed/cleared 与本机较新正文优先，冲突如实提示。时长不得将两个累计快照相加。
- [ ] 引用校验与导入大小校验在落盘前完成；非法目标/重复 ID 冲突不能静默拼接成可靠证据。
- [ ] 补完整备份导出→清空隔离测试库→导入→重读的测试。覆盖消息 ID、评价、卡点、修订、批注、图片引用与 activeDurationMs。
- [ ] 重复导入结果幂等，不增加消息/评分/时长；保留历史裁剪与图片导入的现有权限规则。
- [ ] **先复现再修的并发项**：延迟 file.text/IDB 写入，期间编辑同账号错题或切账号，再完成导入。当前 App 使用调用时集合快照，且 owner 检查没有贯穿全部 await。StudyDataProvider 已有 isCurrentOwner，保留并复用，不直接声称它完全无隔离。
- [ ] 检查每个写入阶段与回滚阶段的 owner/generation/数据版本；旧回滚不能覆盖其后新编辑。跨 localStorage/IDB 无事务时明确部分成功和可重试恢复，不说“当前数据没有被替换”来掩盖已提交阶段。

**完成标准**：E2/E3 变成成功补全，confirmed/cleared 不回退；模拟 localStorage 满、IDB 失败、刷新重试、同 ID 题目冲突、删除墓碑、账号切换全部有存储重读断言。新增字段依旧被实际云 payload 过滤；不能仅检查工具函数返回值。

**禁止**：last-write-wins 全覆盖、以清库作为修复、为了恢复全文扩张云 schema、撤掉已有出站过滤。

## L03 — 上下文讲题以当前账号/当前版本为准 [P1]

**证据位置**：explainContext.ts:27 的 launch state 无 owner；:320 附近先从 state 取正文，随后用 `problemText || 本地正文`；App.jsx:1896 的 hydration 与 :2428 的路由 launch；main.jsx:59 按账号重挂运行期，但 BrowserRouter 在其外。

**已确认**：E6 中过时导航快照覆盖当前记录，删除后旧内容仍能被恢复到输入。

**需要先集成复现**：A 账号进入上下文讲题 → 登出 → B 账号登录 → 浏览器返回旧 history.state。现有异步 owner guard 只能保护“这次读取是谁发起的”，不能证明 state 正文属于当前账号。本次未进行真实账号串数据验收，不把它写成已发生的泄漏。

**允许改动**：explainContext.ts、useExplainRouteContext.ts、必要的独立 hydration hook、App 最小接线、路由/账号 fixture 与测试。

- [ ] 持久记录存在时以当前账号的记录和内容版本为准；旧 route state 不能压过已更新正文。
- [ ] 暂存的未保存会话上下文保留其正常入口，但必须有账号/来源/生命周期校验；没有可靠归属时安全降级重新选择，不沿用上一账号正文或图片。
- [ ] 旧 state 无版本/owner 的兼容策略明确；URL 仍只含 opaque ID，不往 URL 塞正文或身份凭据。
- [ ] 删除/裁剪后的引用显示不可用；不得仅凭 state 有正文就标“本设备完整学习记录”。
- [ ] hydration 升级摘要时不得抹掉学生已经输入的长文；来源更新与用户编辑冲突给明确选择或保留草稿。避免每次 source timestamp 变化就 reset 当前讲解。
- [ ] 空白 /explain、新标签无 state、刷新、返回/前进、A/B 同 ID、旧版本 state、缺图、延迟图片加载、取消与失权分别测。

**完成标准**：E6 的现有记录取 NEW QUESTION；来源不存在时无伪完整声明；跨账号旧 state 不进入编辑器、不发给模型、不写入历史；正常 S5 未保存上下文仍可用。新版本/历史批注不漂移。

## L04 — 报告补齐“具体证据 → 具体行动”，不是再加一层卡片 [P1]

**证据位置**：reportModel.ts:13–31 的证据/动作类型只有统计类别和通用页面；:164–211 生成聚合数量而非题目记录；:219 把全部卡片写为本周期；LearningReportLetter.tsx 的证据无点击；ReportPage.jsx:83–106 统计卡仍在结论前、:106 仍显示分类完整度。对应 W10/T16 和 V2 报告五段式。

**允许改动**：reportModel.ts、LearningReportLetter.tsx、ReportPage.jsx/report.css；新增独立证据解析/动作桥接模块；复用现有卡片生成/重做/历史查看入口。App 仅接目标 ID 和回调。

- [ ] 明确“滚动 30 天事件/新增”与“当前存量”两个口径。卡片日期未知则未知，旧卡不称本周期；历史/卡片的科目范围与当前报告一致；不要把错题 due 数误称统一队列总数。
- [ ] 最多三条真实题目级证据：entity ID、来源类型、记录日期、真实卡点/原话、可用性；只有聚合事实时就称统计，不冒充三条可核实原题。
- [ ] 证据可进入对应题目/本地消息；历史缺失时退到条目级并说明。复用这条能力补 W05 卡点“查看原回答”，不要复制原始历史来绕过删除/裁剪。
- [ ] 下一步真的预选证据生成卡片或进入所选题重做。不能只跳错题本/统一复习首页要求用户再找；权限不足/题目已删除要在入口及执行前检查。
- [ ] 复用已有 Max insight evidence domain 的事实/推断口径；不增加后台自动诊断请求，不扩大成本；无信号保留诚实降级。
- [ ] 结论在前，证据、下一步、变化、分布随后；旧统计与图表收进支持结论的折叠区，保留科学汇总/合法旧能力。移除报告级“分类完整度 KPI”，未分类提示落到相关条目/必要帮助中。
- [ ] 不新增事件趋势包；继续显示不可比较。不编丢分、专注或掌握结论。

**必须通过**：0/2/3+真实证据、旧/未来/缺日期卡片、跨年、跨科目、删除/失权/无原文、报告展示后源记录变化；点击证据能核对同一条，点击生成/重做消费的正是选定 ID。测试需挂载交互，不能只断言按钮字样或回调存在。

## L05 — 新设备提示加入摘要完整性，不夸大恢复能力 [P2；依赖 L02]

**证据位置**：newDeviceRecovery.ts:60–84 只比较数量；NewDeviceImportPrompt.tsx:68–75 对非空但较少的数据也说“没有找到”；newDevicePrompt.css:9/21 在未获得的系统提示上使用青色。对应 W13/T19。

**允许改动**：backup/newDeviceRecovery.ts、NewDeviceImportPrompt.tsx、newDevicePrompt.css、现有备份说明入口、App 数据就绪接线与测试。

- [ ] 将数量启发式与可观测完整性分开输入；同数量但存在 summaryOnly 的历史应有适当提醒。缺图与缺全文分开，不推断旧设备必定有完整数据。
- [ ] 本地 hydration、历史 ready、当前账号云请求 ready/error 分别保护；错误/未就绪不乱提示，不新增 Free 云检测。
- [ ] 分别呈现空库、部分本地数据、只有摘要；把工程说明改成学生可理解的“云备份不含完整对话，若仍有旧设备备份可导入”等准确文案。
- [ ] 沿用 R1 两个动作的含义：“去备份与恢复”“暂不导入”；保持不抢焦点、可关闭、账号隔离、备份页常驻入口。
- [ ] 系统提醒用中性墨色，不动理解节点/已掌握/品牌青色；不是删除全站左边线。
- [ ] 区分 dismissed/started/imported；只有实际导入结果成功才记 imported。存储不可用不白屏，当前运行期仍不骚扰。

**完成标准**：空库、非空不足、同数量摘要、完整记录、云未知/离线、切账号、拒绝、导入失败重试均覆盖。E4 的“只看数量”不再成为漏提示原因。不能靠改测试让所有同数量一律静默。

## L06 — 三入口内部导航与独立讲题兜底可发现 [P2]

**证据位置**：routeConfig.ts 已隐藏 chat/explain/log/cards；AppShell.jsx:154/:185 只有 primary tab 自身相等才选中，导致 /chat、/wrong-book、/cards 没有主入口归属高亮；SolvePage.jsx:970 的聊天入口在首题 HomeComposer 中；ChatPage 仍是独立页，没有三模式切换；当前 Explain 入口均依赖既有题目。

**允许改动**：routeConfig.ts 的导航归属、AppShell、SolvePage/ChatPage 的窄入口组件、ReviewQueuePage 的空白 Explain 兜底入口、对应路由与行为测试。

- [ ] 做题中的引导/查找错题/随便聊在已有会话时仍可发现和切换；保留各模式草稿、会话和后台任务，不能要求先重置当前题才找到聊天。
- [ ] 给没有既有题目的用户保留明确的“讲题检查”独立兜底入口（例如复习内部工具区）；复用现有授权，不能开放未授权能力。
- [ ] 统一主导航归属，桌面/Dock 同源。至少 chat→做题，wrong-book/cards→复习；报告等共享页面沿已有归属保留，确需改归属先在此包写明理由。
- [ ] 遍历 canonical/aliases、深链刷新、返回/前进；高亮和内容一致，选中项不靠颜色单独表达。

**完成标准**：空库/有在途任务/有未发送长草稿三组都能找到聊天、讲题、AI 卡片；切换不丢输入、不多扣量、不取消原本应保留的后台任务。

**禁止**：再做一轮信息架构重设计、恢复七个主 tab 来规避内部入口、改订阅权益、重写问候语池。

## L07 — 批注移动端关联与学生文案局部修复 [P2]

**证据位置**：ExplainAnnotationPanel.tsx:35/:65 的偏移标签及原文 span；:153 的 UTF-16 文案；contextualExplain.css 只在手机改为单列，原文与批注各自仍是滚动列表。

**允许改动**：ExplainAnnotationPanel.tsx、contextualExplain.css、必要的局部展示模型和组件/浏览器测试。严格引用/修订数据模型默认不改。

- [ ] 原文放可见的编号标记，与批注编号一致；手机点击/键盘进入能展开对应批注。点击区按项目 46px 目标处理，不扩大文字字号来凑。
- [ ] 同范围多批注时能选择每一条，不永远只打开 annotationIds[0]；有 aria-controls/expanded 或等效可访问关联和可见焦点。
- [ ] 选批注时让关联原文可达；长原文的内部滚动和页面滚动不能把读者送到无关位置。保留完整学生文本与数学预览。
- [ ] 把“UTF-16 偏移”“原文偏移 X–Y”移出默认学生 UI；用“第 N 处/对应原文”等，底层 UTF-16 协议保持不变。手机不说“左侧原文”。
- [ ] 区分 strength/gap 等批注类型的可见文字和样式，不让正确步骤也一律被画成待纠正朱色；具体色值复用现有 token，不能仅靠颜色。

**必须通过**：12 条批注、重复句、重叠范围、emoji/中文/LaTeX/换行、1000+字解释、错误 quote、全部无效反馈降级、旧修订只读；320/390 手机与桌面、双主题、键盘和 200% 文字。先完成 L08 的夹具修正，再录视觉通过证据。

## L08 — 修正验收夹具并补真实闭环证据 [P1 验收闸门]

**证据位置**：test/browser/explain-context.html 样式加载顺序及缺失 KaTeX；explain-context-driver.ts 用夹具切换按钮而非实际 App 路由；new-device-driver.ts 在提示消失后才量 overflow；support-surfaces-driver.ts 在切到 Auth 后才量 overflow。

**允许改动**：test/browser 中相关夹具/driver、需要的 TS 集成测试、验收记录。不以测试环境问题为理由先改生产 CSS。

- [ ] UI 夹具加载与正式入口相同的基础 CSS 顺序、KaTeX 样式和必要 font/容器环境；新 helper 用 TS。对其余 W06/W07/W12/W13 夹具做同类比对；已一致则不改。
- [ ] `.katex` 存在不等于公式正常：核验 MathML 是否正确隐藏、公式是否重复、字体加载/失败兜底，以及真实几何。
- [ ] 在**每一个受验界面仍显示时**测布局并截图；提示关闭后测空页面，不能证明提示不溢出。支持页至少分别测我的、备份、订阅、Auth，不拿最后一页代表全部。
- [ ] 区分“真实组件+合成回调”“真实 Router+运行期+隔离存储”“真实账户服务端”“物理设备”四层。报告证明哪层就写哪层。
- [ ] W08 三入口通过实际 S5/复习项/错题项操作进入 Router，核对 kind/id/当前账号正文、刷新/无 state/返回/前进和缺失降级；不能用三个 fixture radio 代替三条业务入口。
- [ ] W06/W07 增加真实 App 桥接场景：复习评分成功但会话完成写失败，重试不再次 SM-2；切题/切账号不推进新队列。已有 finishRedoReview 去重不重写，先验证。
- [ ] 时长保留现有单调时钟和保守不计；补两个同账号同会话标签的接管/失效恢复测试，检查总累计是否保留、是否重复。若复现问题，仅修计时模块，不改“非专注时长”的产品口径。
- [ ] 同 ID 导入、用户确认卡点刷新恢复/清除不复活、历史删除/裁剪后的引用失效纳入实际存储层，不再全部列成需要真实 provider 才能测的项目。
- [ ] 按 CAPABILITY_ACCEPTANCE 保留 320/390/768/1440、双主题、复杂内容、键盘/200%/reduced motion 的未测矩阵。既有通过证据若基线和夹具依赖未变可复用；受错误 CSS 顺序影响的视觉结论须重验。
- [ ] `npm run verify` 与 `git diff --check` 最终通过；有测试故意复现缺陷时在正式修复后必须转为回归通过，不放宽断言或 skip。

**外部验收边界**：真实身份/权限/401/403/provider/云图片/支付，以及 iOS/iPadOS/Android 相机/PWA/安全区/软键盘/读屏继续独立列出。只有得到具体账号、操作、费用和写入范围授权后才执行；未授权时交付本地修复与待验步骤，不创建真实订单、不上传用户资料、不部署。

**完成标准**：每个通过结论都有对应的操作、断言、环境、基线及截图/日志；W14 不再仅以测试总数或四组 viewport 代表完整产品验收。

## 4. 检测器结果与不应扩大的修复

本次使用 Impeccable 技术审计思路，并运行其机械检测器。它将若干有色左边线标为 warning；V2 本身使用工作脊线和状态边线，因此**不接受“所有左边线都是缺陷”这个泛化结论**。仅新设备提示的青色与未获得状态相冲突，已归 L05；其他边线不安排机械删除。

扫描第一次误列不存在的 review.css，随后仅补扫真实 reviewQueue.css；没有把扫描警告或缺文件当成程序构建失败。大 App chunk（构建约 1.39 MB，gzip 398 KB）是性能观察项，本次无加载性能测量，不据此要求无边界拆包或重构。

不要求复刻参考稿的静态示例，不统一删除所有 details/滚动容器，不截短学生原话，不更换已经正确的正式夜间按钮样式，不把缺失数据包装成智能诊断。

## 5. lun 每包交付格式

- 修复的任务 ID、具体行为和涉及文件。
- 开工前已存在的重叠改动，以及本包实际新增差异。
- 复现 → 修复 → 验证的结果；注明单元/组件/Router/存储/浏览器/真实账户/真机层级。
- 保留且未改的成熟部分；跳过已满足项的理由。
- 未完成项、真实阻塞、是否需要新的具体授权；不把 pending 写成完成。
- 可建立的 Git 检查点范围；默认不 commit、不 push、不部署。

## 6. 可直接交给 lun 的执行提示

请按本文件 L00–L08 对 StudyWAM 当前未提交 V2 改动做受控补缺。先检查真实工作区，不以本文件中的旧行号代替开工核验。已经满足的部分复核后跳过，不重新设计；按优先级先修旧请求切会话清空、同 ID 导入补全、讲题上下文版本/账号边界，再补报告闭环与局部入口/批注。UI 取证前先让夹具 CSS/KaTeX 与正式入口一致。

新增业务逻辑与测试使用 TS/TSX；App 只做必要接线。遵守 AGENTS.md 和 R1 的数据/权限边界，不改价格、SM-2、provider、云 schema 或图片权限，不增隐式 AI 调用，不覆盖他人改动，不提交、不推送、不部署。对尚未复现的风险先补测试，有实际缺陷才修；需要业务决策或真实外部写入授权时只暂停受影响项。每包交付真实验证证据和未测项，不以“代码全绿”宣布 W14 完整验收通过。

## 7. 本轮修复记录（2026-09-14，用户明确授权后）

本节是对第 1–6 节修复前快照的增量订正，不抹除原始 E1–E8 复现、任务边界或未完成项。已经满足的成熟结构只做回归验证，没有重做；本轮仍未提交、未推送、未部署，也没有执行真实账户、provider、支付、云端用户数据或物理设备写入。

### 7.1 L00：台账校准

- README 与 W03/W06/W07/W08/W10/W11/W13/W14 均追加了本轮修复订正，区分“代码／组件／路由／合成浏览器通过”和“真实账户、云端、跨标签、真机未验收”。原记录中的旧测试总数保留为历史基线，不冒充当前结果。
- 原清单中的 L00–L08 任务与 E1–E8 复现仍可追溯；当前验证记录链接已补齐，未把 W14 改写成完整发布通过。

### 7.2 L01：请求身份与会话竞态

- 修改 `src/solve/useSolveSession.ts`：为请求保存 generation／owner／session 身份；切题、重做、恢复和卸载会使旧请求失效，成功、进度、错误、AbortError 收尾、finally 和快照持久化均在写入前检查身份。
- 修改 `test/session-stop-behavior.test.ts`：等待旧异步请求完全收尾后断言新会话仍保持有效；不再用“提前卸载所以没写入”掩盖问题。定向回归 6/6 通过，且全量通过。
- 未修改 `chat/useChatThread.js`，因为本轮没有对照复现同一缺陷；未改变 provider、历史身份或停止产品语义。

### 7.3 L02：同 ID 导入与可重试恢复

- 修改 `src/studyBackup.js`、`src/localStudyStorage.js` 和 `src/App.jsx`：同 ID 记录按字段合并，完整 messages、stuckPoint、revisions、annotations、image 引用和 active duration 能补入摘要／旧记录；异步导入基于最新 refs 重建，旧运行失败回滚不会抹掉同账号较新编辑，重复导入保持幂等。
- 新增 `test/local-study-backup.test.ts`，以真实 fake-indexeddb 走导出→清空→恢复→再导出；`test/study-backup.test.js` 增加同 ID 卡点补全断言。相关定向回归和 `npm run verify` 通过。
- 仍未把删除墓碑、迟到云响应、多标签接管和真实备份账户写成已通过；没有改变云 schema、图片上传权限或字段出站过滤。

### 7.4 L03：当前账号／版本的讲题上下文

- 修改 `src/explain/explainContext.ts`：当前账号同 ID 本地记录优先，显式 foreign owner 被忽略；旧 ownerless 导航状态在当前记录不存在或已删除时不能复活正文，版本／来源和图片上下文保持真实。
- 更新 `test/explain-context.test.ts`，覆盖同 ID 新旧记录、混合 owner、删除后不复活和 ownerless 旧状态；定向回归通过。没有新增隐式 AI 回填或扩大解释权限。

### 7.5 L04：报告证据到行动闭环

- 修改 `src/report/reportModel.ts`：按当前周期、subject 和有效记录过滤；旧日期卡片不混入当前周期，未知日期单独保留为待确认数量，不伪造统计。
- 修改 `src/report/ReportPage.jsx`、`src/report/report.css` 和对应测试：报告信先于支持性统计，证据与下一步动作通过真实 `LearningReportLetter` 挂载并发出具体记录 ID；修复后的 design-token 圆角回归通过。
- 没有扩展 insight provider、Max 成本、价格、复习结果或历史删除语义；真实报告数据仍待验收。

### 7.6 L05：新设备完整性提示

- 修改 `test/new-device-recovery.test.ts` 和浏览器 driver：同数量但摘要-only／缺图片／完整性未知时提示，已确认完整时静默；导入与一次性关闭后的状态仍按账号隔离，提示可见期间才测几何位置。
- 本地存储恢复由 L02 的 fake-indexeddb 往返覆盖；真实云摘要、权益、离线、失败重试和设备仍未验收。

### 7.7 L06：三主入口与内部导航

- 统一 `src/app/routeConfig.ts` 的 `primaryTabForRoute`，由 `src/app/AppShell.jsx` 使用：chat→solve，explain/log/cards→review，账户子页→mine，admin 不高亮；保留内部 hidden route 的可达性。
- 更新 `test/app-shell-nav-a11y.test.ts`、`test/router-navigation.test.ts`、`test/router-host.test.js` 和 `test/solve-route-render.test.ts`，从行为上覆盖深链、未知路由、账户子页、admin 和三主入口；没有复制旧 tab 逻辑或重做导航视觉。

### 7.8 L07：批注局部可达性

- 修改 `src/explain/ExplainAnnotationPanel.tsx` 与 `src/explain/contextualExplain.css`：移动端批注有可见编号、`aria-controls`／反向关联、至少 46px 命中区；选中批注会定位原文标记和批注卡片，学生原文不截断、不加“左侧”方向假设。
- 浏览器 driver 现在验证真实 marker/card DOM、数学预览、编号和几何；真实键盘／读屏、200% 文字、真机仍在外部矩阵。

### 7.9 L08：夹具与矩阵证据

- 仅修正 `test/browser` 夹具的正式 CSS 加载顺序、KaTeX CSS 和必要测量时机，没有把 E8 的夹具问题扩大成生产主题改色。
- 当前真 Chrome 合成结果：`session-end-driver.ts`、`review-queue-driver.ts`、`new-device-driver.ts`、`support-surfaces-driver.ts`、`explain-context-driver.ts` 各覆盖 1280／390 × 日／夜 4/4；公式、动作、批注关联、支持页／提示可见位置和 `scrollWidth === viewport` 均通过。
- 该层是“真实组件 + 合成数据／回调 + 临时 Chrome profile”证据，不等于真实 Router 运行期、登录服务端、Storage/provider、跨标签或物理设备闭环；后者仍按第 1 节和 W14 的发布门槛列出。

### 7.10 最终本地验证与剩余边界

- 最新 `npm run verify`：933/933 测试通过；app、functions、tests、cloudflare 四套 TypeScript 检查通过；生产构建通过（Vite 8.2.2，PWA 94 个 precache 条目），只有既有大 chunk warning；`git diff --check` 通过。
- 保留 W06/W07 已验证的 Working Line、数学渲染、复习评分失败重试、SM-2 和权限边界，不因审计复现而改动。未覆盖或仅有合成证据的真实登录／权益／401／403／provider／支付、云端文字与私有图片、同账号多标签／删除墓碑／迟到同步、iOS／iPadOS／Android 相机/PWA/安全区/软键盘/读屏，不能在本地结论中升级为完成。
