# StudyWAM V2 Design System

## 2026-09-23 纸感修订

> 2026-09-24 按纸感交接清单与画板源码实施。本节是当前视觉规则；与下方历史视觉描述冲突时，以本节为准。下方原文完整保留，产品行为与数据约束继续遵守 `PRODUCT_CONTRACT.md`。实时进度见 [ROADMAP](../ROADMAP.md) 与 [纸感实施记录](../PAPER_REDESIGN_PLAN.md)，不从历史 Phase 状态推断当前功能。
> 来源：`claude/paper-redesign-handoff-2026-09-23.md`、`claude/paper-redesign-assets-2026-09-24.md`、`claude/paper-redesign-canvas/`；清单优先于画板中的示例数据与颜色。

### 取代旧决议的内容

1. 第 10 节第 4 条的字体分工改为：**全部界面与正文使用自托管手写体 Kalam / ZCOOL KuaiLe；AI 用墨色，已发送的作答和讲解原文用 `--pen` 蓝色。** 数学公式保留 KaTeX 自己的字体。移除 IBM Plex Mono 与 Google Fonts 请求；字体使用 `font-display: swap`，字体尚未加载时允许系统字体回退。
2. 第 10 节第 5 条的 2px 圆角改为：**输入框和按钮使用手绘不规则 `--radius-hand`**；纸面使用 `--radius: 0px`，拥有物继续允许 `--radius-own`。无装饰阴影、无模糊、无玻璃的约束不变。主按钮是墨色实心、水笔文字，外圈用铅笔错位双线。
3. **青只表示你赢得的学习状态，朱只表示尚未解决。** 不可读图片不等于做错；一般失败和付款/订阅状态不能冒充学习成就。橙色仅用于字标 A 的对勾。截图里“其余题目看起来没问题”虽为青色，实际使用 `--ink-soft`。
4. 界面去掉“页边”“卡点”“卡过”“到期”“学生原文”等旧用词，使用“你”或省略主语；“我的书架”统一为“书架”。“页边”等可留作内部术语，注释、协议、AI 内部提示词不受界面用词替换影响。
5. **Wami 仍属于历史 Phase 7 的挂起范围，本次没有实现。** 不以画板存在为实现授权。

### 新 token 与纸面

`src/theme.css` 是唯一语义 token 来源；以下 token 在日夜切换时成对变化，不在页面复制一套。

| Token | 日间 | 夜间 | 用途 |
|---|---|---|---|
| `--paper` | `#E8E0CF` | `#1A1815` | 桌面底色，叠加资产指定的两层淡渐变 |
| `--vellum` | `#FBF9F3` | `#2B2723` | 餐巾纸与卡片 |
| `--notebook` | `#FAF5E8` | `#25211D` | 横线本纸面 |
| `--notebook-line` | `rgba(80,110,170,0.20)` | `rgba(160,185,235,0.12)` | 28px 行距横线 |
| `--pen` | `#34507F` | `#A9C1EE` | 已发送的作答与讲解 |
| `--pencil` | `#7E7972` | `#9C968E` | 铅笔结构线，不用于小字 |
| `--pencil-text` | `#5E5A55` | `#B3ADA4` | 辅助小字与未发送草稿 |
| `--radius-hand` | `14px 5px 12px 6px / 6px 12px 5px 14px` | 同日间 | 水笔描边控件 |

共用元素为 `paper-desk`、`paper-sheet`、`paper-notebook`、确定性撕边、`Squiggle` 与斜线进度条。卡片内框使用 `PencilFrame`，不使用虚线内框。输入框、按钮、正文和列表行不旋转；纸卡、封面、贴签可在 ±1.5° 内微旋转。咖啡杯印可省略，不新增其他装饰。

横线本的内容起点与 `background-position-y` 对齐，行高和列表占用高度按 28px 排列；两行记录的操作对齐第一行，交互热区通过 padding/负 margin 保持至少 44px，移动端主要控件继续使用 46px。分页占两行，只有一页时不出现。

### 水笔与铅笔两层

**水笔表示定下来的内容与可操作的决定；铅笔表示暂定状态和支撑结构。**

- 水笔：题目、AI 的话、正文、标题、已发送作答、青朱状态；按钮本体、输入框描边、导航外框、链接下划线、选中项波浪线和提问方式椭圆。
- 铅笔结构：纸卡内框、波浪分隔线、思路线脊线、主按钮外圈、提示小箭头。使用略错位的双线，角上可出头。
- 铅笔暂定状态：尚未轮到的空心节点、未认领的“我自己想出来了”、未发送草稿、尚未到复习时间的日期。
- 铅笔辅助信息：问候、输入提示、会话时长与轮数、日期、计数、轮次编号。辅助小字使用 `--pencil-text`，日夜均要求至少 4.5:1；正文不使用铅笔滤镜。
- 三档滤镜 `pencil-rough` / `pencil-mid` / `pencil-text` 分别用于结构、编号、轻颗粒小字；只施加在小元素上，不能覆盖页面或长列表。`PencilDefs` 在当前应用根部定义一次；独立登录和付款后台入口也提供自己的定义。复用 `PencilFrame`、`PencilWave`、`PencilNode`。

