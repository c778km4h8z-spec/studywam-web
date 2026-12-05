# Study WAM 本地验证清单

这份清单用于代码完成后的人工验收。自动化测试和生产构建由开发阶段先执行；这里重点验证真实邮箱、Supabase、Netlify Functions、付款截图和跨设备恢复。

当前正式站点：`https://study-wam.netlify.app/`

## 1. 一次性准备

1. 在 Supabase SQL Editor 按顺序运行 `supabase_initial_schema.sql`、
   `supabase_subscription_runtime.sql`、`supabase_usage_refund_runtime.sql`，最后运行
   `supabase_advance_credit_v3.sql`，然后运行增量的
   `supabase_payment_state_machine_v2.sql`。这些脚本可重复执行；前置脚本只负责补齐旧结构，
   最终 Free 30 与统一扣减规则由后面的 `supabase_subscription_billing_v3.sql` 写入。不要在它之后
   再运行旧的 `supabase_advance_credit_runtime.sql`、`supabase_advance_credit_v2.sql` 或
   `supabase_advance_quota_used.sql`。不要再运行已标记为 deprecated 的
   `supabase_account_runtime.sql`。v2 状态机 SQL 只保存订单生命周期和当次业务事实，
   不复制价格、具体额度、套餐功能或模型目录。
2. 运行 `supabase_app_settings.sql`、`supabase_cloud_backup.sql`、`supabase_community.sql`、
   `supabase_card_generation.sql` 和 `supabase_practice_generation.sql`，再运行
   `supabase_deepseek_token_billing.sql`、`supabase_provider_token_billing_v2.sql`，随后运行
   `supabase_subscription_billing_v3.sql`、`supabase_wrong_book_image_quota.sql`、
   `supabase_study_reply_jobs.sql` 和 `supabase_study_reply_jobs_receipts.sql`，接着按顺序运行
   `supabase_batch_check_jobs.sql`、`supabase_batch_check_jobs_b1_b5.sql`、`supabase_batch_check_jobs_ef.sql`，最后执行 `supabase_service_role_grants.sql`。订阅 billing v3 必须在卡片/练习任务表与 token/provider 账本之后执行；最后的权限脚本会为服务端读取或写入的
   账号、订单、权益、云备份和 token 账本表补齐显式 `service_role` 授权；付款订单只保留
   `select`，状态和权益变更走受保护 RPC。新环境缺少云备份
   表授权会返回 500，缺少订单或权益表授权会让付款/用量边界失败。已经执行过旧版 token
   脚本的环境也要重跑当前版本；它会原地增加动态预扣、`provider_started` 和
   `provider_completed` 状态，不删除账本。EF 迁移会先保存批量检查的解析结果和真实 provider usage，
   再结算并以幂等 RPC 完成任务；恢复收费前必须执行。服务端付款三阶段路径稳定、并确认
   历史异常为零后，最后单独运行 `supabase_payment_state_machine_v2_tighten.sql`；若发现
   无 proof 的 `pending_review`、带 advance 的 `created` 或重复 open order，应停止并逐笔
   处理，不能伪造数据。
3. 如果线上已有活动订阅，额外运行 `supabase_subscription_period_v2.sql` 一次，修正有
   已激活首次订阅订单锚点的活动周期为“订单创建时间 + 固定 30×24 小时”。脚本会返回
   `repaired_rows`；没有可靠订单锚点的旧数据不会被猜测修改。
4. 付款发布收尾先运行 `supabase_payment_release_inventory.sql` 保存 before 数值，再依次运行
   当前版本的 `supabase_advance_credit_v3.sql`、`supabase_deepseek_token_billing.sql`、
   `supabase_payment_release_closure.sql`、`supabase_admin_grants.sql` 和
   `supabase_payment_backfill.sql`。部署 Functions 后再次运行 inventory：
   `activated_missing_grant_count`、grant conflict、`expired_but_active_count` 和重复 open group
   都应为 0。不要把 backfill 当作发放脚本；它不能改变余额、套餐或周期。
5. 复制 `.env.example` 为 `.env`，填入真实值。
6. 填入 `DEEPSEEK_API_KEY`；做题、聊天、讲题检查、查找错题和生成类任务统一走当前 DeepSeek adapter。
7. 生成独立的一次性链接密钥：

   ```bash
   openssl rand -hex 32
   ```

   把结果填入本地和 Netlify 的 `PAYMENT_TOKEN_SECRET`。不要发给用户，也不要提交到 Git。
