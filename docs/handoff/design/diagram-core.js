// StudyWAM <diagram> 参考实现：标记提取、表达式解析、描述校验、场景排版。
// 纯函数，无依赖；交接时改写为 shared/diagramSpec.ts（校验）与 src/ui/DiagramCard.tsx（排版）。

export const ROLE_STYLE = {
  given: { color: "#2B2620", dash: "" },
  student: { color: "#34507F", dash: "7 5" },
  highlight: { color: "#B3402A", dash: "" },
};
const PENCIL = "#7E7972", PENCIL_TEXT = "#5E5A55", VELLUM = "#FBF9F3";
const ROLES = ["given", "student", "highlight"];

/* ---------- 标记 ---------- */
export function extractDiagram(text) {
  const src = String(text || "");
  const open = src.indexOf("<diagram>");
  if (open < 0) {
    const t = src.trim();
    if (t.startsWith("{")) return { before: "", after: "", json: t, found: true, closed: true, extra: false };
    return { before: src, after: "", json: null, found: false, closed: false, extra: false };
  }
  const close = src.indexOf("</diagram>", open);
  if (close < 0) return { before: src.slice(0, open), after: "", json: src.slice(open + 9), found: true, closed: false, extra: false };
  const rest = src.slice(close + 10);
  const extra = rest.includes("<diagram>");
  return {
    before: src.slice(0, open),
    after: rest.replace(/<diagram>[\s\S]*?(<\/diagram>|$)/g, ""),
    json: src.slice(open + 9, close),
    found: true, closed: true, extra,
  };
}

/* ---------- 表达式 ---------- */
const FUNCS = { sin: Math.sin, cos: Math.cos, tan: Math.tan, sqrt: Math.sqrt, abs: Math.abs, ln: Math.log, log: Math.log10, exp: Math.exp };
const NAMES = ["sqrt", "sin", "cos", "tan", "abs", "exp", "log", "ln", "pi", "x", "e"];

export function normalizeExpr(s) {
  return String(s ?? "")
    .replace(/\s+/g, "")
    .replace(/[−–—]/g, "-")
    .replace(/[×·∙]/g, "*")
    .replace(/÷/g, "/")
    .replace(/²/g, "^2").replace(/³/g, "^3")
    .replace(/\*\*/g, "^")
    .replace(/π/g, "pi")
    .replace(/^(y|f\(x\))=/i, "");
}

function tokenize(s) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < s.length && /[0-9.]/.test(s[j])) j++;
      const v = s.slice(i, j);
      if (!/^(\d+\.?\d*|\.\d+)$/.test(v)) throw new Error(`数字写法不对：${v}`);
      out.push({ t: "num", v: parseFloat(v) });
      i = j; continue;
    }
    if (/[a-z]/i.test(ch)) {
      let j = i;
      while (j < s.length && /[a-z]/i.test(s[j])) j++;
      const w = s.slice(i, j).toLowerCase();
      let k = 0;
      while (k < w.length) {
        const m = NAMES.find((n) => w.startsWith(n, k));
        if (!m) throw new Error(`不认识的符号：${w.slice(k)}`);
        out.push(FUNCS[m] ? { t: "fn", v: m } : { t: "id", v: m });
        k += m.length;
      }
      i = j; continue;
    }
    if ("+-*/^()".includes(ch)) { out.push({ t: ch }); i++; continue; }
    throw new Error(`不支持的字符：${ch}`);
  }
  return out;
}

