# 做题与全部聊天：选图即预上传

用户 2026-10-18 确认范围为全部聊天和做题入口。联机单独第一批见 IMAGE_PREUPLOAD_CODEX；本批在第一批提交之后顺序实现，一个子任务一个 PR，不嵌套代理。

## 调查与决定

- 做题首页/后续追问、普通聊天、队友（含做题页队友）和讲题均已有本地压缩；图片通过 base64 随学习请求发送。保留原始图片和 canonical 历史，预上传引用只作传输优化。
- `studyApi.ts` 的图片请求可能走 durable 或 imageReplyJob；现有 P4 `study_attachment` 复用只给已云备份图片、且受 STUDY_IMAGE_REUSE_ENABLED 与套餐控制，不能冒充它来给免费用户预上传。
- 队友服务器回合单独走 `serverRound.ts`，提交图片在 `teammate-rounds.ts` 校验和复制到该回合的 R2 对象；同样需支持预上传引用。
- 复用已绑定的 R2_CONVERSATIONS，不改 wrangler、生产变量、SQL、套餐或模型。临时输入不是云备份：所有具有 canUploadImages 权限的账号均可使用；不把图片加入 P4 历史或扩大云备份权益。
- 图片只传到本服务临时存储，不预先调用模型、不提前扣额度。模型实际分析依旧发生在发送之后。

## 服务端

新增独立 `cloudflare/api/ai/studyImageDrafts.ts`（可拆 storage/handler），共享 TS 契约 `shared/studyImageDraft.ts`，中英文错误 `shared/copy/studyImageDraft.ts`。

1. 接入现有 `/api/conversations?draftImage=<uuid>` 的 PUT 分支：在 conversations.ts 验证用户之后、conversationAccess 云备份权限之前分流到独立模块。不添加路由或更改已有方法列表。请求为压缩图片二进制；客户端生成 UUID，sha256 请求头/响应；服务端独立验证严格UUID、类型(jpeg/png/webp/gif)、非空、<=1.5MB、实际hash、内容长度/流式上限，不能信客户端账户ID/对象路径。可幂等上传同一ID相同内容，拒绝同ID不同内容。
2. 存储 key 在已认证用户前缀 `${ownerId}/study-image-drafts/${id}`。metadata 包含 account_id/hash/类型/长度/expires_at，寿命24小时，校验 put/head 确认，失败不宣称上传成功。有效身份和 canUploadImages 权限沿用现有 accountCanUploadImages / requireVerifiedUser 规则；不是 Pro 图片备份特权。使用可注入依赖便于未来测试，现不新增测试。
3. 新 source `study_draft` 包含 id、media_type、size、sha256；服务端按已认证用户推导key，检查原图metadata/bytes/hash/过期/类型/数量与总展开5.5MB，按原序展开成普通 base64。不得接受URL/任意R2key，不得把此类型直接发模型。
4. study-reply-submit 现有 resolveImages 在“重连已有同账号任务”之后、任何新任务/扣费之前调用新resolver，再调用原 P4 resolver。直接 ask-claude 在身份确定之后、normalizeStudyMessages/统计/计费之前解析同样引用（原生 study-answer.js 兼容入口的窄改允许）。队友round提交在validRoundImages前解析图片引用；完成后仍保存原来完整图片，不依赖草稿未来存活。不得破坏已存在任务重连及停止/幂等身份。
5. 定时清理接 jobs/scheduled.ts，独立task失败不挡其它维护。使用可排序的到期索引（单独 `_study-image-draft-expiry/<expiry>/<owner>/<id>`），先登记再存图，失败记录可回收；cron有界分页，先图后marker删除，失败保留marker可重试；读引用即时拒绝过期不依赖cron。索引比图长寿是可接受的，账号注销仍由owner前缀删除图，索引后续回收。不要扫描整个bucket或加新生产设置。必要时为索引登记/读取写确认，避免丢失清理入口。到期marker不能删除后续重写的不同版本；同ID幂等不延长原到期时间。

## 客户端

新增 `src/images/studyImagePreupload.ts` 管理在途/确认元数据与状态（不持久化token/新图片副本）；新增小型 hook/组件与copy/CSS。只在草稿预览启用，不自动上传历史图片或只读展示。

