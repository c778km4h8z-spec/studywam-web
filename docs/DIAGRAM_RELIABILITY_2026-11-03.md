# 2026-11-03 示意图失败修复

基线：远端 main `fd3391e6cf9468b85e579f9be4d8fbb8a0af8c00`，树 `2d2d177d765ac01037e95414efd17bfe91824c71`。

## 调查与目标

用户截图：足球向上运动、重力和空气阻力均向下，图卡已退化为 rejected + alt。截图没有原始描述，不能据此断定具体错误字段。代码可复现：缺省 role、数字字符串、简单字段别名或内层 JSON 围栏导致整图拒绝；repairSystem 没给 force 等类型完整数据结构，失败后永久丢弃描述。两条同向力在现有绘图中还会重叠。

本批不改数据库、生产开关、密钥，不执行真实付费模型调用。用离线替身验证生成、流式处理、持久化和实际 React 图卡。

## 任务与归属

| 批次 | 执行者 | 文件 | 行为与验收 |
| --- | --- | --- | --- |
| A 格式兼容与明确受力文字恢复 | Codex 子 agent | shared/diagramSpec.ts、shared/diagramCompatibility.ts（新增）、shared/copy/diagramRecovery.ts（如需）、test/diagram-compatibility.test.ts（新增） | 先做无歧义的格式转换，再走原有完整校验；未知方向、非法数字、矛盾字段、超限、不可执行标记仍拒绝。允许仅对截图这种完整且明确的球体上升、重力/空气阻力共同向下的旧 rejected alt 做确定性恢复；不根据一般散文猜图，不添加不存在的力或数值。所有恢复仍通过原有 student/forbid 检查。 |
| B 服务端修复请求 | Codex 子 agent | cloudflare/api/ai/diagramRepair.ts、test/diagram-repair-provider.test.ts | 为十种图给完整且可校验的结构样例和限制，强制 JSON object 输出；保留原有一次修复、取消、时限、原文数据隔离、Gateway 和累计用量规则。新增受力图 JSON/SSE/有工具收集路径回归。 |
| C 图卡回归与同向力排版 | 主 agent 调查后子 agent 实现 | src/ui/diagramScene.ts、test/diagram-scene.test.ts、test/diagram-card-fallback.test.ts、相关新测试 | 重力与阻力同向时两条箭头与标注均可分辨，始终保留正确方向和原有起点含义；旧失败卡片重新打开可从明确 alt 恢复，不改历史白名单与数据格式。 |

各批互不改对方文件；独立目录从同一精确树基线工作。GitHub 通过连接器发布变更树，禁止推送本地重建历史。主 agent 审核 diff、定向测试和 merge-tree，再创建并 squash 合并 PR。

## 验证范围

A：node --experimental-strip-types --test test/diagram-compatibility.test.ts test/diagram-spec.test.ts test/diagram-kinds.test.ts test/diagram-bounds.test.ts test/diagram-forbid.test.ts test/diagram-message.test.ts test/diagram-repair.test.ts。

B：node --experimental-strip-types --test test/diagram-repair-provider.test.ts test/diagram-repair.test.ts test/diagram-flow.test.ts test/diagram-delimiters.test.ts test/diagram-nested-stream.test.ts。

C 与整合：diagram-card-fallback、diagram-scene、on-demand-diagrams-api、on-demand-diagrams-history、explain-initial-diagrams、teammate-diagrams、quoted-reply-diagram、teaching-reply-chat-equivalence、i18n-copy、i18n-cjk-ratchet，以及前述 A/B 测试；typecheck:app、typecheck:cloudflare、typecheck:tests、git diff --check。按实际引用扩充定向用例，不运行完整 verify、全部测试、生产构建或浏览器驱动。

## 实施记录

### 用户补充要求：所有类型自然显示

2026-11-03 用户明确要求以后所有图自然显示。统一修复作用于全部十种图，旧足球描述恢复只处理历史遗留信息。新增 D 批完整矩阵：用真实请求 handler 分别走 JSON 与 SSE，为十种图各制造结构错误并自动修复；再验证十种图在持久化、重开和实际 React 图卡中均是 SVG 的完成状态。只需格式修正的图无需再次调用模型。不把错误或不确定事实硬画成另一种图。