8. 再运行一次同样的命令，生成另一枚不同的随机值，填入本地和 Netlify 的
   `BATCH_CHECK_WORKER_SECRET`。这枚密钥只用于“查找错题”的提交函数调用后台函数，
   不得与 `PAYMENT_TOKEN_SECRET` 或任何 Supabase 密钥共用。
9. 验证真实额度、模型锁和付款流程时，删除 `.env` 中的 `UNLIMITED_MODE=true`，或改为
   `false`。只验证普通学习功能时可以保留 `true`；本地模式会开放全部方案能力，不会
   扣减 Supabase 的线上账号额度。

## 2. 启动与自动检查

在项目目录执行：

```bash
npm install --cache /private/tmp/study-wam-npm-cache
npm run verify
npx netlify dev --port 8888
```

预期结果：

- 测试全部通过；
- 构建显示成功并生成 `dist`；
- 本地地址能打开登录页；
- 终端没有 Supabase 未配置或数据库迁移缺失错误。

## 3. 批量识图找错题

1. 拍一页有对有错的真实作业，确认只显示题号清单，不出现答案、解析或半截文字。
2. 拍一页全对作业，确认只在全部图片检查完整时显示“这一页看起来都做对了”。
3. 拍一页字迹潦草的作业，确认显示“不太确定”或提示部分内容未检查完整，不乱判错。
4. 一次上传两张都有“第 3 题”的图片，确认结果显示图片序号，点击后只把对应图片带进引导。
5. 在 Netlify Functions 日志中找到 `[ask-claude] completion`，记录 `promptTokens`、
   `completionTokens` 和 `reasoningTokens`；日志不得包含图片或题目正文。
6. 人为模拟供应商 `finish_reason=length`，确认前端提示重新检查，残缺清单不会显示。

## 4. Free 账号与 30 天周期

1. 用一个从未注册过的测试邮箱创建普通用户，确认页面进入“输入邮箱验证码”状态，
   邮件正文显示 6 位数字，而不是要求点击确认链接。
2. 输入少于 6 位或错误验证码，确认不能登录且提示原因；粘贴带空格或横线的验证码时，
   输入框应只保留数字。点击“修改邮箱”应能返回注册表单。
3. 注册后 60 秒内“重新发送”应禁用并显示倒计时；倒计时结束后重发，确认收到新邮件，
   旧验证码不能再次使用。发送过于频繁时应显示友好提示。
4. 输入正确验证码后应直接登录，不需要再手动返回登录页；Free 页面不显示剩余百分比或后台点数。
5. 在手机窄屏重复注册，确认数字键盘、系统验证码自动填充或粘贴、倒计时和两个辅助按钮
   都能正常操作，输入框不会触发页面异常缩放。
6. 完成普通做题和追问，确认后台按真实 token usage 结算；用完后提示升级或等待下个周期。
7. 用免费账号在首轮和后续追问中分别选择 3 张图片，确认都能添加并正常发送；再选择第 4 张时，
   页面应提示“每轮最多上传 3 张图片”，且服务端也应拒绝绕过前端的第 4 张图片请求。
8. 登出再登录，已用额度仍应保持一致。
9. 换浏览器或无痕窗口登录同一账号，额度仍应保持一致。
10. Free 可以打开本地历史并恢复本地文字与图片；错题本、学习卡片、讲题检查、云备份和报告保持锁定。
11. 在“做题”主页和“讲题检查”主页的文字输入旁点击“语音输入”，确认浏览器授权后文字会追加到输入框；
   点击“停止”或停顿后识别结束。拒绝麦克风权限或使用不支持的浏览器时，应保留文字输入并显示可理解的提示。

## 5. 三档订阅和学习能力

1. 关闭 `UNLIMITED_MODE` 后，用一个免费测试账号打开“订阅”页，确认三张卡片显示：
   Plus ¥9.9、Pro ¥19.9、Max ¥49.9。
2. 选择 Plus，订单应按 ¥9.90 生成，并显示 `public/payment-qr.png`。
3. 选择 Pro，订单应按 ¥19.90 生成，并显示 `public/payment-qr-pro.jpg`；选择 Max 时应按
   ¥49.90 生成，并显示 `public/payment-qr-max.jpg`。
