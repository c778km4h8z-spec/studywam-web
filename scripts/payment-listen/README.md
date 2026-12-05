# 监听式支付（vmq 协议兼容）

> **说明**：支付宝通道用手机 V免签 App；微信通道用 Mac 微信监听脚本 v3（OCR，见第 3 节）。

服务端完全自研（Cloudflare Worker + Supabase），仅**协议兼容**开源 VmqApk 监控端。
手机上用现有的第三方「盯收款」App（V 免签 vmq 生态），点「重新扫码」配对到我们自己的服务器即可，
不用重写 App；Mac 上另有一套 Accessibility 监听脚本（微信）作为第二监听。

## 1. 协议（以 VmqApk 客户端源码为准）

源码：`szvone/VmqApk` → `app/src/main/java/com/vone/vmq/NeNotificationService2.java`。

| 方向 | 请求 |
|---|---|
| 心跳（30 秒一次） | `GET /appHeart?t={毫秒时间戳}&sign=md5(t+key)` |
| 上报 | `GET /appPush?t={t}&type={1\|2}&price={金额}&sign=md5(str(type)+str(price)+t+key)` |

- `type=1` 微信（包名 `com.tencent.mm`，标题含"微信支付"/"微信收款助手"/"微信收款商业版"），
  `type=2` 支付宝（包名 `com.eg.android.AlipayGphone`，内容含"通过扫码向你付款"或"成功收款"）。
- `price` 是 Java `double` 转字符串（常规两位小数，如 `9.90`）；验签**必须用 query 原始字符串**拼接，
  不能重 parse 成 double 再转回去（`9.9` vs `9.90` 会导致签名对不上）。
- 同时兼容 vmqphp 版路径 `/index/index/appPush` 与 `/index/index/appHeart`，进同一个 handler。
- App 写死 `http://` scheme（代码里 `"http://"+host`）；Cloudflare Worker 对 http/https 都接受。
- 服务端对签名时间戳做 **±5 分钟**有效期校验，防重放。

### 服务端匹配与开通逻辑（`cloudflare/api/handlers/listen-payment.ts`）

1. 验签通过后，按 `(amount_cents, channel)` 精确匹配 `payment_kind='listen'`、
   `status='created'`、未过期的待支付订单 → 调 `activate_listen_payment_order` RPC
   （内部调**唯一的**开通函数 `apply_payment_entitlement_grant`，按 `order_id` 幂等，
   重复上报不会重复开通），订单直接到 `activated`，**无激活码流程**。
2. 精确匹配无命中时尝试**近似匹配**：同 channel、`|差额| ≤ 1.00 元`、
   订单建单在 15 分钟内、且仅有一个候选 → **只记"疑似匹配"审计日志**
   （`listener_push_log`，`matched_order_id` 填疑似订单、`note` 注明上报金额），
   **不自动开通**，由人工处理。`listen_match_note` 只记录精确匹配（`exact reported=…`）。
3. 多候选 / 无候选 → 只记 `listener_push_log` 审计日志，前端不暴露任何细节。
4. 监听单金额 = 套餐价 + 随机分尾（1~99 分），同通道待支付订单金额唯一由两层保证：
   建单前轻量预检 + DB 部分唯一索引 `payment_orders_listen_amount_uniq`
   （`(channel, amount_cents)` WHERE `payment_kind='listen'` AND `status='created'`）；
   并发建单撞上唯一约束时服务端换分尾自动重试一次，仍冲突则返回统一错误
   「服务器繁忙，支付暂时失败」让用户重试。有效期 24h。
5. 重复上报（App 重发同一笔到账）是安全的：第一笔把订单置为 `activated`，
   第二笔找不到待支付订单，只记日志，不重复开通。
   （v1 只有手机 App 一个监听端，"双监听同时在线"不适用。）
6. 残余风险（vmq 金额匹配方案固有）：用户输错金额、恰好等于另一笔待支付单
   的金额时仍可能误开通——随机分尾让该概率低一个数量级；钱不丢，都在收款账户里，
   对不上账时以 `listener_push_log` + 收款账户实际到账为准人工核对。

## 2. App 配对（手机端点「重新扫码」）

