# #110 剩余项实施清单

2026-10-19（台北），用户明确要求按 #110 完成 F1、F2、F3 第2–3步、F6。基线 origin/main `fe9a5d66`，#111队友身份、#112测试watchdog、#113错误代码已合并，不重复做F3第1步/F5；F4未授权，不做。#110文档尚未合并，原文按原样带入本分支，见 CODEX_FIXES_2026-10-19.md。

按 AGENTS 分工：父调查/决定/清单/审核，实施交中档agent；每项一个PR，顺序复用当前workspace，不创建额外worktree、不嵌套agent。当前分支先F1。后续从上一项HEAD建新分支，PR写依赖；不等用户逐次合并再继续。

## F1 — codex/f1-body-text-scale

文件：theme.css、paper-solve.css、msc-theme.css、paper-polish.css、explain/paperExplain.css、teammates/teammates.css，必要相关聊天/书本/联机样式；test/design-tokens.test.ts、test/appearance.test.ts、新增test/body-text-scale.test.ts。

- 按原清单定义--text-scale 1/.92/1.15和body-min=15px*scale。只改阅读正文，题干/回答/聊天气泡/讲题原题与批注/队友消息和流式preview/联机消息/书本对话。字号及固定像素行高同比例，单位行高自然跟随不再额外乘倍数。按钮、标签、导航、标题、元数据不放大；输入框保留移动端最小16px防iOS缩放，不擅自扩范围。
- 检查实际选择器覆盖与样式导入顺序，特别做题页队友是否被后加载paper规则覆盖；实施记录列路径/选择器及继承关系。不要重复乘两次scale。
- 扩展字号地板测试正确解析calc(value * var(--text-scale))及font shorthand，按.92检查，不允许靠calc逃过现有<12px检测；保持已有设计约束断言。测试除正向还应覆盖小于12px的缩放值能被拒绝，避免仅对生产源码自证。
- 点名测试：design-tokens、appearance、body-text-scale。先rg/grep搜改动样式路径/选择器/旧body-min定义的测试引用，将真实受影响测试报父后加入范围；不顺手扩全仓。typecheck:app及必要typecheck:tests，diffcheck。

## F2 — 后续codex/f2-image-only-queue

文件：TeammateChat.tsx、新增独立TS排队模块、相关copy，必要其它图片入口窄修。先读TeammateChat的run/follow/handToServer/queue整个闭环及最新#111身份规则。

- 队列保存文字+完整压缩图（沿用已准备图片引用/对象），只发图可入队，hasUnreadyDraftImages拦截准备/失败图。入队之后当前输入框文字/图清空，同一批附件不得重复发。
- 当前发言结束让新轮带上排队图片；停止、未送达失败、取消队列完整退回文字及图，不覆盖用户后来输入，合并不静默截断/丢图（必要保留待恢复队列，不违反4张上限）。不要在已送达后再次退回造成重复。
- 回退容量决定：可以在草稿中完整显示合并后的所有图片/文字，暂时超过单次发送上限也不截断；但必须在run/queue入口、写历史之前检查实际图片数及文字长度，超出时保留整份草稿并清楚提示先减少内容。正常选图仍按原上限，不扩大任何实际发送额度。这样停止/撤回时不会覆盖或丢掉用户后来加的图片。queued payload被消费后到delivered前失败才退回一次。
- 切账号/会话/卸载旧timer或run不能把旧图片发往新scope；图片队列不得持久化token或改变模型身份/计费。继续保留server/browser回退、stop/recovery、remember以及#111角色规则。
- 查另外四个入口只发图：HomeComposer/SolvePage、useChatThread、ProblemEditorBar、私聊（真人给队友的私聊与只读队友间私聊区分）。不支持的窄修并记录。
- 适合纯函数抽队列合并/提取/回退，必须语义测试覆盖只图、图文、停止/失败回退、后来又加图的容量边界、未就绪不入队；必要真实挂载用例。点名teammates.test.ts、teammate-mention-picker.test.ts、新队列测试；有重构按用户新要求搜旧函数/路径引用测试并运行受影响文件，报告名单。app/tests类型检查、i18n改动才加两项i18n，diffcheck。

## F3 第2–3步

父已通过异步问题请求真实失败日志。没有日志不得编造线上根因或执行wrangler tail/生产读写。用户提供后由父关联原因，缺日志明确记外部待补，但独立核对继续。