4. 激活 Plus 后再选择 Pro，应改为升级补差价 ¥10.00 和对应二维码；Plus→Max 为 ¥40.00。
   激活 Pro 后升级 Max 应为 ¥30.00。不要把旧的 ¥29.90 图片接入任何方案。
5. 订阅页只展示 StudyWAM 能力，不出现模型品牌、模型详情、倍率或“优先处理”。
6. Plus/Pro/Max 分别显示本周期与额外用量两条百分比；周期未归零时额外用量保持 100%。
7. 用一个从未成功购买过的账号分别测试首次 Plus、Pro 或 Max 订单：订单刚建立、以及截图
   仅登记但还未点击“提交审核”时，effective plan、额度和模型权限都不能变化。只有 finalize
   成功进入 `pending_review` 后，才按所购目标套餐开放对应功能；预支状态不显示具体次数或后台点数。
8. 首次订单批准后，方案应转为正式套餐并保留预支期间已经使用的额度；不要再要求用户
   输入激活码。拒绝或取消订单后，应回收尚未使用的临时额度，且同一账号再次下单不能
   再次获得预支。
9. 用已经有付费方案的账号提交升级订单，确认 `pending_review` 期间原有 `plan_key`、
   功能不下降；升级、续费/重复订阅和补充包都不能获得新的预支用量。

10. 首次订阅批准后，在“我的”页面确认显示周期起点和终点；终点应等于首次订阅订单创建
    时间加 30×24 小时，而不是统一落在下个月 1 号。已存在的活动订阅可用本节第 1 步的
    周期修复脚本处理。

11. 使用到周期额度的 80%、90%、95% 附近，确认每个节点只出现一次可关闭的轻量横幅；
    刷新页面或重新登录不应重复同一节点，进入新周期后三个节点应重新可触发。做题和讲题
    页面不应显示实时剩余数字；“我的”页面仍应显示余额。预支期间必须显示临时剩余次数。

## 6. 快速进入付款测试

为了不实际消耗测试额度，可以在 Supabase SQL Editor 把一个专用测试账号设为已用完。先把下面邮箱换成测试邮箱：

```sql
update public.usage_entitlements as entitlement
set used_count = 3,
    free_limit = 3,
    quota_limit = 3,
    quota_used = 3,
    unlocked = false,
    plan_key = 'free',
    model_usage = '{}'::jsonb,
    period_started_at = null,
    period_ends_at = null,
    activated_at = null,
    activation_order_id = null
from auth.users as account
where entitlement.user_id = account.id
  and lower(account.email) = lower('YOUR_TEST_EMAIL');
```

刷新本地页面后，免费做题额度应显示已用完，并可进入“订阅”页选择方案。页面必须显示
服务器端固定的准确金额，而不是从浏览器传入的金额。

## 7. 关闭页面与跨设备恢复

1. 记下订单编号，关闭标签页。
2. 重新打开网站并登录同一账号。
3. 应自动恢复同一个订单编号和原状态，不生成新订单。
4. 换另一个浏览器登录同一账号，也应恢复同一个订单。
5. 登录另一个普通账号，不应看到前一个账号的订单。

这一步验证的是“账号绑定的服务端订单状态”，不依赖原浏览器的 localStorage。

## 8. 付款、上传与管理员审核

1. 用普通用户扫描当前所选方案的收款码并真实支付页面显示的准确金额。
2. 点击“我已付款，建立订单”时应先出现“确认你已经完成支付了吗？”；取消确认不会创建
   订单，确认后订单应先显示为 `created`，且不会提前发放额度或改变账号方案。
3. 在已经建立的订单上选择付款截图并点击“登记这张截图”；登记成功后状态仍应是
   `created`，`submitted_at` 仍为空。确认截图后再点击“提交审核”，状态才变为
   `pending_review`，并显示“等待人工审核”。没有登记成功的截图时，提交审核按钮应保持不可用。
4. 用已经加入 `admin_users` 的管理员账号登录，在“我的”页面打开“付款审核”；管理员
   入口不再依赖 `?payment-admin=1` URL 参数。
