# 服务器 / 账号系统 / 收款方案——详细规划

这份文档记录当前已经落地的账号、人工付款和三档订阅架构。
截至当前版本，Supabase 账号、服务端额度、账号订单恢复、私有付款凭证、管理员账号
审核、一次性链接、激活码、月度订阅和模型权限已经接入。

## 零、先澄清一个概念：不需要"建服务器"

现在这个 app 从一开始就没有、以后也不需要去租一台传统意义上的服务器（阿里云 ECS
那种 24 小时开机的机器）。现在的架构是"无服务器"（serverless）：Netlify 帮你托管
网页，AI 请求打到 Netlify 的一个小函数（`netlify/functions/ask-claude.js`），这个
函数平时不占用任何资源，有请求来了才临时运行一下，用完就销毁。接下来要加的账号系统
和数据库，用的也是同一种模式——不是"买一台机器装数据库"，而是注册一个云服务，
它给你一个网址和一把 key，你的 Netlify 函数用这把 key 通过网络请求去读写数据，
本质上和现在调用 DeepSeek API 是同一种打法，只是调用对象换成了数据库。所以"建服务器"
这个说法其实不准确，更准确的说法是"接入几个云服务"。

## 一、要接入的两类云服务

### 1. 账号系统 + 数据库：推荐 Supabase

**Netlify 自己有什么：** Netlify 有自己的数据库产品（Netlify DB，底层是 Neon
Postgres，2026 年 4 月刚转正式版）和自己的登录产品（Netlify Identity，2026 年 2 月
官方明确表态会继续长期支持，没有被砍）。理论上可以完全用 Netlify 自家这两样拼起来。

**但更推荐 Supabase**，理由：

- 账号登录（Auth）和数据库（Postgres）在一个平台里，一次注册两样都有，不用分别对接
  两个服务
- 免费额度对现在这个体量完全够用：500MB 数据库空间、5 万月活跃用户、认证用户数量
  不限——这个 app 不可能在近期用满这些额度
- 不跟 Netlify 绑死，以后哪天想换托管平台（比如从 Netlify 换到别的），账号和数据可以
  原封不动搬过去，因为 Supabase 是完全独立的服务，跟 Netlify 之间没有任何"专有"依赖，
  就是普通的网络请求
- 社区大、文档全、遇到问题容易搜到答案，对独立开发者比较友好

### 2. 收款：见下面第三节，这块目前没有一个"接了就一劳永逸"的服务，要单独规划

## 二、已经落地的 Supabase 结构

数据库区域为新加坡，Email 登录已开启。数据库脚本保存在：

- `supabase_initial_schema.sql`：建立 `profiles`、`admin_users`、`payment_orders`、
  `usage_entitlements`，开启 RLS，并创建私有 `payment-proofs` Storage bucket；
- `supabase_subscription_runtime.sql`：添加三档订阅字段、周期额度、模型使用统计和
  `consume_subscription_usage` 原子扣减 RPC；同时保留旧 `consume_account_usage` 的兼容包装。
- `supabase_usage_refund_runtime.sql`：在模型请求失败时精确退回本次消耗的月度或补充包
  额度，并提供 `refund_subscription_usage`；它必须在 v3 之前执行。
- `supabase_advance_credit_v3.sql`：补齐首次订阅预支字段，并最后重建带预支目标套餐授权的
  `consume_subscription_usage` RPC。部署顺序是 initial → subscription → refund → v3；v3
  之后不要再执行旧的 advance runtime 脚本。
- `supabase_payment_state_machine_v2.sql`：增量建立付款状态机 v2 的订单分组、操作台账、
  正式权益去重和 create/register/finalize/admin/cleanup RPC。它只保存订单生命周期与当次
  已计算的业务事实，不复制价格、具体额度、套餐功能或模型目录；这些继续由
  `shared/billing.ts` 和服务端权益层维护。
- `supabase_payment_state_machine_v2_tighten.sql`：完成历史异常检查后再执行的收紧迁移，
  包含 created 草稿、pending_review 凭证完整性约束、条件状态转换 trigger、按
  subscription/top-up 分组的唯一 open-order 约束，以及撤销付款表直接 DML。
- `supabase_deepseek_token_billing.sql`：必须在 v3 之后执行，建立只供服务端使用的
  `token_usage_ledger`，并提供 DeepSeek 的 reserve → provider_started →
  provider_completed → settle/release RPC。预扣额会原子缩小到当前可用余额，真实 token
  在结算余额前先持久化；结算超出预扣时整笔退回并记录 `over_budget`。它复用最终版
  `consume_subscription_usage`，不会另起一套套餐权限规则。短暂结算故障会立即重试，并在
  用户下一次收费请求前自动恢复仍处于 `provider_completed` 的账本。

