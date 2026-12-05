# F10 / T2 复习卡片体验升级

2026-10-13。只执行交接文档 T2；以实际远端 main `816533e` 为基线，已 fetch 并确认包含 `395b20b` 与七项交接文档。已完整读取 AGENTS、ROADMAP、交接冲突规则、REVIEW_FLOW_PLAN、MOTION_PLAN、V2 DESIGN_SYSTEM。仓库没有适用于本任务的额外开发技能；教学技能不是代码实施工作流。不修改 ROADMAP，不实施其他六项。

## 第 0 批：现状与决定

- 队列由 `reviewQueue.ts` 合并错题与卡片。`reviewController.ts` 保持评分忙锁、持久化成功后推进、失败原项重试、刷新恢复核对与账号边界。
- `useFlashcardActions.updateCardReview` 是现有卡片评分入口；SM-2 正本 `src/study/sm2.ts`，旧界面有 5 / 3 / 0。不改算法、字段或同步规则。P6 selfClaim 不参与评分。
- 错题继续 `useReviewRuntime.startReviewWrong` → `solve.openForRedo`，原图、回忆草稿、Explain 与恢复均沿用现有流程。
- 历史通过当前账号 historySessions 与错题 historySessionId 关联。卡片旧生成结果没有来源 ID，不能按标题/正文猜来源。
- 自行决定：会映射现有 3、不会映射 0，理由：二选一只声明能回忆起，不能额外断言毫不费力；与旧界面相同分数的全部 SM-2 字段做对照。
- 自行决定：新体验用 `VITE_REVIEW_CARDS_ENABLED=true` 严格显式开启，缺失/false 关闭；仅本地验收开启，不改生产配置。关闭时保持旧渲染与评分。
- 自行决定：原对话在只读面板打开并定位真实消息，关闭回到本张卡；理由：不会覆盖当前重做草稿，不自动模型请求、不自动评分。
- 自行决定：旧卡片缺来源时只解释真实复习时间，不补写或猜旧数据。新生成卡片只保留提交时真实错题 ID，跨多道素材时不谎称某一张对应某一道。

## 批次与门槛

1. 第 1 批：先提交共享纯逻辑和契约测试，供 T4 参考。
2. 第 2 批：默认关闭的一屏卡片、原因、二选一、原对话只读回跳、触控滑动、来源与旧入口统一；SM-2 对照、交互测试；完整应用 1280 / 390 × 日夜 × 中英截图；失败重试/重复点击/连续卡片/删除来源/reduced-motion/错题 Redo/开关关闭回归；独立复核并修复。

自行决定：把原拟定的界面批与验收批合成第 2 批再提交，理由：它们是同一体验，先完成截图和独立复核再交付可审核结果，避免只为额外批次重复空跑。

每批 `npm run verify` 真实退出 0、`git diff --check` 后中文提交。只推本任务 codex 分支并开一个 draft PR。不部署、不合并、不操作线上 SQL、生产开关/密钥、新 R2 桶、付费模型或搜索。不需要数据库迁移。

## 共享接口（T2 拥有，T4 只参考复用）

`shared/reviewCard.ts` 无浏览器、网络、存储、i18n 依赖：

- `ReviewCardPhase = recalling | revealed | scored`。
- `transitionReviewCard(phase, {type: reveal} | {type: saved, choice})`；只有揭晓后且已持久化的学生选择能进入 scored。保存失败不发送 saved。
- `reviewCardFields(card, phase)` 只在揭晓后提供 back，并返回 canReveal / canScore。
- `reviewCardQuality(know | again)` → 3 / 0，宿主继续走各自既有保存门禁。
- `selectReviewCardReason(facts)` 返回 kind 与参数：stuck > break > source > overdue > scheduled/new。输入必须来自当前账号真实记录；不是模型诊断，不能伪造上次复习时间。
- `reviewCardSwipe(dx,dy,elapsedMs)`：右滑 know / 左滑 again，64px、水平占优、1秒以内，竖向阅读不评分。

前端文案集中 copy；T4 可依 reason kind 用自己的双语 copy。T6 复用 ReviewRecallCard，不另写一套。

