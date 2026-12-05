# StudyWAM — 部署到 Netlify

这是一个可以独立部署的网站版本。AI 相关的两个功能（做题引导、讲题检查）
通过 Netlify Functions 代理调用模型服务，API key 只保存在服务器端，不会暴露
在网页代码里。账号、额度、订阅订单和权益保存在 Supabase；错题、学习卡片和
历史摘要的文字部分可通过云备份跨设备同步。普通历史图片仍只保存在当前浏览器；Pro、旧版 Pro、
永久权益和管理员账号会把错题本图片压缩为最长边 720 px 的 JPEG 副本存入私有云空间。

所有套餐使用同一套 AI 产品入口，生产请求统一经过现有 DeepSeek adapter。套餐只区分
StudyWAM 学习能力与周期 AI 用量，不向用户展示模型品牌、模型权重、point、credit 或 token。
旧历史中的 model id 仍可读取，但不能再作为新请求的模型选择入口。

## 第一步：申请 API key

1. 打开 https://platform.deepseek.com ，注册/登录并创建 DeepSeek API key，复制
   保存好（只显示一次）。所有文字和图片请求统一使用原生多模态模型
   `deepseek-flash`（模型版本 `DeepSeek-V4.1-Flash`）。
2. 在 DeepSeek 后台设置成本告警和用量限额，避免配置错误或异常请求造成意外支出。

## 第二步：把代码放到 GitHub

1. 在 GitHub 新建一个仓库（可以设为 private）
2. 把这个文件夹的内容推上去，例如：
   ```
   cd math-study-companion
   git init
   git add .
   git commit -m "init"
   git branch -M main
   git remote add origin <你的仓库地址>
   git push -u origin main
   ```

## 第三步：在 Netlify 部署

1. 打开 https://app.netlify.com ，用 GitHub 账号登录
2. 点 "Add new site" → "Import an existing project"，选刚才的仓库
3. Build 设置会自动读取 `netlify.toml`（build 命令 `npm run verify`，
   发布目录 `dist`），一般不用改，直接点 Deploy
4. 部署完成后，去 Site settings → Environment variables，添加：
   - `VITE_SUPABASE_URL` = Supabase Project URL
   - `VITE_SUPABASE_PUBLISHABLE_KEY` = Supabase Publishable key（只给浏览器登录使用）
   - `SUPABASE_URL` = 同一个 Supabase Project URL
   - `SUPABASE_SECRET_KEY` = Supabase Secret key（只放服务器端，绝不能加 `VITE_` 前缀）
   - `DEEPSEEK_API_KEY` = 做题、聊天、讲题检查、查找错题和生成类功能使用的 key
   - `DEEPSEEK_*_CREDITS_PER_1K` = 可选的 DeepSeek token → 产品 credit 换算值；不填时使用代码内默认值
   - `PAYMENT_TOKEN_SECRET` = 用 `openssl rand -hex 32` 生成的独立随机密钥
   - `PAYMENT_MAINTENANCE_BATCH_SIZE` = 可选，付款维护任务单轮数量，默认 25、最大 100
   - `PAYMENT_OPERATION_RETENTION_DAYS` = 可选；只有明确决定 operation ledger 保留天数后才设置，不设置则不清理 `payment_operations`，且永不删除 `entitlement_grants`
   - `BATCH_CHECK_WORKER_SECRET` = 再用 `openssl rand -hex 32` 生成一枚不同的独立随机密钥，只用于“查找错题”提交函数调用后台函数；不要与付款密钥或 Supabase 密钥共用