Netlify 与浏览器使用两组权限不同的变量：

- 浏览器：`VITE_SUPABASE_URL`、`VITE_SUPABASE_PUBLISHABLE_KEY`，仅用于 Supabase Auth；
- 服务器：`SUPABASE_URL`、`SUPABASE_SECRET_KEY`，仅供 Netlify Functions 验证用户、读取
  订单和变更权益。Secret key 绝不能使用 `VITE_` 前缀。

此外还需要 `DEEPSEEK_API_KEY`、`KOOZHAN_API_KEY`、Koozhan API 地址和独立的
`PAYMENT_TOKEN_SECRET`。三档价格由 `shared/billing.ts` 统一维护，不依赖前端传入的金额。
旧版无方案订单仍可使用可选的 `PAYMENT_AMOUNT_CENTS` 兼容变量。完整部署清单在
`README.md`，人工验收顺序在 `LOCAL-VERIFICATION.md`。

## 三、跟 Netlify 的"互通性"到底是什么样

说清楚一点：Netlify、Supabase、DeepSeek 这三个服务之间**没有任何专有协议或绑定关系**，
互相都是通过普通的 HTTP 请求 + 一把 key 来通信的：

- Netlify：托管网页 + 跑那个小函数（相当于"前台"和"传达室"）
- Supabase：存数据、管登录（相当于"档案室"）
- DeepSeek：负责真正生成 AI 回复（相当于"外包的老师"）

三者的连接方式都是"函数代码里 fetch 一下，带上环境变量里存的 key"，跟你现在
`ask-claude.js` 调用 DeepSeek 的方式完全一样。这意味着：以后想换掉其中任何一个
（比如从 Supabase 换成别的数据库，或者从 Netlify 换成别的托管平台），只需要改函数
里的那几行调用代码，不会牵扯到其他两个服务，也不存在"锁死在 Netlify 生态里"的问题。

## 四、额度、方案和模型权限

现在强制使用 Supabase 邮箱账号，不再给浏览器生成匿名设备 ID。每个新账号由数据库触发器
自动获得一条 `usage_entitlements` 记录，默认免费方案为 3 个标准额度、只能使用“默认”
模型，且锁定错题本、抽认卡、历史、讲题检查和报告。Plus / Pro / Max 都是按月订阅：

| 方案 | 价格 | 月度额度 | 模型 | 功能 |
| --- | ---: | ---: | --- | --- |
| Plus | ¥9.9 | 100 标准额度 | 默认 | 图片题和全部学习功能 |
| Pro | ¥19.9 | 300 加权额度 | 默认、Sonnet、Opus | 图片题和全部学习功能 |
| Max | ¥49.9 | 1000 加权额度 | 默认、Sonnet、Opus、Fable | 图片题和全部学习功能 |

模型权重由 `shared/billing.ts` 和数据库 RPC 同时固定为：默认 ×1、Sonnet ×2、Opus ×5、
Fable ×20。Pro 页面会显示灰色锁定的 Fable，服务端也会拒绝伪造的 Fable 请求；只有
Max 才能调用它。

Koozhan 请求开始时，Netlify Function 验证登录令牌，再通过 `consume_subscription_usage`
数据库 RPC 加锁并原子扣除模型权重，失败时调用退款 RPC。DeepSeek 请求则通过
`token_usage_ledger` 先预扣估算上限，调用供应商后先保存真实 token，再原子结算并退回差额；
只有供应商明确失败且没有 usage 时才释放整笔 reservation。两条路径都避免同时点击造成
重复放行或额度穿透。
清除缓存、关闭页面或换设备不会重置账号额度；登录同一个账号会读取相同权益。学习内容
（错题、抽卡、报告）仍是本地数据，这与账号权益同步是两条独立的数据线。

首次订阅订单的 `pending_review` 是一个临时授权状态：数据库中的真实 `plan_key` 仍保持
`free`，但统一的 effective entitlement resolver 会从同一账号的待审核新订阅订单读取目标
套餐，临时开放该套餐的全部功能和模型；额度/权重仍从 `usage_entitlements` 的真实
`quota_limit`、`quota_used` 和模型权重计算。批准后写入正式套餐并保留已经使用的额度；拒绝
或取消只回收尚未使用的临时上限。升级、续费/重复订阅、补充包和 legacy 订单不再产生新
预支，且老用户在 `pending_review` 期间原有方案绝不下调。