5. `created` 订单不应出现在默认“待审核”队列，只能在未提交凭证或全部订单视图中查看；
   `pending_review` 订单应看到订单、金额和已经登记的付款截图。截图链接为短时签名链接，
   不应是公开永久地址。
6. 不在 `admin_users` 中的普通账号访问管理页时，应看到“没有付款审核权限”，不能读取订单；
   管理员也不能批准或退回 `created` 订单。
7. 先核对微信账单中的实际到账，再点“确认到账”。不要只凭截图批准。
8. 创建一笔短期测试订单并让 `expires_at` 到期：即使数据库状态暂时仍是
   `pending_review`，权益接口也必须立即回落到真实套餐；等待下一轮
   `payment-maintenance-scheduled` 后，订单应变为 `expired` 且 advance 只回收一次。
9. 在测试环境临时让 `payment-proofs` 删除失败一次：订单的 activated / rejected /
   expired 业务结果不能回滚，`proof_delete_attempts` 应增加；恢复 Storage 后下一轮维护
   应填入 `proof_deleted_at`，后续轮次保持 no-op。
10. 管理员对同一笔发放重试同一个 `grantId`，`admin_grants` 和
    `entitlement_grants` 各只有一条；top-up 余额或订阅到期日只变化一次。

## 9. 一次性链接与激活码

1. 管理员批准后，普通用户页面应自动或手动刷新为“审核通过”，并出现一次性激活链接。
2. 打开链接应显示一个激活码；同一链接再次打开必须提示已经使用，不能再返回激活码。
3. 输入错误激活码必须失败。
4. 回到原账号输入正确激活码，应激活订单对应的 Plus、Pro 或 Max 方案，并恢复相应
   模型和功能权限；旧版订单则显示永久权益。
5. 登出后在另一台设备登录同一账号，仍应恢复同一方案和周期额度。
6. 管理页不应再能查看已激活订单的付款截图；Storage 中对应凭证应已删除。

## 10. 账号与密码恢复

1. 点击“忘记密码”，检查邮件能否收到。
2. 打开邮件链接后应回到本地站点并出现“设置新密码”。
3. 修改成功后，用新密码登录；旧密码应失效。
4. 检查 Supabase 的 Site URL 和 Redirect URLs 同时允许：
   - `https://study-wam.netlify.app/**`
   - `http://localhost:5173/**`
   - `http://localhost:8888/**`（使用 `netlify dev` 时需要）

## 11. 上线前最后检查

- Netlify 已设置四个 Supabase 变量，以及 `DEEPSEEK_API_KEY`、`PAYMENT_TOKEN_SECRET`、`BATCH_CHECK_WORKER_SECRET`；所有新生产请求的 API model ID 均为 `deepseek-flash`（模型版本 `DeepSeek-V4.1-Flash`）；
- `SUPABASE_SECRET_KEY` 只在服务器变量中，绝不能使用 `VITE_` 前缀；
- 线上没有 `UNLIMITED_MODE=true`；
- Netlify 已部署 `payment-maintenance-scheduled`，函数日志只有批次数量、订单号和错误类型，
  不包含付款凭证、登录 token 或 activation secret；
- 正式网址和 Supabase Redirect URLs 都是 `study-wam.netlify.app`，不再使用旧网址；
- 六张公开收款码均已放入 `public/`，并确认没有多余隐私信息：Plus ¥9.90、Pro ¥19.90、Max ¥49.90，
  以及 ¥10、¥40、¥30 三张升级补差价码；不要使用旧的 ¥29.90 图片；
- 手机窄屏能完成注册、上传截图、打开激活链接和输入激活码。
- 首次登录或权益尚未返回时，页面只显示带居中旋转指示器的骨架，不应先闪出 free 或锁图标；
  使用过同一账号后重新进入时，可以先显示该账号缓存的上次方案，再静默校验服务器结果。
- 账号切换后不能短暂显示上一个账号的方案、额度或锁定状态；缓存只影响界面初始展示，
  服务端仍是模型和额度权限的唯一判断来源。
- “我的”页面应显示账户邮箱、当前订阅状态、当前周期起止时间、加权额度余额和充值补充包
  记录；管理员账号额外显示“付款审核”，普通账号不显示。
- 做题和讲题页面不显示实时剩余额度；80%/90%/95% 节点横幅可关闭且不阻挡输入，预支期间
  显示剩余临时额度。

## 12. 错题图片云空间与历史记录