5. 在 Supabase SQL Editor 按顺序执行 `supabase_initial_schema.sql`、
   `supabase_subscription_runtime.sql`、`supabase_usage_refund_runtime.sql`，最后执行
   `supabase_advance_credit_v3.sql`。第一个脚本建立账号、订单、权益和私有付款截图空间；
   后续脚本分别添加订阅/周期额度、失败退额和首次购买预支权限；在所有旧订阅/预支脚本中，v3 必须最后执行，
   因为它会把预支期间按目标套餐授权的最终 `consume_subscription_usage` RPC 写入数据库。
   如果线上已经有按自然月生成的活动订阅，再额外执行一次
   `supabase_subscription_period_v2.sql`，它会把有明确首次订阅订单锚点的活动周期修正为
   “订单创建时间 + 固定 30×24 小时”；没有可靠订单锚点的旧数据会保留，等待人工核对。
   不要在 v3 之后重新运行旧的 `supabase_advance_credit_runtime.sql`、
   `supabase_advance_credit_v2.sql` 或 `supabase_advance_quota_used.sql`；已经运行过旧脚本
   也不影响，重新按上述顺序跑到 v3 即可。随后执行 `supabase_payment_state_machine_v2.sql`
   （只做增量结构和 RPC，不复制价格、具体额度、套餐功能或模型目录），再执行
   `supabase_app_settings.sql` 和
   `supabase_cloud_backup.sql`、`supabase_wrong_book_image_cloud.sql`，再执行 `supabase_deepseek_token_billing.sql`、
   `supabase_provider_token_billing_v2.sql`，随后执行 `supabase_study_reply_jobs.sql` 和
   `supabase_study_reply_jobs_receipts.sql`，接着执行 `supabase_community.sql`、
   `supabase_card_generation.sql` 和 `supabase_practice_generation.sql`，再执行
   `supabase_subscription_billing_v3.sql` 与 `supabase_wrong_book_image_quota.sql`，再按顺序执行
   `supabase_batch_check_jobs.sql`、`supabase_batch_check_jobs_b1_b5.sql`、`supabase_batch_check_jobs_ef.sql`，建立全站模式配置、云备份表以及统一 DeepSeek 的
   token 预扣/结算账本、学习卡片/练习题后台任务、权限和索引。错题图片脚本会建立私有云空间：只保存错题本图片的
   720 px JPEG 副本，不上传普通做题历史图片。`supabase_subscription_billing_v3.sql` 必须在
   卡片/练习任务表和 token/provider 账本之后执行，因为它会复用账本并写入最终版
   `consume_subscription_usage` 及固定任务结算函数。全部脚本执行完后，再执行一次
   `supabase_service_role_grants.sql`，为已经存在的账号、订单、权益、云备份和 token 账本补齐
   显式 `service_role` 表权限；其中付款订单只保留读取权限，付款状态必须走受保护 RPC。
   这个脚本可重复执行，不会修改数据或浏览器权限。EF 迁移会在
   批量检查结算前保存解析结果和真实用量，恢复收费前必须执行。图片回答 receipt 迁移只增加
   provider/lifecycle/billing-operation 记录和服务端 RPC；价格、具体额度和套餐功能仍由现有
   billing 代码与 token 账本负责，不复制进这套 SQL 状态机。服务端三阶段付款路径稳定、
   且先确认没有历史异常后，最后再执行 `supabase_payment_state_machine_v2_tighten.sql`；
   它会删除旧的全局 pending 唯一索引、启用 created/pending_review 约束和状态 trigger，
   并撤销付款订单直接 DML。发现异常时应停止，不要伪造 proof 或提交时间。
   付款发布收尾按独立顺序执行：先运行只读的 `supabase_payment_release_inventory.sql`，
   再运行当前版本的 `supabase_advance_credit_v3.sql`、`supabase_deepseek_token_billing.sql`、
   `supabase_payment_release_closure.sql` 和 `supabase_admin_grants.sql`；随后运行
   `supabase_payment_backfill.sql`（只登记历史 activated grant，不重发权益），部署包含
   `payment-maintenance-scheduled` 的 Functions，最后再次运行 inventory SQL。若首次 inventory
   显示 `activated_order_count = 0`，backfill 会安全 no-op。
   F11 候选迁移在既有账号、权益与云备份迁移之后依次为 `supabase_notebook_study.sql`、
   `supabase_notebook_materials.sql`。本任务只写迁移，未执行。资料表与 RPC 只授予
   `service_role`；真实 PostgreSQL 编译、角色权限及并发事务仍须独立核验后再启用。
   材料迁移添加的 `usage_entitlements` AFTER trigger 只维护 F11 失权标记，不写权益或
   旧账本；它涉及共享表，已迁移后的关闭状态仍有标记维护成本。资料保留 90 天，恢复
   权益清除失权标记，再失权重新计时。R2 binding 尚未配置、不创建桶；缺 binding 保留
   旧清理路径，有 binding 时即使功能关闭也继续清理既存资料，避免遗留私有对象。
   第6资料阅读固定使用本地 `pdfjs-dist@6.4.299` legacy worker；PDF、中文CMaps、字体
   与解码资源按需加载，不访问外部CDN、不进入PWA安装预缓存。该版本要求Node
   `>=22.13.0 || >=24`；本任务环境24.19满足，未更改生产Node配置，旧手机仍须独立验收。
   第7逐页识别再新增 `supabase_notebook_material_recognition.sql`，须在资料迁移及既有
   `supabase_provider_token_billing_v2.sql`、`supabase_study_admission.sql` 之后执行；本任务
   同样未执行。任务与单页回执只允许服务端访问，须先确认报价并由学生明确同意；未知
   调用结果保留预扣，禁止自动重发。权限核对查询与未验收范围见
   `docs/verification/t6/batch7/RECOGNITION.md`，第8工具接入仍待T5合并。
