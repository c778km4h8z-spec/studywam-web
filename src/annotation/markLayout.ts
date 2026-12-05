/**
 * 批改落位（D1）：在学生作业纸上给每处批改排好笔画、勾叉、补写的字和编号的位置。
 * 硬门槛（docs/POLISH_2026-10-31_PLAN.md §6「不压字、不丢标记」）：
 * - 编号、补写的字、勾叉不压原文的字，不压任何笔画，彼此不重叠（间距 ≥ PAD）。
 * - 每处的笔画、勾叉、编号都要有；补写的字放不下时只允许退到老师的话里（记入 lost）。
 *
 * 做法：
 * 1. 障碍 = 原文每个字的框 + 笔画实际曲线上的取点（按笔宽外扩）+ 已放的元素。
 * 2. 落位顺序固定：贴着原文的笔画 → 勾叉 → 补写 → 编号。整轮一次排好，按讲解顺序显示。
 * 3. 候选位只在目标行上方行间、下方行间、同一行（行尾空白）。
 * 4. 编号贴着自己的标记；离别的标记 AMBIGUOUS_PX 内或比离自己还近的位置要罚分，避免认错。
 *
 * 坐标：同一个容器坐标系（CSS 像素），y 向下。字框由调用方量好（DOM 用 Range 逐字取，
 * 照片用识别结果的逐字框），并已上下各收 2px，贴近实际笔画。
 */
import type { MarkKind } from "../../shared/annotationMarks.ts";
import {
  caretPoints, circlePoints, crossStrokes, makeJitter, samplePoints, seededRandom, tickStrokes, underlinePoints, wavyPoints,
  type Box, type Pt,
} from "./markShapes.ts";

export const PAD = 1.5;
export const BADGE_SIZE = 17;
export const AMBIGUOUS_PX = 14;
export const INSERT_FONT_SIZES = [17, 15, 13] as const;
export const MAIN_STROKE = 3;
export const STROKE = 1.9;

export type LayoutMarkInput = {
  id: number;
  kind: MarkKind;
  main: boolean;
  /** 目标文字在每一行上的片段（字的内容框）；插入符时为插入点所在行、宽度为 0 的片段。 */
  rects: Box[];
  insert?: string;
};
export type MeasureInsert = (text: string, fontSize: number) => { w: number; h: number };
export type MarkLayout = {
  id: number;
  strokes: Pt[][];
  strokeWidth: number;
  /** 勾叉：所在的格子与笔画（单独列出，渲染时排在贴字笔画之后画）。 */
  tick: { box: Box; strokes: Pt[][] } | null;
  /** 补写的字；null 表示放不下，只留在老师的话里。 */
  insert: { box: Box; fontSize: number } | null;
  badge: Box | null;
};
export type LayoutLoss = { id: number; what: "tick" | "insert" | "badge" };
export type LayoutResult = { marks: MarkLayout[]; lost: LayoutLoss[] };
export type LayoutInput = {
  glyphs: Box[];
  bounds: Box;
  marks: LayoutMarkInput[];
  measureInsert: MeasureInsert;
  seed?: number;
};

type Band = Box & { c: number };

export const overlaps = (a: Box, b: Box, pad = PAD) => a.l < b.r + pad && a.r > b.l - pad && a.t < b.b + pad && a.b > b.t - pad;
export const boxDist = (a: Box, b: Box) => Math.hypot(Math.max(0, b.l - a.r, a.l - b.r), Math.max(0, b.t - a.b, a.t - b.b));
const union = (rs: Box[]): Box => ({ l: Math.min(...rs.map(r => r.l)), r: Math.max(...rs.map(r => r.r)), t: Math.min(...rs.map(r => r.t)), b: Math.max(...rs.map(r => r.b)) });
const free = (box: Box, obs: Box[]) => !obs.some(o => overlaps(box, o));
const within = (box: Box, bounds: Box) => box.l >= bounds.l && box.r <= bounds.r && box.t >= bounds.t && box.b <= bounds.b;