先执行 `supabase_wrong_book_image_cloud.sql`。本地仍保存清晰原图；只有 Pro、Max、永久权益和
管理员会把错题本图片压缩为最长边 720 px 的 JPEG 副本上传到私有云空间。普通做题历史图片
仍不上传，公测免费模式也不会向普通账号开放图片云空间。

1. 在“做题”中选择一张图片，开始引导，完成至少一轮对话后点击“加入错题本”。
2. 切换到“错题本”，确认该题显示“含题目图片”，再点击“去重做”。
3. 预期原题图片自动恢复，不再显示“拍照题目（未输入文字说明）”却没有图片。
4. 切换到“历史”，展开刚才的记录，确认能看到双方文字消息。
5. 没有加入错题本的图片只在当前做题过程中显示；历史会注明原图没有长期保存。
6. “历史”页应显示当前本地图片占用、错题图片数量和历史数量。历史最多保留最近 30 次，
   错题图片总量最多 100 MB。
7. 删除一条图片错题后，对应本地图片应一并释放；点击“清空历史”不能删除错题本。
   再确认 Supabase Storage 的 `wrong-book-images/<用户 ID>/` 下也不再有该题对应文件；断网删除后，
   恢复网络应自动补做云端删除，即使套餐已经到期或已关闭文字云备份也一样。
8. 用另一个账号登录同一浏览器，历史列表不应显示前一个账号的记录。
9. 手机端重复第 1—4 步，分别用“拍照”和“从相册选择”验证一次。
10. AI 首次回复后，在底部输入框旁再次添加一张不同图片；分别验证“只发图片”和“文字 + 图片”两种情况，
    确认用户气泡显示图片，发送后预览被清空，AI 能继续结合前文和新图回答。
11. 打开“历史”，确认后续轮次显示“此轮包含图片 · 原图未长期保存”；如果首轮图片已加入错题本，
    首轮则显示“此轮图片已随错题保存”。
12. 分别用免费、Plus、Pro、Max、永久权益和管理员测试“编辑题目”：所有账号都能保存文字修改；
    只有 Pro、Max、永久权益和管理员显示添加/删除图片控件。新增后应显示预览，最多共 4 张。
13. 删除一张已有图片并保存，确认本机图片释放，云端先清理该题旧副本再重新上传仍保留的图片；
    断网时修改仍保存，联网后自动完成云端清理与同步。
14. 点击“手动记一道”：免费和 Plus 只显示文字与分类；Pro、Max、永久权益和管理员还显示“上传图片”。
    选择图片后应先显示预览，可以逐张移除；保存后图片随新错题出现并进入同一套云同步。

说明：免费/Plus 账号使用无痕模式、手动清除网站数据或更换设备会丢失本地图片。Pro、Max、
永久权益和管理员可以跨设备恢复错题本图片；所有档位的普通历史图片仍只保存在原设备。

## 13. 当前数据边界

账号会跨设备同步：免费次数、订单编号、审核状态、激活状态。开启云备份后，错题、学习卡片和
最近 30 条历史摘要的文字记录也会按账号同步；更早历史只保留不含内容的删除标记，防止旧设备复活。

仍只保存在当前浏览器：普通对话图片、完整的最近 30 次逐轮历史和自定义界面偏好。
错题原图使用 IndexedDB 保存，总上限 100 MB；Pro、Max、永久权益和管理员另有 720 px 云端副本。
清除浏览器数据会删除本机内容，但不影响账号、付款权益、已经同步的文字记录和有权使用的错题图片云端副本；
本地完整备份仍可用于迁移清晰原图。

## 14. 本地备份与恢复

1. 准备至少一条文字错题、一条带图错题、一张学习卡片、一条自定义章节、一条做题历史和一条讲题历史。
2. 打开底部“备份”页，核对摘要数量后点击“导出备份”，确认下载文件名以 `.studywam.json` 结尾。
3. 在另一个测试浏览器中导入该文件，确认上述学习数据和错题图片都能恢复，账号、订单和权益不受影响。
4. 再次导入同一文件，确认不会产生重复错题、卡片或图片；历史记录最多保留最近 30 次，超出的旧记录会永久删除。
5. 在已有同 ID 错题或卡片的浏览器中导入，确认当前版本不会被备份文件覆盖；历史只接受更新时间较新的版本。
6. 尝试导入普通 JSON、缺少必要字段、版本号更高或超过 160 MB 的文件，确认界面说明具体原因且当前数据不变。
7. 构造会让错题图片总量超过 100 MB 的备份，确认恢复在写入前被拒绝，不产生半恢复状态。
8. 在手机窄屏重复导出和导入流程，确认按钮、文件选择器、确认框和结果提示都能完整操作。

