import { assessPlotSampling, plotYBounds, sampleRenderedFunction, type PlotSamplingCandidate } from "../../shared/diagramSampling.ts";
import { parseExpr, evalExpr, isDiagramSample, visiblePlotDomain, type Expr, type DiagramSpec, type PlotSpec, type NumberLineSpec, type ForceSpec } from "../../shared/diagramSpec.ts";
import { diagramCopy } from "../copy/diagram.ts";
import { ROLE_STYLE, PENCIL, PENCIL_TEXT, VELLUM, f1, arrowHead, BASE_WIDTH, sceneWidth, emptyScene, stroke, text, wrapLines, type Scene, type SceneOptions } from "./diagramDraw.ts";
import { flowScene, graphScene, sketchScene, tableScene, timelineScene, treeScene, vennScene } from "./diagramShapes.ts";
export type { Scene, SceneColor, SceneStroke, SceneDot, SceneText, SceneOptions } from "./diagramDraw.ts";
type PreparedPlot = Omit<PlotSpec,"fns"|"axes"|"series"|"points"|"vlines"> & {fns:(NonNullable<PlotSpec["fns"]>[number]&{ast:Expr})[];axes:{x:string;y:string};series:NonNullable<PlotSpec["series"]>;points:NonNullable<PlotSpec["points"]>;vlines:NonNullable<PlotSpec["vlines"]>};
type PreparedNumberLine = NumberLineSpec & {intervals:NonNullable<NumberLineSpec["intervals"]>;points:NonNullable<NumberLineSpec["points"]>};
type PreparedForce = ForceSpec & {surface:NonNullable<ForceSpec["surface"]>};
function niceStep(span:number, max = 8) {
  const raw = span / max;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 5, 10]) if (m * mag >= raw) return m * mag;
  return 10 * mag;
}
const fmt = (v:number) => {
  const r = Math.round(v * 1000) / 1000;
  return (r < 0 ? "−" : "") + Math.abs(r).toString();
};
/** 刻度最多几格：窄图少放刻度，避免字号不变时标签挤在一起。宽 460 时仍是原来的 8 / 6。 */
const tickBudget = (length:number, gap:number, max:number) => Math.max(3, Math.min(max, Math.floor(length / gap)));


