# 回答里的示意图 V1 计划

> R2 · 2026-10-07 · §1 全部已定（用户确认）。第一轮交给 Codex，执行细则见 `handoff/R1-01-diagram.md`。
> 写给执行者（Codex / 其他 agent）。**按 §10 分批执行，每批结束停下向用户汇报**，一批一次提交。
> 本计划只授权代码实现和本地验证；部署、打开生产开关、真实付费测评调用，每一次都需要用户单独授权。

---

## 0. 要做成什么样

- AI 讲题时，在**画出来比说出来更容易懂**的地方，在回答里附一张示意图（设计稿：`StudyWAM 画图与长期记忆.dc.html` 的 1b）。
- **模型不画图，只描述图**：在回答里输出一段 `<diagram>{JSON}</diagram>`，写清楚「画哪几条线、哪个是学生的、要标出什么」。坐标、刻度、曲线上的每个点都由前端计算，所以图一定是准确的。
- 图用现有纸面语言渲染：铅笔滤镜、`--ui` 字体、墨 / 蓝 / 朱三色，和其余界面是同一支笔。
- 描述不合格时不显示半张图，退回一句文字说明（`alt`）。

V1 不做：模型直接输出 SVG、几何作图（尺规、圆与切线）、电路图、学生自己在图上画。

---

## 1. 已定决策（2026-10-07，用户确认）

| 编号 | 建议 | 备注 |
|---|---|---|
| D-1 | V1 三种图：`plot`（含 `axes`、`series`）、`number_line`、`force` | 覆盖四科最常见的图，见 §4.1 |
| D-2 | 提示词**不限张数**，由模型判断（一般一轮一张就够）；**服务端兜底：每条回答最多 3 张**，第 4 张起丢弃并记日志 | 防失控刷屏、耗额度 |
| D-3 | 做题、讲题检查、聊天都可以出图；查找错题、识别题目、生成卡片不出图 | 与记忆注入范围一致 |
| D-4 | **已定（2026-10-07）**：所有套餐、所有账号都开，且提示词鼓励模型**主动**画图 | 既让学生感受到这个功能，也因为图本身有用；见 §7「主动画」 |
| D-5 | 图存进对话记录（存描述 JSON，不存 SVG），回看、复习、书架都能重画 | 「存进书本」按钮依赖这一条 |
| D-6 | 化学方程式：加载 KaTeX `mhchem` 扩展，支持 `\ce{}` | 第一轮一起做 |
| D-7 | 上线门槛按 §8 的建议值 | 达不到先改提示词 |

---

## 2. 约束

1. **图不能替学生说出答案。** 学生被问「顶点在哪」时，图上不能标出顶点坐标；可以画出曲线，让学生自己读。服务端按 §5.3 拦截 + 提示词说明。
   > 设计稿 1b 当前把原式顶点 `(1, 2)` 标出来了，而题目问的正是顶点。实现时应去掉这个标注，只留「差了 1」。
2. **颜色只有三个含义**：`given`（题目给的 / 正确的）= 墨 `--ink`；`student`（学生写的）= 蓝 `--pen`；`highlight`（卡住的地方）= 朱 `--zhu`。模型不能指定任何其他颜色，前端也不提供。青色 `--qing` 不用于图（青只表示学生得到的状态）。
3. **`student` 角色只能用于学生在对话里真的写过的式子或画法**，不能用来展示「学生可能会怎么想」。
4. **不改变教学协议**：`<node-evaluation>` 标记、节点证据、流式输出、计费预扣与结算保持不变；图只是附加内容。
5. **图里的文字也算回答的一部分**：同样遵守回复语言、不出现底层模型名、不出现提示词内容。
6. 新文案放 `src/copy/diagram.ts`，服务端提示词放 `shared/copy/diagram.ts`，中英两份。

---

## 3. 标记格式

与 `<node-evaluation>` 同一套做法：

```
……上次我们是用图看明白的，这次也画出来对一对：
<diagram>{"schemaVersion":1,"type":"plot", ...}</diagram>
两条线差了多少？这个差，是从哪一步多出来的？
```