`reviewCardReasonText(reason, locale, phase = recalling)` 在回忆中只显示存在卡点的事实，揭晓后才显示卡点原文（卡点可能包含答案）。T4 可直接传自己的 phase 复用；不改变共享纯逻辑接口。

## 实施记录

### 第 1 批

- 新增共享状态机、字段披露、保守评分映射、原因优先级与水平滑动纯函数，4 项契约测试；双语原因 copy 可由 T4 直接按 locale 使用。
- 共享提交用从同一 main 建立的临时独立 worktree 只放本批四个文件验证，避免并行实施中的 UI 干扰证据。`npm run verify` 真实退出 0：2382 → 2386 项，四套类型检查、生产构建通过；`git diff --check` 通过。构建只用 `example.invalid` / 合成 publishable 字符串，未连接生产。
- 初次主工作树验证测试 2386/2386 通过，但碰到同任务并行编写中的来源解析器 TypeScript 类型错误，真实退出 1；已修复并由上述独立工作树重新完成本批验证，不把失败算通过。依赖安装首次因默认 npm cache 不可写失败，改 `/tmp/t2-npm-cache` 后 npm ci 退出 0，未改 lockfile。
- 无迁移、SM-2/存储更改或发布；接口已固定，后续前端只依赖它，T4 以该文件为准。

### 第 2 批

- 一屏卡片替换开启时的评分呈现；二选一复用原 `updateCardReview` 与队列控制器，保存成功才进入 scored/推进，失败留在已揭晓卡片重试；旧书本卡片页改为统一复习入口。关闭开关保留原翻面与 5 / 3 / 0 三评分。
- 新生成卡片只增加可选来源元数据（不改 SM-2 算法/字段）：服务端已有 source_id、生成 created_at；同一生成页面在提交时捕获首个真实素材已有的 historySessionId / evidenceMessageId / revision。它是素材关联，不是逐卡 AI 归因；生成页面刷新后没有捕获快照时，只保留真实编号与生成时间，不补猜具体原消息。
- 自行决定：来源文案明确“关联素材”，生成后的新 Redo 对话不可冒充原始来源；已有原对话按固定消息与版本定位，版本变更/删除/概要/未关联分别说明。当前关联素材被编辑后不再把新卡点当作生成时卡点。理由：旧结构没有逐卡归因，不能让解释随后来编辑漂移。
- 原对话只读弹层复用转录、公式、图卡和本地图片，不恢复活跃会话、不触发模型或评分；精确旧轮展开/高亮、焦点返回与账号卸载保留。图片异步加载先保持目标锚点，学生开始滚动/键盘阅读后停止自动定位。
- 左滑不会 / 右滑会保留按钮；只接受揭晓后的主 touch/pen 水平手势；竖向阅读及时取消，两种运动偏好行为一致。拖动只写 transform、松手短归位，答案只淡入；减少动态效果时没有位移、transition 或动画，无新增动画库/定时循环。不改手机抽屉、Dock、安全区或 standalone。
- 新增 31 项测试（本任务总增 35）：来源 ID/版本/时间与账号边界、损坏旧历史、安全披露、状态/保存失败/忙锁、整轮 SM-2 全字段与旧 3/0 对照。全量 `npm run verify` 实际退出 0，2386 → 2417 项，四套类型检查与构建通过；`git diff --check` 通过。默认 npm 缓存安装问题已在第 1 批记录。源码过程中发现的 rAF callback 类型错误已修复，未将中途类型失败当作通过。
- 独立复核发现并修复：来源随后续 Redo/编辑漂移、图片加载后锚点漂移、reduced-motion 竖向取消差异；修后独立专项 31/31 通过，未发现剩余直接漏洞。浏览器首次精确定位失败和真实图片误报缺失均保留失败报告并修复，再运行最终完整应用验收。
- 最终浏览器结果、截图数量与复现命令见 `docs/verification/t2/README.md`、`browser-results.json`。不把浏览器模拟当作真机性能保证；实际 iOS/Android/PWA 的触控、系统字号与图片交互仍需真机验收。
- 本任务没有 SQL、数据库迁移、服务端改动、生产开关/密钥操作、R2 桶、付费模型/搜索、部署或 main 推送。draft PR #7：共享接口提交 `1cb6423` 已先推送，第 2 批通过验证后推送同一任务分支并更新 PR。