6. 在 Supabase → Authentication → Sign In / Providers → Email 中保持
   **Confirm email** 开启；再到 Authentication → Email Templates → Confirm signup，
   把确认邮件改为显示 6 位验证码。模板正文至少需要包含 `{{ .Token }}`，例如：
   ```html
   <h2>StudyWAM 注册验证码</h2>
   <p>请输入以下 6 位验证码完成注册：</p>
   <p style="font-size:32px;font-weight:700;letter-spacing:8px">{{ .Token }}</p>
   <p>如果不是你本人操作，请忽略这封邮件。</p>
   ```
   中英两版的完整模板（含 Reset Password）见 `docs/SUPABASE_EMAIL_TEMPLATES.md`，按账号资料里的界面语言显示。前端的“重新发送”按钮使用 60 秒冷却，
   最终是否允许发送仍以 Supabase 的服务端限制为准。
7. 添加完环境变量后，回到 Deploys 页面，手动点一次 "Trigger deploy"
   （环境变量只在部署时生效，加完变量要重新部署一次）
8. 当前正式网址是 `https://study-wam.netlify.app/`。Supabase 的 Site URL 和
   Redirect URLs 也必须使用这个新网址，不能继续保留旧域名作为默认地址。

## 本地预览（可选）

如果想在自己电脑上先看看效果：

```
npm install
npm install -g netlify-cli   # 只需装一次
npx netlify dev --port 8888
```

`netlify dev` 会同时启动网页和 serverless function，比直接用
`npm run dev` 更接近线上效果（因为 AI 功能依赖那个 function）。
本地跑之前，把 `.env.example` 复制为 `.env`，填入 Supabase、DeepSeek
和一次性链接密钥。只查看普通学习功能时可以保留 `UNLIMITED_MODE=true`；验证
真实免费额度和付款流程时必须删除它或改为 `false`。完整步骤和预期结果见
`LOCAL-VERIFICATION.md`。

## 关于知识点章节

错题现在会同时打两个标签：**章节**（二次函数/圆/相似...）和**错误类型**
（审题错误/计算失误...）。默认章节列表是初三数学国家课程标准范围内的
通用主题，跟具体教材版本（人教版/北师大版/苏科版...）无关；如果她的
教材有默认列表里没有的章节，在选章节的时候点"+ 自定义"，输入一次就会
记住，以后都能选。

报告页里"薄弱章节"图表就是靠这个统计出来的——这是诊断价值最高的一块，
比"她粗心"这种笼统结论更有用。