## 五、收款怎么收——按门槛从低到高，三条路径

这是目前最没有"标准答案"的一块，如实列出几个选项，最终怎么选需要你自己判断，
这不是我能替你做的商业/合规决定。

**路径 A：走官方正规流程——先注册"个体工商户"**

免费、全程线上，很多地方当天就能办完（不需要租办公室，家庭住址可以作为经营地址）。
有了营业执照之后，分别去微信支付商户平台（pay.weixin.qq.com）和支付宝开放平台
（open.alipay.com）申请正式商户号，需要提交营业执照 + 经营者身份证。微信支付这边
另外还有一个"小微商户"类目，门槛更低——不需要营业执照，只要身份证加一些辅助材料
（比如网店链接、经营场所照片），但支持的收款额度和场景可能有限制，具体以微信支付
官网当时公示的规则为准。

优点：正规、长期稳定，以后规模变大不用再折腾一次。缺点：涉及一次实名的工商注册，
需要你自己判断是否愿意留下公开的经营者身份信息；具体最新流程建议直接去你所在地的
政务服务网或"电子税务局"小程序核实，这块地方性政策容易变化，网上的教程未必是最新的。

**路径 B：支付宝"AI 收"（2026 年 4 月刚上线的新产品，值得优先研究）**

这是支付宝专门为"AI 应用/Agent 按次收费"场景推出的新产品，卖点是个人开发者不需要
营业执照就能接入（大致流程是入驻签约、创建应用、安装 SDK 三步），而且截至 2026 年
12 月 31 日，个人开发者使用是 0 费率。这跟你现在这个场景（一个 AI 学习工具，按次数
或按订阅收费）方向上很契合，值得优先去支付宝开放平台看最新文档。需要提醒的是：
这个产品刚上线几个月，我搜到的资料比较有限，具体能不能支撑"包月订阅"这种收费模式
（而不只是按单次调用扣费），以及免费政策到期后怎么收费，都需要你自己去核实最新细则。

优点：门槛最低、目前免费、是官方产品不是灰色地带。缺点：产品很新，长期政策和稳定性
都还有不确定性，0 费率也明确写了是限时的。

**路径 C：第三方聚合支付（码支付、V 免签、PayJs 一类）**

原理大多是监控你自己的微信/支付宝收款提醒来触发到账回调，把个人账号包装成一个能被
代码调用的接口。优点是不需要营业执照、接入快。但要如实说清楚风险：这类服务大多处于
微信/支付宝用户协议的灰色地带（本质是用个人账户做经营性收款），存在账号被限制甚至
冻结的风险；不少服务只靠匹配"金额+时间"来判断到账，容易错单；第三方平台的费率通常
也比官方商户号更高（大约千分之六）。这条路只适合短期、极小规模的测试，不建议作为
真正要长期运营的产品的收款方式。

**一个供参考的优先级建议**

如果现在的目标只是想低成本验证"有没有人愿意为这个付费"，可以优先研究路径 B
（支付宝 AI 收）——门槛最低、官方、目前免费。如果验证下来确实有需求、打算认真做，
再考虑要不要走路径 A 把个体工商户注册了，一次性投入换长期稳定。路径 C 不建议作为
长期方案。

以上收款相关信息来自网络公开资料整理，不是法律或财税建议，具体政策、费率、材料
要求都可能变化，实际操作前建议直接到官方平台（微信支付商户平台、支付宝开放平台、
当地政务服务网）核实最新要求。

**实际选定的方式：个人收款码 + 三阶段凭证提交 + 人工核销 + 一次性激活（已经实现）**

考虑到目前就是家人朋友这种小范围场景，Albert 决定先直接用自己的个人收款码收钱，
不走上面 A/B/C 任何一条自动化路径。网站生成订单编号，用户扫码付款；收款码正下方提醒
用户付款后截图，并要求截图能看到金额和时间；订单可以先建立，但必须经过“登记凭证 →
提交审核”才会进入人工审核。管理员仍以微信账单为准。第一次订阅购买只有在最终提交审核的
同一数据库事务中才可能获得临时额度，其他订单要等人工审核。
Albert 在管理页确认实际到账后批准订单；首次新订阅直接转正，其他订单仍通过一次性激活
流程。路径 A/B/C 先搁置，等用户规模大到无法人工核销时，再改成微信或支付宝商户 API 的
支付回调。

## 六、账号/数据库这条线目前的状态

- 已完成：邮箱注册、登录、验证、找回密码；免费账号 3 个标准额度；Plus / Pro / Max
  月度额度和模型权限；订单在关闭页面或换设备后可恢复；管理员权限由 `admin_users`
  控制；付款截图为私有；人工确认到账后签发一次性取码链接；激活后删除付款截图。
