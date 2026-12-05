# 2026-10-19 任务执行清单

基线 origin/main `53681159`，已 fetch 核实，用户授权 T3→T4→T5 第1–5条及 T1 文档设计。T2 所有线上动作、T5 第6条自动重画须单独授权；没有授权不执行。每项独立非 main 分支/PR，禁止 force/merge/main 推送；不创建额外 worktree，按当前 workspace 顺序实施。

先读 AGENTS、CODEX_TASKS_2026-10-19 与旧 HANDOFF A。具体实施由对应档位子 agent 负责，父调查/决定/清单/审核；不嵌套 agent。禁止 verify/npm test/全量测试/四套 typecheck 合跑/build/browser/截图；只执行任务清单点名测试、相关单项类型检查和 diffcheck。移动/重命名/抽取后搜索旧路径、函数名的测试引用并运行相关文件。日志 /tmp/studywam-t{编号}-*.log 保存真实 EXIT_CODE，失败仅定向重跑，记录首轮失败。

## T3 私问身份与数学格式

分支 `codex/t3-private-ask-persona` 从 main53681159；文件 cloudflare/api/teammates/prompt.ts、test/teammates.test.ts（必要private/request测试）、原任务文档实施记录与ROADMAP。

调查：CLASSMATE_ASKING / TEACHER_ASKING 在 prompt.ts 78–79行没有约束私问身份、称呼、上下文真实性、ask.text 数学分隔符。私问存储是 role=user/from=发起者，TeammateChat.tsx 的 message.text 统一交 DiagramText，TeammatesPage.tsx 传 renderText=MathText，故有合法分隔符即可渲染；不改无关渲染器。

决定：同学始终以同学身份代表自己与学习者提问；只能用上下文真实名字或 my friend/my classmate，不称 my student，不冒称家教。老师问同学或被问时保持老师身份，用真实名字或中性the learner称呼，避免所有权式my student，也不把老师变成同学。对过往发言、尝试和讲解的转述必须来自实际讨论，不编造学生原话或理解、也不声称未发生过的讲解；这不限制当前回合提出新尝试或解释。缺过往上下文如实说不确定；ask.text 和私问可见文本都用已支持的行内数学分隔符；保持 JSON 合法转义、已有60词长度和状态协议，身份/语言/次数/计费不变。

点名：node --experimental-strip-types --test test/teammates.test.ts test/teammate-request.test.ts test/teammate-private.test.ts；npm run typecheck:cloudflare（如新增测试类型需要再 typecheck:tests）；git diff --check。不付费调用模型。检查所有生成的classmate/teacher提示中规则，保留已有私问路由与防伪装断言。实施记录写原任务T3和ROADMAP，父 review 后一次中文commit，命令级邮箱300701595+298751352+c778km4h8z-spec@users.noreply.github.com，显式push当前非main分支，不开PR，父开。

## 后续项

T4/T5 以原 CODEX_TASKS_2026-10-19 为准，父完成局部调查后补足实施文件/边界再派活；T4完成才T5。T1采用现有codex/d1-records-design基础合最新main重写C1设计，仅文档，开PR后停止等待用户确认，不进入实现。不得因没有线上日志而停下独立离线复现；不自行查询生产。

## T4 图表失败可见性、绘图契约与联机路径

父调查：stream filter 已把失败图转成 payload-free `{alt:"",rejected:true}`；但 `projectDiagramMessage` 只在result.alt非空时留卡，`validStoredDiagrams`也要求非空，导致无alt失败图在canonical投影后消失。DiagramCard本身已能显示无alt失败文案和onRedraw按钮。RoomView真实AI消息使用DiagramText，但未传onRedraw。长标签截断其实已在str(exact=false)中实现（2026-10-17）；T5此项以回归保障为主，不重复写截断器。