export function parseExpr(src) {
  if (typeof src !== "string" || !src.trim()) throw new Error("表达式是空的");
  const toks = tokenize(normalizeExpr(src));
  if (!toks.length) throw new Error("表达式是空的");
  let p = 0;
  const peek = () => toks[p];
  const eat = (t) => { if (!toks[p] || toks[p].t !== t) throw new Error(`这里少了「${t}」`); return toks[p++]; };
  const startsPrimary = (k) => k && (k.t === "num" || k.t === "id" || k.t === "fn" || k.t === "(");
  const show = (k) => (k.t === "num" || k.t === "id" || k.t === "fn" ? k.v : k.t);
  function expr() {
    let n = term();
    while (peek() && (peek().t === "+" || peek().t === "-")) { const op = toks[p++].t; n = { op, a: n, b: term() }; }
    return n;
  }
  function term() {
    let n = unary();
    for (;;) {
      const k = peek();
      if (k && (k.t === "*" || k.t === "/")) { p++; n = { op: k.t, a: n, b: unary() }; }
      else if (startsPrimary(k)) n = { op: "*", a: n, b: power() };
      else break;
    }
    return n;
  }
  function unary() {
    const k = peek();
    if (k && (k.t === "-" || k.t === "+")) { p++; const u = unary(); return k.t === "-" ? { op: "neg", a: u } : u; }
    return power();
  }
  function power() {
    const b = primary();
    if (peek() && peek().t === "^") { p++; return { op: "^", a: b, b: unary() }; }
    return b;
  }
  function primary() {
    const k = toks[p++];
    if (!k) throw new Error("式子没写完");
    if (k.t === "num") return { op: "num", v: k.v };
    if (k.t === "id") return k.v === "x" ? { op: "x" } : { op: "num", v: k.v === "pi" ? Math.PI : Math.E };
    if (k.t === "fn") { eat("("); const a = expr(); eat(")"); return { op: "fn", f: k.v, a }; }
    if (k.t === "(") { const a = expr(); eat(")"); return a; }
    throw new Error(`这里不能是「${show(k)}」`);
  }
  const tree = expr();
  if (p < toks.length) throw new Error(`多出来的「${show(toks[p])}」`);
  return tree;
}

export function evalExpr(n, x) {
  switch (n.op) {
    case "num": return n.v;
    case "x": return x;
    case "neg": return -evalExpr(n.a, x);
    case "+": return evalExpr(n.a, x) + evalExpr(n.b, x);
    case "-": return evalExpr(n.a, x) - evalExpr(n.b, x);
    case "*": return evalExpr(n.a, x) * evalExpr(n.b, x);
    case "/": return evalExpr(n.a, x) / evalExpr(n.b, x);
    case "^": return Math.pow(evalExpr(n.a, x), evalExpr(n.b, x));
    case "fn": return FUNCS[n.f](evalExpr(n.a, x));
  }
  return NaN;
}

/* ---------- 校验 ---------- */
const normText = (s) => String(s ?? "").replace(/\s+/g, "").replace(/，/g, ",").replace(/（/g, "(").replace(/）/g, ")").toLowerCase();