- 预支规则：只有第一次订阅购买在 finalize 后才可能预支；升级、续费/重复订阅和补充包
  不预支；v2 已存在的 returning 订单只保留读取与回收兼容性。订单刚建立或只登记凭证时，
  不改变 effective plan、额度或模型权限。
- 当前商业规则：个人微信收款码 + 人工核对。新订单按 Plus ¥9.9、Pro ¥19.9、Max ¥49.9
  创建；升级按 Plus→Pro ¥10、Plus→Max ¥40、Pro→Max ¥30 收取补差价。
- 兼容规则：历史上已经激活的旧订单仍保留 `lifetime` 永久权益，不会被订阅迁移误降级；
  新的订阅订单会写入 `plan_key`、`payment_kind` 和周期字段。
- 尚未自动化：真实到账通知和微信/支付宝支付回调。当前管理员仍要主动打开审核页。

## 七、权益边界与周期行为

“能不能用”的判断不能散落到 React 按钮或各个 Netlify Function 中。当前
`check-usage` 和 `ask-claude` 都通过同一个服务端权益边界，并返回或使用：

- `accessMode`：`free`、`subscription`、`lifetime` 或本地 `local_unlimited`；
- `basePlanKey` / `effectivePlanKey` / `pendingAdvanceApplied`：实际存储方案与当前生效方案；
- `allowedModels`、`selectableModels`、`modelAvailability`、`features`、`canUploadImages`：前端展示和功能门控所需权限；
- `quotaLimit`、`quotaUsed`、`remaining`、`modelUsage`、`quotaBasis`：当前周期的加权额度统计；模型权限与剩余额度分别判断；
- `periodEndsAt`：订阅周期结束时间；过期后服务端回落到免费方案。

Koozhan 的数据库扣减放在 `consume_subscription_usage` 原子 RPC 中：先锁定权益行，再验证
模型权限和额度，最后一次性写入总额度与模型分项统计。DeepSeek 由 token 账本的 reserve
和 settle/release RPC 负责同样的原子性。前端的灰色锁、剩余数字和升级入口只是用户体验层，
不能代替服务端检查。

产品目录的边界保持清楚：价格、具体套餐额度和套餐功能清单继续由现有的
`shared/billing.ts` 维护；本次新增的 pending resolver 只把合法订单映射成 effective plan，
不在付款或任务 SQL 状态机里复制这些目录。额度扣减仍复用已有的原子 RPC，避免再出现第二套
扣减、权重或余额解释。

三档方案的原价和升级补差价二维码由 `src/subscription/SubscriptionPage.jsx` 映射，
服务器仍会根据 `shared/billing.ts` 重新计算金额，因此不能通过修改浏览器请求少付款。
后续如果接入商户支付回调，只需替换人工核验这一段，不应改变订单绑定账号和权益边界。

## 八、Albert 自己不受这套限制——本地免费、Netlify 线上收费

Albert 明确提了一句：不要对自己收费，而且以后所有改动都要保持"本地这边是不收费
版本、Netlify 线上是收费版本"这个区分。做法上**没有拆成两份代码**（拆成两份要
一直手动同步，以后每加一个新功能都要改两遍，很容易漏改、越改越乱），而是同一份
代码用一个环境变量 `UNLIMITED_MODE` 来区分：

- 本地 `.env` 文件里设 `UNLIMITED_MODE=true`：本地开发/测试时（`netlify dev`）
  完全跳过免费次数检查，不会消耗真实额度，也不会被自己加的限制卡住
- Netlify 线上环境变量里**不设**这一条：访问已部署网址的所有人（包括妹妹和其他
  真实用户）该受什么限制、正常受什么限制，行为跟没有 `UNLIMITED_MODE` 之前完全
  一样
- 副作用：本地这份 `.env` 现在不能再像以前一样整份"Import from a file"直接导入
  Netlify 后台了，会连 `UNLIMITED_MODE` 一起带上去——Netlify 那边环境变量要手动
  一条条加，具体写在 README.md 和 `.env.example` 里

如果 Albert 自己想用已经部署好的线上网址（不是本地 `netlify dev`），线上仍按真实
用户流程处理：创建订单后在管理页人工批准并输入激活码，不提供前端绕过按钮。

这个"一份代码+环境变量区分环境行为"的模式，以后每次给收费/限额这条线加新功能，
都应该延续下去：新功能默认检查 `UNLIMITED_MODE`，本地开发时自动绕过，不需要每次
都单独想办法。