实施边界：
- `shared/diagramMessage.ts`：已闭合且校验失败的图不论是否有alt都留rejected descriptor。empty-alt仅是安全失败卡，绝不把原始JSON/invalid spec存入descriptor；持久化/校验/restore往返保持卡片位置。允许rejected的alt空字符串但仍严格限制字段、位置、长度、无spec；正常spec仍按原严格校验。中止生成的未闭合pending卡仍不持久化；图数/长度上限不变。
- `shared/copy/diagram.ts` zh/en + prompt.ts老师/队友diagram段：原有plot fns/series/points能力，x唯一表达式变量、短label、避开奇点/无定义区间；没有实际diagram块不能声称“看图”。T5单变量alias放宽留后续。用户可见新文案中英走copy，尽量复用既有失败/重画copy。
- `src/multiplayer/RoomView.tsx` /必要copy：在可写open房间给失败卡提供手动重画入口，点击仅把针对该AI（用当前nameOfAi）的重画请求放进输入框并focus，保留用户已有文字及附件，不静默截断超长草稿、不自动发送/调用模型。关闭/断线/提交状态不暴露可触发的重画入口；用户检查草稿后手动发送，仍走原有say与限额。readonly/普通队友排程不扩改。新句子模板放copy，不能在组件拼用户句子。
- 核对shared/multiplayerRound finishRoomTurn/readReply → RoomCore.append原text → RoomView DiagramText，不丢合法block。已有客户端真挂载测试test/multiplayer-client可覆盖失败卡、手动草稿、合法图渲染与房间切换不会误发。
- 点名严格原任务七文件：diagram-message、diagram-reliability、diagram-prompt、diagram-kinds、diagram-flow、multiplayer-round、multiplayer-client（均.test.ts）。先新增缺alt拒绝图回归在旧实现复现，再修；canonical往返与安全失败descriptor断言放diagram-message；prompt zh/en都查；房间合法图保存可在multiplayer-round验证finish结果和客户端挂载，必要源路径审阅记录。typecheck:app、typecheck:cloudflare、diffcheck；若测试类型有必要可单独typecheck:tests，禁止扩全套。移动/改名时搜索旧引用补真实受影响文件。

本批分支从T3最终HEAD继续，独立PR写先合T3，原任务文档记录T4、ROADMAP状态；父review后一次中文提交/显式非main push，父开PR。T4不提高表达式接受范围、不加付费重画、不改配置/变量。

## T1 C1 文档设计（可并行只读调查、临时目录起草）

父已读取原 #103 设计（/tmp/studywam-d1-old-design.md，139行）与D1计划§5.0。旧方案是只迁records、额外通用账号门闩/跨库操作日志；用户已明确改为C1，必须重写其领域边界与全部函数映射，不能只替换摘要。原branch codex/d1-records-design 对应现有draft PR #103，保持一项一个PR，合最新origin/main后更新该PR标题/正文为C1方案，避免两份设计并存。

为不与T3–T5当前checkout冲突，T1子agent先只读仓库SQL/Worker、在 /tmp/studywam-t1-draft 起草，不更改git/仓库文件/ROADMAP。图表项完成后由父切到原设计分支、合main，再通知同一agent把draft写入正式docs并完成独立提交。不是新worktree。草稿阶段不算交付，不进入实现。

范围/验收：
- 逐表核对D1计划§5.0候选与真实SQL，包含触发器/索引/序列/receipts/control元数据，并逐项说明迁移/留Supabase/现有D1（learning_memories第一段）/R2字节不搬。计费、权益、付款、账号、OAuth、其他领域按用户边界留原库；源表变更触发学习retention刷新要用可重试学习侧重算，不做跨库事务。避免遗漏其它领域经书本/records调用的函数。
- 每个旧SQL函数与触发器都给出源码、调用者、读写对象、D1执行者与事务条件；学习域同库用D1.batch+条件写保障原子性，不允许CAS更新0行后后续写仍成功提交（写清guard或约束中止方案）。不能把需要同事务的record/placement/search/receipt拆开。
- 唯一业务跨库桥是识别额度：现有 reserve/authorize/record receipt/settle/release/finalize/recover 的具体代码/SQL为依据，原子耦合page与ledger的函数必须拆清学习执行fence和Supabase计费receipt，稳定operation/reservation key、未知结果恢复、同一provider receipt不重复收费/调用，冻结时允许已接收费用收尾，不新增通用跨库门闩。账号只读/删除顺序清理依旧明确。
- 原设计硬要求逐条可追踪保留：JSONB结构等价、100KiB Postgres文本语义、微秒精度/CAS快照；review保护触发器；全学习域冻结所有写入口+数据库层旧RPC闸门/旧函数浏览器写权限；上线与回滚前先排空已认领识别/R2/清理/后台任务；删除栅栏防迟到写/恢复。明确第一段学习记忆的独立开关与本段冻结关系，不私自改既有100KiB/5000/30语义。
- 批次必须有具体文件、行为、完成标准、点名测试；先离线契约/SQL对照、再接线/脚本、冻结预检、分步授权上线；用户未确认前只写设计，不实施存储层/SQL/config。
- 文档目标：重写 docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md，原D1计划§5与风险描述同步C1、原任务T1实施记录和ROADMAP待确认状态；只改docs。原SQL定义不等于线上最终状态，所有线上预检另行授权，不伪称线上核实。
- 本批不跑测试/类型/构建，只有静态源码核对与git diff --check；后续批次测试名称须检查当前真实存在，不列虚构已执行结果。记录扫描表/函数覆盖和资料缺口，不能把待确认库容量当通过。