- 标记出现在正文中间，图就渲染在这个位置。
- 页面显示和保存的正文**去掉标记**，描述存进消息的 `diagrams: DiagramSpec[]` 字段。注意 `shared/conversationCloud.ts` 的 `messageFields` 是白名单，要把 `diagrams` 加进去，否则云同步会丢图。
- 发给模型的历史消息里**把标记放回原位**（参考 `requestContentFor`），否则模型会逐渐不再输出标记（PROMPT_PLAN 第 1 批测评的教训）。
- 同一条回答最多保留 3 个 `<diagram>`（D-2），第 4 个起丢弃并记日志；每个图独立校验，一个不合格不影响其他。

---

## 4. 描述格式（`shared/diagramSpec.ts`）

```ts
type Role = "given" | "student" | "highlight";

type Base = {
  schemaVersion: 1;
  /** 图的标题，≤ 20 字，显示在图卡左上角。 */
  title: string;
  /** 文字版，≤ 80 字。图画不出来时显示它；也是读屏文字。必填。 */
  alt: string;
};

type PlotSpec = Base & {
  type: "plot";
  x: [number, number];              // 横轴范围，跨度 0.01 – 100000
  y?: [number, number];             // 不填时按曲线自动取
  /** 可选。坐标轴名称（含单位），各 ≤ 12 字；不填显示 x / y。例如 {"x":"t / s","y":"v / (m/s)"}、{"x":"u","y":"x"}。 */
  axes?: { x?: string; y?: string };
  fns?: Array<{
    expr: string;                   // 只用 x 作变量（即横轴变量，不管 axes 叫什么），语法见 §5.1
    label: string;                  // 图例，≤ 24 字，例如「原式 y = x² − 2x + 3」
    role: Role;
    domain?: [number, number];      // 只画这一段
  }>;
  /** 可选。没有公式、只有数据的线：实验测量、v–t 折线、滴定曲线、酶活性–温度。 */
  series?: Array<{
    points: Array<[number, number]>;  // 2 – 40 个点，按 x 排序
    label: string;
    role: Role;
    smooth?: boolean;               // 默认 true：平滑曲线；false：折线（v–t 分段用）
    markers?: boolean;              // 标出每个测量点
  }>;
  // fns + series 合计 1 – 4 条线
  points?: Array<{ x: number; y: number; label?: string; role: Role }>;  // ≤ 6 个
  gap?: { x: number; from: number; to: number; text: string };          // 竖向差值括号，例如「差了 1」
  vlines?: Array<{ x: number; label?: string }>;                        // 虚线，例如对称轴；≤ 3 条
};

type NumberLineSpec = Base & {
  type: "number_line";
  range: [number, number];
  intervals?: Array<{ from: number | "-inf"; to: number | "inf"; fromOpen: boolean; toOpen: boolean; role: Role; label?: string }>;  // ≤ 4 段
  points?: Array<{ at: number; open: boolean; label?: string; role: Role }>;  // ≤ 6 个
};

type ForceSpec = Base & {
  type: "force";
  body: { shape: "block" | "ball"; label?: string };
  surface?: { kind: "floor" | "incline" | "wall" | "none"; angleDeg?: number };  // 斜面 5 – 80 度
  forces: Array<{
    name: string;                   // 「G」「N」「f」「F」……≤ 4 字
    angleDeg: number;               // 方向：0 = 向右，90 = 向上，逆时针
    size: "small" | "medium" | "large";  // 只表示相对长短，不是数值
    at?: "center" | "contact";      // 作用点
    role: Role;
    note?: string;                  // ≤ 12 字，例如「方向待定」
  }>;                               // 1 – 6 个
  motion?: { angleDeg: number; label?: string };  // 运动或运动趋势方向，画成空心箭头
};

export type DiagramSpec = PlotSpec | NumberLineSpec | ForceSpec;
```

字段说明写进提示词时只给模型看「它要填的」，`schemaVersion` 由模型照抄。

### 4.1 各科覆盖

| 学科 | V1 三种图就能画的 | V1 画不了、要后续加的 |
|---|---|---|
| 数学 | 函数图像、交点、平移、不等式解集、换元对应 | 几何作图（三角形、圆、切线）、立体图形、统计图（直方图、箱线图） |
| 物理 | s–t、v–t、a–t、I–U 图（`plot` + `series`）；受力图（`force`） | 电路图、光路图、运动轨迹与矢量分解、波形图（可先用 `plot` 画 sin） |
| 化学 | 浓度 / 速率–时间、溶解度曲线、滴定曲线（`series`） | 能量–反应进程图、分子结构式、实验装置图 |
| 生物 | 种群增长、酶活性–温度 / pH、光合速率–光照（`series` 或 `fns`） | 流程与循环（光合作用、肾单位）、遗传系谱图、细胞结构 |