## 15. 错题分类与报告

这部分同样只使用当前浏览器中的本地学习数据，不会新增 Supabase 表或用量消耗：

1. 完成一次做题后点击“加入错题本”，确认题目先立即保存，并在成功提示下面看到“完善错题信息”。
2. 直接点“以后再填”，确认不会阻止保存；在“错题本”中找到这道题，点“编辑分类”。
3. 分别选择一个固定的题目类型和错误原因，保存后确认两个标签更新；重新打开编辑时，刚才的选择仍然存在。
4. 选择题目类型或错误原因中的“其他”，输入自定义文字并保存；确认错题标签和报告列表使用自定义文字。
5. 在报告页确认顶部显示“分类完整度”，分母是当前报告范围内的全部错题，而不是仅今天待复习的题。
6. 添加超过 5 个不同题目类型后，确认图表仍是竖向柱状图，只显示前 5 类和“其余类型”；每项列表显示“题数 · 百分比”。
7. 点击“查看全部”，确认完整排序列表在可滚动区域内展开，再点击一次可以收起；小屏幕上文字不溢出。
8. 留下一道未分类题，确认它单独以灰色显示，且不进入题目类型排行；“未填写”错误原因也单独显示。

## 16. 异步查找错题发布闸门

这一组必须在发布公测前按顺序完成；SQL 仍由项目维护者手动执行：

1. 在目标 Supabase 项目依次确认已经执行
   `supabase_provider_token_billing_v2.sql`、`supabase_batch_check_jobs.sql`、
   `supabase_batch_check_jobs_b1_b5.sql`、`supabase_batch_check_jobs_ef.sql` 和
   `supabase_service_role_grants.sql`。重复执行前先阅读脚本注释，不要把测试文件粘进 SQL Editor。
2. Netlify Production 环境必须存在 `DEEPSEEK_API_KEY` 和独立的
   `BATCH_CHECK_WORKER_SECRET`；不得设置 `UNLIMITED_MODE=true`。缺少 DeepSeek key 时提交接口应在
   建任务和预扣前返回“服务暂时不可用”，不能产生悬挂额度。
3. 先部署到 Deploy Preview，用真实账号完成：纯文字查错、单图查错、四图查错、刷新后接回任务、
   点击清单进入引导。图片不清楚时只能进入“无法判断”，不能升级成“可能有问题”。
4. 在任务运行中切后台或锁屏，再回来确认轮询能继续；临时会话刷新或网络失败可以恢复，不能无限显示
   “登录已过期”。iPhone 添加到主屏幕后也要重复一次，这一项不能用桌面浏览器测试代替。
5. 人为制造一次 worker 派发失败和一次最终状态写入失败，确认同一个 job 可以由状态轮询或每 10 分钟的
   `batch-check-reconcile-scheduled` 恢复，已经持久化的结果不会再次调用模型，也不会重复扣费。
6. 生产发布先只给测试账号/小流量使用。观察结构化日志中的 `jobId`、`event`、`attempt`、`elapsedMs`、
   `errorType` 和 `upstreamStatus`；出现连续 `provider_5xx`、大量 `needs_reconcile`、任务超过 15 分钟仍
   非终态，或同一 `jobId` 重复结算时，停止扩大公测并回查任务和账本。
7. 小流量验证通过后，再核对一次任务表与 token 账本：每个成功 job 只有一次结算，失败且 provider 未开始
   的 job 已释放预扣，provider 已返回但结算待恢复的 job 不会被过期清理误退款。

## 17. 做题与讲题检查的图片后台回答

上线顺序：

1. 在目标 Supabase SQL Editor 执行 `supabase_study_reply_jobs.sql`，并在 token billing 两份迁移之后执行
   `supabase_study_reply_jobs_receipts.sql`。后者只增加 provider receipt、生命周期、heartbeat、billing operation
   和服务端幂等 RPC，不复制价格、具体额度或套餐功能；不改查找错题表，不迁移用户学习记录。**先执行 SQL，再部署前后端**，否则新版图片入口会提示数据库升级未完成。