用任意二维码生成器把下面这段**纯文本**（不是 JSON）做成二维码，App 里点「重新扫码」扫描即可：

```text
studywam.com/<LISTEN_PAYMENT_KEY 的值>
```

- 格式：`域名/密钥`。App 按 `/` 切分，**必须恰好 2 段**，否则提示配对失败。
- 域名：**不要带 scheme**（不写 `http://` / `https://`），App 会自己拼 `http://`。
  生产用 `studywam.com`；调试也可填 `xxx.workers.dev`。
- 密钥：与服务端 `wrangler secret` 同名的值，App 用它做 MD5 签名。
  **密钥里不能含 `/`**（会被切成 3 段导致配对失败），生成时只用字母和数字。
  **这个二维码即密钥，截图只保存在自己手里，不要外传。**

服务端设置密钥（只需做一次，绝不进代码仓库）：

```bash
wrangler secret put LISTEN_PAYMENT_KEY --config wrangler.jsonc
```

本地 `wrangler dev` 调试时把密钥写进 `.dev.vars`（已在 .gitignore，不要提交）。

### 密钥泄露后的轮换

由 Albert 在生产环境操作，密钥值不要写进仓库、工单或聊天：

1. 生成新的随机字母数字密钥。把当前旧 key 配为 `LISTEN_PAYMENT_KEY_PREVIOUS`，把新 key 配为 `LISTEN_PAYMENT_KEY`。主 key 必须始终存在；服务端在过渡期逐一校验两把 key 的签名。
2. 确认服务端新配置生效后，用新 key 的二维码重新配对手机 App；Mac 微信监听等其他监听端也同步换新 key，并确认心跳；后续有实际授权收款时再对照订单和账单核对上报。
3. 所有监听端换好后再等待至少 24 小时，删除生产环境的 `LISTEN_PAYMENT_KEY_PREVIOUS`。旧 key 此后不再有效。

过渡期旧 key 仍可签名，应尽快切换所有监听端，并人工核对 `needs_manual` 订单与实际收款。持有泄露 key 的人可伪造通知，匹配自己尚未支付的待支付单；小时上限只限制潜在损失，不能证明到账。

自动开通每小时默认最多 12 笔，可用正整数 `LISTEN_PAYMENT_ACTIVATION_HOURLY_CAP` 调整。上限按数据库中过去一小时内精确匹配开通的监听订单统计；达到上限、计数失败或上报时间异常时，订单保持待支付，监听端仍收到 `success`，审计记录 `needs_manual`，需对照实际收款人工核对。近似匹配也只供人工核对。单个 Worker isolate 内的建单和开通保护不能跨 isolate 原子协调，高并发时仍可能超过全局上限；发生疑似异常时应以收款账户、订单及审计记录核账。

## 3. Mac 微信监听脚本 v3（微信通道，OCR）

> 场景：只有一台常开的 Mac，用 Mac 版微信接收「微信收款助手」的收款到账通知。
> 服务端无需改动：脚本按同一 vmq 协议上报 `type=1`（微信），服务端按**唯一金额**精确匹配开通。

### 为什么用 OCR

2026-10-17 在 macOS 26.6 + 微信 4.1.13 上实测：辅助功能（AX）只能读到「微信」两个字，通知横幅也没有收款内容；
**按窗口截图 + 系统文字识别（Vision）能稳定读出收款卡片**。所以 v3 以 OCR 为主来源，
辅助功能 / 通知横幅保留为可选来源（`--with-ax` / `--with-banners`，默认关闭）。

### 原理

`mac-wechat-listener.py` 每 3 秒：

1. 用 `CGWindowListCopyWindowInfo` 找微信主窗口（属主「微信 / WeChat」、layer 0、面积最大），
   按窗口 ID 截图（`kCGWindowListOptionIncludingWindow`），**被其他窗口挡住也能截**；截图只在内存里，不落盘。
2. 用 Vision 文字识别（`zh-Hans` + `en-US`，精确模式）得到每行文字和位置，按从上到下排序；
   只看聊天内容区（去掉左侧会话列表，避免列表里的时间混进来）。