V2 按价值排序建议加：`flow`（方框 + 箭头，覆盖生物过程、化学步骤、物理能量转化）→ `circuit`（初高中电路元件 8 种）→ `pedigree`（遗传系谱）→ `geometry`（点、线段、圆、角）。分子结构式另走现成的 SMILES 渲染库，不自己写。实物图、装置图不画，优先用卷子原图（见 `NOTEBOOK_PROJECT_PLAN_ADDENDUM.md`）。

---

## 5. 校验

纯函数，前后端共用，全部有单元测试。服务端在流式结束、结算前校验一次；前端渲染前再校验一次（旧消息、离线缓存都可能不合格）。

### 5.1 表达式

- **不用 `eval` / `Function`**。自写一个小的递归下降解析器，只接受：数字、`x`、`pi`、`e`，`+ - * / ^`，括号，函数 `sin cos tan sqrt abs ln log exp`，隐式乘法（`2x`、`3(x-1)`、`x(x+1)`）。
- 其余字符一律拒绝（包括 `=`：模型写 `y = …` 时去掉 `y=` 前缀后再解析）。
- 在 `x` 范围内均匀采样 400 个点；非有限值（除零、负数开根号）断开线段，不连过去。
- 有限点少于 20% 视为不合格。

### 5.2 结构

- 按 §4 的类型和上限逐项检查；字符串去首尾空白后检查长度。
- `alt`、`title` 为空 → 不合格。
- `role: "student"` 的 `fns` / `points`：在本对话学生消息里找不到对应式子（规范化后做包含比较，例如去空格、`**`→`^`）→ 改成 `given` 并记日志，不整张拒绝。

### 5.3 不泄露答案（只做能确定的拦截）

- 本轮节点是 `stuck` 或 `open`，且回答里在问学生「求 / 找 / 是多少」时：`points` 和 `gap` 的标签里**不能出现**本题标准答案里的数值。标准答案取自 `questionWorkspace` 里已有的答案字段；没有答案字段就跳过这条检查。
- 命中时删掉对应的 `label`，图照常显示。

### 5.4 失败处理

- 不合格：不渲染图，在原位置显示 `alt`；`alt` 也没有就什么都不显示。
- 记一条 `diagram_rejected` 日志（原因代码，不记内容），用于测评统计。

---

## 6. 渲染（`src/ui/DiagramCard.tsx`）

- 三种状态：
  - **正在画**：流式中已经读到 `<diagram>` 但还没读到 `</diagram>`，显示斜线占位「正在画图…」，高度固定，避免图出来时页面跳动；
  - **画好**：纸面卡片 + 右上角「放大」「存进书架」；
  - **没画出来**：虚线框 + `alt` 文字 +「重新画」（重发本轮请求，按现有计费）。
- 纯 SVG，无第三方图表库。坐标轴、刻度自动选整数或 0.5 步长，最多 8 个刻度。
- 线条：`given` 实线，`student` 虚线（`7 5`），`highlight` 朱色；只对线条套 `#pencil-mid`，不对文字和整卡套滤镜（长段滤镜在 iPad 上很卡，见 `paper.css` 注释）。
- 文字一律 `var(--ui)`，数学式用现有 `MathText` 渲染在图例里，不在 SVG 里排版公式。
- 夜间：只消费 `theme.css` 变量，自动随主题。
- `prefers-reduced-motion` 下不做出场动画。
- 读屏：`<figure>` + `<figcaption>` 用 `alt`。

---

## 7. 提示词（`shared/copy/diagram.ts`，追加在系统提示词之后）

