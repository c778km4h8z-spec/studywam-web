# 选图后提前上传实施清单

用户 2026-10-18 要求获得类似 ChatGPT / Claude 的选图准备、发送后更快开始回答的体验。

## 调查与范围

- 基线 main `4171e131`，#104 / #105 已合并。AGENTS 多 agent 规则适用，主 agent 调查、写清单及审核，子 agent 实现。
- 联机 `useRoomImages.ts` 选图后已压缩，但 `RoomView.tsx` 点击发送才调用 `sendRoomMessage` 上传；现有 R2 过期清理已包括未发送附件。
- 做题、普通聊天、队友直接发送 base64；真正预上传需另做通用临时图片引用及服务端权限/过期处理。先完成现有联机接口能支持的完整一批，其余按用户范围回复继续。
- 不预调用 AI，不改变模型与计费；只减少点击发送之后的上传等待，不承诺模型本身变快。

## 本 PR 文件及规则

修改 `src/multiplayer/roomImages.ts`、`useRoomImages.ts`、`RoomView.tsx`、`src/copy/multiplayer.ts`、`src/multiplayer/multiplayer.css`，必要时新增小型 TS/TSX 模块。测试集中 `test/multiplayer-client.test.ts`，可新增专用 `test/room-image-preupload.test.ts`。不要扩展 App、协议、线上设置。

1. 选图/粘贴后自动压缩并开始上传，无需点发送；立即显示本地缩略图/准备状态，压缩/上传/完成/失败可辨识，文案中英，遵循 token 样式。上传期间可继续输入文字、语音、删除附件；压缩阶段不得吞掉输入。最多沿用套餐与房间4张上限。
2. 单个附件共享一个在途 Promise，预上传与发送复用，不重复上传；成功保留 ID，失败允许明确重试，不无限自动重试。可删除失败图片后发其余图片。失败保留文字和附件。
3. 简洁交互：全部图片准备好才能发送；准备中禁用发送并提供可读状态。失败显示重试。点击发送后的极短提交过程仍冻结该次草稿，防重复发；无图片的行为保持兼容。
4. 删除/清空/换房/换账号/卸载/关闭/移除后，在途结果不得重新插入附件、更新错误或向新房发送。正在上传的旧操作只使用原有房间/账号，不使用新账号凭证。旧作用域后续队列不得继续上传。依现有房间清理回收未发送对象，不新增删除端点/SQL/wrangler。
5. 房间断线时可保留当前草稿，不能因点击发送而清空并丢消息；只允许连接 open 且 room 非 closed 时发送。服务端 images_locked 禁止后续上传入口，仍允许删除附件。权限/套餐/图片上限不变。
6. 通过真实 hook/RoomView 测试验证选图立即触发请求、输入可编辑、ready前不能say、ready后直接引用ID、重试只重传失败图片；删除/换房/账号/关闭/卸载隔离，StrictMode和重连不重复上传，失败不丢草稿。保留原图片缓存、cap、mention、重连用例；旧“发送时才上传”用例按新契约调整。

## 点名验证

当前会话开发者指令优先：未收到用户测试或验证要求，不新增测试用例、不运行单元测试；可以维护已有用例以兼容新行为，并明确记录未执行。仅跑 `npm run typecheck:app`、`npm run typecheck:tests` 与 `git diff --check` 静态检查。不要 verify/npm test/全部测试/合并typecheck/build/浏览器/截图/线上读写/付费调用。原定 `multiplayer-client`、专用 `room-image-preupload`、`design-tokens`、`i18n-copy`、`i18n-cjk-ratchet` 验证留待用户授权；本批不新增专用文件。

## 交付

本文件下追加实施记录，ROADMAP 现在在哪加本批；可更新 ROOM_COMPOSER_PLAN 对应新小节。写通过数/失败及重跑/差异/真机待看。一次中文提交不署名；git 命令级 email `300701595+298751352+c778km4h8z-spec@users.noreply.github.com`，不要改全局 git。只推 `codex/image-preupload` 非 main，子 agent 不开 PR。主 agent 审关键差异、merge-tree 后开 PR。

## 实施记录（2026-10-18，联机第一批）

- 基线 `main 4171e131`，分支 `codex/image-preupload`。仅联机先接现有 R2 上传接口；其余用户已确认入口由后续 `STUDY_IMAGE_PREUPLOAD_CODEX.md` 的通用临时图片引用批次接入。
- `useRoomImages.ts` 以账号/房间作用域拥有串行准备队列与附件条目，选图或粘贴立即显示本地 object URL；每个条目保留 compressing/uploading/ready/failed、共享在途 Promise、压缩内容及成功 ID。重试只针对失败条目，已成功附件不会重新上传。删除/清空释放本地 URL，迟到结果不复活条目。
- `RoomView.tsx` 显示中英准备状态、单图重试和删除按钮，沿用 `ImageViewer` 的放大与键盘预览。压缩/上传时文字、语音、@、继续选图/粘贴和删除可用。全 ready 且连接 open 才能发送，发送直接引用既有 ID；同步防重入后进入原有重连待发送队列，断线提交保留草稿。
- 作用域变化/关闭/被移除/卸载后停止后续队列，旧操作只持有原房间与认证参数；401 刷新前后校验条目存活，并校验返回 JWT 的 sub 等于原账号，阻止换账号时带入新凭证。`images_locked` 关闭后续添加/粘贴/重试，附件仍可删除。房间读取结果也按作用域和代次隔离。套餐、每条最多 4 张、cap、mention 与 remember 规则沿用，未增加 AI 调用或改变计费。
- 原有 `multiplayer-client` 单个 RoomView 用例已按新行为维护，原有 jsdom helper 补本地 URL 桩；没有新增 test() 或专用测试文件。本会话开发者指令禁止未由用户请求的新增与执行测试，**运行测试 0 项**，不能声明运行时通过。
- 静态检查：`npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check` 均 EXIT_CODE=0；日志分别在 `/tmp/studywam-preupload-room-typecheck-app.log`、`/tmp/studywam-preupload-room-typecheck-tests.log`、`/tmp/studywam-preupload-room-diffcheck.log`。未跑 verify、单测、全量检查、构建、浏览器/截图、线上读写、wrangler 或付费调用。
- 与原清单差异：发送端只消费就绪 ID，因此不存在发送时第二次上传；保留 `roomImages.ts` 中原缓存及辅助函数供旧纯逻辑契约兼容。未新增删除接口/SQL，未发送上传仍按既有房间过期回收。删除或离开时已发出的 HTTP 请求可能完成，但结果不再回写；远端残留对象由既有清理负责。
- 待验收：原有维护后的测试需用户授权后执行；真实手机/平板选图、粘贴、连续编辑/语音、删除、失败重试、双账号切换、断线重连与图片放大仍需真机确认。没有合并、部署或迁移；本分支推送不触发 main 生产部署，Worker 版本未读取。