3. 以「收款到账通知」为锚点解析卡片：
   - 时间：卡片附近的时间行，如 `10月17日 20:37`、`昨天 23:10`、`星期五 20:37`、`20:37`、`下午8:37`；
     5 分钟内的连续消息微信只显示一次时间，后面的卡片沿用上面的时间；
   - 金额：「收款金额」后面的 `¥0.01`（容忍 OCR 把 ¥ 认成 `Y`、带空格、小数点认成逗号）；
   - 「今日第N笔收款，共计¥X」：取 N 和合计；第 1 笔时合计应等于金额（不一致只告警）。
4. 卡片身份 = **(日期, 时间, 第N笔, 金额)**：同金额的不同卡片分别上报；识别不到「第N笔」时退回
   (日期, 时间, 金额) + 出现次序。早于 2 小时的卡片不上报（仍记为已读）。
5. 会话列表里的「微信支付收款0.01元」预览只作提示（没有时间），不上报。

去重状态存 `~/.local/share/studywam-payment-listen/state-ocr-v3.json`（600 权限），3 天后清理。
**首次运行自动预热**：第一次成功识别到文字时，窗口里已有的卡片只记为已读、不上报。

心跳：**只有最近 60 秒内成功截到微信窗口并识别出文字时**才每 30 秒发一次——服务端看到心跳在线 = 监听真实可用；
截不到时日志每分钟一条 `WARN: !!!`，并停发心跳（前端会显示监听离线、走人工通道）。
窗口里看不到「微信收款助手」时每 5 分钟提醒一次。上报默认 https，失败重试 3 次。

真正防误开通的是服务端：订单金额唯一，只有完全相等才自动开通。

### 安装

前提：仓库已 clone 到 Mac；有 Homebrew 或 uv。

```bash
cd ~/你的路径/math-study-companion-6
git pull
bash scripts/payment-listen/setup.sh
# 指定某个 Python（例如 uv 装的）：
# PYTHON=$(uv python find 3.12) bash scripts/payment-listen/setup.sh
```

`setup.sh` 会：

1. 找 Python 3.12：`$PYTHON` → 已有虚拟环境 `~/.venvs/studywam-payment-listen`（uv 建的也行）→ Homebrew → `uv python find 3.12`；
2. 建 / 复用虚拟环境并安装 `requirements.txt`（Quartz、Vision、Cocoa、ApplicationServices；没有 pip 的 uv 虚拟环境自动用 `uv pip`）；
3. 问服务器域名（默认 `studywam.com`）和通讯密钥 `LISTEN_PAYMENT_KEY`（**隐藏输入，不显示、不进 plist**），
   写入 `~/.config/studywam-payment-listen.conf` 并 `chmod 600`；
4. 生成并加载 `~/Library/LaunchAgents/com.studywam.payment-listen.plist`，登录自启、崩溃自动拉起。

可重复运行（已有密钥时直接回车保留）。卸载：`bash scripts/payment-listen/setup.sh --uninstall`。

### 授权「屏幕录制」（必须）

系统设置 › 隐私与安全性 › **屏幕与系统录音**（旧版叫「屏幕录制」）→ 点「+」→ 按 `Cmd+Shift+G`，
粘贴 setup.sh 最后打印的**真实 Python 路径**（虚拟环境里的 `python` 只是个链接，要授权它背后的真实程序），打开开关，
然后 `launchctl kickstart -k gui/$(id -u)/com.studywam.payment-listen` 重启服务。

- 后台服务（LaunchAgent）运行时权限算在 Python 头上；在「终端」里手动运行时算在「终端」头上，两者分开授权。
  （实测：同一个 Python，LaunchAgent 下 `CGPreflightScreenCaptureAccess` 为 True，终端工具里为 False。）
- 换了 Python（`brew upgrade`、`uv python upgrade`、重建虚拟环境）后路径会变，需要重新授权。
- 不需要辅助功能、完全磁盘访问权限；不读微信数据库。

### 自检与运行