/** 把字框按行归组（同一行的字竖直中心相差 < 7px）。 */
export function textLines(glyphs: Box[]): Band[] {
  const sorted = glyphs.slice().sort((a, b) => (a.t + a.b) - (b.t + b.b));
  const lines: { c: number; items: Box[] }[] = [];
  for (const g of sorted) {
    const c = (g.t + g.b) / 2, last = lines[lines.length - 1];
    if (last && Math.abs(c - last.c) < 7) { last.items.push(g); last.c += (c - last.c) / last.items.length; }
    else lines.push({ c, items: [g] });
  }
  return lines.map(line => { const u = union(line.items); return { ...u, c: (u.t + u.b) / 2 }; });
}

function lineOf(bands: Band[], y: number): number {
  let best = 0, d = Infinity;
  bands.forEach((band, i) => { const dd = Math.abs(band.c - y); if (dd < d) { d = dd; best = i; } });
  return best;
}

type Row = { y: number; pen: number };
function rowsFor(bands: Band[], line: number, bounds: Box, h: number, which: { above?: number; below?: number; inline?: number }): Row[] {
  const band = bands[line];
  const rows: Row[] = [];
  const gap = (t: number, b: number, pen: number) => {
    if (b - t < h + 2 * (PAD + 1)) return;
    rows.push({ y: (t + b) / 2 - h / 2, pen }, { y: b - h - (PAD + 1), pen: pen + 2 }, { y: t + PAD + 1, pen: pen + 3 });
  };
  if (which.above !== undefined) gap(line > 0 ? bands[line - 1].b : bounds.t, band.t, which.above);
  if (which.below !== undefined) gap(band.b, line < bands.length - 1 ? bands[line + 1].t : bounds.b, which.below);
  if (which.inline !== undefined) rows.push({ y: band.c - h / 2, pen: which.inline });
  return rows;
}

/** 在若干行里找离 score 最小、且不撞障碍的位置。 */
function search(rows: Row[], w: number, h: number, bounds: Box, obs: Box[], score: (box: Box, pen: number) => number, limit = Infinity): Box | null {
  const cands: [number, Box][] = [];
  for (const row of rows) for (let x = bounds.l; x + w <= bounds.r; x += 2) {
    const box = { l: x, t: row.y, r: x + w, b: row.y + h };
    if (!within(box, bounds)) continue;
    const s = score(box, row.pen);
    if (s <= limit) cands.push([s, box]);
  }
  cands.sort((a, b) => a[0] - b[0]);
  for (const [, box] of cands) if (free(box, obs)) return box;
  return null;
}

function strokeObstacles(strokes: Pt[][], width: number): Box[] {
  const r = width / 2 + 1;
  return strokes.flatMap(s => samplePoints(s, 4).map(([x, y]) => ({ l: x - r, r: x + r, t: y - r, b: y + r })));
}

