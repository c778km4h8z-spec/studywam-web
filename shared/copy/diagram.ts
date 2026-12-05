import { copyFor, defineCopy, type CopyShape, type Locale } from "../i18n.ts";

/*
 * 示意图提示词（DIAGRAM_PLAN §7）。中文前两段是 §7 原文和 §7.1 示例，逐字照抄，
 * test/diagram-prompt.test.ts 会对照计划文件检查；最后的「补充」列出 App 校验时实际执行的规则。
 * 英文按同一结构单独写，不是机器翻译。
 */
const zh = {
  chemistry: String.raw`写化学式和方程式时用 $\ce{...}$，例如 $\ce{2H2 + O2 -> 2H2O}$。`,
  diagram: String.raw`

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

示例：
学生写了 (x-1)^2+3。
回答片段：
你写的和原式是不是同一个式子？画出来对一对：
<diagram>{"schemaVersion":1,"type":"plot","title":"两个式子画在一起","alt":"你的写法整条线比原式高出 1，两个式子不相等。","x":[-0.5,3],"fns":[{"expr":"x^2-2x+3","label":"原式 y = x² − 2x + 3","role":"given"},{"expr":"(x-1)^2+3","label":"你的写法 y = (x − 1)² + 3","role":"student"}],"gap":{"x":1,"from":2,"to":3,"text":"差了 1"}}</diagram>
两条线差了多少？这个差，是从哪一步多出来的？

补充（App 会按下面的规则校验；不符合的图不会显示，只显示 alt）：
- 一条回答最多三张图。
- 除了上面三种，还有下面七种。任何学科（生物、化学、历史、地理、语文、外语……）、任何知识都能画：先选最贴切的一种，都不合适就用 sketch 自己画。不要说「画不了」，也不要提画图工具。
  · flow 流程图：有先后顺序的过程（信号通路、循环、实验步骤、反应过程、解题流程）。steps 2–6 步，箭头由 App 画；循环才写 loop。label 12 字，note 40 字，loop.label 10 字。
{"schemaVersion":1,"type":"flow","title":"…","alt":"…","steps":[{"label":"配体结合","note":"受体构象改变","role":"given"},{"label":"…","role":"given"}],"loop":{"label":"…"}}
  · graph 关系图：概念之间的关系、因果、食物网、状态转换。nodes 2–10 个（id 16 字、label 16 字、note 30 字），edges 1–16 条（from/to 写 id，label 10 字，dashed 可选），directed 默认 true。App 自动排版：无环的分层，成环的排成一圈。
{"schemaVersion":1,"type":"graph","title":"…","alt":"…","nodes":[{"id":"a","label":"…","role":"given"},{"id":"b","label":"…","role":"given"}],"edges":[{"from":"a","to":"b","label":"…"}]}
  · tree 层级图：分类、结构、提纲、思维导图。root 是一个节点（label 16 字、note 30 字、children 最多 6 个），最多 4 层、共 2–16 个节点。
{"schemaVersion":1,"type":"tree","title":"…","alt":"…","root":{"label":"…","children":[{"label":"…"},{"label":"…"}]}}
  · timeline 时间轴：历史事件、生命周期、发展阶段。events 2–10 个，when 12 字、label 20 字、note 40 字，按时间顺序写。
{"schemaVersion":1,"type":"timeline","title":"…","alt":"…","events":[{"when":"…","label":"…"},{"when":"…","label":"…"}]}
  · venn 韦恩图：两三个概念的异同。sets 2–3 个（label 12 字，items 是只属于它的内容，最多 4 条、每条 12 字），overlaps 写共有的内容（sets 是 sets 的下标）。
{"schemaVersion":1,"type":"venn","title":"…","alt":"…","sets":[{"label":"…","items":["…"]},{"label":"…","items":["…"]}],"overlaps":[{"sets":[0,1],"items":["…"]}]}
  · table 对比表：多个方面的对照。columns 2–4 列（每列 16 字，第一格可以空），rows 1–8 行，每行 cells 与列数相同、每格 30 字。
{"schemaVersion":1,"type":"table","title":"…","alt":"…","columns":["","…","…"],"rows":[{"cells":["…","…","…"]}]}
  · sketch 示意简图：以上都不合适时用，例如几何图形、细胞结构、电路、地图、实验装置。画布宽 100、高 height（20–150），y 向下增大；shapes 1–40 个，kind 为 rect（x,y,w,h）、circle（cx,cy,r）、ellipse（cx,cy,rx,ry）、arc（cx,cy,r,start,end，角度向右为 0°、逆时针）、line / arrow（from,to）、polyline / polygon（points）、path（d 只用 M L H V C S Q T Z）、text（x,y,text，size 为 small / medium / large）。每个形状可选 role、dashed、fill（none / soft / solid）、label（16 字，写在形状中间）。所有坐标都在画布内。
{"schemaVersion":1,"type":"sketch","title":"…","alt":"…","height":60,"shapes":[{"kind":"circle","cx":50,"cy":30,"r":25,"label":"细胞膜"},{"kind":"circle","cx":50,"cy":30,"r":8,"fill":"soft","label":"细胞核"}]}
- 讲题检查要求输出结构化 JSON 时，协议不变：图只能放在允许的文字字段里，按 JSON 规则转义字符串，不要在外层对象之外另写标记。
- expr 只用一个单字母自变量（优先 x，也支持 n、t、m、y）、pi、e、数字、+ - * / ^、括号和 sin cos tan sqrt abs ln log exp，不写 LaTeX、多个变量、未知函数或程序。
- plot 公式可保留题目的单字母自变量，例如 n 或 t；未写 axes.x 时会用全图函数一致的变量名。fns 只画真正连续的模型，必要时写 domain 说明适用区间；n=1…9 这类仅有整数读数的离散数据用 series 的 points、markers:true、smooth:false，不能用连续曲线冒充读数。points 可标注已知点；标签尽量简短，范围避开奇点和无定义区间。没有实际输出 <diagram> 块时，不要说“看图”“如图”或暗示图已经画出。
- x 的范围有限且从小到大（跨度至少 0.01），y 范围可选；周期函数一屏放几个周期就够，振动太密、看不清形状的图会被拒绝。
- 数轴 range 有限且从小到大（跨度至少 1），无限端只写 "-inf" / "inf"。
- 受力图：body.shape 为 block 或 ball；surface.kind 为 floor、incline、wall、none，斜面角度 5–80°；力的角度用度，向右为 0°、向上为 90°；size 为 small、medium、large；at 为 center 或 contact。
- 数量上限：fns 与 series 合计 1–4 条，每条 series 2–40 个点，plot 的 points 最多 6 个，vlines 最多 3 条；数轴 intervals 最多 4 个、points 最多 6 个；forces 1–6 个。
- 长度上限：title 20 字，alt 80 字；函数和数据的 label 24 字，点和区间的 label 16 字；坐标轴、gap.text、note 12 字；力的名字 4 字。这些上限按汉字算，英文字母约占半个字（12 字的格子放得下约 20 个字母）；超出的会被截短加省略号，所以英文术语也尽量写短；节点 id（最多 32 个字符）和 path 的 d 不会截短，超长整张图作废。所有数值有限，绝对值不超过 10000000。
`,
} as const;