### 落地边界

截图题目、进度、额度、掌握数与账户均为示例，产品只显示已有可信数据。没有可信总题数时，不推断批改页的“共 M 题”；没有周目标字段时，不制造“12/20”目标进度。自己认领、AI 想通判断与复习掌握度仍是不同状态。书本记录与完整对话的本地/云端白名单、账号隔离和套餐限制不因视觉修订而放宽。

本地自动测试和浏览器截图不能替代 iOS/iPadOS/Android 的相机、键盘、PWA、安全区与真实账号验收；发布也不由本节授权。

---

> **视觉参考继续沿用，执行须先读 R1 澄清。** 当前范围／行为／验收入口见 [README.md](./README.md)；[DELIVERY_PLAN.md](./DELIVERY_PLAN.md) §5 覆盖下文关于日夜朱色前景、断点脊线、空态青色、学生整轮折叠、任务 badge 与固定退款文案的冲突。
> 本文件的旧分期／已实现声明不是实时进度；未被 R1 澄清修改的 token 与视觉语言继续保留。
> 历史状态：**已冻结（Phase 0 交付物）**。
> 语义与行为规范见 `PRODUCT_CONTRACT.md`；分期见 `IMPLEMENTATION_PLAN.md`。
> 来源：`v2/StudyWAM Direction V2.dc.html`（TOKENS + 10 条决议）、`v2/StudyWAM Screens V2.dc.html`、`v2/StudyWAM Direction.dc.html`（三装置、层阶、动效预算）。

---

## 0. 适用范围与 target state 声明

### 0.1 这是规范，不是代码

设计稿 `.dc.html` 是**设计参考**，`support.js` 是 Design Component 运行时，**两者都不是生产代码**。本文件把设计稿收敛成**工程可以依赖的 token 与规则**。

### 0.2 强制声明

> **`Screens V2` 中依赖 P1–P6 的区域属于 target state，不代表 current implementation。**

具体地，以下画面区域在对应 Phase 落地前**不得**作为"已实现"渲染：

| 画面区域 | 依赖 | 落地 Phase |
|---|---|---|
| 复习行的 `卡在：…` | P1 `stuckPoint` | 4A |
| 合并后的复习队列 / 单一徽章 | P2 | 4B |
| 报告 `01 结论` / `02 证据` | P1 + P3 | 6 |
| 每行 + 会话结束的 `讲给我听` | P4 | 4C |
| 三 tab dock | P4 | 5 |
| 每轮的 `我自己想出来了` 控件 | P6 | 已实现（2026-09-16）：未认领为墨色文字按钮，认领后变青 |
| `保存这条思路线` | P5 | 7（可选） |
| 任何 Wami 元素 | — | 7（可选） |

未落地前必须走降级路径（见 `PRODUCT_CONTRACT.md` §N.2），**不得留下看起来可用但点了没反应的空控件**。

### 0.3 现有实现与目标态的差距（量化，作为 Phase 1 的验收基线）

| 项 | 现状 | 目标 |
|---|---|---|
| `backdrop-filter` | 40 处（`msc-theme.css` 28、`auth/cover.css` 6、`theme.css` 4、`account/account.css` 2） | **0** |
| `box-shadow` | 61 处 | **0**（唯一例外：composer 顶部 1px rule，见 §6.4） |
| `border-radius` | 202 处，其中 `999px` 22 处、`≥8px` 约 150 处 | 默认 `2px`；`999px` 仅"学生拥有的东西" |
| `outline: none/0` | 25 处 | 需逐个确认为何被移除；焦点环不可被移除 |
| 主按钮用色 | `--accent` / `--accent-grad`（67 处引用 `--accent*`） | `--action`（= ink solid） |
| 青语义 | `--green*` 29 处，语义未约束 | `--qing` 仅 earned state |
| 朱语义 | `--rust*` 13 处 | `--zhu` 仅 unresolved |
| 会话长度量词 | `{messages.length} 条消息` | `{completedTurns} 轮` |

---

## 1. 三项装置（The three devices）

整个产品的每个屏幕只由这三样东西组成。任何新组件都必须能被归入其中之一。

### 1.1 Device 01 · The line 思路线

- 一条 1px 竖线，`x = 24px`（mobile）/ `x = 40px`（≥720w）。
- 贯穿任何"思考表面"的整个高度。
- Turn 挂在线上。
- **它从不中断、从不弯曲、从不动画位置。** 它是产品的脊（spine）。
- 跨路由保持在同一个 x —— 它是唯一一个不做转场的元素，这正是产品感觉像"一个连续表面"的原因。