1. 入口：`src/solve/HomeComposer.tsx` 首页图片；`src/solve/conversationParts.tsx` ChatComposer 的追问/普通聊天预览；`src/teammates/TeammateChat.tsx` 草稿预览；`src/explain/ProblemEditorBar.tsx` 题图。可给共用 ImagePreviewStrip 加显式 opt-in 属性，例如 prepareUploads。组件只桥接身份/状态，实逻辑独立。可使用 useAuth/useEntitlement 获取账号/最新token及刷新函数，但不在manager隐式读取新账号token。
2. 挂载草稿即发起预上传，图片旁显示 uploading / ready / failed + 明确重试，保持文字输入可用。压缩仍在原来选图时进行，不伪称上传已完成，不要求逐字节百分比。失败保留图片文字，可重试或移除。中英文案在专用copy，styles用token。
3. 按 owner+内容hash 缓存已确认引用、共享在途Promise；缓存有界且寿命不超过server expiry，失效时重传原图。保留canonical base64和本地blob，所有源消息/ID/历史/后台恢复hash都保持原样；只在真正请求的传输副本替换。没有预上传的历史/恢复图片仍可走现有inline兼容路径。
4. `src/ai/studyApi.ts` 在统一readStudyApiJson发送边界仅处理 ask-claude/study-reply-submit（含/netlify路径）；不改其它JSON请求。参考现有attachmentReferences，先完成/复用正在预上传的那批图片，再替换为study_draft，没参与过预上传的图保留inline。signal abort 必须阻止继续提交，刷新token必须检查仍属原owner；预上传失败不要吞成ready或绕过权限。现有P4重写不得覆盖新引用。canonical admission、dedup和recovery继续看到原始inline数据。
5. `src/teammates/serverRound.ts` 的body.images同样只做传输副本替换；发生预上传错误要有可理解的错误/重试并保留原回合行为，不自动生成第二次。旧server明确不支持预上传时可保留inline兼容并显示“发送时上传”，服务不可用/权限失败不能当作成功。无需新客户端生产开关。
6. 删除/切题/切房/账号/卸载后旧回调不改变新草稿/错误，不使用新账号凭证；StrictMode与重新渲染不重复上传。发送过程中预览卸载不应取消已被该次请求接管的上传。禁止有意把已删除附件发出。请求取消、确认失败、过期后的用户重试都应保留原始字节和生成身份；已成功任务重连不能被草稿过期阻断。

## 本批检查与提交

补充调查：做题首页还支持 batch_check，`src/ai/studyApi.ts` 的 `/api/batch-check-submit` 也应做传输副本替换；原 `cloudflare/compat/batch-check-submit.js` 在验证身份后、validateBatchCheckMessages 前增加可注入的 resolveImages 窄适配参数，由 native async-jobs.ts 注入新 resolver。默认参数原样返回，旧compat合约不变，不新增业务JS。做题重做图片草稿还包括 `src/solve/RedoPreparation.tsx` 的可编辑附件（只读题图不自动上传）。

新增草稿组件若要使用身份，可在 `src/auth/AuthContext.tsx` 新增只读 `useOptionalAuth`，保持既有useAuth强制provider行为；纯UI在无provider环境不自动上传，不引发渲染错误。真实应用有provider时按token user.id隔离。不要让所有历史ImagePreviewStrip默认开启。

开发者指令优先于仓库默认测试规则：用户未要求测试，**不添加或运行测试**。只运行 `npm run typecheck:app`、`npm run typecheck:tests`、`npm run typecheck:cloudflare` 和 `git diff --check`。不跑verify/npm test/全量typecheck/build/浏览器/截图/线上读写/付费调用。记录各命令退出码，不宣称功能已测试。已知现有测试可能需未来按新行为更新，不能删断言/改baseline掩盖问题。

本文件追加实施记录，更新ROADMAP现在在哪（#104/#105已合并，部署状态未核实）。记录真实差异和静态检查，手机/iPad选图、网络慢/失败/切账号/删除/图片问答效果留真机。一次中文提交不署名，命令级email `300701595+298751352+c778km4h8z-spec@users.noreply.github.com`。从第一批提交后新建 `codex/study-image-preupload`，只推该非main分支，不开PR不merge不部署。父审核后开PR，描述先合第一批。


## 实施记录（2026-10-18，`codex/study-image-preupload`）

