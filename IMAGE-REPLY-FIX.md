# 图片回答修复记录（2026-09-07）

## 当前结论

本地代码修复与打包检查已完成，尚未部署。目标数据库能够连接，但还没有 `study_reply_jobs` 表（只读检查返回 `PGRST205`），所以必须先执行 `supabase_study_reply_jobs.sql`；在 token billing 迁移之后还要执行 `supabase_study_reply_jobs_receipts.sql`，再发布本次前后端。

## 找到的问题

- 原来的做题/讲题检查走同步接口，应用预算为 26 秒，还需扣除请求准备时间和 4 秒结算余量；模型实际通常最多只剩约 22 秒。
- 原代码已经使用 `reasoning_effort: low`，低强度并不能保证图片回答在这个时间内完成。
- 用同一张自制题图，走实际项目提示词和处理函数，做题调用耗时 46.468 秒，讲题检查调用耗时 2.683 秒，两者都返回正确反馈。前者在旧同步预算下会提前失败。
- 原提示把服务器连不上模型服务也描述成“请检查网络”，不能由此判断用户设备网络出错。
- 历史对话有图而本轮只有文字时，模型实际仍使用视觉模型，原计费配置选择却只看最新消息；现在按整个请求是否含图选择对应模型的计费配置。

## 本次修改

- 做题、讲题检查的含图对话走“创建任务 → 后台处理 → 自动查询结果”；包括含历史图片的追问。纯文字继续使用同步路径。
- 后台复用现有鉴权、套餐限制和计费处理，允许约 12 分钟模型预算，在 Netlify 后台的 15 分钟上限之前留出写回时间。仍采用低强度思考，不固定等待，完成后马上取回。
- 同一个任务只允许一个 worker 领取。提交回执丢失时重试同一编号；临时网络错误继续查同一个任务；保存失败只重试保存，不重跑模型。
- provider 成功返回后，先保存 provider request ID、usage presence、finish reason 和解析答案 receipt，再做 billing/finalization；worker、status refresh 和后续重试都复用同一 billing operation/reservation key。
- receipt 已存在时只恢复 billing/finalization；stale job 会区分已有 receipt、已越过 provider boundary 但结果未知，以及尚未开始 provider 的任务。SQL 只保存状态与审计证据，价格、具体额度和套餐功能继续由现有 billing 代码/账本决定。
- 浏览器会话存储只记录任务编号、到期时间和不可逆请求摘要。恢复同账号同输入的重试时可接回原任务，不存题图或登录令牌。
- 临时题图保存在仅服务端可访问的任务表，完成时移除。生产定时清理每 10 分钟处理过期任务，并移除超过一天的已完成结果。云学习备份保持只存文字。
- 区分设备连接错误和服务器到供应商的连接错误；完整保留权限错误和退款标记。
- 保留开工前已有的新主界面和 Qwen 3.8 查错改动。没有应用 `changes.patch` 去覆盖当前文件，没有提交或推送。

## 验证证据与边界

- 开工基线：227 个自动测试通过。
- 最终：243 个自动测试通过；`npm run verify` 包含测试、三组 TypeScript 检查和生产构建，全部通过。
- `git diff --check` 通过。
- Netlify CLI 27.5.0 的 Functions 本地打包通过，包括四个新函数。
- 真实 DeepSeek 图片调用：自制题图是“2x + 3 = 11，学生答 x = 7”。独立调用 10.612 秒；实际项目做题处理 46.468 秒；讲题检查处理 2.683 秒。均成功识别错误。项目处理测试跳过了真实账号鉴权与计费，不写用户学习记录，也不扣用户产品额度；供应商本身仍有测试调用用量。
- 新后台提交/查询链路采用模拟数据库与网络测试，尚未在目标数据库做完整端到端测试，因为新表还未建立。
- 以上速度只是三次观测，不是承诺。不证明真实手写作业准确率、生产 Netlify 链路、相机或 iOS/Android PWA 行为。
- 极端进程强杀发生在 provider 返回之后，若 receipt 已落库则可由 worker/status refresh 恢复答案、结算和最终状态；若进程死在 receipt 写入前，只能保留 `needs_reconcile` 与 provider boundary 证据，不能安全地自动重跑模型。

## 上线只按这个顺序

1. 在目标 Supabase SQL Editor 执行 `supabase_study_reply_jobs.sql`；确认 token billing 两份迁移已经执行后，再执行 `supabase_study_reply_jobs_receipts.sql`。
2. 确认目标 Netlify Functions 环境有现有 `BATCH_CHECK_WORKER_SECRET`（或新设 `STUDY_WORKER_SECRET`）。本地存在不等于生产已配置。
3. 完整部署前端和 Functions；不要仅上传 `dist`。
4. 按 `LOCAL-VERIFICATION.md` 第 17 节，用真实账号验收做题图片、讲题图片、追问、断网恢复和查错清单。

本次修改前的文件快照与原有未提交补丁保存在 `/tmp/studywam-before-image-fix/`；临时目录可能被系统清理，长期记录以项目文件和后续人工建立的 Git 检查点为准。