### 1.2 Device 02 · The margin 页边

- 所有 meta 信息（状态、步骤序号、时间戳、"我为什么问这个"）住在**线左侧的 monospace** 里。
- **meta 永远不比正文更响。**
- **没有任何 meta 是浮在内容之上的 chip。**

### 1.3 Device 03 · The mark 朱批

- 朱色是老师的红笔。它只标记一件事：**这里是需要处理的地方。**
- 讲题检查是这个隐喻最字面、最有价值的表面：学生正文里的朱色下划线 + 对齐到它的批注。

---

## 2. Token 迁移表（现有 → 目标）

Phase 1 按本表执行。**Token 名以目标列为准**；现有名在 Phase 1 结束后不再被任何组件引用。

### 2.1 颜色 · light

| 目标 token | 目标值 | 现有 token | 现有值 | 迁移动作 |
|---|---|---|---|---|
| `--paper` | `#F1F2EF` | `--bg` | `#E8E2D6` | 改值 + 改名（或 `--bg` 保留为 `--paper` 别名，见 §2.7） |
| `--vellum` | `#E7E9E4` | `--surface` / `--glass` / `--accent-soft` | `rgba(255,255,255,.72)` 等 | `--vellum` 为不透明实色；删除 `--glass*` 三个 token |
| `--ink` | `#14181A` | `--ink` | `#141413` | 仅改值（视觉几乎不可分辨，安全） |
| `--ink-soft` | `#4A5354` | `--ink-soft` | `#6B6A63` | 改值（对比度提升） |
| `--ink-faint` | `#5F6768` | `--ink-faint` | `#8A8880` | 改值（**A3 无障碍修正**） |
| `--rule` | `rgba(20,24,26,.14)` | `--border-hard` | `rgba(20,20,19,.10)` | 改值 + 改名 |
| `--edge` | `#5F6768` | `--border`（作为输入框基线时） | `rgba(255,255,255,.85)` | **新增实色**；输入基线/次级按钮边界用它 |
| `--qing` | `#0E6E63` | `--green` / `--green-ink` | `#788C5D` / `#556B42` | 改值 + 改名；`--green-soft` 删除（青不做背景色块） |
| `--zhu` | `#BB3A26` | `--rust` / `--accent-ink` | `#C15F3C` | 改值 + 改名 |
| `--zhu-ink` | `#FFFFFF` | — | — | **新增**；朱色底上的文字（`加入错题本`、品牌标记），日夜都用浅色以保证 5.6:1 |
| `--action` | `var(--ink)` | `--accent`（主按钮用） | `#D97757` | **新增**；主按钮填充改用它 |
| `--action-ink` | `var(--paper)` | `--on-accent` | `#ffffff` | 改名 + 改值（跟随层级，不再是纯白） |
| `--focus` | `2px solid var(--ink)` | 分散的 `outline` 覆盖 | `outline: none` 25 处 | 统一，offset 2px |

### 2.2 颜色 · night

同一套名字，同一套规则。

| 目标 token | 目标值 |
|---|---|
| `--paper` | `#101314` |
| `--vellum` | `#191E1F` |
| `--ink` | `#E9EBE7` |
| `--ink-soft` | `#9AA2A0` |
| `--ink-faint` | `#838C8B` |
| `--rule` | `rgba(233,235,231,.12)` |
| `--edge` | `#838C8B` |
| `--qing` | `#4FC3B0` |
| `--zhu` | `#E4624A` |
| `--zhu-ink` | `#101314` |
| `--action` | `var(--ink)` |
| `--action-ink` | `var(--paper)` |

### 2.3 需要删除的 token（整组）

| token | 原因 |
|---|---|
| `--glass` / `--glass-strong` / `--glass-faint` | 玻璃拟态，全部删除 |
| `--blur` | 无 `backdrop-filter` 可用 |
| `--shadow-card` / `--shadow-float` / `--shadow-accent` | 无阴影 |
| `--bloom-accent` / `--bloom-blue` / `--bloom-green` | 无光晕伪元素 |
| `--accent-grad` | 渐变删除；`linear-gradient` 不得用于主按钮 |
| `--blue` / `--blue-soft` / `--blue-ink` | 色板收敛为纸/灰纸/墨 + 青/朱 |
| `--mid` | 由 `--edge` / `--ink-faint` 取代 |
| `--accent-soft` | 青/朱不做大面积底色 |

> 验收：全局搜索 `--accent`、`--glass`、`--bloom-`、`--shadow-`、`--blur`、`--blue` 应**零引用**。

### 2.4 排版

| 目标 token | 值 | 用途 |
|---|---|---|
| `--voice` | `"Source Serif 4","Noto Serif SC",serif` | AI 提问、标题 |
| `--ui` | `"Source Sans 3","Noto Sans SC",sans-serif` | 学生、控件、界面 |
| `--meas` | `"IBM Plex Mono",monospace` | 一切数字，`tabular-nums` 常开 |
| `--meas-size` | `12px` | **由 11px 提升**；11px 仅保留给 `+0.1em` 字距的大写 kicker |
| `--body-min` | `15px` | 正文下限，CJK `line-height ≥ 1.75` |