2. Netlify Functions 环境设置 `STUDY_WORKER_SECRET`，或复用已经配置的 `BATCH_CHECK_WORKER_SECRET`。本地 `.env` 已有不代表 Production 已有。前端不得设置任何 `VITE_` 版本的 worker secret。
3. 部署时包含 `study-reply-submit`、`study-reply-status`、`study-reply-worker-background`、`study-reply-cleanup-scheduled` 四个新函数。不能只上传 `dist`，那样不会部署后台函数。
4. 图片进入后台任务，包括历史对话有图、本轮只有文字的追问。后台复用原来的权限和计费检查，模型总调用预算约 12 分钟，低强度思考保持开启。正常结果完成后即取回，无固定等待时间。纯文字仍走同步入口。
5. 临时图片只放在服务器私有任务表，完成时删除；失去轮询的过期任务由生产定时函数每 10 分钟清理，可能暂存约 25 分钟。完成结果保留约一天。云学习备份仍只包含文字。

真机验收：

- 做题单图、多图、带原图的文字追问；讲题检查单图、多图、继续追问，各收到完整回答。
- 同一题在网络短暂断开后恢复：继续查询原任务，不重复提交新任务；超过 30 秒后仍可返回。
- 锁屏后在原页面恢复，确认答案出现。完整刷新后，只有原输入被恢复且重新发送相同请求时才会接回任务；目前没有新增跨页面的任务收件箱。
- 图片模糊或有裁切时必须坦诚说看不清，不能依据本次连通性测试宣称真实作业准确率已验证。
- 账号 A 的任务不能被账号 B 读取；套餐不允许时仍显示 403 业务提示；失败时保留服务端退款标记。
- 查找错题统一走 DeepSeek 与批量后台任务。回归检查“有问题 / 无法判断”，以及截断、格式不完整时整次失败。

故障边界：若后台进程在供应商已消费、但结果或结算尚未可靠保存时被强杀，本实现不会自动重新调用模型。超时任务会失败并清理图片，账本需按现有恢复流程核对；不能承诺该极端情形会自动恢复答案或自动退款。

## 18. 队友讨论在后台跑完（服务器跑整轮，docs/MULTIPLAYER_PLAN.md B1–B5）

上线：不需要数据库迁移，也不改 `wrangler.jsonc`。回合存在已有的私有桶 `R2_CONVERSATIONS`，每一步走已有队列 `STUDY_JOBS`，定时清理随每 10 分钟的维护一起运行（日志里任务名为 `teammateRounds`）。

真机验收（iPhone 与 Android 各一次，免费账号与 Max 账号各一次）：

- 在两人以上的群聊里发一条消息，看到第一位开始回答后立刻切到别的 App 或锁屏，过 1–2 分钟再回来：这一轮所有该说话的队友都已说完，消息只出现一次。
- 同样发一条消息后彻底关掉 App（从多任务里划掉），再打开队友页：列表里这个对话的最后一条是新回复；点进去内容完整。
- 私聊里让队友去问另一位队友（如「你去问问 X」）后关掉 App：回来后主对话里有「发消息给 X / 消息来自 X」，点开两人的私信能看到问题和回答。
- 讨论进行中点「停止」：已经说完的回复保留，正在说的那位不再出现，余额只扣了已完成的部分（在「我的」里核对额度变化）。
- 讨论进行中再打一条消息：等当前发言人说完，后面的人不再接着说，新消息立即发出并开始新一轮。
- 讨论进行中点「新对话」：旧讨论的回复不会出现在新对话里。
- 额度用完时发消息：显示与原来相同的额度提示，不会无限转圈。
- 账号 A 交出去的回合，换账号 B 登录同一浏览器后看不到、也不会合并进 B 的对话。
- 关闭网络后发消息：退回浏览器自己跑（与原来一样会提示网络问题），恢复网络后可正常继续。

已知差异：服务器跑的回合没有逐字预览，每条回复整条出现；只有发起的那台设备会跟进进度，其他设备通过队友云同步看到结果。

## 19. 联机学习（docs/MULTIPLAYER_PLAN.md 第 2–6 批）

