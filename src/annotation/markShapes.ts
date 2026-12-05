/**
 * 批改笔画的形状：只产出折线控制点（带一点手抖），渲染层用 pathFromPoints 画成平滑曲线，
 * 落位计算用 samplePoints 沿同一条曲线取点当障碍——两边用的是同一条曲线，不会对不上。
 * 不依赖 DOM，便于单元测试。
 */
export type Pt = [number, number];
export type Box = { l: number; r: number; t: number; b: number };

/** 可复现的随机数（同一条回复每次重画抖动一致）。 */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Jitter = (amount: number) => number;
export const makeJitter = (random: () => number): Jitter => (amount) => (random() - 0.5) * 2 * amount;

export function underlinePoints(r: Box, j: Jitter): Pt[] {
  const pts: Pt[] = [];
  for (let x = r.l - 2; x <= r.r + 3; x += 10) pts.push([x, r.b + 1.5 + j(0.7)]);
  pts.push([r.r + 4, r.b + 1 + j(0.8)]);
  return pts;
}

export function wavyPoints(r: Box, j: Jitter): Pt[] {
  const pts: Pt[] = [];
  let k = 0;
  for (let x = r.l - 1; x <= r.r + 2; x += 3.2) pts.push([x, r.b + 4 + Math.sin(k++ * 1.05) * 2.2 + j(0.3)]);
  return pts;
}

/** 手画的圈：比一圈多画 10%，起笔在左上。 */
export function circlePoints(r: Box, j: Jitter): Pt[] {
  const cx = (r.l + r.r) / 2, cy = (r.t + r.b) / 2;
  const rx = (r.r - r.l) / 2 + 6, ry = (r.b - r.t) / 2 + 5;
  const a0 = -2.4 + j(0.2);
  const pts: Pt[] = [];
  for (let i = 0; i <= 34; i++) {
    const a = a0 + (i / 34) * Math.PI * 2 * 1.1, w = 1 + j(0.03);
    pts.push([cx + Math.cos(a) * rx * w, cy + Math.sin(a) * ry * w]);
  }
  return pts;
}

/** 插入符：画在插入点下方的行间，尖朝上。 */
export function caretPoints(x: number, baselineBottom: number, j: Jitter): Pt[] {
  return [[x - 6 + j(1), baselineBottom + 9 + j(1)], [x + j(0.6), baselineBottom + 1], [x + 6 + j(1), baselineBottom + 9 + j(1)]];
}

/** 勾、叉：在 size×size 的格子里。 */
export function tickStrokes(box: Box, j: Jitter): Pt[][] {
  const s = (box.r - box.l) / 19, x = box.l, y = box.t;
  const p = (px: number, py: number): Pt => [x + px * s, y + py * s];
  return [[p(1 + j(1), 8 + j(1)), p(6 + j(1), 14), p(10, 10), p(18 + j(1), 1 + j(1))]];
}
export function crossStrokes(box: Box, j: Jitter): Pt[][] {
  const s = (box.r - box.l) / 19, x = box.l, y = box.t;
  const p = (px: number, py: number): Pt => [x + px * s, y + py * s];
  return [
    [p(2 + j(1), 1 + j(1)), p(9, 8 + j(0.5)), p(16 + j(1), 15)],
    [p(16 + j(1), 1 + j(1)), p(9, 8 + j(0.5)), p(2 + j(1), 15)],
  ];
}

/** 折线 → 平滑路径（经过各段中点的二次曲线）。 */
export function pathFromPoints(pts: Pt[]): string {
  const f = (n: number) => n.toFixed(1);
  if (pts.length < 3) return "M" + pts.map(p => `${f(p[0])} ${f(p[1])}`).join(" L");
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
    d += ` Q${f(pts[i][0])} ${f(pts[i][1])} ${f(mx)} ${f(my)}`;
  }
  const last = pts[pts.length - 1];
  return `${d} L${f(last[0])} ${f(last[1])}`;
}

/** 沿 pathFromPoints 画出的同一条曲线取点（约每 step 像素一个）。 */
export function samplePoints(pts: Pt[], step = 3): Pt[] {
  const out: Pt[] = [];
  const line = (a: Pt, b: Pt) => {
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let i = 0; i <= n; i++) out.push([a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n]);
  };
  if (pts.length < 3) { for (let i = 1; i < pts.length; i++) line(pts[i - 1], pts[i]); if (pts.length === 1) out.push(pts[0]); return out; }
  let from: Pt = pts[0];
  for (let i = 1; i < pts.length - 1; i++) {
    const ctrl = pts[i], to: Pt = [(pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2];
    const len = Math.hypot(ctrl[0] - from[0], ctrl[1] - from[1]) + Math.hypot(to[0] - ctrl[0], to[1] - ctrl[1]);
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 0; k <= n; k++) {
      const t = k / n, u = 1 - t;
      out.push([u * u * from[0] + 2 * u * t * ctrl[0] + t * t * to[0], u * u * from[1] + 2 * u * t * ctrl[1] + t * t * to[1]]);
    }
    from = to;
  }
  line(from, pts[pts.length - 1]);
  return out;
}