**分工是规则**：serif = AI 在问；sans = 学生与界面；mono = 每一个数字。

现有 `.impeccable/config.json` 对 Inter / Fraunces 的 `ignoreValues` 豁免必须一并移除，否则设计 lint 会继续放行旧字体。

### 2.5 结构

| 目标 token | 值 | 说明 |
|---|---|---|
| `--space` | `8px` | 基准 |
| `--radius` | `2px` | 默认圆角 |
| `--radius-own` | `999px` | **仅"学生真正拥有的东西"**（输入框胶囊、头像） |
| `--line-x` | `24px`（`40px` ≥720w） | spine 位置 |
| `--node` | `11px` | 节点尺寸 |
| `--turn-gap` | `28px` | 轮间距——宽到让每轮读作"一个被托住的念头" |
| `--turn-collapsed` | `30px` | 折叠行**默认**高度（非硬高度，见 §5.4） |
| `--tap` | `46px` | 可交互元素命中区域下限 |
| `--ease` | `cubic-bezier(.2,0,0,1)` | 统一缓动 |

`--shadow-*` **故意不存在**。

### 2.5a 按压与叠放令牌（V1a，2026-11-14）

按压默认 `scale(var(--press-scale))`（0.97）。保留已有幅度：主按钮用 `--press-scale-strong`（0.96），小控件 / 封面 / 菜单用 `--press-scale-soft`（0.98），学习模式标签与记忆宽行用 `--press-scale-gentle`（0.99）。不得新增裸数字按压缩放；入场、退出、选中和加载关键帧不是按压反馈，不跟随此令牌。

`theme.css` 的 `:root` 是唯一的定义处，portal 和登录封面也继承同一套结构令牌。层级阶梯保留现有数值和相等关系，不改变任何堆叠上下文：

| 令牌 | 值 | 现有用途 |
|---|---|---|
| `--z-raised` | 3 | 内容内抬升 |
| `--z-sticky` | 5 | 粘性栏与提及菜单 |
| `--z-sticky-front` | 6 | 粘性栏前景 |
| `--z-floating` | 30 | 书架悬浮操作 |
| `--z-panel` | 40 | 侧聊 / 工具面板 |
| `--z-room-drawer` | 55 | 联机抽屉 |
| `--z-drawer` | 60 | 导航 / 标注层 |
| `--z-overlay` | 70 | 通用遮罩 |
| `--z-selection` | 79 | 引用选取按钮 |
| `--z-dialog` | 80 | 操作菜单 / 复习来源 |
| `--z-dialog-front` | 81 | 引用句子层 |
| `--z-image-viewer` | 90 | 图片查看器 |
| `--z-onboarding-notice` | 219 | 引导提示 |
| `--z-onboarding` | 220 | 引导内容 |
| `--z-modal` | 1000 | 书本弹窗 / PWA 提示 |
| `--z-toast` | 1100 | 保存通知 |
| `--z-priority` | 1200 | 礼物 / PWA 引导 |

层级名称描述现有排序，不表示不同容器的堆叠上下文可直接比较。局部装饰的 -1 与兄弟元素的 1/2 可保留；`test/press-z-tokens.test.ts` 按文件、选择器、值记录 21 处基线及原因，只减不增，不能挪用额度。该测试同时约束令牌唯一来源、具体值与裸按压缩放零增长。后续新增层级必须先更新本规范并说明排序理由。

### 2.5b 宽度断点与字号阶梯（V1b，2026-11-14）

宽度断点固定为 **480 / 720 / 1024 / 1440**（px）：480 为窄手机，720 为平板起点，1024 为工作区双栏起点，1440 为宽桌面。媒体查询不能引用 CSS 自定义属性，直接使用这些数字；新增配对查询用 `min-width: Bpx` 与 `max-width: (B - 1)px`，例如 720 / 719。也可用等价的 `(width >= 720px)` / `(width < 720px)`；不要新增 760 / 767 / 768 等相近断点。高度、指针、hover 和 reduced-motion 查询不属于这份宽度名单。

1024 必须同时符合 `src/app/workspaceLayout.ts` 的 `WORKSPACE_WIDE = 1024` 与 `src/teammates/paneHistory.ts` 的 `HOME_SINGLE_COLUMN_QUERY = "(max-width: 1023px)"`。本批不改 `/mates` 的 767px 历史协议及其返回箭头断点。既有 `max-width: 480px` 等含边界查询也逐条登记，不能作为新增写法；不批量移动布局断点。

字号仅在 `src/theme.css` 的 `:root` 定义，所有主题及 portal 共用：