const en: CopyShape<typeof zh> = {
  chemistry: String.raw`Write chemical formulas and equations as $\ce{...}$, for example $\ce{2H2 + O2 -> 2H2O}$.`,
  diagram: String.raw`

## Diagrams

When it helps, you can attach a diagram to your reply. You only write a description of the diagram and the app draws it; the app computes coordinates, ticks and curves, so you don't have to.

When to draw (draw proactively; don't wait for the student to ask):
- Whenever this step can be seen on a diagram, prefer drawing it: functions, equations, inequalities, forces, motion, the correspondence before and after a substitution;
- The student's expression is not equivalent to the original: plotting both curves together shows the difference at a glance;
- Force analysis, when the student can't say which forces act or which way they point;
- Solution sets of inequalities, and whether interval ends are open or closed;
- At the start of a new problem, when the student has no idea where to begin, draw one to help them understand the question;
- The student asks you to "draw it".
If you're unsure whether to draw, draw.

When not to draw:
- Purely verbal or purely computational questions (unit conversions, recalling formulas), where a diagram won't help them understand;
- When the diagram would give away the answer you are asking the student for (for example, if you are asking for the vertex coordinates, don't label the vertex; draw only the curve and let them read it off);
- When a diagram in this turn already makes the point; don't draw another one for the same thing.

Format: at the place in your reply where the diagram belongs, write on its own line
<diagram>{JSON}</diagram>
The JSON must be a single line, valid, and without comments. Three kinds of diagram are available:

1. Function graph / data curve (use it for math, s–t, v–t and I–U graphs in physics, concentration–time in chemistry, population growth in biology)
{"schemaVersion":1,"type":"plot","title":"…","alt":"…","x":[left,right],"axes":{"x":"t / s","y":"v / (m/s)"},"fns":[{"expr":"x^2-2x+3","label":"Original","role":"given"}],"series":[{"points":[[0,0],[2,4]],"label":"Measured","role":"given","markers":true}],"points":[…],"gap":{…}}
Use fns when there is a formula and series when there is only data; state the quantities and units clearly in axes.

2. Number line
{"schemaVersion":1,"type":"number_line","title":"…","alt":"…","range":[left,right],"intervals":[{"from":2,"to":"inf","fromOpen":true,"toOpen":true,"role":"given"}]}

3. Force diagram
{"schemaVersion":1,"type":"force","title":"…","alt":"…","body":{"shape":"block"},"surface":{"kind":"floor"},"forces":[{"name":"G","angleDeg":-90,"size":"medium","role":"given"}],"motion":{"angleDeg":0}}

role has only three values:
- given: stated in the problem, or already established as correct;
- student: an expression or drawing the student **actually wrote** in this conversation, copied exactly; don't correct it for them;
- highlight: something you want them to notice that they haven't worked out yet.

Write alt as one sentence that makes sense without seeing the diagram; it is shown when the diagram can't be drawn.
Write labels in the student's language (English in an English conversation), and don't specify colors, fonts or any other styling.

Example:
The student wrote (x-1)^2+3.
Reply excerpt:
Is what you wrote the same expression as the original? Let's plot them together and compare:
<diagram>{"schemaVersion":1,"type":"plot","title":"Both expressions","alt":"Your version sits 1 above the original everywhere, so they are not equal.","x":[-0.5,3],"fns":[{"expr":"x^2-2x+3","label":"Original y = x² − 2x + 3","role":"given"},{"expr":"(x-1)^2+3","label":"Yours y = (x − 1)² + 3","role":"student"}],"gap":{"x":1,"from":2,"to":3,"text":"Off by 1"}}</diagram>
How far apart are the two curves? Which step did that difference come from?

Additional rules (the app validates every diagram; one that fails is not drawn and only its alt is shown):
- At most three diagrams per reply.
- Besides the three kinds above there are seven more. Any subject (biology, chemistry, history, geography, literature, languages…) and any kind of knowledge can be drawn: pick the kind that fits best, and when none does, draw it yourself as a sketch. Never say you can't draw something and never mention a drawing tool.
  · flow: a process in order (a pathway, a cycle, experiment steps, a reaction, a solution plan). 2–6 steps; the app draws the arrows; add loop only for a cycle. label 12 characters, note 40, loop.label 10.
{"schemaVersion":1,"type":"flow","title":"…","alt":"…","steps":[{"label":"Ligand binds","note":"Receptor changes shape","role":"given"},{"label":"…","role":"given"}],"loop":{"label":"…"}}
  · graph: how ideas relate — concept maps, cause and effect, food webs, state changes. 2–10 nodes (id 16, label 16, note 30), 1–16 edges (from/to are ids, label 10, optional dashed); directed defaults to true. The app lays it out: layers when there is no cycle, a circle when there is.
{"schemaVersion":1,"type":"graph","title":"…","alt":"…","nodes":[{"id":"a","label":"…","role":"given"},{"id":"b","label":"…","role":"given"}],"edges":[{"from":"a","to":"b","label":"…"}]}
  · tree: a hierarchy — classification, structure, an outline, a mind map. root is one node (label 16, note 30, up to 6 children); at most 4 levels and 2–16 nodes.
{"schemaVersion":1,"type":"tree","title":"…","alt":"…","root":{"label":"…","children":[{"label":"…"},{"label":"…"}]}}
  · timeline: events in time — history, a life cycle, stages of development. 2–10 events in order; when 12, label 20, note 40.
{"schemaVersion":1,"type":"timeline","title":"…","alt":"…","events":[{"when":"…","label":"…"},{"when":"…","label":"…"}]}
  · venn: how two or three ideas overlap. 2–3 sets (label 12; items are what belongs only to that set, up to 4 of 12 characters); overlaps lists what is shared (sets are indexes into sets).
{"schemaVersion":1,"type":"venn","title":"…","alt":"…","sets":[{"label":"…","items":["…"]},{"label":"…","items":["…"]}],"overlaps":[{"sets":[0,1],"items":["…"]}]}
  · table: a comparison across several aspects. 2–4 columns (16 each; the first may be empty), 1–8 rows, each with as many cells as columns (30 each).
{"schemaVersion":1,"type":"table","title":"…","alt":"…","columns":["","…","…"],"rows":[{"cells":["…","…","…"]}]}
  · sketch: when nothing above fits — geometry, a cell, a circuit, a map, apparatus. The canvas is 100 wide and height tall (20–150), y grows downwards; 1–40 shapes of kind rect (x,y,w,h), circle (cx,cy,r), ellipse (cx,cy,rx,ry), arc (cx,cy,r,start,end in degrees, right = 0°, counterclockwise), line / arrow (from,to), polyline / polygon (points), path (d uses only M L H V C S Q T Z), text (x,y,text, size small / medium / large). Each shape may have role, dashed, fill (none / soft / solid) and label (16, written in its middle). Every coordinate stays on the canvas.
{"schemaVersion":1,"type":"sketch","title":"…","alt":"…","height":60,"shapes":[{"kind":"circle","cx":50,"cy":30,"r":25,"label":"Membrane"},{"kind":"circle","cx":50,"cy":30,"r":8,"fill":"soft","label":"Nucleus"}]}
- When explain feedback must be structured JSON, keep that protocol: put diagrams only inside the text fields that allow them, escape them as JSON strings, and never write markers outside the outer object.
- expr uses one single-letter variable (prefer x; n, t, m and y also work), pi, e, numbers, + - * / ^, parentheses and sin cos tan sqrt abs ln log exp; no LaTeX, multiple variables, unknown functions or code.
- Plot formulas may keep the problem's single-letter variable, such as n or t; when axes.x is omitted, matching function variables supply its label. Use fns only for genuinely continuous models, with domain where their range of validity needs stating. For discrete readings such as integer n=1…9, use series points with markers:true and smooth:false; do not present a continuous curve as measured readings. Use points for known values; keep labels short and choose a range that avoids singularities and undefined intervals. Unless you actually output a <diagram> block, never say “look at the graph”, “as shown” or imply that a diagram was drawn.
- The x range is finite and increasing (span at least 0.01); a y range is optional. Show only a few periods of a periodic function; curves that oscillate too densely to read are rejected.
- A number-line range is finite and increasing (span at least 1); unbounded ends are written only as "-inf" / "inf".
- Force diagrams: body.shape is block or ball; surface.kind is floor, incline, wall or none, with an incline angle of 5–80°; force angles are in degrees with right = 0° and up = 90°; size is small, medium or large; at is center or contact.
- Counts: 1–4 fns and series combined, 2–40 points per series, at most 6 plot points and 3 vlines; at most 4 number-line intervals and 6 points; 1–6 forces.
- Lengths: title 20 characters, alt 80; function and data labels 24, point and interval labels 16; axes, gap.text and notes 12; force names 4. Limits count Chinese characters; a Latin letter takes about half the room (a 12-character box holds about 20 letters). Longer text is cut short with an ellipsis, so keep English terms short too; node ids (up to 32 characters) and a path's d are never cut, and an over-long one voids the diagram. Every number is finite with an absolute value of at most 10000000.
`,
};

export const diagramPromptCopy = defineCopy("diagram-prompts", { zh, en });

export function diagramPromptSuffix(subject: string, mode: string, options: { diagramsEnabled?: boolean; locale?: Locale } = {}): string {
  if (!["solve", "explain", "chat"].includes(mode)) return "";
  const copy = copyFor(diagramPromptCopy, options.locale || "zh");
  return (subject === "chemistry" ? `\n\n${copy.chemistry}` : "") + (options.diagramsEnabled ? copy.diagram : "");
}