## T5 plot 可靠性（父离线复现与实施决定）

用户暂无日志，已明确先离线。父在未改diagramSpec的基线构造结果：0.05/sqrt(n),x=[1,9]→invalid_expression；同式x变量→成功；长坐标轴标签→成功且axes.y:clipped（已有能力）；1/x,[-1,1]→成功，既有renderer会在unsafeCells断线；sqrt(x-1),[-99,1.01]→insufficient_finite_samples/insufficient_render_samples。不把这些离线原因声称是线上实际审计结果。

文件/规则：
- diagramSpec.ts表达式安全词法保留sin/cos/tan/sqrt/abs/ln/log/exp/pi/e、隐乘和既有优先级。允许同一单字母变量n/t/m/y等作为x求值；同式有x+n或n+t等两种变量仍拒绝，eval/JS/未知函数仍拒绝，绝不eval/newFunction。建议在现有greedy已知token后按单字母收集未知变量，拒绝变量集合>1；未知长单词不当作函数。保存expr原文（n），AST映射x，避免student_role证据与再次校验漂移。轴未显式命名时，只有全图变量一致才用其原名，否则x；显式轴名保留。不会对普通文字normalizeExpr作全局替换。
- 已有str截断与exact标识符拒绝逻辑保持，添加plot长axes/curve标签+id不截断回归即可，不能重复加第二套裁剪。保留forbid答案检查对裁剪前原文的检测。
- 不动diagramSampling.ts及renderer、不调低采样门槛。仅对现有finite采样不足的函数做有界domain修复：复用已有401点结果，找最长有效连续区段（单个有限端点允许向邻近无效点有界二分），细化有限/无定义边界，再对收窄domain重采样并执行原有可靠性评估；无可用区间或范围太窄仍拒绝。显式domain修复只能在其与x交集内，不能扩大。每边最多20轮二分、最多一次重采样，记录fixes，规范化spec再校验须等价。只在不足时修复，不能借裁剪让原本高频undersampled波形被“救活”；1/x用已有unsafeCells分段，回归确认不跨奇点画竖线，不无故砍掉已有合法分支。保留不支持数值/1e7/图数/计算量硬边界，并记录修复额外有界工作量。
- shared/copy/diagram.ts与老师/同学drawing规则：仍优先x，但单变量别名也支持；明确读数n=1..9等离散量用series+markers、smooth:false，不能用连续曲线冒充数据；fns+domain只用于真正连续模型并说明适用区间，不伪称把连续函数变离散数据。
- T5第6条仅成本评估/提问，未获明确授权不实现自动模型修正。失败卡的“重新画”是用户手动发送，不能偷换为后台模型调用。付费验证仍未授权。

点名原任务五文件diagram-kinds、diagram-bounds、diagram-reliability、diagram-message、diagram-prompt；另rg直接命中旧parseExpr测试test/diagram-spec.test.ts（包含y+1原拒绝与eval等安全用例），本次单变量支持必须一起更新/运行这一直接相关文件，避免重演挪动后只测新逻辑的问题；其它命中仅不同feature/几何不扩全仓。app/cloudflare单项typecheck+diffcheck；必要test类型单独运行。新数学/DOM验收不跑浏览器。新helper需要时TS且先搜旧引用。T4 PR完成后从其HEAD开独立T5分支/PR，不碰T1/T2。原任务实施记录和ROADMAP同步，报告已有实现/新增实现差异及真机/真实模型限制。