| 令牌 | 值 | 用途 |
|---|---|---|
| `--fs-xs` | 12px | 小注释 |
| `--fs-sm` | 13px | 辅助文字 |
| `--fs-md` | 14px | 紧凑控件 / 卡片 |
| `--fs-body` | 15px | 正文下限 |
| `--fs-lg` | 16px | 标准界面文字 |
| `--fs-xl` | 18px | 小标题 |
| `--fs-2xl` | 24px | 区块标题 |
| `--fs-3xl` | 32px | 页面标题 |

需要响应用户字号偏好的正文继续使用 `calc(var(--fs-body) * var(--text-scale))` 等形式，不能用本批迁移删除原有缩放。流式文本、`rem`、流体标题和既有 `--body-min` / `--meas-size` 暂不全局迁移。首个迁移页面为报告：12 / 13 / 14 / 18px 等值换为令牌，报告信辅助文字 12.5 → 13，增加 0.5px；20px 信件标题保留存量，后续逐页决定。

`test/breakpoint-type-tokens.test.ts` 扫描全部 `src/**/*.css` 的媒体查询及 `font-size` / `font`（含 calc / clamp 中的 px，排除简写行高），以 `test/fixtures/breakpointTypeBaseline.ts` 按文件、条件 / 字号和次数登记剩余存量；名单外断点、裸 px 字号种类及用量只减不增。令牌定义不属于裸字号使用。删除一处不能抵扣其他文件或数值的新增；后续迁移必须同步缩减基线，不得放宽预算。

### 2.6 间距节奏

- 基准 `8px`。
- 组件内部：`4 / 8 / 12`。
- 组件之间：`16 / 24`。
- 区块之间：`48 / 64`。
- 页边距：`20px` mobile / `32px` tablet / `40px` desktop。
- 唯一例外：对话轮间距 `28px`（`--turn-gap`）。

### 2.7 兼容策略（避免 Phase 1 变成一次性大爆炸）

Phase 1 **一次性**切换 token 名与值，不保留两套并行的彩色系统。允许的过渡手法只有一种：在**同一批改动**里把旧名改为新名，不新增 `--bg: var(--paper)` 这类长期别名——别名会让"全局搜索旧 token 应零引用"的验收失效。

`--ink` 与 `--on-accent` 这类名字的复用要注意语义：`--action-ink` 必须解析到 `--paper`（night 模式下 ink = `#E9EBE7`、paper = `#101314`，按钮为浅底深字），**不得**继续硬编码 `#FAF9F5` / `#ffffff`。

### 2.8 主题之外的兜底面（唯一允许镜像 token 的地方）

有三类界面渲染在 `.msc-app` **之外**，拿不到 `data-theme`，因此必须与主题无关：

| 面 | 文件 | 处理 |
|---|---|---|
| 登录封面 `.swam-cover` | `src/auth/cover.css` | 在 `.swam-cover` 上镜像一组固定浅色语义值 |
| 启动 / 错误恢复页 `.auth-loading-page` | `src/auth/auth.css` | 同上；它由 `AppErrorBoundary` 与 `BrandLoadingState` 渲染，夜间**不得**整页翻黑 |
| PWA 安装引导层 | `src/pwa/pwa.css` | 该层自带 `data-theme`，只保留组件专有的 `--pwa-install-backdrop` |

`test/design-tokens.test.ts` 会把这两处镜像显式列为例外，其余任何样式表再定义语义 token 都会让测试失败。

> `src/index.css` 里 `.msc-app` 之外的页面底色通过 `:root` 与 `:root:has(.msc-app[data-theme="night"])` 取值，不重复定义。

---

## 3. 颜色语义（可执行规则）

### 3.1 一键判定

> **如果这个元素在学生动手之前就已经是这个颜色，它就不允许是青。**

### 3.2 青 · 合法 / 非法

| 合法 | 非法 |
|---|---|
| `●` 想通了节点填充 | 普通 primary button（→ ink solid） |
| 已掌握 spine / tag | 普通 link（→ ink + underline） |
| 学生赢得的 interval 单位 | active navigation（→ ink） |
| 已理解步骤计数 | input focus / 光标（→ ink 1.5px） |
| 讲得好的地方 annotation | section kicker（→ `--ink-faint`） |
| `我自己想出来了`（P6）控件 | generic emphasis（→ 走 emphasis ladder） |
| SM-2「轻松想起」评分控件 | |
| StudyWAM 字标中的 WAM（品牌例外） | |

**青是状态，不是 affordance。** 色度必须配给：一个典型屏幕上青与朱加起来占像素 **< 2%**。

### 3.3 朱 · 合法 / 非法

| 合法（unresolved） | 非法 |
|---|---|
| due / 到期 | 通用 destructive button（→ ink + underline） |
| `◎` 卡过 | 删除确认之外的任何删除入口 |
| 图片不可读的 unresolved annotation | 断点 `▪`（→ ink） |
| 讲题检查的朱批下划线 | 普通强调 |
| `加入错题本`（按下即归档为未完成） | |
| 删除**确认弹窗** | |