| 批次 | 执行者 | 文件与验收 |
| --- | --- | --- |
| D 全类型链路验收 | Codex 子 agent | 新增 test/diagram-all-types.test.ts：十种图各自的 handler JSON/SSE 修复、canonical persistence roundtrip、真实 DiagramText/DiagramCard SVG、宽窄画布与无错误占位；补全十类格式兼容用例。如矩阵发现真实产品问题先回报主 agent 决定修复归属。 |

D 指定验证：新矩阵、diagram-repair-provider、diagram-spec、diagram-kinds、diagram-flow、diagram-recovery-card；typecheck:tests。禁止完整 verify、全部测试、构建、浏览器或真实模型调用。

D 实施记录：新增 `test/diagram-all-types.test.ts`，22 个用例覆盖 10 类型 × JSON/SSE 的 20 条真实 handler 自动修复路径、10 类无需模型的格式兼容、10 类持久化重开后的实际 React SVG 图卡和 30 个宽度场景。每类使用独立内容（受力使用水平运动小车，非足球特判），保留函数表达式、区间、受力方向、边关系、层级、时序、集合、表格或形状的语义断言。修复前的错误原始描述不会跨流分片泄漏到前端。子任务指定六份测试80/80；主 agent 重新运行新增矩阵22/22及tests类型检查通过。既有358项与新增22项无重复，共 **380 项**；未发现需要额外修改产品代码的问题。用户的全类型自然显示要求同时写入 AGENTS.md 不可回归约束。

2026-11-03（Codex 主 agent 调查、三项子任务实现、主 agent 审核整合）：

- 格式兼容在原 validator 入口统一处理，覆盖流式、普通返回、旧记录与图卡。只转换声明字段；明确上下左右可转角度，angle 别名必须有度单位或 °/deg 后缀。数值 direction、无单位 angle、弧度、矛盾字段和未知版本保持拒绝，不静默画错。
- 旧 rejected 记录仅对完整、明确的中英文上升球体说明恢复受力图。保留原 alt，明确“不按比例”“仅示方向，不示大小”；不从一般、否定、矛盾或添加其它力的散文猜图。实际 React 图卡与持久化重开回归通过。
- 自动修复给十种图完整合法结构，要求 JSON object 输出；一次尝试、8 秒上限、取消、Gateway 和累计用量保持原规则。真实 handler 的 JSON / SSE / 带工具收集路径均检查正确的两力向下、运动向上和原文位置。
- 相同原点、近同向的力错开短距离平行线，保留真实原点及无箭头虚线引线、原角度和原长度；标签分列、备注换行。单力及反向力保持原几何；220/320/460 宽度、六条近同向力均有几何与边界回归。
- 整合发现并修复两项回归：原本允许缺省 role 的图不增加多余 correction 日志；方向词集中到双语 copy 模块，未放宽中文基线、未改原测试断言。

核心整合验证：25 份定向测试 **358/358**，随后新增 D 矩阵 **22/22**，总计26份、380项；`typecheck:app`、`typecheck:cloudflare`、`typecheck:tests` 和 `git diff --check` 均通过。定向范围为 `test/diagram-*.test.ts` 及 on-demand-diagrams-api / on-demand-diagrams-history / explain-initial-diagrams / teammate-diagrams / quoted-reply-diagram / teaching-reply-chat-equivalence / i18n-copy / i18n-cjk-ratchet。未运行完整 verify、全量测试、生产构建、浏览器驱动、iPad 真机或真实付费模型调用；离线模型替身验证协议与确定性恢复，不把它当作未知模型输出的零失败保证。

没有取得截图该次原始 JSON 或日志，不能确定当次具体错误字段。恢复旧散文范围刻意收窄；不同原点的箭头碰撞不在本批范围。

发布记录：PR #323 已 squash 合并为 main `e65fe0c87614267a5e80c1a4b3d01628c6c153fd`，合并树与审核树 `0b7f1478cd7fb34c4ee7eb48862f0fdb442d30d5` 完全一致。GitHub 的 `Workers Builds: studywam-candidate` 检查确认自动构建与部署成功：Build `9cafa59a-97a0-4299-9b34-b2bc00a5fd68`，Worker `1885c143-94a4-4aa3-b386-4cef6280aa4c`，完成时间 **2026-11-03 09:47:22 台北**。未手动部署、未改变生产变量；未进行登录态真实模型或 iPad 真机验证。网页刷新加载新前端后，旧明确失败记录可重开恢复。

安卓影响：服务端修复随网页自动部署；前端图卡恢复与排版在安卓下次打包生效。本轮不修改登录、权限、存储、CSP、外部脚本或安卓更新配置。