```bash
PY=~/.venvs/studywam-payment-listen/bin/python
S=scripts/payment-listen/mac-wechat-listener.py

$PY $S --diagnose            # 屏幕录制权限、微信窗口 ID/尺寸、OCR 行数、识别到的卡片（金额/时间/第N笔），非收款文字脱敏
$PY $S --diagnose --show-all # 显示原文（只在自己电脑上看，不要外传）
$PY $S --dry-run --once      # 只识别不上报、不落盘
$PY $S --test-push 0.01      # 测试上报：验证 key 与服务端（服务端只记一条「未匹配」日志）
tail -f ~/Library/Logs/studywam-payment-listen.log   # 后台运行日志
```

全部参数：`--host` `--key` `--scheme {https,http}` `--interval 秒` `--once` `--dry-run` `--test-push 金额`
`--diagnose` `--show-all` `--with-ax` `--with-banners`。

### 日常要求

- 微信保持登录，**停在「微信收款助手」对话**，窗口**不要最小化**（可以被其他窗口挡住），聊天停在最底部。
- **屏幕不要锁定、显示器不要睡眠**：锁屏或显示器睡眠时截图可能失败或是空白。脚本会自己运行
  `caffeinate -d -i`（阻止显示器和系统空闲睡眠）；另外在 系统设置 › 锁定屏幕 里把「不活跃时关闭显示器」「需要密码」调长或关闭。
- Mac 插电、不要合盖；更保险可执行 `sudo pmset -c sleep 0 displaysleep 0`。

### 已知局限（如实声明）

1. 微信改版（卡片文字、布局）后识别可能失效 → 心跳仍在但不再出卡片；用 `--diagnose` 看 OCR 原文后调整关键词。
2. 微信掉登录、窗口最小化、锁屏、显示器睡眠 → 截不到 → 停心跳并报警；不会自动恢复。
3. Mac 睡眠/断电期间漏单；订单 24h 有效，恢复后 2 小时内的卡片会补报，更早的需人工核对 `listener_push_log` 与微信账单。
4. OCR 偶发识别错误（如把 1 认成 7）会导致金额对不上 → 服务端只记「未匹配/疑似」，不会误开通，转人工处理。
5. 屏幕录制权限能看到整个屏幕；脚本只截微信窗口、只在内存里处理，日志只记收款卡片摘要。

## 4. 安全说明（v1 已知局限）

- **http 明文**：vmq 协议的监控端写死 `http://`，上报与心跳走明文。query 里只有
  金额、时间戳、类型与签名，**不含任何用户身份信息**；签名 key 本身不出现在请求里。
- **MD5 签名**：这是 vmq 开源协议的原生命名（`md5(type+price+t+key)`），防君子不防小人；
  配合 ±5 分钟时间戳窗口防重放。v1 接受该局限——监听通道只负责"到账通知"，
  开通动作的幂等在服务端 RPC 层保证；RPC 无法验证真实到账，泄露 key 必须及时轮换并对账。
- 如未来要收紧：可给 Worker 自定义域名开 "Always Use HTTPS"（App 的 OkHttp 会跟随
  GET 302/307 跳转，query 参数保留）；Mac 脚本已默认走 https（LISTEN_SCHEME=https）。

## 5. 购买页交互（现状）

真正的"一键拉起并预填金额"做不到——微信/支付宝只给签约商户提供统一下单+拉起支付，
个人收款码没有这个能力（平台限制）。监听方案的标准形态是
**静态码 + 用户手动输金额 + 服务端按金额匹配**，前端体验尽量接近：

- 金额旁「一键复制」按钮 + 大字提醒「请精确支付 ¥x.xx，一分不能差」；
- 「打开支付宝扫一扫」按钮用 URL scheme 直接调起
  （`alipays://platformapi/startapp?appId=10000007`，尽力而为，失败时用户仍可手动扫页面静态码）；
  v1 只上支付宝通道，无微信按钮；
- 用户点「我已支付」后轮询订单状态，到账即 `activated`，刷新页面就是会员，无需激活码；
- 失败/监听离线时统一文案「服务器繁忙，支付暂时失败」，不暴露监听细节，
  引导走同一页原有的截图人工审核流程。
- 监听掉线时（v1 只有一个手机监听端）：订单保持待支付不丢（24h 有效期）；恢复后按金额唯一补单；
  对不上的进人工（`listener_push_log` + 待审订单）。