### 3.4 Emphasis ladder（颜色是最后手段）

按顺序使用：

```
size → family（serif vs sans）→ weight → tier → rule → colour
```

如果一个设计师伸手去拿青来让某样东西突出，他跳过了五个更便宜的选择。

---

## 4. 节点组件规范（四态）

每个节点由**形状 + 颜色 + 文字**三重编码。状态**不允许只靠颜色表达**。

| 状态 | 形状 | 尺寸 | 颜色 | 文字（并排 mono） |
|---|---|---|---|---|
| `○ open` | 空心圆，1.5px 描边 | 11px | `--edge`（中性，**不是朱**） | `待答` |
| `● got_it` | 实心圆填充 | 11px | `--qing` | `想通了` |
| `◎ stuck` | 加粗描边圆 **2.5px** | 11px | `--zhu` 描边（非实心） | `卡过` |
| `▪ break` | 实心方块 | 11px | `--ink`（**永远不用朱**） | `断点` |

### 4.1 节点对齐

- 节点对齐到题干的**第一行基线**，**不是**整体垂直居中。
- 理由：长 CJK 题干 + 行内公式会让垂直居中失去意义（见 §5.5）。

### 4.2 断点节点的额外要求

- `▪` 上下各留 **6px** 空隙，让线看起来"断"了。
- 必须携带**重试**与**退款说明**的平实文案。
- `▪` 是产品自己的失败，**永远不得渲染成学生的失败**。

### 4.3 不可读图片（不是节点）

不可读图片**不改变节点状态**（保持 `○ open`），改为在线旁给一条**朱色 unresolved annotation**：

```
图片没看清 / 裁切不完整 / 字迹无法辨认 / 图形不清
```

并且必须出现免责：

> **这不代表做错了。**

`Screens V2` 的 S2 把朱批与 `▪` 画在同一屏，容易让人误读为"不可读 = 断点"。**以本规范为准**：不可读是产品正常工作，不是断点。

---

## 5. 布局规范

### 5.1 spine 几何

- 竖线 `x = --line-x`，宽 `1px`，颜色 `--rule`。
- 跨路由保持同一 x，不做转场。
- 线**不中断**：即使 `▪` 断点，线本身仍然是连续的，断点节点只是在视觉上"占位"。

### 5.2 层阶（Surface tiers）

**恰好三层**，不允许第四层：

| tier | 角色 | 颜色 |
|---|---|---|
| 0 | paper — 页面 | `--paper` |
| 1 | vellum — 凹陷（输入框、学生回复、表格条纹） | `--vellum` |
| 2 | ink — 反转（active tab、主按钮、每屏唯一一个深色块） | `--ink` / `--action` |

- **永远不要把 tier 1 嵌在 tier 1 里。**
- 每屏**至多一个** tier 2 深色块。

### 5.3 边界（Border）用法

| 权重 | 用途 |
|---|---|
| `1px` @ `--rule`（14%） | 默认，承担 90% 的工作 |
| `1.5px` @ `--edge` | 交互边界（输入基线、次级按钮） |
| `3px` solid | **仅**状态脊线（review 行的左脊） |

- 除上述外没有其它边界。
- 边界**始终 full-bleed 到容器边缘**——不做 inset 盒子。

### 5.4 对话轮布局

- 轮间距 `--turn-gap`（28px）。
- 折叠行默认 `--turn-collapsed`（30px），只显示节点 + 学生答案单行截断。
- **折叠行不是硬高度**：200% 系统字号下必须允许它变高（见 §8.3）。
- 学生自己的话在 vellum 块内，缩进 20px，**永不截断、永不折叠、永不总结**。
- 超长学生作答：vellum 块**无限增长**，没有"展开"链接。

### 5.5 Display 公式

- display 公式是**独立整宽 block**，缩进到正文列，上下各留 `12px`。
- **禁止放进容器内，禁止居中。**
- 行内公式保持在正文流内。

### 5.6 图片

| 场景 | 规范 |
|---|---|
| 会话中的作业照片 | 固定 **88px 高**条状预览 + mono 说明文字；点击才全屏 |
| 批改结果列表 | 它才是线上的主内容，图片不是 |
| 全屏查看 | 复用现有 `ImageViewer` |

---

## 6. 阴影、模糊、圆角

### 6.1 圆角

- 默认 `2px`。
- `999px` **只**保留给"学生真正拥有的东西"：输入框胶囊、头像、以及 SM-2 已赚得的 interval 单位。
- `Screens V2` 中 `border-radius:2px` 用于 `开始今天的 N 项` 主按钮 —— 正确，沿用。

### 6.2 阴影