## 关于科目切换

页面顶部现在有一排科目切换按钮：**数学 / 化学 / 物理 / 生物**（代码里
是按"科目配置"的方式做成通用的，以后再加新科目也不用改架构）。切到
哪个科目：

- "做题引导"和"讲题检查"就用哪个科目专属的引导方式——数学是纯步骤
  引导；化学、生物这类概念性比重高的科目，会先问她能不能自己说出相关
  概念、结构或功能，只有真正涉及计算才转成逐步引导；物理居中，既有
  规律/现象的理解，也有代公式计算的部分
- "错题本"和"报告"页也只显示当前科目的数据，四科的错题、图表完全分开，
  互不干扰
- 章节列表（"+ 自定义"那个）也是分科目记的，各科的自定义章节不会
  混在一起

已有的旧错题数据会自动全部归到"数学"名下，不用手动处理。做题对话开始
之后中途切换顶部的科目按钮不会影响这一次对话——同一次对话从头到尾用的
是发起时选的那个科目，避免半路换了引导风格。

因为你们初中的"科学"是物理+化学+生物合并计分的一门课（不是三门独立
考试），报告页在这三科任一科目下，会多出一个"科学汇总"切换：可以选
"仅当前科目"，也可以选"科学汇总（物理+化学+生物）"把三科的错题、
薄弱章节、错误类型合在一起看——诊断价值最高的其实是这个合并视图，
因为它才对应她真实的考试结构和分数。数学不受影响，还是单独一科。

化学、物理、生物默认的章节列表和引导提示词都是照着国家课程标准草拟的一版，用下来觉得
引导方式不对味、或者章节分类不合适，都可以再调整。

## 关于费用和用量

普通 AI 请求通过 DeepSeek 使用同一条真实用量结算链路：
预扣本次可能消耗的最大 credit → 调用对应供应商 → 读取返回的 token usage → 按真实用量结算 →
把未使用的预扣额度退回原来的月度额度或补充包余额。预扣和结算都在服务端通过只授予
`service_role` 的 Supabase RPC 完成，浏览器不能伪造 token 或 credit。

收费模式会把预扣额自动缩小到账号当前真正可用的额度，再由这笔额度反推本轮
`max_tokens`；余额足够时仍可使用对应模型的完整输出上限。实际用量如果因供应商
估算差异或重试超过预扣，本轮回答不交付、预扣全额退回，并在 token 账本中记录真实
用量和 `over_budget` 状态。调用供应商前账本会先进入 `provider_started`，模型返回后再把
真实 token 持久化为 `provider_completed`，最后才修改余额；因此已经产生成本的请求不会
被 15 分钟过期清理错误退款。结算短暂失败时会立即幂等重试一次；仍失败则保留账本证据，
并在该用户下一次收费请求前自动恢复结算。

按 token 计费模型的内部换算公式为：

`内部用量 = ceil(输入成本 + 输出成本 + 推理成本 + 图片成本)`

这里使用加法，因为四类 token 都是消耗；减法会让 token 越多反而扣得越少。模型返回的
`completion_tokens_details.reasoning_tokens` 会从可见输出中拆出，图片 token 只有服务商明确
返回时才单独计入，避免重复计算。服务商没有返回 usage 时，为避免已经产生的成本无人承担，
会按本次预扣上限结算并在账本中标记 usage unavailable。

当前“内测期间全部免费”和本地 `UNLIMITED_MODE=true` 都跳过真实 credit 账本，不扣账号额度；
关闭内测免费模式后，所有生产 AI 请求都走上述 DeepSeek 预扣/结算链路。API 不接受 JavaScript 的
`Infinity`；同步请求仍受供应商上下文窗口和 Netlify 执行时间限制，批量任务使用受控输出预算。

## 关于错题分类与报告