export function validateSpec(raw, ctx = {}) {
  const errors = [], fixes = [];
  if (raw == null) return { ok: false, errors: ["没有找到 <diagram> 描述"], fixes, spec: null };
  let spec;
  try { spec = JSON.parse(raw); } catch (e) { return { ok: false, errors: ["JSON 不合法：" + e.message], fixes, spec: null }; }
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) return { ok: false, errors: ["描述必须是一个对象"], fixes, spec: null };

  const str = (v, max, name, req = true) => {
    if (v == null || v === "") { if (req) errors.push(`缺少 ${name}`); return ""; }
    if (typeof v !== "string") { errors.push(`${name} 必须是文字`); return ""; }
    const t = v.trim();
    if (req && !t) errors.push(`${name} 是空的`);
    if ([...t].length > max) errors.push(`${name} 超过 ${max} 字（现在 ${[...t].length}）`);
    return t;
  };
  const num = (v, name) => { if (typeof v !== "number" || !isFinite(v)) { errors.push(`${name} 必须是数字`); return NaN; } return v; };
  const range = (v, name, minSpan, maxSpan) => {
    if (!Array.isArray(v) || v.length !== 2) { errors.push(`${name} 必须是 [左, 右]`); return [0, 1]; }
    const a = num(v[0], `${name}[0]`), b = num(v[1], `${name}[1]`);
    if (a >= b) errors.push(`${name} 左边要小于右边`);
    else if (minSpan != null && (b - a < minSpan || b - a > maxSpan)) errors.push(`${name} 跨度要在 ${minSpan} – ${maxSpan} 之间`);
    return [a, b];
  };
  const role = (v, name) => { if (!ROLES.includes(v)) { errors.push(`${name}.role 只能是 given / student / highlight（现在是 ${JSON.stringify(v)}）`); return "given"; } return v; };
  const list = (v, name, min, max) => {
    if (v == null) { if (min > 0) errors.push(`缺少 ${name}`); return []; }
    if (!Array.isArray(v)) { errors.push(`${name} 必须是数组`); return []; }
    if (v.length < min || v.length > max) errors.push(`${name} 要有 ${min} – ${max} 项（现在 ${v.length}）`);
    return v.slice(0, max).map((x) => x || {});
  };
  const forbid = (ctx.forbid || []).map(normText).filter(Boolean);
  const scrub = (label, where) => {
    if (!label) return label;
    const n = normText(label);
    if (forbid.some((f) => n.includes(f))) { fixes.push(`${where} 的标签「${label}」写出了答案，已去掉`); return ""; }
    return label;
  };

  if (spec.schemaVersion !== 1) errors.push("schemaVersion 必须是 1");
  const out = { schemaVersion: 1, type: spec.type, title: str(spec.title, 20, "title"), alt: str(spec.alt, 80, "alt") };

  if (spec.type === "plot") {
    out.x = range(spec.x, "x", 0.01, 1e5);
    if (spec.y != null) out.y = range(spec.y, "y", 0.0001, 1e7);
    const ax = spec.axes || {};
    out.axes = { x: str(ax.x, 12, "axes.x", false) || "x", y: str(ax.y, 12, "axes.y", false) || "y" };
    const said = normalizeExpr(ctx.student || "").toLowerCase();
    const lineCount = (Array.isArray(spec.fns) ? spec.fns.length : 0) + (Array.isArray(spec.series) ? spec.series.length : 0);
    if (lineCount < 1 || lineCount > 4) errors.push(`fns + series 合计要有 1 – 4 条线（现在 ${lineCount}）`);
    out.series = list(spec.series, "series", 0, 4).map((sr, i) => {
      const nm = `series[${i}]`;
      const pts = Array.isArray(sr.points) ? sr.points : [];
      if (pts.length < 2 || pts.length > 40) errors.push(`${nm}.points 要有 2 – 40 个点（现在 ${pts.length}）`);
      const clean = pts.slice(0, 40).filter((p, k) => {
        const ok = Array.isArray(p) && p.length === 2 && p.every((v) => typeof v === "number" && isFinite(v));
        if (!ok) errors.push(`${nm}.points[${k}] 必须是 [x, y] 两个数`);
        return ok;
      }).sort((a, b) => a[0] - b[0]);
      return { label: str(sr.label, 24, `${nm}.label`), role: role(sr.role, nm), points: clean, smooth: sr.smooth !== false, markers: !!sr.markers };
    });
    out.fns = list(spec.fns, "fns", 0, 4).map((f, i) => {
      const nm = `fns[${i}]`;
      const o = { expr: f.expr, label: str(f.label, 24, `${nm}.label`), role: role(f.role, nm), ast: null };
      try { o.ast = parseExpr(f.expr); } catch (e) { errors.push(`${nm}.expr「${f.expr ?? ""}」：${e.message}`); }
      if (f.domain != null) o.domain = range(f.domain, `${nm}.domain`);
      if (o.role === "student" && o.ast && !said.includes(normalizeExpr(f.expr).toLowerCase())) {
        o.role = "given";
        fixes.push(`${nm} 标成了学生写的，但学生没写过「${f.expr}」，已改成 given`);
      }
      return o;
    });
    out.points = list(spec.points, "points", 0, 6).map((pt, i) => ({
      x: num(pt.x, `points[${i}].x`), y: num(pt.y, `points[${i}].y`),
      label: scrub(str(pt.label, 16, `points[${i}].label`, false), `points[${i}]`), role: role(pt.role, `points[${i}]`),
    }));
    if (spec.gap != null) {
      const g = spec.gap || {};
      out.gap = { x: num(g.x, "gap.x"), from: num(g.from, "gap.from"), to: num(g.to, "gap.to"), text: scrub(str(g.text, 12, "gap.text"), "gap") };
    }
    out.vlines = list(spec.vlines, "vlines", 0, 3).map((v, i) => ({ x: num(v.x, `vlines[${i}].x`), label: scrub(str(v.label, 12, `vlines[${i}].label`, false), `vlines[${i}]`) }));
    if (!errors.length) {
      out.fns.forEach((f, i) => {
        const [a, b] = f.domain || out.x;
        let ok = 0;
        for (let k = 0; k <= 400; k++) if (isFinite(evalExpr(f.ast, a + ((b - a) * k) / 400))) ok++;
        if (ok < 81) errors.push(`fns[${i}] 在这个范围里大部分点算不出来`);
      });
    }
  } else if (spec.type === "number_line") {
    out.range = range(spec.range, "range", 1, 1e4);
    const end = (v, n) => (v === "-inf" || v === "inf" ? v : num(v, n));
    out.intervals = list(spec.intervals, "intervals", 0, 4).map((iv, i) => {
      const nm = `intervals[${i}]`;
      return { from: end(iv.from, `${nm}.from`), to: end(iv.to, `${nm}.to`), fromOpen: !!iv.fromOpen, toOpen: !!iv.toOpen, role: role(iv.role, nm), label: scrub(str(iv.label, 16, `${nm}.label`, false), nm) };
    });
    out.points = list(spec.points, "points", 0, 6).map((pt, i) => ({ at: num(pt.at, `points[${i}].at`), open: !!pt.open, label: scrub(str(pt.label, 16, `points[${i}].label`, false), `points[${i}]`), role: role(pt.role, `points[${i}]`) }));
    if (!out.intervals.length && !out.points.length) errors.push("数轴上至少要有一段区间或一个点");
  } else if (spec.type === "force") {
    const b = spec.body || {};
    if (!["block", "ball"].includes(b.shape)) errors.push("body.shape 只能是 block / ball");
    out.body = { shape: b.shape === "ball" ? "ball" : "block", label: str(b.label, 6, "body.label", false) };
    const s = spec.surface || { kind: "none" };
    if (!["floor", "incline", "wall", "none"].includes(s.kind)) errors.push("surface.kind 只能是 floor / incline / wall / none");
    out.surface = { kind: ["floor", "incline", "wall"].includes(s.kind) ? s.kind : "none" };
    if (s.kind === "incline") {
      const a = num(s.angleDeg, "surface.angleDeg");
      if (a < 5 || a > 80) errors.push("斜面角度要在 5 – 80 度");
      out.surface.angleDeg = a;
    }
    out.forces = list(spec.forces, "forces", 1, 6).map((f, i) => {
      const nm = `forces[${i}]`;
      let size = f.size;
      if (!["small", "medium", "large"].includes(size)) { errors.push(`${nm}.size 只能是 small / medium / large`); size = "medium"; }
      return { name: str(f.name, 4, `${nm}.name`), angleDeg: num(f.angleDeg, `${nm}.angleDeg`), size, at: f.at === "contact" ? "contact" : "center", role: role(f.role, nm), note: scrub(str(f.note, 12, `${nm}.note`, false), nm) };
    });
    if (spec.motion != null) out.motion = { angleDeg: num((spec.motion || {}).angleDeg, "motion.angleDeg"), label: str((spec.motion || {}).label, 8, "motion.label", false) };
  } else {
    errors.push(`type 只能是 plot / number_line / force（现在是 ${JSON.stringify(spec.type)}）`);
  }
  return { ok: errors.length === 0, errors, fixes, spec: out };
}