上线前提：已执行 `supabase_multiplayer_rooms.sql`（4 张表、13 个函数）；`wrangler.jsonc` 里有 Durable Object 绑定 `MULTIPLAYER_ROOMS`（部署后 Cloudflare 控制台的 Worker 绑定里能看到）。定时维护日志里有 `multiplayerRooms` 任务。

准备两个账号 A（Max）、B（免费），最好各用一台手机或一台手机加一台电脑；A 有两位队友，B 有一位。

真机验收：

- **建房与加入**
  - A 在队友页「联机」里新建房间，带两位队友；复制邀请链接发给 B。
  - B 打开链接，直接进入加入表单，邀请码已经填好；带一位队友加入。
  - 双方成员面板都显示两个人、谁是房主，以及各自的队友（名字和性格）。
  - 任何地方都看不到邮箱。
- **实时与补发**
  - A 发一条消息，B 的屏幕在 1–2 秒内出现。
  - B 关掉网络后，A 再发两条；B 恢复网络后，这两条按顺序补上，没有重复。
  - B 断网时打一条消息点发送，恢复网络后发出去，房间里只有一条。
- **AI 发言与计费**
  - B 发一条消息：先由 B 的队友回答，再轮到 A 的队友；回答标注「某某的队友」。
  - 在「我的」里核对：B 的队友扣的是 B 的额度，A 的队友扣的是 A 的额度。
  - 发 `@老师名字`：老师回答，扣的是房主 A 的额度。
  - 把 B 的额度用完再发一条：B 的队友不说话，只有 B 看到「额度用完」提示，A 的队友照常回答。
  - B 连续发很多条：A 的队友因回答 B 而发言，一小时最多 15 次，之后只有 B 自己的队友回答。
- **隐私**
  - 让 A 的队友回答一段之后，到 A 的队友资料「记忆」里能看到带「[来自联机]」的新记忆；B 那边没有这条记忆。
  - 队友不会说出主人在别处的学习记录。
  - 有人说出自己的学校或电话时，AI 不复述，并提醒大家保护隐私。
- **管理**
  - A 换一个邀请码：旧链接加入时提示房间不存在，新链接可以加入。
  - A 移出 B：B 的页面马上显示「已经不在这个房间里了」，再用邀请码也进不来。
  - A 关闭房间：双方都还能看到记录，但都不能再发言，AI 也不再回答。
  - A（房主）离开：房间随之关闭。
- **举报与屏蔽**
  - B 举报 A（选一个原因，写一句说明）：显示「已收到举报」。用下面的 SQL 能查到这条举报。
  - B 屏蔽 A：B 不再看到 A 的消息；A 新开房间后，B 凭邀请码进不去；B 开的房间，A 也进不去。
  - 取消屏蔽后恢复正常。
- **保留**
  - 免费账号 B 看到的房间，在最后一次活动 7 天后从「我的房间」里消失；Max 账号 A 保留 90 天。
  - 房间里只要还有 Max 成员，就按 90 天保留；过期后整间房连内容一起删除。

查看与处理举报（Supabase SQL Editor；暂时没有管理端页面）：

```sql
-- 未处理的举报：举报人、被举报人的昵称（不含邮箱），所在房间与原因。
select r.created_at, r.reason, r.detail, r.message_id, room.title,
       reporter.nickname as reporter, reported.nickname as reported, r.room_id, r.reported_id, r.id
from public.multiplayer_reports r
left join public.multiplayer_rooms room on room.id = r.room_id
left join public.multiplayer_room_members reporter on reporter.room_id = r.room_id and reporter.user_id = r.reporter_id
left join public.multiplayer_room_members reported on reported.room_id = r.room_id and reported.user_id = r.reported_id
where r.status = 'open'
order by r.created_at desc;

-- 处理完一条后标记为已处理（把 id 换成上面查到的值）。
update public.multiplayer_reports set status = 'reviewed' where id = '00000000-0000-0000-0000-000000000000';
```

需要封禁账号时，沿用现有的封禁流程（`account_restrictions`）：被封禁的账号不能开房间或加入房间。

已知限制：
- 服务器回复是整条出现，没有逐字预览；
- 举报没有管理端页面，需要用上面的 SQL 处理；
- 同一房间里两位成员的队友编号相同（极少）时，只保留先加入那位的队友。