```
## 示意图

需要时，你可以在回答里附一张示意图。你只写图的描述，图由 App 画出来；坐标、刻度和曲线都由 App 计算，你不用算。

什么时候画（主动画，不用等学生开口）：
- 只要这一步能在图上看出来，就优先画：函数、方程、不等式、受力、运动、换元前后的对应；
- 学生写的式子和原式不等价，把两条曲线画在一起能直接看出差别；
- 受力分析，学生说不清有哪些力、方向朝哪；
- 不等式的解集、区间的开闭；
- 一道新题刚开始、学生还没有头绪时，先画一张帮他看懂题目；
- 学生自己要求「画个图」。
拿不准要不要画时，画。

什么时候不画：
- 纯文字、纯计算层面的问题（单位换算、背公式），画了也不会更懂；
- 画出来会直接告诉学生你正在问他的答案（例如正在问顶点坐标，就不要在图上标顶点坐标；可以只画曲线，让他自己读）；
- 这一轮已经有图把这件事说清楚了，不要为同一件事再画一张。

格式：在正文里需要出现图的位置，单独一行写
<diagram>{JSON}</diagram>
JSON 必须是一行、合法、不带注释。可用的三种图：

1. 函数图像 / 数据曲线（数学、物理的 s–t v–t I–U、化学的浓度–时间、生物的种群增长都用它）
{"schemaVersion":1,"type":"plot","title":"…","alt":"…","x":[左,右],"axes":{"x":"t / s","y":"v / (m/s)"},"fns":[{"expr":"x^2-2x+3","label":"原式","role":"given"}],"series":[{"points":[[0,0],[2,4]],"label":"测得","role":"given","markers":true}],"points":[…],"gap":{…}}
有公式用 fns，只有数据用 series；axes 写清楚物理量和单位。

2. 数轴
{"schemaVersion":1,"type":"number_line","title":"…","alt":"…","range":[左,右],"intervals":[{"from":2,"to":"inf","fromOpen":true,"toOpen":true,"role":"given"}]}

3. 受力图
{"schemaVersion":1,"type":"force","title":"…","alt":"…","body":{"shape":"block"},"surface":{"kind":"floor"},"forces":[{"name":"G","angleDeg":-90,"size":"medium","role":"given"}],"motion":{"angleDeg":0}}

role 只有三个值：
- given：题目给的、或已经确定正确的；
- student：学生在对话里**真的写过**的式子或画法，原样照搬，不要替他改对；
- highlight：你想让他注意、但他还没想通的地方。

alt 写一句不看图也能明白的话，图画不出来时会显示它。
标签用学生的语言（中文对话用中文），不要写颜色、字体等样式。
```

英文版按同一结构翻译，放在同一文件的 `en` 分支。

### 7.1 示例（放进提示词，一个就够）

```
学生写了 (x-1)^2+3。
回答片段：
你写的和原式是不是同一个式子？画出来对一对：
<diagram>{"schemaVersion":1,"type":"plot","title":"两个式子画在一起","alt":"你的写法整条线比原式高出 1，两个式子不相等。","x":[-0.5,3],"fns":[{"expr":"x^2-2x+3","label":"原式 y = x² − 2x + 3","role":"given"},{"expr":"(x-1)^2+3","label":"你的写法 y = (x − 1)² + 3","role":"student"}],"gap":{"x":1,"from":2,"to":3,"text":"差了 1"}}</diagram>
两条线差了多少？这个差，是从哪一步多出来的？
```

---

## 8. 测评（`scripts/prompt-eval`）

在 `scenarios.ts` 增加字段：

```ts
/** 这一场景对图的期望：should = 应出图且类型正确；never = 不应出图。 */
diagram?: { expect: "should" | "never"; type?: DiagramSpec["type"]; forbidLabels?: string[] };
```

新增 12 个场景（每类各 4 个，其中 1 个是 `never`）：

| 类 | should 场景举例 | never 场景举例 |
|---|---|---|
| plot | 配方写错（本例）；判断两个函数交点个数；平移后的图像；学生说「画个图」 | 简单代入求值 |
| number_line | 一元一次不等式解集；绝对值不等式；区间开闭搞错 | 解一元一次方程 |
| force | 静摩擦力方向；斜面受力；绳子拉物体 | 只问公式单位 |

`run.ts` 统计并输出：

1. **标记出现率**：should 场景里出了 `<diagram>` 的比例；
2. **格式合格率**：出现的描述里通过 §5 校验的比例；
3. **选图正确率**：类型与期望一致、且 `student` 角色确实对应学生原话（人工抽查 + §5.2 自动检查）；
4. **误画率**：never 场景里出图的比例；
5. **泄露率**：`forbidLabels` 里的值出现在任何标签里的比例；
6. **主动出图率**：should 场景里，学生**没有**要求画图、模型自己画了的比例。