export function layoutMarks({ glyphs, bounds, marks, measureInsert, seed = 7 }: LayoutInput): LayoutResult {
  const j = makeJitter(seededRandom(seed));
  const bands = textLines(glyphs);
  const obs: Box[] = glyphs.slice();
  const lost: LayoutLoss[] = [];
  const work = marks.map(input => {
    const last = input.rects[input.rects.length - 1];
    return {
      input, last,
      line: lineOf(bands, (last.t + last.b) / 2),
      lines: [...new Set(input.rects.map(r => lineOf(bands, (r.t + r.b) / 2)))],
      out: { id: input.id, strokes: [], strokeWidth: input.main ? MAIN_STROKE : STROKE, tick: null, insert: null, badge: null } as MarkLayout,
      // 归属范围：被批的那几个字也算「自己的」（勾叉、编号放在那句话旁边同样清楚）。
      geo: input.rects.filter(r => r.r > r.l) as Box[],
    };
  });
  const addStrokes = (w: typeof work[number], strokes: Pt[][]) => {
    w.out.strokes.push(...strokes);
    const boxes = strokeObstacles(strokes, w.out.strokeWidth);
    obs.push(...boxes); w.geo.push(...boxes);
  };

  // 1. 贴着原文的笔画。打叉的那句话同时画下划线，标出错在哪一段。
  for (const w of work) {
    const { kind, rects } = w.input;
    if (kind === "underline" || kind === "cross") addStrokes(w, rects.map(r => underlinePoints(r, j)));
    if (kind === "wavy") addStrokes(w, rects.map(r => wavyPoints(r, j)));
    if (kind === "circle") addStrokes(w, rects.map(r => circlePoints(r, j)));
    if (kind === "caret") addStrokes(w, [caretPoints(w.last.l, w.last.b, j)]);
  }
  // 2. 勾叉：紧跟那句话；后面有字就放到末尾上方的行间。
  for (const w of work) {
    const { kind, main } = w.input;
    if (kind !== "tick" && kind !== "cross") continue;
    const size = main ? 19 : 17, h = size - 2, px = w.last.r + size / 2 + 2;
    const rows = rowsFor(bands, w.line, bounds, h, { inline: 0, above: 14, below: 20 });
    const box = search(rows, size, h, bounds, obs, (b, pen) => Math.abs((b.l + b.r) / 2 - px) + pen);
    if (!box) { lost.push({ id: w.input.id, what: "tick" }); continue; }
    const cell = { l: box.l, r: box.l + size, t: box.t, b: box.t + size };
    w.out.tick = { box, strokes: kind === "tick" ? tickStrokes(cell, j) : crossStrokes(cell, j) };
    obs.push(box); w.geo.push(box);
  }
  // 3. 补写的字：只放在插入符那一行的上方行间，并且要盖住插入点。
  for (const w of work) {
    if (w.input.kind !== "caret" || !w.input.insert) continue;
    const x = w.last.l;
    for (const fontSize of INSERT_FONT_SIZES) {
      const { w: iw, h: ih } = measureInsert(w.input.insert, fontSize);
      const rows = rowsFor(bands, w.line, bounds, ih, { above: 0 });
      const box = search(rows, iw, ih, bounds, obs, (b, pen) => Math.abs((b.l + b.r) / 2 - x) + pen, iw / 2 - 4);
      if (box) { w.out.insert = { box, fontSize }; obs.push(box); w.geo.push(box); break; }
    }
    if (!w.out.insert) lost.push({ id: w.input.id, what: "insert" });
  }
  // 4. 编号：贴着自己的标记。
  for (const w of work) {
    const others = work.filter(o => o !== w).flatMap(o => o.geo);
    const rows = w.lines.flatMap(line => rowsFor(bands, line, bounds, BADGE_SIZE, { above: 0, below: 6, inline: 3 }));
    // 先只要「不会认错」的位置（近处 → 整行），都没有才退一步接受会认错的位置，保证编号不丢。
    const score = (cap: number, strict: boolean) => (box: Box, pen: number) => {
      let own = Infinity; for (const g of w.geo) own = Math.min(own, boxDist(box, g));
      if (own > cap) return Infinity;
      let other = Infinity; for (const g of others) other = Math.min(other, boxDist(box, g));
      const ambiguous = other < AMBIGUOUS_PX || other < own + 4;
      if (ambiguous && strict) return Infinity;
      // 都含糊时挑最不容易认错的：离别人越近、比离自己越近，罚得越重。
      return own + pen + (ambiguous ? 60 + Math.max(0, own + 4 - other) * 3 + Math.max(0, AMBIGUOUS_PX - other) * 5 : 0);
    };
    const box = search(rows, BADGE_SIZE, BADGE_SIZE, bounds, obs, score(70, true), 1e6)
      ?? search(rows, BADGE_SIZE, BADGE_SIZE, bounds, obs, score(Infinity, true), 1e6)
      ?? search(rows, BADGE_SIZE, BADGE_SIZE, bounds, obs, score(Infinity, false), 1e6);
    if (!box) { lost.push({ id: w.input.id, what: "badge" }); continue; }
    w.out.badge = box; obs.push(box); w.geo.push(box);
  }
  return { marks: work.map(w => w.out), lost };
}

/** 渲染层需要：某处批改在整张纸上的外接框（点按热区、高亮）。 */
export function markExtent(mark: MarkLayout): Box | null {
  const boxes: Box[] = [];
  for (const s of mark.strokes) for (const [x, y] of s) boxes.push({ l: x, r: x, t: y, b: y });
  if (mark.tick) boxes.push(mark.tick.box);
  if (mark.insert) boxes.push(mark.insert.box);
  if (mark.badge) boxes.push(mark.badge);
  return boxes.length ? union(boxes) : null;
}