- 基于第一批 `b30a0cee`（PR #106），依赖先合 #106。#104 / #105 已合并；未查询生产或 Worker 版本，部署状态未核实。
- 服务端增加独立 TypeScript 草稿协议、上传与解析模块，复用 `PUT /api/conversations?draftImage=<uuid>`。鉴权后、P4 云备份权限前分流；沿用账号图片权限，不改套餐。二进制流式上限 1.5 MB，校验 UUID、MIME、非空、实际 SHA-256；owner 下对象路径由服务端生成。先写并确认到期索引，图片用 R2 conditional create，head 确认胜出内容及原始 expiry，同 ID 不覆盖、不续期。
- 临时图片 24 小时有效；resolver 校验 owner / metadata / 类型 / 长度 / 实际 hash / 过期，保留图片次序并展开成普通 base64，完整展开预算 5.5 MB。未增加全历史图片数量限制，沿用各入口原有数量规则。cron 独立任务每次最多两页、每页 100 个到期 marker，先图后 marker 删除，失败保留 marker；不同 expiry 的旧 marker 不删除新版本。无全桶扫描、SQL、路由计数或生产变量变更。
- 新引用解析覆盖 study-reply-submit、直接 ask-claude、batch-check-submit、队友服务器回合。study submit 的已有同账号 job 重连仍早于解析；新任务/计费前完成解析。队友复制完整原图到原回合存储，后续执行不依赖临时图片寿命。
- 客户端覆盖：普通聊天；做题首页与图片识题/拆题、后续追问；重做可编辑题图与补充附件（只读题图不开启）；批量找错题同入口；队友群聊和做题页队友（服务器与浏览器回退）；讲题题图与后续检查/修订。草稿预览通过显式 opt-in 开启；只有本次选图完成的原 compressed 对象登记为新草稿；历史/恢复图片不因进入可编辑预览而自动上传，继续兼容 inline。无 AuthProvider 的纯 UI 使用 optional auth，不上传、不引发渲染异常。
- 本地 File 选择即创建 objectURL 缩略图，以明确 `preparation` metadata 表示本地临时条目。压缩与网络上传期间缩略图模糊并居中转圈，完成后清晰，保留文字输入；失败可逐张重试/删除。共享 hook 按实际草稿、owner / scope / generation 管理资源和实时容量，预览折叠/切 tab 不取消仍在草稿内的压缩；实际删除、成功替换、切账号/上下文和 hook 卸载释放资源。临时条目不得发送，两个 reviewDraft 持久投影仅保留完整压缩图。
- 预上传 manager 按 owner + 内容 hash 共享在途 Promise 和有界确认元数据；原 compressed image 对象另以 WeakMap 登记准备状态。发送入口在写学生消息、清空草稿、创建回合之前阻止本地或网络未就绪图片，失败后附件/文字及重试入口仍在。保留 canonical base64 / blob / 消息 ID / 原始恢复输入，只有 studyApi JSON 边界和 serverRound 的传输副本替换为 `study_draft`。P4 `study_attachment` 重写保留原 study-reply-submit 适用范围。401 刷新检查原 owner；旧草稿不使用新账号凭证。
- 必要扩展：durable job 原 `request_hash` 直接包含传输图片形状，初次 draft 与过期后 inline 会不一致。现仅把图片投影为实际内容 SHA-256 / media_type / size，文字、消息次序和全部其它回合配置保持原样，纯文字 hash 不变。两个身份比较点复用同一 helper；旧 hash 不回写，只有同 owner 已有任务的完整存储 payload 能重建且同投影时兼容，缺失 payload 不放松比较。失效历史引用保留原 inline 以重连原 job，不重新创建生成或预先解析过期对象。
- 联机第一批视觉补充：`RoomView.tsx` / `multiplayer.css` 由父 agent 按用户截图补上准备中模糊、半透明、居中 spinner 与 aria-busy，纳入本批提交。
- 差异：为即时本地预览与发送前保护，最小扩展了四个选图 hook、chat thread / batch controller 的发送 guard；`App.tsx` 仅新增一行普通聊天 scope 桥接；未增加新测试。旧服务明确返回方法不支持时展示「发送时上传」并保留 inline，权限/服务错误不伪装就绪。
- 静态检查：最终命令及真实退出码见下表（日志均保留 `/tmp/studywam-preupload-study-*.log`）。未运行或新增单元测试，未跑 verify / build / browser / 截图；不能据此声称运行时功能已验证。

| 命令 | 退出码 | 日志 |
| --- | --- | --- |
| `npm run typecheck:app` | 0 | `/tmp/studywam-preupload-study-app.log` |
| `npm run typecheck:tests` | 0 | `/tmp/studywam-preupload-study-tests.log` |
| `npm run typecheck:cloudflare` | 0 | `/tmp/studywam-preupload-study-cloudflare.log` |
| `git diff --check` | 0 | `/tmp/studywam-preupload-study-diff.log` |

真机与运行时待验收：手机/iPad 相机与相册即时缩略图、准备中持续打字、慢网/断网、单张失败与重试、删除/切题/切房/切账号、24 小时过期、已有 job 重连和实际图片问答效果。未读写生产、未迁移、未修改 wrangler / Worker 变量、未付费调用、未合并或部署。


### 提交后终审补充（2026-10-18）

首个提交 `53fdca0ca260b89eff8a866fd68f87f52e18e316` 已于 2026-10-18 推送非 main 分支，未部署、无新 Worker 版本。父 agent 随后发现 `SolvePage.tsx` 把本地压缩忙状态传成重做编辑器整体 busy；仅改为 AI 生成时 busy，准备图片期间仍可打字与删除，发送仍受未就绪 guard 保护。因首提交已推送且禁止强推，追加最小修正提交；本批实际两次中文提交，与原「一次提交」的差异仅因此终审时序。补充后仅重跑 app/tests 类型检查与 diff 检查，真实退出码均为 0，日志仍为上表路径；未增加或运行测试，未构建、未浏览器验证。cloudflare 类型检查继续沿用主提交最终 0（补充无服务端改动）。