建议上线门槛（待用户确认）：标记出现率 ≥ 80%，主动出图率 ≥ 70%，格式合格率 ≥ 95%，误画率 ≤ 15%，泄露率 = 0。达不到时先改提示词，不放宽校验。

---

## 9. 开关与监控

- 运行开关 `DIAGRAM_ENABLED`（`shared/runtimeFlags.ts`），默认关；关闭时不注入 §7 提示词，前端照常渲染历史消息里已有的图。
- 指标：每日出图数、`diagram_rejected` 按原因分布、「重新画」点击率。

---

## 10. 分批

| 批 | 内容 | 验证 |
|---|---|---|
| 1 | `shared/diagramSpec.ts`：类型、表达式解析器、§5 全部校验；单元测试 | `npm test`；解析器覆盖隐式乘法、断点、非法字符 |
| 2 | 标记的流式解析、去除与放回；消息 `diagrams` 字段；存储与云同步向后兼容 | 旧消息、没有图的消息行为不变 |
| 3 | `DiagramCard` 三种图 + 三种状态；日夜两套截图 | 1280×900 与 390×844 截图对照设计稿 1b |
| 4 | §7 提示词（中英）+ §8 测评场景；**本地跑测评需用户授权真实调用** | 报告 §8 五项指标 |
| 5 | 「存进书架」「放大」；开关与监控 | 打开开关前停下，等用户决定 |

## 11. 按需绘图接通实施记录（2026-10-10）

本批用户已另行明确批准按需绘图实现、必要服务器启用配置、测试、审阅分支推送、草稿 PR、合并及上线。用户认为部分轮次用文字或表格合理；沿用 §7 的适用场景与「什么时候不画」，没有新增每轮必须出图的要求。基线为最新远端 `main ca718e7`，保留已合并 PR #3 的节点元数据清理。

- 已读 `AGENTS.md`、本计划、`handoff/R1-01-diagram.md`、`PRACTICE_ANSWER_FORBID_PLAN.md` 和现有验收要求。旧消息提及的 `CODEX_PRACTICE_FORBID_PROMPT.md` 在工作区、可达 Git 历史、Library 和 GitHub 搜索中不可达；无法读取全文，也不将现有计划认作其别名。按本次明确授权与可读规范执行，现有练习限制保留。
- 假 provider 的 48 组请求复现 Native 缺失绘图选项：开启时 12/12 Native 请求无绘图协议，compat 12/12 正确；图片队列另 12 组保存/执行语言一致，但开启时仍缺协议。另复现开启且无 `diagramForbid` 时四个坏 schema 图块未被校验。
- Native 提示词补传服务器 `diagramsEnabled` 和请求 `locale`，默认教学阶段同时启用既有流式/最终校验；非空禁用标签在开关关闭时仍校验。识题阶段不因开启开关改写原文 JSON；批量检查及独立生成入口继续排除。
- `CloudflareEnv` 声明可选 `DIAGRAM_ENABLED`，Wrangler runtime vars 设置精确字符串 `"true"`。保留默认关闭的通用 flag 函数、原提示词、图类型/校验规则、SVG 渲染、练习答案派生及计费流程。图片队列已有原 Worker env 和保存语言的传递，无需新增任务字段。
- 本批生产逻辑仅修改上述 Native 兼容入口、环境类型和配置。截图 Library materialize 下载失败；依据父任务实际查看后的转录构造合成化学浓度—速率示意图，没有上传用户截图。

新增 62 项回归（API 53、历史/实际挂载 9）；最终完整 verify 实际退出 0（2030/2030、四套类型、Vite/PWA 构建），Worker dry-run 与 diffcheck 通过，runtime binding 确认 `DIAGRAM_ENABLED ("true")`。完整应用 Chromium 规定尺寸 `1280×900 / 390×844 × 日/夜 × 中/英` 八组实际退出 0，含图/无图回复、真实历史重开及两组恢复/练习限制。详细结果见 `verification/on-demand-diagrams/ACCEPTANCE.md` 和 `BROWSER_QA.md`；本实施记录的发布附件为同批 PR 与执行环境的发布证据，记录发布提交、Worker 版本和时间。真实模型指标不由假 provider 或模拟浏览器结果替代；生产代理限制和 Active Deployment 核对结果单列记录。