点击“加入错题本”会立即保存，不会先强制用户填写分类。保存成功后，提示下面会出现
“完善错题信息”，可以当场填写，也可以点“以后再填”。题目类型和错误原因都有固定选项；
需要更细的名称时选择“其他”并输入自己的文字。错题本中每道题都可以随时点“编辑分类”重新修改，
自定义的题目类型会记在当前科目的选项里，之后可以继续使用。

报告中的“分类完整度”按当前报告范围统计，例如“已分类 18 / 25 道”。题目类型图表只保留数量
最多的前 5 类，其余合并成“其余类型”；图表下面仍保留同样排序的列表，并可点“查看全部”展开
滚动查看完整分类。图表继续使用竖向柱状图，每项同时显示题数和比例。没有填写的题目统一显示为
灰色的“未分类”，不参加薄弱类型排名；错误原因的“未填写”也单独显示。

## 关于拍照录入

"做题"页现在支持直接拍照/传图和语音输入，不用把带图的题目一字一字打出来；开始做题后，每一轮追问也
都可以继续附加图片，免费账号每轮最多 3 张，付费方案每轮最多 4 张，可以只发图片，也可以同时补充文字。这种能力属于“多轮多模态对话”：
模型不仅能结合前文，还能在后续轮次继续读取新图片。图片会先在浏览器里压缩缩放再发送，既省
流量也省 token。

上传 1–4 张做完的作业后，可以点“帮我找错题”。服务端固定使用统一 AI，一次请求返回
带图片序号和题号的结构化清单，不输出答案或解析；任何长度截断或无效清单都会整次失败，
不会把半截结果显示成成功。点击清单中的题目会复用现有苏格拉底引导。

只有开始做题时的题目图片会在“加入错题本”后额外保存在当前浏览器的 IndexedDB 中，以便以后
点“去重做”时恢复原图；错题图片总量上限为 100 MB。Pro、旧版 Pro、永久权益和管理员账号还会上传
最长边 720 px 的 JPEG 副本到私有云空间，普通历史图片不会上传。加入错题本时如果
没有补充文字说明，会保留一个占位文案，但图片仍然可以恢复。后续对话中补充的图片只参与当前
对话，不会长期保存。做题和讲题检查的文字输入旁都可以点击“语音输入”；浏览器不支持时仍可直接输入文字。
错题本中的既有条目可以继续修改题目文字和分类；Pro、旧版 Pro、永久权益及管理员还可以添加、预览或删除
该条目的题目图片，每道最多 4 张。“手动记一道”也遵循相同规则，可以在新建错题时直接上传图片。
免费和 Plus 账号不会出现图片上传或编辑控件，原有图片保持不变。

讲题检查成功后的题目、你的讲解和 AI 反馈会写入“历史记录”，并按科目分为“做题历史”和
“讲题历史”。当前浏览器和云备份都只保留最近 30 次历史，超出的旧记录会永久清除题目摘要；云端会留一条不含内容的删除标记，防止其他设备把旧记录重新同步回来。启用云备份后会同步题目、结论和
必要摘要，但不会同步原图或每轮图片。清除浏览器网站数据仍会删除本机图片和未同步内容。

文字和识图功能统一使用 `deepseek-flash`（模型版本 `DeepSeek-V4.1-Flash`）。
这是同一个原生多模态模型，不会因为请求带图片而切换到另一型号。

## 关于本地备份与恢复

底部“备份”页可以把当前浏览器里的错题本、错题图片、学习卡片、自定义章节和两类历史记录导出为一个
`.studywam.json` 文件。恢复时采用非破坏性合并：同 ID 的错题和学习卡片保留当前版本，历史记录保留
更新时间较新的版本，缺少的记录和图片才会补入，因此不会先清空当前数据。

备份文件只包含学习数据，不包含账号密码、Supabase 登录凭据、付款订单、订阅方案或使用权益。
恢复前会先校验文件格式和大小；格式错误、来自未来版本或会让错题图片超过 100 MB 的文件会被拒绝。
备份文件仍可能包含题目文字和图片，请像保管私人学习资料一样妥善保存。