/* ---------- 排版 ---------- */
const f1 = (v) => (Math.round(v * 10) / 10).toString();
function niceStep(span, max = 8) {
  const raw = span / max;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 5, 10]) if (m * mag >= raw) return m * mag;
  return 10 * mag;
}
const fmt = (v) => {
  const r = Math.round(v * 1000) / 1000;
  return (r < 0 ? "−" : "") + Math.abs(r).toString();
};
function arrowHead(tx, ty, dx, dy, size = 10) {
  const a = Math.atan2(dy, dx);
  const p1 = [tx - size * Math.cos(a - 0.45), ty - size * Math.sin(a - 0.45)];
  const p2 = [tx - size * Math.cos(a + 0.45), ty - size * Math.sin(a + 0.45)];
  return `M${f1(p1[0])} ${f1(p1[1])} L${f1(tx)} ${f1(ty)} L${f1(p2[0])} ${f1(p2[1])}`;
}

function emptyScene(w, h) {
  return { w, h, viewBox: `0 0 ${w} ${h}`, clip: { x: 0, y: 0, w, h }, curves: [], strokes: [], plain: [], dots: [], texts: [], legend: [] };
}
const stroke = (d, color, sw = 1.4, dash = "") => ({ d, stroke: color, sw, dash });
const text = (x, y, t, o = {}) => ({ x: f1(x), y: f1(y), t, fill: o.fill || PENCIL_TEXT, size: o.size || 15, weight: o.weight || 400, anchor: o.anchor || "start" });