- 官方文档已读：Cloudflare Queues平台限制 https://developers.cloudflare.com/queues/platform/limits/ （来源官方仓库production/src/content/docs/queues/platform/limits.mdx，内容保存在/tmp/studywam-cloudflare-queues-limits.mdx）。consumer wall clock=15分钟，CPU默认30秒、可配5分钟，等待I/O不算CPU。
- 当前ROUND_STEP_WAIT_MS=13分钟，任务budget12分钟，wrangler max_batch_size=1，consumer Promise.all处理，不是串行累加，因此不能声称13分钟本身超15分钟。须审status/submit阻塞上界与runRoundStep各路径；按实际证据决定是否需要分段等待，不能仅为写代码改成不必要轮询。
- 补充调查决定：官方 Workers limits 明确单个subrequest没有固定时限；现有waitFor仅在await status返回后检查时钟，submit也无等待上限，故“13分钟”不是挂起I/O下的实际界限。F3第3步收口为短轮询时间片（默认30秒）、每次服务调用最多10秒且不超剩余时间片；任务自身12分钟执行预算不变。超时/暂时服务失败后保存同一round/step/jobId并延后重新排队，不能把未确认的提交误判为任务失败，不能重新付费生成。实际模型已落盘的失败response仍按原逻辑结束，401/403/402等明确业务拒绝不无限重试；网络或HTTP5xx的status查询失败可返回null继续，不伪造成功。
- CAS冲突不盲目新增排队：胜者负责推进/排队，抛错时consumer不ack并retry，维护也有恢复；额外loser排队会重复轮询。用离线用例证明这条职责，不改变已有冲突语义。测试补齐reply和private ask跨时间片复用jobId、未完成null与busy的再排队、挂起submit/status及时返回、临时错误与已完成失败的区分。
- 本次上传的pr108-build-fail.log是构建前段1690行，最后第247项通过，没有not ok/构建退出信息；不能据此确定构建失败原因，也不能充作F3第2步线上请求日志。#112测试停滞诊断已在主线，不重复做。
- 逐条检查reply、private ask、waiting_for_previous、waitFor null、CAS冲突/重试/停止/过期路径有没有可靠再排队；跨invocation重复submit必须复用同jobId，不重复收费。必要修复要附确定触发条件及离线测试，不改wrangler/变量/生产资源。
- 点名teammate-round-steps、teammate-round-runner、teammate-round-service、teammate-server-round-client、i18n-copy；必要新增超时/调度回归，app/cloudflare/tests受影响类型检查，diffcheck。未有新日志不得宣布实际线上故障已定位。

## F6 — 后续codex/f6-chat-footer-clearance

文件：teammates.css、TeammateChat.tsx、src/ui/useFollowLog.ts、JumpToLatestButton及实际相关布局，test/follow-log.test.ts，必要小型挂载/布局源码契约测试。

- 调查footer/action行和log-wrap在flex内实际收缩，消息列表min-height/overflow/padding及jump按钮absolute位置。底部操作区在正常文档流，最后一条完整可滚入视野；jump按钮若覆盖正文须独立占位或在正文区域留出有依据空间，不能盲加巨大padding。
- footer/附件/排队行/安全区/输入框高度变化且原本following时继续贴底；用户上翻或跳到旧@消息时保持位置，不强拉回。ResizeObserver不能创建滚动振荡，要释放观察器；如果扩hook API保留其它入口兼容。
- 已查footer/quick本身均在文档流，真正浮层是全局.msc-jump-to-latest（absolute，bottom10px，42px高）；队友/联机log-wrap沿用它，可能遮消息。优先对该log-wrap内按钮改为独立正常流位置/保留确定高度，不改其它页面按钮。若hook需观察footer，增加可选layout ref并保持旧调用兼容；观察实际footer高度与scroller大小，必要用上次clientHeight区分布局变高引起的scroll与用户上翻，避免footer先触发scroll把following错误置false。补先scroll后ResizeObserver、只ResizeObserver两种顺序、用户上翻、观察器清理/重挂载等离线用例，不跑真实浏览器。
- 点名follow-log.test.ts、teammate-mention-picker.test.ts、design-tokens.test.ts、F2真实挂载teammate-image-queue-ui.test.ts及新增必要用例，按搜useFollowLog等真实引用确认受影响测试；app/tests检查、diffcheck。原清单的multiplayer-follow.test.ts在当前仓库不存在，实际联机挂载/跟随若新增可用新TS测试，不伪称旧文件已跑。手机/iPad键盘/安全区和慢加载图/数学公式留真机，不跑浏览器或截图。

## 所有批次交付

用户调用#110清单并明确要求今后移动代码查旧引用测试，授权本次点名测试。禁止verify/npm test/全部test/合并typecheck/build/browser/截图/生产读写/迁移/wrangler/付费模型；失败只重跑受影响文件，别扫全套。所有输出写/tmp/studywam-f{编号}-*.log并保留真实EXIT_CODE，报告通过/失败/跳过。完整测试仍交Cloudflare构建。

每项在原CODEX_FIXES_2026-10-19.md相应实施记录加对应节，ROADMAP现在在哪更新；新增父执行清单只在F1提交，后续不更改无关段。中文一次提交不署名，命令级email 300701595+298751352+c778km4h8z-spec@users.noreply.github.com，只push显式HEAD到非main，无force、不merge、不部署、子agent不开PR。父审核关键逻辑/实际CSS/旧引用测试与日志、merge-tree后开PR并附artifact。