## 关于学习卡片

新加了一个"学习卡片"tab，专门给物理、化学、生物这类需要死记硬背的知识点
用——跟错题本不一样，错题本是"做错了才记录"，学习卡片是主动提前刷，不需要
先做错一次。

加卡片是纯手动：科目从下拉框选（物理/化学/生物/数学/其他），章节是自由
填写（不像错题本章节那样有预设列表，暂时还没摸清物化生的知识点体系要怎么
分才跟教材版本无关，所以先让你自己填），再写正面（问题/术语）和背面（答案
/解释）。

复习方式是一次一张卡片：先看正面，点"揭晓答案"看背面，再按"轻松想起来
/想了一会儿/还是不会"三档打分，背后复用的是跟错题本一样的 SM-2 算法，
间隔到 60 天算掌握。新加的卡片当天就能刷，不用等到第二天（这点跟错题本
不一样，错题本是特意等一天，让她先"睡一觉"再重做）。

这个功能还没有批量导入或拍照识别，也还没接入"报告"页的图表——先看手动
加卡片、跑通复习流程好不好用，之后再考虑要不要扩展。

## 关于免费额度、订阅和付款

在售方案只有 Free 和 Pro（内部 plan key 仍是 `max`，2026-10-23 起显示名改为 Pro）。
Pro 的周期固定为 30 天；Free 按任意连续 5 小时滑动窗口最多使用 20 点，每笔用量在使用满
5 小时后逐笔恢复，不会统一重置。中文界面把后台点数称为「使用额度」，用户只看到剩余百分比
（Free 也显示），不看到后台点数。使用额度按每次请求的实际模型成本扣：日常提问用得少，
长推理、长回答用得更多；实际费用超过预扣时，按真实费用扣到余额为止
（`supabase_token_overbudget_cap_v1.sql`）。

| 方案（显示名） | plan key | 价格 | 后台周期用量 | 主要权益 |
| --- | --- | ---: | ---: | --- |
| Free | `free` | ¥0 | 20 / 任意连续 5 小时 | 苏格拉底式做题、AI 对话、本地文字+图片历史 |
| Pro | `max` | ¥49.9/30天 | 3000 / 30天 | 全部功能，约 3000 道常规题 |
| 旧版 Plus（停售） | `plus` | ¥9.9/30天 | 200 / 30天 | 到期前照常使用，可补差价升级到 Pro |
| 旧版 Pro（停售） | `pro` | ¥19.9/30天 | 400 / 30天 | 到期前照常使用，可补差价升级到 Pro |

付款仍采用“个人微信收款码 + 建单/登记凭证/提交审核三阶段 + 管理员人工核对 + 一次性
激活”的方式。订单建立后不会立刻进入审核，也不会提前发放额度；付款截图登记成功并由
用户明确点击“提交审核”后，订单才进入 `pending_review`。截图需要能看到支付金额和
支付时间，管理员仍必须以微信账单实际到账为准。

1. 用户在“订阅”页选择方案，系统按服务器端固定价格生成订单编号。
2. 页面展示对应原价或升级补差价二维码；点击“我已付款，建立订单”前会二次确认
   “确认你已经完成支付了吗？”。这一步只创建 `created` 订单；随后用户登记付款截图，
   再点击“提交审核”。
3. Albert 登录后在“我的”页面打开付款审核，对照微信账单确认实际到账，再批准订单；只有
   服务端识别为管理员的账号才会看到这个入口。
4. 只有账号第一次购买订阅时，在“提交审核”的数据库事务中才可能临时获得目标套餐的
   功能和临时用量；管理员批准后转为正式套餐，拒绝或取消则回收未使用部分。
   订单仍是 `created` 或只登记了截图时，不会改变账号的 effective plan 或学习能力。
5. 升级、续费/重复订阅和补充包不预支，必须等管理员核对；已有付费方案提交升级订单时，
   `pending_review` 期间不会降低原有 `plan_key` 或权限。