function plotScene(s) {
  const W = 460, H = 260, L = 46, R = 22, T = 20, B = 32;
  const sc = emptyScene(W, H);
  const [x0, x1] = s.x;
  let ys = [];
  s.fns.forEach((f) => {
    const [a, b] = f.domain || s.x;
    for (let k = 0; k <= 200; k++) { const y = evalExpr(f.ast, a + ((b - a) * k) / 200); if (isFinite(y)) ys.push(y); }
  });
  s.series.forEach((sr) => sr.points.forEach((p) => ys.push(p[1])));
  s.points.forEach((p) => ys.push(p.y));
  if (s.gap) ys.push(s.gap.from, s.gap.to);
  ys.sort((a, b) => a - b);
  let y0, y1;
  if (s.y) [y0, y1] = s.y;
  else {
    y0 = ys[Math.floor(ys.length * 0.02)] ?? 0;
    y1 = ys[Math.ceil(ys.length * 0.98) - 1] ?? 1;
    if (y0 > 0 && y0 < (y1 - y0) * 0.8) y0 = 0;
    if (y1 < 0 && -y1 < (y1 - y0) * 0.8) y1 = 0;
    if (y1 - y0 < 1e-6) { y0 -= 1; y1 += 1; }
    const pad = (y1 - y0) * 0.12;
    y0 = y0 === 0 ? 0 : y0 - pad; y1 += pad;
  }
  const X = (x) => L + ((x - x0) / (x1 - x0)) * (W - L - R);
  const Y = (y) => H - B - ((y - y0) / (y1 - y0)) * (H - T - B);
  sc.clip = { x: L - 2, y: T - 4, w: W - L - R + 4, h: H - T - B + 8 };
  const ax = y0 <= 0 && y1 >= 0 ? Y(0) : H - B;
  const ay = x0 <= 0 && x1 >= 0 ? X(0) : L;
  sc.strokes.push(stroke(`M${L - 6} ${f1(ax)} L${W - 8} ${f1(ax)}`, PENCIL), stroke(arrowHead(W - 6, ax, 1, 0, 8), PENCIL));
  sc.strokes.push(stroke(`M${f1(ay)} ${H - 8} L${f1(ay)} ${T - 8}`, PENCIL), stroke(arrowHead(ay, T - 10, 0, -1, 8), PENCIL));
  const nameW = [...s.axes.x].reduce((w, ch) => w + (/[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 15 : 8.5), 0);
  sc.texts.push(text(W - 4, ax + 20, s.axes.x, { anchor: "end" }), text(ay + 8, T - 4, s.axes.y));
  const xs = niceStep(x1 - x0);
  for (let v = Math.ceil(x0 / xs) * xs; v <= x1 + 1e-9; v += xs) {
    if (Math.abs(v) < 1e-9) continue;
    sc.strokes.push(stroke(`M${f1(X(v))} ${f1(ax)} L${f1(X(v))} ${f1(ax + 6)}`, PENCIL, 1.2));
    if (X(v) + fmt(v).length * 4.5 > W - 4 - nameW - 8) continue;
    sc.texts.push(text(X(v), ax + 20, fmt(v), { anchor: "middle" }));
  }
  const ysStep = niceStep(y1 - y0, 6);
  for (let v = Math.ceil(y0 / ysStep) * ysStep; v <= y1 + 1e-9; v += ysStep) {
    if (Math.abs(v) < 1e-9) continue;
    sc.strokes.push(stroke(`M${f1(ay - 6)} ${f1(Y(v))} L${f1(ay)} ${f1(Y(v))}`, PENCIL, 1.2));
    sc.texts.push(text(ay - 10, Y(v) + 4, fmt(v), { anchor: "end" }));
  }
  if (x0 <= 0 && x1 >= 0 && y0 <= 0 && y1 >= 0) sc.texts.push(text(ay - 8, ax + 18, "0", { anchor: "end" }));
  s.vlines.forEach((v) => {
    sc.plain.push(stroke(`M${f1(X(v.x))} ${T} L${f1(X(v.x))} ${H - B}`, PENCIL, 1, "3 4"));
    if (v.label) sc.texts.push(text(X(v.x) + 6, T + 10, v.label));
  });
  const lim = (y1 - y0) * 1.5;
  s.fns.forEach((f) => {
    const st = ROLE_STYLE[f.role];
    const [a, b] = f.domain || s.x;
    let d = "", pen = false;
    for (let k = 0; k <= 400; k++) {
      const x = a + ((b - a) * k) / 400, y = evalExpr(f.ast, x);
      if (!isFinite(y) || y > y1 + lim || y < y0 - lim) { pen = false; continue; }
      d += `${pen ? " L" : " M"}${f1(X(x))} ${f1(Y(y))}`;
      pen = true;
    }
    sc.curves.push(stroke(d.trim(), st.color, 2.4, st.dash));
    sc.legend.push({ label: f.label, color: st.color, dashed: !!st.dash });
  });
  s.series.forEach((sr) => {
    const st = ROLE_STYLE[sr.role];
    const P = sr.points.map(([x, y]) => [X(x), Y(y)]);
    let d = `M${f1(P[0][0])} ${f1(P[0][1])}`;
    if (sr.smooth && P.length > 2) {
      for (let i = 0; i < P.length - 1; i++) {
        const p0 = P[i - 1] || P[i], p1 = P[i], p2 = P[i + 1], p3 = P[i + 2] || p2;
        const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
        const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
        d += ` C${f1(c1[0])} ${f1(c1[1])} ${f1(c2[0])} ${f1(c2[1])} ${f1(p2[0])} ${f1(p2[1])}`;
      }
    } else P.slice(1).forEach((p) => { d += ` L${f1(p[0])} ${f1(p[1])}`; });
    sc.curves.push(stroke(d, st.color, 2.4, st.dash));
    if (sr.markers) P.forEach((p) => sc.dots.push({ cx: f1(p[0]), cy: f1(p[1]), r: 3.2, fill: st.color, stroke: st.color, sw: 0 }));
    sc.legend.push({ label: sr.label, color: st.color, dashed: !!st.dash });
  });
  if (s.gap) {
    const gx = X(s.gap.x), ya = Y(s.gap.from), yb = Y(s.gap.to);
    sc.plain.push(stroke(`M${f1(gx)} ${f1(ya)} L${f1(gx)} ${f1(yb)}`, PENCIL, 1, "3 4"));
    const top = Math.min(ya, yb), bot = Math.max(ya, yb);
    sc.strokes.push(stroke(`M${f1(gx + 9)} ${f1(top + 2)} C${f1(gx + 17)} ${f1(top + 6)} ${f1(gx + 17)} ${f1(bot - 6)} ${f1(gx + 9)} ${f1(bot - 2)}`, ROLE_STYLE.highlight.color, 2));
    sc.texts.push(text(gx + 22, (top + bot) / 2 + 5, s.gap.text, { fill: ROLE_STYLE.highlight.color, size: 19, weight: 700 }));
  }
  s.points.forEach((p) => {
    const st = ROLE_STYLE[p.role];
    const px = X(p.x), py = Y(p.y);
    sc.dots.push({ cx: f1(px), cy: f1(py), r: 4, fill: st.color, stroke: st.color, sw: 0 });
    if (p.label) {
      const left = px > W - 110;
      sc.texts.push(text(px + (left ? -10 : 10), py - 9, p.label, { fill: st.color, size: 17, weight: 700, anchor: left ? "end" : "start" }));
    }
  });
  return sc;
}

function numberLineScene(s) {
  const n = Math.max(1, s.intervals.length);
  const W = 460, L = 34, R = 34;
  const axisY = 34 + 28 * n;
  const H = axisY + (s.points.some((p) => p.label) && s.intervals.length ? 64 : 44);
  const sc = emptyScene(W, H);
  const [r0, r1] = s.range;
  const X = (v) => (v === "-inf" ? L - 14 : v === "inf" ? W - R + 14 : L + ((v - r0) / (r1 - r0)) * (W - L - R));
  sc.strokes.push(stroke(`M${L - 22} ${axisY} L${W - 10} ${axisY}`, PENCIL), stroke(arrowHead(W - 8, axisY, 1, 0, 8), PENCIL));
  const st = niceStep(r1 - r0, 10);
  for (let v = Math.ceil(r0 / st) * st; v <= r1 + 1e-9; v += st) {
    sc.strokes.push(stroke(`M${f1(X(v))} ${axisY - 5} L${f1(X(v))} ${axisY + 5}`, PENCIL, 1.2));
    sc.texts.push(text(X(v), axisY + 22, fmt(v), { anchor: "middle" }));
  }
  s.intervals.forEach((iv, i) => {
    const c = ROLE_STYLE[iv.role].color;
    const y = axisY - 28 * (n - i);
    const xa = X(iv.from), xb = X(iv.to);
    sc.strokes.push(stroke(`M${f1(xa)} ${y} L${f1(xb)} ${y}`, c, 3.4, ROLE_STYLE[iv.role].dash));
    if (iv.to === "inf") sc.strokes.push(stroke(arrowHead(xb + 2, y, 1, 0, 9), c, 2.4));
    if (iv.from === "-inf") sc.strokes.push(stroke(arrowHead(xa - 2, y, -1, 0, 9), c, 2.4));
    [[iv.from, iv.fromOpen], [iv.to, iv.toOpen]].forEach(([v, open]) => {
      if (typeof v !== "number") return;
      sc.plain.push(stroke(`M${f1(X(v))} ${y} L${f1(X(v))} ${axisY}`, PENCIL, 1, "3 4"));
      sc.dots.push({ cx: f1(X(v)), cy: y, r: 5.5, fill: open ? VELLUM : c, stroke: c, sw: 2 });
    });
    if (iv.label) {
      const start = typeof iv.from === "number" ? X(iv.from) + 12 : L;
      sc.texts.push(text(start, y - 9, iv.label, { fill: c, size: 17, weight: 700 }));
    }
  });
  s.points.forEach((p) => {
    const c = ROLE_STYLE[p.role].color;
    sc.dots.push({ cx: f1(X(p.at)), cy: axisY, r: 5.5, fill: p.open ? VELLUM : c, stroke: c, sw: 2 });
    if (p.label) {
      const below = s.intervals.length > 0;
      sc.texts.push(text(X(p.at), below ? axisY + 46 : axisY - 14, p.label, { fill: c, size: 17, weight: 700, anchor: "middle" }));
    }
  });
  return sc;
}

function forceScene(s) {
  const W = 520, H = 320;
  const sc = emptyScene(W, H);
  const hw = 40, hh = 28;
  let C, contact, rot = 0, up = [0, -1];
  const hatch = (x0, y0, x1, y1, side) => {
    const len = Math.hypot(x1 - x0, y1 - y0), ux = (x1 - x0) / len, uy = (y1 - y0) / len;
    let d = "";
    for (let t = 8; t < len; t += 16) {
      const px = x0 + ux * t, py = y0 + uy * t;
      d += ` M${f1(px)} ${f1(py)} L${f1(px + side[0])} ${f1(py + side[1])}`;
    }
    return d.trim();
  };
  const k = s.surface.kind;
  if (k === "floor") {
    sc.strokes.push(stroke(`M60 250 L460 250`, PENCIL, 1.8), stroke(hatch(60, 250, 460, 250, [-9, 10]), PENCIL, 1));
    contact = [260, 250]; C = [260, 250 - (s.body.shape === "ball" ? 30 : hh)];
  } else if (k === "incline") {
    const a = (s.surface.angleDeg * Math.PI) / 180;
    const Bx = 70, By = 280, len = Math.min(400, 230 / Math.sin(a));
    const Tx = Bx + len * Math.cos(a), Ty = By - len * Math.sin(a);
    sc.strokes.push(stroke(`M${Bx} ${By} L${f1(Tx)} ${f1(Ty)} L${f1(Tx)} ${By} Z`, PENCIL, 1.8), stroke(hatch(Bx, By, Tx, By, [-9, 10]), PENCIL, 1));
    sc.strokes.push(stroke(`M${Bx + 44} ${By} A44 44 0 0 0 ${f1(Bx + 44 * Math.cos(a))} ${f1(By - 44 * Math.sin(a))}`, PENCIL, 1.2));
    sc.texts.push(text(Bx + 52, By - 8, `${s.surface.angleDeg}°`));
    const M = [Bx + (len * 0.5) * Math.cos(a), By - (len * 0.5) * Math.sin(a)];
    up = [-Math.sin(a), -Math.cos(a)];
    contact = M;
    const off = s.body.shape === "ball" ? 30 : hh;
    C = [M[0] + up[0] * off, M[1] + up[1] * off];
    rot = -s.surface.angleDeg;
  } else if (k === "wall") {
    sc.strokes.push(stroke(`M380 40 L380 290`, PENCIL, 1.8), stroke(hatch(380, 40, 380, 290, [10, 9]), PENCIL, 1));
    contact = [380, 165]; C = [380 - (s.body.shape === "ball" ? 30 : hw), 165];
  } else {
    C = [260, 165]; contact = [260, 165 + hh];
  }
  if (s.body.shape === "ball") {
    sc.dots.push({ cx: f1(C[0]), cy: f1(C[1]), r: 30, fill: VELLUM, stroke: "#2B2620", sw: 1.8 });
  } else {
    const r = (rot * Math.PI) / 180, cs = Math.cos(r), sn = Math.sin(r);
    const pt = (dx, dy) => `${f1(C[0] + dx * cs - dy * sn)} ${f1(C[1] + dx * sn + dy * cs)}`;
    sc.strokes.push({ d: `M${pt(-hw, -hh)} L${pt(hw, -hh)} L${pt(hw, hh)} L${pt(-hw, hh)} Z`, stroke: "#2B2620", sw: 1.8, dash: "", fill: VELLUM });
  }
  if (s.body.label) sc.texts.push(s.body.shape === "ball" || rot ? text(C[0], C[1] + 5, s.body.label, { fill: "#2B2620", size: 15, anchor: "middle" }) : text(C[0] - hw - 8, C[1] + 5, s.body.label, { fill: "#2B2620", size: 15, anchor: "end" }));
  if (s.motion) {
    const t = (s.motion.angleDeg * Math.PI) / 180, dx = Math.cos(t), dy = -Math.sin(t);
    const sx = C[0] + up[0] * 84 - dx * 10, sy = C[1] + up[1] * 84 - dy * 10;
    const ex = sx + dx * 70, ey = sy + dy * 70;
    sc.plain.push(stroke(`M${f1(sx)} ${f1(sy)} L${f1(ex)} ${f1(ey)}`, PENCIL, 1.6, "5 5"), stroke(arrowHead(ex, ey, dx, dy, 9), PENCIL, 1.6));
    if (s.motion.label) sc.texts.push(text(ex + dx * 12 + up[0] * 12, ey + dy * 12 + up[1] * 12, s.motion.label, { anchor: dx < -0.2 ? "end" : dx > 0.2 ? "start" : "middle" }));
  }
  const LEN = { small: 52, medium: 82, large: 116 };
  s.forces.forEach((f) => {
    const st = ROLE_STYLE[f.role];
    const P = f.at === "contact" ? contact : C;
    const t = (f.angleDeg * Math.PI) / 180, dx = Math.cos(t), dy = -Math.sin(t);
    const L = LEN[f.size], tx = P[0] + dx * L, ty = P[1] + dy * L;
    sc.strokes.push(stroke(`M${f1(P[0])} ${f1(P[1])} L${f1(tx)} ${f1(ty)}`, st.color, 2.4, st.dash), stroke(arrowHead(tx, ty, dx, dy, 11), st.color, 2.4));
    sc.dots.push({ cx: f1(P[0]), cy: f1(P[1]), r: 2.6, fill: st.color, stroke: st.color, sw: 0 });
    const lx = tx + dx * 18, ly = ty + dy * 18 + 7;
    const anchor = dx < -0.3 ? "end" : dx > 0.3 ? "start" : "middle";
    sc.texts.push(text(lx, ly, f.name, { fill: st.color, size: 22, weight: 700, anchor }));
    if (f.note) sc.texts.push(text(lx, ly + 20, f.note, { fill: st.color, size: 15, anchor }));
  });
  const roles = [...new Set(s.forces.map((f) => f.role))];
  const names = { given: "题目里的力", student: "你画的", highlight: "要注意的" };
  sc.legend = roles.map((r) => ({ label: names[r], color: ROLE_STYLE[r].color, dashed: !!ROLE_STYLE[r].dash }));
  return sc;
}

function fitViewBox(sc, pad = 22) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x, y) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); };
  [...sc.strokes, ...sc.plain].forEach((p) => { const n = p.d.replace(/A[^MLCQZ]*/g, " ").match(/-?\d+(\.\d+)?/g) || []; for (let i = 0; i + 1 < n.length; i += 2) add(+n[i], +n[i + 1]); });
  sc.dots.forEach((c) => { add(+c.cx - c.r, +c.cy - c.r); add(+c.cx + c.r, +c.cy + c.r); });
  sc.texts.forEach((t) => { const w = [...t.t].length * t.size * 0.9; const x = +t.x; const l = t.anchor === "end" ? x - w : t.anchor === "middle" ? x - w / 2 : x; add(l, +t.y - t.size); add(l + w, +t.y + 4); });
  if (!isFinite(x0)) return sc;
  const w = Math.max(260, x1 - x0 + pad * 2), h = Math.max(160, y1 - y0 + pad * 2);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  sc.viewBox = `${f1(cx - w / 2)} ${f1(cy - h / 2)} ${f1(w)} ${f1(h)}`;
  return sc;
}

export function buildScene(spec) {
  if (spec.type === "plot") return plotScene(spec);
  if (spec.type === "number_line") {
    const sc = numberLineScene(spec);
    const roles = [...new Set([...spec.intervals.map((i) => i.role), ...spec.points.map((p) => p.role)])];
    const names = { given: "正确的", student: "你写的", highlight: "要注意的" };
    sc.legend = spec.intervals.length > 1 || roles.length > 1 ? roles.map((r) => ({ label: names[r], color: ROLE_STYLE[r].color, dashed: !!ROLE_STYLE[r].dash })) : [];
    return sc;
  }
  return fitViewBox(forceScene(spec));
}

/* ---------- 样例（也可作测试夹具） ---------- */
const j = (o) => JSON.stringify(o);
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