- **没有阴影。**
- 现有 61 处 `box-shadow` 全部删除。
- 层次由 **tier + rule 权重**表达，不由 elevation 表达。

### 6.3 模糊与光晕

- **没有 `backdrop-filter`**（删除 40 处）。
- **没有渐变光晕伪元素**（删除全部 `--bloom-*` 使用者）。
- `linear-gradient` 不得用于按钮。

### 6.4 唯一例外

- mobile composer 在内容滚过其下方时，获得一条 `1px` 顶部 rule（@ `--rule`）。
- **这是一条线，不是阴影。** 实现时不得写成 `box-shadow`。

---

## 7. Motion 规范

见 `PRODUCT_CONTRACT.md` §L。设计系统侧补充：

### 7.1 动效清单

| 动作 | 时长 | 缓动 | 说明 |
|---|---|---|---|
| 新一轮提问：spine 延伸 | 220ms | `--ease` | 线先向下延伸 |
| → 然后 node 描边绘制 | 180ms | `--ease` | 顺序执行，不是同时 |
| → 然后问题文字 fade in | 160ms | `--ease` | 读起来像"思考到达" |
| `●` 想通了：node 从中心向外填充 | 180ms | `--ease` | **整个庆祝仪式就这么多** |
| 页面切换 crossfade | 120ms | `--ease` | 不用 slide；线保持不动 |
| 复习打分：interval strip 增一格 | 200ms | `--ease` | 宽度过渡 + mono 数字跳动 |
| turn expand / collapse | ≤240ms | `--ease` | 必须保持 scroll anchor |

### 7.2 等待指示器

- `○` 节点的描边旋转其 dash offset：**连续 1.6s 的缓慢绘制**，像笔在画圈。
- **永远不是三个跳动的点。**
- 状态短语在 margin 里，mono，**不做动画**。
- 它是唯一允许超过 240ms 的动画。

### 7.3 禁止清单

confetti · reward explosion · aggressive spring · shake punishment · endless mascot idle loop · scale bounce · particle · sound · 从下方 40px 位移淡入。

### 7.4 性能目标

- 60fps on a 3-year-old ¥1500 Android。
- 只用 `transform` / `opacity`（宽度过渡仅限 interval strip 这类小元素）。

---

## 8. 无障碍规范（A3 修正后的硬指标）

### 8.1 对比度

| token | paper 上 | vellum 上 | 要求 |
|---|---|---|---|
| `--ink-faint` `#5F6768` | 5.2:1 | 4.7:1 | ≥4.5:1 ✓ |
| `--zhu` `#BB3A26` | 5.0:1 | 4.6:1 | ≥4.5:1 ✓ |
| `--edge` `#5F6768` | 5.2:1 | 4.7:1 | ≥4.5:1 ✓（旧值 1.9:1 不达标） |
| night `--ink-faint` `#838C8B` | — | — | 达标 ✓ |

**任何新颜色进入文件前，必须在 paper 与 vellum 两种背景上分别实测。**

### 8.2 状态表达

- 每一处青/朱状态脊线旁**必须并排一个 mono 文字**（`到期` / `+3d` / `已掌握`）。
- 颜色是冗余通道，不是唯一通道。

### 8.3 文字缩放与 CJK

- CJK 正文 `line-height ≥ 1.75`。
- 对话正文必须能响应系统字号放大到 **200%** 而不截断。
- 检查并移除所有 `overflow:hidden` / 固定高度导致的截断。
- 折叠行在 200% 下允许变高；**内容不可丢失**。

### 8.4 命中区域

- 所有可交互元素命中区域 **≥ 46px**。
- 12px 的 mono 文字操作项用**内边距**撑大，**不放大字号**。

### 8.5 键盘焦点

- 统一 `2px solid var(--ink)`，`offset 2px`。
- **永不可被 `outline: none` 移除。** 现有 25 处 `outline:none/0` 必须逐个确认动机；纯装饰容器可以，任何 focusable 元素不行。

### 8.6 语义与键盘

- 生产交互必须使用正确的 `button` / `link` / `dialog` 语义与键盘行为。
- **不要把设计稿里的 `<span>` 按钮直接复制成生产控件。**
- 折叠切换用 `<button aria-expanded>`。
- 删除确认使用真正的对话框语义（focus trap、Esc 关闭）。

### 8.7 reduced motion

- `prefers-reduced-motion` 时**降级到必要的 opacity / instant state**。
- 现有 10 处 `@media (prefers-reduced-motion: reduce)` 块保留并覆盖新增动画。

---

## 9. 文案规范（与视觉同源）