function plotScene(s:PreparedPlot, width?:number) {
  const W = sceneWidth(width), H = Math.min(260, Math.max(220, Math.round(W * 0.62))), L = 46, R = 22, T = 20, B = 32;
  const sc = emptyScene(W, H);
  const [x0, x1] = s.x;
  const candidates:PlotSamplingCandidate[]=s.fns.map(f=>{
    const domain=visiblePlotDomain(s.x,f.domain),evaluate=(x:number)=>evalExpr(f.ast,x);
    return{evaluate,samples:{domain,values:sampleRenderedFunction(evaluate,domain),legacyFinite:0,renderFinite:0,adjacent:false}};
  });
  const ys=candidates.flatMap(({samples})=>samples.values.filter((value,k)=>k%2===0&&isDiagramSample(value)));
  const [y0,y1]=plotYBounds(s,ys);
  const sampling=assessPlotSampling(s,candidates,isDiagramSample,[y0,y1]);
  const X = (x:number) => L + ((x - x0) / (x1 - x0)) * (W - L - R);
  const Y = (y:number) => H - B - ((y - y0) / (y1 - y0)) * (H - T - B);
  sc.clip = { x: L - 2, y: T - 4, w: W - L - R + 4, h: H - T - B + 8 };
  const ax = y0 <= 0 && y1 >= 0 ? Y(0) : H - B;
  const ay = x0 <= 0 && x1 >= 0 ? X(0) : L;
  sc.strokes.push(stroke(`M${L - 6} ${f1(ax)} L${W - 8} ${f1(ax)}`, PENCIL), stroke(arrowHead(W - 6, ax, 1, 0, 8), PENCIL));
  sc.strokes.push(stroke(`M${f1(ay)} ${H - 8} L${f1(ay)} ${T - 8}`, PENCIL), stroke(arrowHead(ay, T - 10, 0, -1, 8), PENCIL));
  const nameW = [...s.axes.x].reduce((w, ch) => w + (/[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 15 : 8.5), 0);
  sc.texts.push(text(W - 4, ax + 20, s.axes.x, { anchor: "end" }), text(ay + 8, T - 4, s.axes.y));
  const xs = niceStep(x1 - x0, tickBudget(W - L - R, 40, 8));
  for (let v = Math.ceil(x0 / xs) * xs; v <= x1 + 1e-9; v += xs) {
    if (Math.abs(v) < 1e-9) continue;
    sc.strokes.push(stroke(`M${f1(X(v))} ${f1(ax)} L${f1(X(v))} ${f1(ax + 6)}`, PENCIL, 1.2));
    if (X(v) + fmt(v).length * 4.5 > W - 4 - nameW - 8) continue;
    sc.texts.push(text(X(v), ax + 20, fmt(v), { anchor: "middle" }));
  }
  const ysStep = niceStep(y1 - y0, tickBudget(H - T - B, 34, 6));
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
  s.fns.forEach((f,i) => {
    const st = ROLE_STYLE[f.role];
    const [a, b] = visiblePlotDomain(s.x, f.domain);
    let d = "", pen = false, previousY = 0;
    for (let k = 0; k <= 400; k++) {
      const x = a + ((b - a) * k) / 400, y = candidates[i].samples.values[k];
      if (!isDiagramSample(y) || y > y1 + lim || y < y0 - lim) { pen = false; continue; }
      if(k>0&&sampling[i].unsafeCells[k-1])pen=false;
      if (pen && Math.abs(y-previousY) > (y1-y0)*1.5) pen=false;
      previousY=y;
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
    if (sr.markers) P.forEach((p,i) => {
      const [x,y]=sr.points[i];
      if(x>=x0&&x<=x1&&y>=y0&&y<=y1)sc.dots.push({ cx: f1(p[0]), cy: f1(p[1]), r: 3.2, fill: st.color, stroke: st.color, sw: 0 });
    });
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

function numberLineScene(s:PreparedNumberLine, width?:number) {
  const n = Math.max(1, s.intervals.length);
  const W = sceneWidth(width), L = 34, R = 34;
  const axisY = 34 + 28 * n;
  const H = axisY + (s.points.some((p) => p.label) && s.intervals.length ? 64 : 44);
  const sc = emptyScene(W, H);
  const [r0, r1] = s.range;
  const X = (v:number|"-inf"|"inf") => (v === "-inf" ? L - 14 : v === "inf" ? W - R + 14 : L + ((v - r0) / (r1 - r0)) * (W - L - R));
  sc.strokes.push(stroke(`M${L - 22} ${axisY} L${W - 10} ${axisY}`, PENCIL), stroke(arrowHead(W - 8, axisY, 1, 0, 8), PENCIL));
  const st = niceStep(r1 - r0, tickBudget(W - L - R, 40, 8));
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
    ([[iv.from, iv.fromOpen], [iv.to, iv.toOpen]] as const).forEach(([v, open]) => {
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

function forceScene(s:PreparedForce, textScale = 1) {
  const W = 520, H = 320;
  // 受力图几何固定，窄屏整体缩小时把文字按比例放大，保证显示出来的字号不低于细则。
  const size = (px:number) => Math.round(px * textScale * 10) / 10;
  const sc = emptyScene(W, H);
  const hw = 40, hh = 28;
  let C:number[], contact:number[], rot = 0, up = [0, -1];
  const hatch = (x0:number, y0:number, x1:number, y1:number, side:number[]) => {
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
    const a = (s.surface.angleDeg! * Math.PI) / 180;
    const Bx = 70, By = 280, len = Math.min(400, 230 / Math.sin(a));
    const Tx = Bx + len * Math.cos(a), Ty = By - len * Math.sin(a);
    sc.strokes.push(stroke(`M${Bx} ${By} L${f1(Tx)} ${f1(Ty)} L${f1(Tx)} ${By} Z`, PENCIL, 1.8), stroke(hatch(Bx, By, Tx, By, [-9, 10]), PENCIL, 1));
    sc.strokes.push(stroke(`M${Bx + 44} ${By} A44 44 0 0 0 ${f1(Bx + 44 * Math.cos(a))} ${f1(By - 44 * Math.sin(a))}`, PENCIL, 1.2));
    sc.texts.push(text(Bx + 52, By - 8, `${s.surface.angleDeg}°`, { size: size(15) }));
    const M = [Bx + (len * 0.5) * Math.cos(a), By - (len * 0.5) * Math.sin(a)];
    up = [-Math.sin(a), -Math.cos(a)];
    contact = M;
    const off = s.body.shape === "ball" ? 30 : hh;
    C = [M[0] + up[0] * off, M[1] + up[1] * off];
    rot = -s.surface.angleDeg!;
  } else if (k === "wall") {
    sc.strokes.push(stroke(`M380 40 L380 290`, PENCIL, 1.8), stroke(hatch(380, 40, 380, 290, [10, 9]), PENCIL, 1));
    contact = [380, 165]; C = [380 - (s.body.shape === "ball" ? 30 : hw), 165];
  } else {
    C = [260, 165]; contact = [260, 165 + hh];
  }
  if (s.body.shape === "ball") {
    sc.dots.push({ cx: f1(C[0]), cy: f1(C[1]), r: 30, fill: VELLUM, stroke: "given", sw: 1.8 });
  } else {
    const r = (rot * Math.PI) / 180, cs = Math.cos(r), sn = Math.sin(r);
    const pt = (dx:number, dy:number) => `${f1(C[0] + dx * cs - dy * sn)} ${f1(C[1] + dx * sn + dy * cs)}`;
    sc.strokes.push({ d: `M${pt(-hw, -hh)} L${pt(hw, -hh)} L${pt(hw, hh)} L${pt(-hw, hh)} Z`, stroke: "given", sw: 1.8, dash: "", fill: VELLUM });
  }
  if (s.body.label) sc.texts.push(s.body.shape === "ball" || rot ? text(C[0], C[1] + 5, s.body.label, { fill: "given", size: size(15), anchor: "middle" }) : text(C[0] - hw - 8, C[1] + 5, s.body.label, { fill: "given", size: size(15), anchor: "end" }));
  if (s.motion) {
    const t = (s.motion.angleDeg * Math.PI) / 180, dx = Math.cos(t), dy = -Math.sin(t);
    const sx = C[0] + up[0] * 84 - dx * 10, sy = C[1] + up[1] * 84 - dy * 10;
    const ex = sx + dx * 70, ey = sy + dy * 70;
    sc.plain.push(stroke(`M${f1(sx)} ${f1(sy)} L${f1(ex)} ${f1(ey)}`, PENCIL, 1.6, "5 5"), stroke(arrowHead(ex, ey, dx, dy, 9), PENCIL, 1.6));
    if (s.motion.label) sc.texts.push(text(ex + dx * 12 + up[0] * 12, ey + dy * 12 + up[1] * 12, s.motion.label, { size: size(15), anchor: dx < -0.2 ? "end" : dx > 0.2 ? "start" : "middle" }));
  }
  const LEN = { small: 52, medium: 82, large: 116 };
  const vectors = s.forces.map((f) => {
    const P = f.at === "contact" ? contact : C;
    const t = (f.angleDeg * Math.PI) / 180, dx = Math.cos(t), dy = -Math.sin(t);
    return { f, P, dx, dy, L: LEN[f.size], offset: 0, head: 11, group: -1 };
  });
  const groups:typeof vectors[] = [];
  vectors.forEach((v) => {
    // Only expand coincident origins with overlapping, nearly parallel rays.
    // Each vector keeps its own angle and length, including near-parallel cases.
    const group = groups.find((g) => g.every((other) =>
      Math.hypot(v.P[0] - other.P[0], v.P[1] - other.P[1]) < 0.1 &&
      v.dx * other.dx + v.dy * other.dy > Math.cos(5 * Math.PI / 180)));
    if (group) group.push(v); else groups.push([v]);
  });
  groups.forEach((group, i) => {
    if (group.length < 2) return;
    const gap = Math.min(18, 44 / (group.length - 1));
    const ref = group[0];
    const across = (v:typeof ref) => (-ref.dy * v.dx + ref.dx * v.dy) * v.L;
    // Order lanes by their natural tips so small angle differences cannot
    // converge again and cover a neighboring arrowhead.
    [...group].sort((a, b) => across(a) - across(b)).forEach((v, j) => {
      v.offset = (j - (group.length - 1) / 2) * gap;
      v.head = Math.min(11, (gap - 2) / (2 * Math.sin(0.45)));
      v.group = i;
    });
  });
  vectors.forEach(({ f, P, dx, dy, L, offset, head, group }) => {
    const st = ROLE_STYLE[f.role];
    const sx = P[0] - dy * offset, sy = P[1] + dx * offset;
    const tx = sx + dx * L, ty = sy + dy * L;
    // Short, unheaded pencil leaders retain the exact physical center/contact
    // reference while the parallel lanes expose otherwise hidden arrowheads.
    if (offset) sc.plain.push(stroke(`M${f1(P[0])} ${f1(P[1])} L${f1(sx)} ${f1(sy)}`, PENCIL, 1, "2 4"));
    sc.strokes.push(stroke(`M${f1(sx)} ${f1(sy)} L${f1(tx)} ${f1(ty)}`, st.color, 2.4, st.dash), stroke(arrowHead(tx, ty, dx, dy, head), st.color, 2.4));
    sc.dots.push({ cx: f1(P[0]), cy: f1(P[1]), r: 2.6, fill: st.color, stroke: st.color, sw: 0 });
    if (group >= 0) return;
    const lx = tx + dx * 18, ly = ty + dy * 18 + 7;
    const anchor = dx < -0.3 ? "end" : dx > 0.3 ? "start" : "middle";
    sc.texts.push(text(lx, ly, f.name, { fill: st.color, size: size(22), weight: 700, anchor }));
    if (f.note) sc.texts.push(text(lx, ly + size(20), f.note, { fill: st.color, size: size(15), anchor }));
  });
  groups.filter((group) => group.length > 1).forEach((group) => {
    const tips = group.map((v) => ({ ...v, x: v.P[0] - v.dy * v.offset + v.dx * v.L, y: v.P[1] + v.dx * v.offset + v.dy * v.L }));
    const left = tips[0].dx < -0.3;
    const lx = (left ? Math.min(...tips.map((v) => v.x)) : Math.max(...tips.map((v) => v.x))) + (left ? -18 : 18);
    const notes = tips.map((v) => v.f.note ? wrapLines(v.f.note, size(15) * 6, size(15), 12) : []);
    const heights = notes.map((lines) => size(22) + 4 + lines.length * size(20));
    const gap = size(12), total = heights.reduce((a, b) => a + b, 0) + gap * (tips.length - 1);
    let top = tips.reduce((sum, v) => sum + v.y, 0) / tips.length + 7 - total / 2;
    tips.forEach((v, i) => {
      const ly = top + size(22), st = ROLE_STYLE[v.f.role], anchor = left ? "end" : "start";
      sc.plain.push(stroke(`M${f1(v.x)} ${f1(v.y)} L${f1(lx + (left ? 7 : -7))} ${f1(ly - size(8))}`, PENCIL, 1, "2 4"));
      sc.texts.push(text(lx, ly, v.f.name, { fill: st.color, size: size(22), weight: 700, anchor }));
      notes[i].forEach((line, j) => sc.texts.push(text(lx, ly + size(20) * (j + 1), line, { fill: st.color, size: size(15), anchor })));
      top += heights[i] + gap;
    });
  });
  const roles = [...new Set(s.forces.map((f) => f.role))];
  const names = diagramCopy.forceRoles;
  sc.legend = roles.map((r) => ({ label: names[r], color: ROLE_STYLE[r].color, dashed: !!ROLE_STYLE[r].dash }));
  return sc;
}

function fitViewBox(sc:Scene, pad = 22) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x:number, y:number) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); };
  [...sc.strokes, ...sc.plain].forEach((p) => { const n = p.d.replace(/A[^MLCQZ]*/g, " ").match(/-?\d+(\.\d+)?/g) || []; for (let i = 0; i + 1 < n.length; i += 2) add(+n[i], +n[i + 1]); });
  sc.dots.forEach((c) => { add(+c.cx - c.r, +c.cy - c.r); add(+c.cx + c.r, +c.cy + c.r); });
  sc.texts.forEach((t) => { const w = [...t.t].length * t.size * 0.9; const x = +t.x; const l = t.anchor === "end" ? x - w : t.anchor === "middle" ? x - w / 2 : x; add(l, +t.y - t.size); add(l + w, +t.y + 4); });
  if (!isFinite(x0)) return sc;
  const w = Math.max(260, x1 - x0 + pad * 2), h = Math.max(160, y1 - y0 + pad * 2);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  sc.viewBox = `${f1(cx - w / 2)} ${f1(cy - h / 2)} ${f1(w)} ${f1(h)}`;
  return sc;
}

export function buildScene(spec:DiagramSpec, options:SceneOptions = {}):Scene {
  const { width } = options;
  if (spec.type === "plot") return plotScene({...spec,axes:{x:spec.axes?.x||"x",y:spec.axes?.y||"y"},fns:(spec.fns||[]).map(f=>({...f,ast:parseExpr(f.expr)})),series:spec.series||[],points:spec.points||[],vlines:spec.vlines||[]}, width);
  if (spec.type === "number_line") {
    const intervals=spec.intervals||[],points=spec.points||[];
    const sc = numberLineScene({...spec,intervals,points}, width);
    const roles = [...new Set([...intervals.map((i) => i.role), ...points.map((p) => p.role)])];
    const names = diagramCopy.roles;
    sc.legend = intervals.length > 1 || roles.length > 1 ? roles.map((r) => ({ label: names[r], color: ROLE_STYLE[r].color, dashed: !!ROLE_STYLE[r].dash })) : [];
    return sc;
  }
  if (spec.type === "flow") return flowScene(spec, width);
  if (spec.type === "graph") return graphScene(spec, width);
  if (spec.type === "tree") return treeScene(spec, width);
  if (spec.type === "timeline") return timelineScene(spec, width);
  if (spec.type === "venn") return vennScene(spec, width);
  if (spec.type === "table") return tableScene(spec, width);
  if (spec.type === "sketch") return sketchScene(spec, width);
  const force = {...spec,surface:spec.surface||{kind:"none"}};
  let sc = fitViewBox(forceScene(force));
  if (width === undefined || width >= BASE_WIDTH) return sc;
  // 放大文字会让取景框变宽，再按新取景框算一次比例；两轮即可稳定。
  for (let round = 0; round < 2; round++) {
    const viewWidth = Number(sc.viewBox.split(" ")[2]);
    sc = fitViewBox(forceScene(force, Math.min(2.2, Math.max(1, viewWidth / sceneWidth(width)))));
  }
  return sc;
}