6. 首次新订阅由管理员批准后直接开通；升级、补充包和旧版订单仍通过一次性链接取码，
   回到原账号输入激活码。旧版 Plus→旧版 Pro、旧版 Plus→Pro（`max`）和旧版 Pro→Pro（`max`） 仍只支付对应差额，并保留当前周期。

订阅周期不是按自然月的 1 号或月底计算，而是从首次订阅订单创建时间起固定 30×24 小时。
后续升级会保留当前周期的起止时间；周期结束后服务端会重置为免费方案并重新开始免费额度。

做题和讲题时不再显示实时剩余额度，额度、当前周期和充值补充包记录统一收在“我的”页面。
只有在额度使用到当前周期的 80%、90% 或 95% 时，才会各显示一次可关闭的轻量横幅；预支
期间继续显示临时剩余次数，避免用户不知道临时上限而误以为付款没有生效。

付款截图不是自动到账证明，管理员不能只看截图批准，必须同时核对微信账单。一次性
链接只能取码一次；激活码绑定创建订单的账号，其他账号不能使用。激活成功后，服务器
会删除该订单的付款截图，订单只保留状态和时间记录。付款截图存放在私有 Storage 中，
管理员查看时获得的是 5 分钟有效的签名链接。

管理页不再使用 `?payment-admin=1` 这种会暴露在历史记录和日志中的 URL 参数。管理员
登录后从“我的”页面进入付款审核。只有已经写入 `public.admin_users` 的账号能读取订单、
查看付款截图、确认到账或退回凭证；普通用户即使知道页面路径也没有审核权限。旧的
`PAYMENT_ADMIN_PASSWORD` 和 Netlify Blobs 付款存储已经不再使用。

**收款码图片直接显示在付款提示里。** 当前二维码映射为：`payment-qr.png` 是
旧版 Plus 原价 ¥9.90，`payment-qr-pro.jpg` 是旧版 Pro 原价 ¥19.90，`payment-qr-max.jpg`
是 Pro（plan key `max`）原价 ¥49.90；`payment-qr-plus-to-pro.jpg`、`payment-qr-plus-to-max.jpg`、
`payment-qr-pro-to-max.jpg` 分别是 ¥10、¥40、¥30 的升级补差价码。图片随网站公开
部署，因此提交前要确认截图中没有不希望公开的姓名、手机号或其他多余信息。

**本地不受限模式：** `.env` 中设置 `UNLIMITED_MODE=true` 时，`netlify dev` 会跳过
账号用量限制，并开放本地全部功能。它绝不能出现在 Netlify 线上环境中。要测试
真实的 Free 5 小时滑动额度、功能锁定和付款流程，
本地也要删除它或改成 `false`。

所有用量判断都通过服务端的“权益接口”（entitlement boundary）返回方案、
功能权限、周期状态和剩余百分比语义；AI 请求也必须经过同一个服务端边界。数据库迁移脚本、
环境变量和二维码核对见 `BILLING-INFRA-PLAN.md`，人工验收见 `LOCAL-VERIFICATION.md`。

### 图片回答的部署依赖

做题和讲题检查的含图对话使用后台任务；纯文字仍走同步请求，查找错题也统一走 DeepSeek。
首次部署这项修改前，先执行 [`supabase_study_reply_jobs.sql`](./supabase_study_reply_jobs.sql)，
再在 token billing 两份迁移之后执行 [`supabase_study_reply_jobs_receipts.sql`](./supabase_study_reply_jobs_receipts.sql)。
后者只保存 provider receipt、生命周期和幂等结算状态，不包含价格、具体额度或套餐功能规则。然后确认
Functions 环境有 `STUDY_WORKER_SECRET` 或现有 `BATCH_CHECK_WORKER_SECRET`，最后一起部署前端和 Functions。
真机步骤及临时图片保留规则见 [`LOCAL-VERIFICATION.md` 第 17 节](./LOCAL-VERIFICATION.md#17-做题与讲题检查的图片后台回答)。