| 场景 | 文案 |
|---|---|
| 图片不可读 | `这不代表做错了`（语义不可省略） |
| 链接失败/断点 | `这一轮没发出去，网络断了。额度已经退回，不算这一次。` |
| `○` 等待（日间） | `正在等你 · 不着急` |
| `○` 等待（夜间） | `夜深了 · 慢慢来` |
| 空复习页 | `今天没有要复习的。都过关了。` + 下一批时间 + `不用提前刷——间隔本身就是在起作用。` |
| review 行 stuck | `卡在：{stuckPoint}` |
| review 行无 stuck | 题目第一行（**不得伪造成诊断**） |
| 报告数据不足 | `最近还没有足够记录看出稳定规律。` |
| 会话时长 | `约 N 分钟` |

**禁止**：`深度推理中` 等模型内心活动措辞；把系统/网络/provider 错误表述成学生做错；无 mark data 时提"丢分"。

---

## 10. 可写入 DESIGN.md 的稳定决议（10 条）

以下是设计稿明确判定"stable enough to be written down and argued against in code review"的部分。**不在此列的仍然 open。**

1. 线与四节点词汇（`○ ● ◎ ▪`），**形状**与颜色一同承载状态。
2. 青是 earned state，永不是 affordance。主操作是 ink。两个许可例外：字标，以及学生用来**声明理解**的控件。
3. 朱标记 unresolved。破坏性操作是 ink，只有其**确认阶段**可以用朱。
4. Serif = AI 在问。Sans = 学生与界面。Mono = 每一个数字，tabular，12px 下限。
5. 无阴影、无模糊、无玻璃。三层表面，2px 圆角，`999px` 只给学生拥有的东西。
6. §2 的修正 token 集，含 AA 对比度下限。任何新颜色进入文件前必须在 paper 与 vellum 上实测。
7. 三 tab —— 做题 / 复习 / 我的 —— 讲题检查与聊天降级为 action 与 mode。**P4 存在之后才 ship。**
8. 学生自己的话在产品里**永不截断、永不折叠、永不总结**。
9. 错误是 ink 的 `▪` 断点，**永不是朱**。产品的失败永不被样式化为学生的失败。
10. 无 streak、无 XP、无 confetti、无 badge。**节点填充是产品里唯一的奖励动画。**

---

## 11. Code review 检查清单

每次涉及 UI 的 PR 必须逐条回答：

- [ ] 新增/修改的颜色是否只在 §3 允许的场景使用？青是否被误用作 affordance？朱是否被误用作 destructive？
- [ ] 是否引入了 `box-shadow` / `backdrop-filter` / `linear-gradient`（按钮）/ `--bloom-*` / 圆角 >2px（非 `999px`）？
- [ ] 是否有只靠颜色表达状态的地方？是否并排了 mono 文字？
- [ ] 焦点环是否仍然存在？命中区域是否 ≥46px？
- [ ] 200% 字号下是否有内容被截断？学生原文是否被截断/折叠/总结？
- [ ] `prefers-reduced-motion` 下是否降级为 opacity / instant？
- [ ] 是否把设计稿的 `<span>` 直接复制成了生产控件（缺 button/link/dialog 语义）？
- [ ] 是否渲染了依赖 P1–P6 但尚未落地的 UI？降级路径是否正确？
- [ ] 是否在日志里输出了学生正文 / 图片正文 / token / session secret？
- [ ] 是否新增了会破坏旧数据的必填字段？

### 共用滚动区（V2，2026-11-14）

全局 `src/msc-theme.css` 的 `.msc-scroll-region` 提供 `overscroll-behavior: contain`、细滚动条（标准 `thin`，WebKit 6px）和底部安全区留白。它不设置 overflow、尺寸、滚动跟随或动画：使用者自行决定滚动方向和布局。

- 底部留白为 `max(--msc-safe-scroll-gap, --msc-safe-scroll-inset)`；默认基础留白 0、安全区 `env(safe-area-inset-bottom, 0px)`。自定义属性在滚动元素本身设置，避免意外传给子滚动区。
- 若 Dock、输入条或外壳已经处理安全区，内层可设 `--msc-safe-scroll-inset: 0px`，避免重复留白。原有 top / inline padding 由页面保留，底部 padding 由共用类拥有，不再用 padding 简写覆盖。
- 回合结束页保留 `.msc-session-end-scroll` 并追加此类，基础底部留白为桌面 24px / 窄屏 16px。窄屏同样取安全区最大值；滚动条改为细样式。
- 历史滚动区以原选择器接入同一条 `:where(...)` 隔离声明，保持原隐藏滚动条、局部 padding 和安全区所有权；不强制全部改为可见细条。对话的隐藏滚动条和跟随策略保持原有行为。
- `none` 的固定根壳、inline / x 轴横向区、媒体查询内的侧栏及面板保持原范围；抽屉和弹窗外壳留待 V2 后续部分。本次仅集中它们内部可独立迁移的内容滚动区。

`test/scroll-region.test.ts` 对 `src/**/*.css` 中 overscroll-behavior 及轴向声明做按文件次数与总量棘轮：迁移后 26 条，只减不增；不允许新文件借用预算。业务测试沿原类名核对其局部布局规则与全局隔离规则。
