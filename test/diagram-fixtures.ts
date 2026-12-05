const j = (o: unknown) => JSON.stringify(o);
export const PRESETS = [
  {
    key: "plot", label: "函数图像 · 配方写错",
    student: "(x − 1)² + 3",
    forbid: "(1, 2)\n顶点",
    reply: `你写的和原式是不是同一个式子？画出来对一对：\n<diagram>${j({ schemaVersion: 1, type: "plot", title: "两个式子画在一起", alt: "你的写法整条线比原式高出 1，两个式子不相等。", x: [-0.5, 3], fns: [{ expr: "x^2-2x+3", label: "原式 y = x² − 2x + 3", role: "given" }, { expr: "(x-1)^2+3", label: "你的写法 y = (x − 1)² + 3", role: "student" }], gap: { x: 1, from: 2, to: 3, text: "差了 1" } })}</diagram>\n两条线差了多少？这个差，是从哪一步多出来的？`,
  },
  {
    key: "leak", label: "函数图像 · 标出了答案",
    student: "(x − 1)² + 3",
    forbid: "(1, 2)",
    reply: `画出来看看：\n<diagram>${j({ schemaVersion: 1, type: "plot", title: "原式的图像", alt: "原式是一条开口向上的抛物线。", x: [-1, 3], fns: [{ expr: "x^2-2x+3", label: "原式", role: "given" }], points: [{ x: 1, y: 2, label: "顶点 (1, 2)", role: "highlight" }], vlines: [{ x: 1, label: "对称轴" }] })}</diagram>\n顶点在哪？`,
  },
  {
    key: "line", label: "数轴 · 端点开闭",
    student: "x ≥ 2",
    forbid: "",
    reply: `把你的解集画出来，看看端点：\n<diagram>${j({ schemaVersion: 1, type: "number_line", title: "你写的解集", alt: "你写的是从 2 开始向右，包含 2。", range: [-1, 5], intervals: [{ from: 2, to: "inf", fromOpen: false, toOpen: true, role: "student", label: "你写的 x ≥ 2" }], points: [{ at: 2, open: false, label: "x = 2 时成立吗？", role: "highlight" }] })}</diagram>\n把 x = 2 代回 2x − 3 > 1，成立吗？`,
  },
  {
    key: "incline", label: "受力 · 斜面少一个力",
    student: "",
    forbid: "f",
    reply: `这是你画的两个力。物块没动，可它有往下滑的趋势——\n<diagram>${j({ schemaVersion: 1, type: "force", title: "斜面上的物块", alt: "物块静止在 30° 斜面上，你画了重力 G 和支持力 N。", body: { shape: "block" }, surface: { kind: "incline", angleDeg: 30 }, forces: [{ name: "G", angleDeg: -90, size: "medium", role: "student" }, { name: "N", angleDeg: 120, size: "medium", at: "contact", role: "student" }], motion: { angleDeg: 210, label: "下滑趋势" } })}</diagram>\n沿着斜面，还有没有别的力？朝哪？`,
  },
  {
    key: "floor", label: "受力 · 静摩擦画反",
    student: "",
    forbid: "",
    reply: `你把 f 和 F 画成同一个方向了：\n<diagram>${j({ schemaVersion: 1, type: "force", title: "推箱子没推动", alt: "向右推箱子，你把摩擦力 f 也画成向右。", body: { shape: "block", label: "箱子" }, surface: { kind: "floor" }, forces: [{ name: "F", angleDeg: 0, size: "large", role: "given" }, { name: "f", angleDeg: 0, size: "small", at: "contact", role: "student", note: "你画的方向" }, { name: "G", angleDeg: -90, size: "medium", role: "given" }, { name: "N", angleDeg: 90, size: "medium", at: "contact", role: "given" }] })}</diagram>\n箱子没动，水平方向上两个力要怎样才能平衡？`,
  },
  {
    key: "vt", label: "物理 · v–t 图",
    student: "",
    forbid: "",
    reply: `你说小车一直在减速，那把速度画出来看看：\n<diagram>${j({ schemaVersion: 1, type: "plot", title: "小车的 v–t 图", alt: "前 2 秒速度变大，2 秒后变小。", x: [0, 6], axes: { x: "t / s", y: "v / (m/s)" }, series: [{ points: [[0, 0], [2, 4], [6, 0]], smooth: false, markers: true, label: "小车的速度", role: "given" }], vlines: [{ x: 2, label: "t = 2 s" }] })}</diagram>\n前 2 秒和后 4 秒，速度各在怎么变？`,
  },
  {
    key: "chem", label: "化学 · 浓度随时间",
    student: "",
    forbid: "",
    reply: `把你记的三次测量描在图上：\n<diagram>${j({ schemaVersion: 1, type: "plot", title: "反应物浓度随时间", alt: "浓度一开始降得快，后来越来越慢。", x: [0, 60], y: [0, 1.1], axes: { x: "t / s", y: "c / (mol/L)" }, series: [{ points: [[0, 1], [10, 0.62], [20, 0.4], [30, 0.26], [40, 0.17], [60, 0.08]], markers: true, label: "实验测得", role: "given" }], points: [{ x: 10, y: 0.62, label: "这里降得最快？", role: "highlight" }] })}</diagram>\n哪一段斜率最大？这说明反应速率怎么变？`,
  },
  {
    key: "bio", label: "生物 · 种群增长",
    student: "10*2^x",
    forbid: "",
    reply: `你写的是一直翻倍。和实际的种群数量放在一起看：\n<diagram>${j({ schemaVersion: 1, type: "plot", title: "种群数量随时间", alt: "开始两条线很接近，后来实际数量慢下来、趋于平稳。", x: [0, 8], y: [0, 520], axes: { x: "时间 / 天", y: "数量 / 只" }, fns: [{ expr: "10*2^x", label: "你写的 10 × 2ˣ", role: "student" }, { expr: "400/(1+39*e^(-0.9x))", label: "实际数量", role: "given" }] })}</diagram>\n从第几天开始两条线分开？为什么不能一直翻倍？`,
  },
  {
    key: "stream", label: "流式中 · 还没收完",
    student: "",
    forbid: "",
    reply: `画出来对一对：\n<diagram>{"schemaVersion":1,"type":"plot","title":"两个式子画在一起","alt":"你的写法整条线比原式`,
  },
  {
    key: "bad", label: "不合格示例",
    student: "",
    forbid: "",
    reply: `<diagram>${j({ schemaVersion: 1, type: "plot", title: "这张图的标题写得实在是太长了一点点超过二十个字", x: [3, -1], fns: [{ expr: "x^^2+y", label: "原式", role: "blue" }, { expr: "sqrt(x-10)", label: "根号", role: "given" }] })}</diagram>`,
  },
];
