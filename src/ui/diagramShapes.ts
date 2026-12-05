import type { DiagramRole, FlowSpec, GraphSpec, SketchSpec, TableSpec, TimelineSpec, TreeNode, TreeSpec, VennSpec } from "../../shared/diagramSpec.ts";
import { diagramCopy } from "../copy/diagram.ts";
import { ROLE_STYLE, PENCIL, VELLUM, f1, arrowHead, sceneWidth, emptyScene, stroke, text, textWidth, wrapLines, roundedBox, type Scene } from "./diagramDraw.ts";

const legendFor = (roles:DiagramRole[]) => {
  const unique = [...new Set(roles)];
  return unique.length > 1 ? unique.map(r => ({ label: diagramCopy.roles[r], color: ROLE_STYLE[r].color, dashed: !!ROLE_STYLE[r].dash })) : [];
};
const finish = (sc:Scene, w:number, h:number) => { sc.w = w; sc.h = Math.ceil(h); sc.viewBox = `0 0 ${w} ${sc.h}`; sc.clip = { x: 0, y: 0, w, h: sc.h }; return sc; };
/** A labelled box: bold title lines and optional smaller note lines, centred; returns its height for the given width. */
function boxLines(label:string, note:string|undefined, width:number, titleSize = 14, noteSize = 12) {
  const title = wrapLines(label, width - 16, titleSize, 2), notes = note ? wrapLines(note, width - 16, noteSize, 3) : [];
  return { title, notes, titleSize, noteSize, h: 16 + title.length * titleSize * 1.3 + (notes.length ? 4 + notes.length * noteSize * 1.35 : 0) };
}
function drawBox(sc:Scene, x:number, y:number, w:number, h:number, lines:ReturnType<typeof boxLines>, role:DiagramRole) {
  const st = ROLE_STYLE[role];
  sc.strokes.push({ ...stroke(roundedBox(x, y, w, h), st.color, 1.6, st.dash), fill: VELLUM });
  let ty = y + (h - lines.h) / 2 + 8;
  lines.title.forEach(line => { ty += lines.titleSize * 1.3; sc.texts.push(text(x + w / 2, ty - lines.titleSize * 0.3, line, { fill: st.color, size: lines.titleSize, weight: 700, anchor: "middle" })); });
  if (lines.notes.length) ty += 4;
  lines.notes.forEach(line => { ty += lines.noteSize * 1.35; sc.texts.push(text(x + w / 2, ty - lines.noteSize * 0.3, line, { size: lines.noteSize, anchor: "middle" })); });
}
/** Where the ray from a box's centre towards (dx, dy) leaves the box. */
function boxEdge(cx:number, cy:number, w:number, h:number, dx:number, dy:number, gap = 3) {
  const sx = dx ? (w / 2 + gap) / Math.abs(dx) : Infinity, sy = dy ? (h / 2 + gap) / Math.abs(dy) : Infinity, t = Math.min(sx, sy);
  return [cx + dx * t, cy + dy * t];
}

/** Steps in boxes joined by arrows, in a snake (the second row runs right to left) so every arrow stays short;
 * a cycle's dashed arrow runs under the steps and up the left margin back into the first one. */
export function flowScene(s:FlowSpec, width?:number) {
  const W = sceneWidth(width), n = s.steps.length, loop = s.loop !== undefined;
  const perRow = Math.min(n, W < 300 ? 1 : W < 380 ? 2 : 3), rows = Math.ceil(n / perRow);
  const padL = loop ? 30 : 6, padR = 6, gap = 30, rowGap = 34, top = 6, inner = 10, titleSize = 15, noteSize = 12.5;
  const bw = (W - padL - padR - gap * (perRow - 1)) / perRow;
  const boxes = s.steps.map(step => {
    const title = wrapLines(step.label, bw - inner * 2, titleSize, 3), note = step.note ? wrapLines(step.note, bw - inner * 2, noteSize, 4) : [];
    return { step, title, note, h: inner * 2 + title.length * titleSize * 1.3 + (note.length ? 6 + note.length * noteSize * 1.35 : 0) };
  });
  const rowH = Array.from({ length: rows }, (_, r) => Math.max(...boxes.slice(r * perRow, (r + 1) * perRow).map(b => b.h)));
  const rowY = rowH.map((_, r) => top + rowH.slice(0, r).reduce((a, b) => a + b, 0) + r * rowGap);
  const at = boxes.map((_, i) => {
    const r = Math.floor(i / perRow), k = i % perRow, col = r % 2 === 0 ? k : perRow - 1 - k;
    return { x: padL + col * (bw + gap), y: rowY[r], w: bw, h: rowH[r], r };
  });
  const bottom = rowY[rows - 1] + rowH[rows - 1];
  const sc = emptyScene(W, 0);
  boxes.forEach((box, i) => {
    const p = at[i], st = ROLE_STYLE[box.step.role];
    sc.strokes.push({ ...stroke(roundedBox(p.x, p.y, p.w, p.h), st.color, 1.6, st.dash), fill: VELLUM });
    let y = p.y + (p.h - box.h) / 2 + inner;
    box.title.forEach(line => { y += titleSize * 1.3; sc.texts.push(text(p.x + p.w / 2, y - titleSize * 0.3, line, { fill: st.color, size: titleSize, weight: 700, anchor: "middle" })); });
    if (box.note.length) y += 6;
    box.note.forEach(line => { y += noteSize * 1.35; sc.texts.push(text(p.x + p.w / 2, y - noteSize * 0.3, line, { size: noteSize, anchor: "middle" })); });
  });
  at.slice(0, -1).forEach((p, i) => {
    const q = at[i + 1];
    if (q.r === p.r) {
      const right = q.x > p.x, cy = p.y + p.h / 2, x0 = right ? p.x + p.w + 4 : p.x - 4, x1 = right ? q.x - 4 : q.x + q.w + 4;
      sc.plain.push(stroke(`M${f1(x0)} ${f1(cy)} L${f1(x1)} ${f1(cy)}`, PENCIL, 1.6), stroke(arrowHead(x1, cy, right ? 1 : -1, 0, 9), PENCIL, 1.6));
    } else {
      const cx = p.x + p.w / 2, y0 = p.y + p.h + 4, y1 = q.y - 4;
      sc.plain.push(stroke(`M${f1(cx)} ${f1(y0)} L${f1(cx)} ${f1(y1)}`, PENCIL, 1.6), stroke(arrowHead(cx, y1, 0, 1, 9), PENCIL, 1.6));
    }
  });
  let height = bottom + 6;
  if (loop) {
    const last = at[n - 1], first = at[0], yLoop = bottom + 18, margin = padL / 2, sx = last.x + last.w / 2;
    const fy = first.y + first.h / 2, fx = first.x - 4;
    sc.plain.push(stroke(`M${f1(sx)} ${f1(last.y + last.h + 4)} V${f1(yLoop)} H${f1(margin)} V${f1(fy)} H${f1(fx)}`, PENCIL, 1.6, "5 5"), stroke(arrowHead(fx, fy, 1, 0, 9), PENCIL, 1.6));
    height = yLoop + 8;
    if (s.loop?.label) { sc.texts.push(text((sx + margin) / 2, yLoop + 18, s.loop.label, { size: 12.5, anchor: "middle" })); height = yLoop + 26; }
  }
  sc.h = Math.ceil(height); sc.viewBox = `0 0 ${W} ${sc.h}`; sc.clip = { x: 0, y: 0, w: W, h: sc.h };
  const roles = [...new Set(s.steps.map(step => step.role))];
  sc.legend = roles.length > 1 ? roles.map(r => ({ label: diagramCopy.roles[r], color: ROLE_STYLE[r].color, dashed: !!ROLE_STYLE[r].dash })) : [];
  return sc;
}

/** Nodes and labelled links. A directed graph without cycles is laid out in layers from its sources; a small cycle
 * (the water cycle, a feedback loop) goes round a circle; anything else is layered breadth-first. */
export function graphScene(s:GraphSpec, width?:number) {
  const W = sceneWidth(width), n = s.nodes.length, pad = 6, directed = s.directed !== false;
  const index = new Map(s.nodes.map((node, i) => [node.id, i]));
  const links = s.edges.map(e => [index.get(e.from) ?? 0, index.get(e.to) ?? 0] as [number, number]);
  let layer:number[] | null = null, cyclic = false;
  if (directed) {
    const indeg = Array(n).fill(0); links.forEach(([, b]) => indeg[b]++);
    const order:number[] = [], queue = [...Array(n).keys()].filter(i => !indeg[i]);
    while (queue.length) { const v = queue.shift()!; order.push(v); links.forEach(([a, b]) => { if (a === v && --indeg[b] === 0) queue.push(b); }); }
    if (order.length === n) { layer = Array(n).fill(0); order.forEach(v => links.forEach(([a, b]) => { if (a === v) layer![b] = Math.max(layer![b], layer![v] + 1); })); }
    else cyclic = true;
  }
  const sc = emptyScene(W, 0);
  const placed:{ x:number; y:number; w:number; h:number }[] = [];
  if (cyclic && n <= 8) {
    const bw = Math.min(130, Math.max(84, W * 0.3)), lines = s.nodes.map(node => boxLines(node.label, node.note, bw)), bh = Math.max(...lines.map(l => l.h));
    const rx = Math.max(bw / 2, W / 2 - bw / 2 - pad), ry = Math.max(bh * 1.1, Math.min(rx * 0.8, 40 + n * 14)), cy = pad + bh / 2 + ry;
    s.nodes.forEach((node, i) => { const t = -Math.PI / 2 + (2 * Math.PI * i) / n; placed.push({ x: W / 2 + rx * Math.cos(t) - bw / 2, y: cy + ry * Math.sin(t) - bh / 2, w: bw, h: bh }); });
    s.nodes.forEach((node, i) => drawBox(sc, placed[i].x, placed[i].y, bw, bh, lines[i], node.role));
    finish(sc, W, cy + ry + bh / 2 + pad);
  } else {
    if (!layer) {
      layer = Array(n).fill(-1);
      for (let start = 0; start < n; start++) {
        if (layer[start] >= 0) continue;
        layer[start] = 0; const queue = [start];
        while (queue.length) { const v = queue.shift()!; links.forEach(([a, b]) => { const w = a === v ? b : b === v ? a : -1; if (w >= 0 && layer![w] < 0) { layer![w] = layer![v] + 1; queue.push(w); } }); }
      }
    }
    const perRowMax = W < 300 ? 2 : W < 400 ? 3 : 4;
    // Each layer is one or more rows; within a row, nodes follow the average position of what links into them.
    const rows:number[][] = [], posOf = new Map<number, number>();
    for (let l = 0; l <= Math.max(...layer); l++) {
      const members = [...Array(n).keys()].filter(i => layer![i] === l);
      const score = (i:number) => { const from = links.filter(([a, b]) => b === i && posOf.has(a)).map(([a]) => posOf.get(a)!); return from.length ? from.reduce((x, y) => x + y, 0) / from.length : i; };
      members.sort((a, b) => score(a) - score(b));
      for (let k = 0; k < members.length; k += perRowMax) { const row = members.slice(k, k + perRowMax); row.forEach((v, j) => posOf.set(v, (j + 0.5) / row.length)); rows.push(row); }
    }
    const perRow = Math.max(...rows.map(row => row.length)), gap = 18;
    const bw = Math.min(150, (W - 2 * pad - gap * (perRow - 1)) / perRow), lines = s.nodes.map(node => boxLines(node.label, node.note, bw));
    let y = pad;
    rows.forEach(row => {
      const rh = Math.max(...row.map(v => lines[v].h)), rowW = row.length * bw + (row.length - 1) * gap, x0 = (W - rowW) / 2;
      row.forEach((v, j) => { placed[v] = { x: x0 + j * (bw + gap), y, w: bw, h: rh }; });
      y += rh + 44;
    });
    s.nodes.forEach((node, i) => drawBox(sc, placed[i].x, placed[i].y, placed[i].w, placed[i].h, lines[i], node.role));
    finish(sc, W, y - 44 + pad);
  }
  s.edges.forEach((e, k) => {
    const [a, b] = links[k], A = placed[a], B = placed[b];
    const ax = A.x + A.w / 2, ay = A.y + A.h / 2, bx = B.x + B.w / 2, by = B.y + B.h / 2, len = Math.hypot(bx - ax, by - ay) || 1;
    const dx = (bx - ax) / len, dy = (by - ay) / len;
    // A pair of opposite links is drawn as two parallel lines.
    const twin = links.some(([p, q], j) => j !== k && p === b && q === a), off = twin ? 5 : 0, ox = -dy * off, oy = dx * off;
    const [sx, sy] = boxEdge(ax, ay, A.w, A.h, dx, dy), [ex, ey] = boxEdge(bx, by, B.w, B.h, -dx, -dy, directed ? 4 : 3);
    sc.plain.push(stroke(`M${f1(sx + ox)} ${f1(sy + oy)} L${f1(ex + ox)} ${f1(ey + oy)}`, PENCIL, 1.5, e.dashed ? "5 4" : ""));
    if (directed) sc.plain.push(stroke(arrowHead(ex + ox, ey + oy, dx, dy, 9), PENCIL, 1.5));
    if (e.label) {
      const mx = (sx + ex) / 2 + ox * 2, my = (sy + ey) / 2 + oy * 2, lw = textWidth(e.label, 12) + 8;
      sc.strokes.push({ ...stroke(`M${f1(mx - lw / 2)} ${f1(my - 9)} H${f1(mx + lw / 2)} V${f1(my + 7)} H${f1(mx - lw / 2)} Z`, "vellum", 0), fill: VELLUM });
      sc.texts.push(text(mx, my + 3.5, e.label, { size: 12, anchor: "middle" }));
    }
  });
  sc.legend = legendFor(s.nodes.map(node => node.role));
  return sc;
}

/** A hierarchy as an indented outline: works at any width, and the depth reads at a glance. */
export function treeScene(s:TreeSpec, width?:number) {
  const W = sceneWidth(width), pad = 6, indent = 22, sc = emptyScene(W, 0);
  const rows:{ node:TreeNode; depth:number; parent:number }[] = [];
  const walk = (node:TreeNode, depth:number, parent:number) => { const at = rows.length; rows.push({ node, depth, parent }); (node.children || []).forEach(child => walk(child, depth + 1, at)); };
  walk(s.root, 0, -1);
  let y = pad;
  const boxes = rows.map(({ node, depth }) => {
    const x = pad + depth * indent, room = W - x - pad;
    const w = Math.min(room, Math.max(textWidth(node.label, 14), node.note ? Math.min(textWidth(node.note, 12), room - 16) : 0) + 20);
    const lines = boxLines(node.label, node.note, w), box = { x, y, w, h: lines.h - 4, lines };
    y += box.h + 8;
    return box;
  });
  rows.forEach(({ node, parent }, i) => {
    const b = boxes[i];
    if (parent >= 0) { const p = boxes[parent], cx = p.x + 10; sc.plain.push(stroke(`M${f1(cx)} ${f1(p.y + p.h)} V${f1(b.y + b.h / 2)} H${f1(b.x - 2)}`, PENCIL, 1.4)); }
    drawBox(sc, b.x, b.y, b.w, b.h, b.lines, node.role);
  });
  sc.legend = legendFor(rows.map(r => r.node.role));
  return finish(sc, W, y - 8 + pad);
}

/** Events down a vertical line: the time on the left, what happened on the right. */
export function timelineScene(s:TimelineSpec, width?:number) {
  const W = sceneWidth(width), pad = 6, whenW = Math.min(92, Math.round(W * 0.26)), axis = pad + whenW + 12, textX = axis + 14, room = W - textX - pad;
  const sc = emptyScene(W, 0); let y = pad + 4; const dots:number[] = [];
  s.events.forEach(event => {
    const st = ROLE_STYLE[event.role], when = wrapLines(event.when, whenW, 13, 2), label = wrapLines(event.label, room, 14, 2), note = event.note ? wrapLines(event.note, room, 12.5, 3) : [];
    const top = y; dots.push(top + 9);
    when.forEach((line, i) => sc.texts.push(text(axis - 12, top + 13 + i * 16, line, { fill: st.color, size: 13, weight: 700, anchor: "end" })));
    label.forEach((line, i) => sc.texts.push(text(textX, top + 14 + i * 18, line, { fill: st.color, size: 14, weight: 700 })));
    note.forEach((line, i) => sc.texts.push(text(textX, top + 14 + label.length * 18 + i * 16.5, line, { size: 12.5 })));
    sc.dots.push({ cx: f1(axis), cy: f1(top + 9), r: 5, fill: event.role === "given" ? "vellum" : st.color, stroke: st.color, sw: 2 });
    y = top + Math.max(when.length * 16, label.length * 18 + note.length * 16.5) + 16;
  });
  sc.plain.push(stroke(`M${f1(axis)} ${f1(dots[0])} V${f1(dots[dots.length - 1])}`, PENCIL, 1.6));
  sc.legend = legendFor(s.events.map(event => event.role));
  return finish(sc, W, y - 8 + pad);
}

/** Two or three overlapping circles; each region lists its items. */
export function vennScene(s:VennSpec, width?:number) {
  const W = sceneWidth(width), three = s.sets.length === 3, sc = emptyScene(W, 0);
  const r = three ? Math.min(W * 0.23, 92) : Math.min(W * 0.29, 100), top = 26;
  const centres = three ? [[W / 2 - 0.58 * r, top + r], [W / 2 + 0.58 * r, top + r], [W / 2, top + r + r]] : [[W / 2 - 0.6 * r, top + r], [W / 2 + 0.6 * r, top + r]];
  const mid = [centres.reduce((a, c) => a + c[0], 0) / centres.length, centres.reduce((a, c) => a + c[1], 0) / centres.length];
  const away = (p:number[], from:number[], by:number) => { const d = Math.hypot(p[0] - from[0], p[1] - from[1]) || 1; return [p[0] + ((p[0] - from[0]) / d) * by, p[1] + ((p[1] - from[1]) / d) * by]; };
  const list = (items:string[], at:number[], room:number) => {
    const lines = items.flatMap(item => wrapLines(item, room, 12, 2)).slice(0, 6), start = at[1] - ((lines.length - 1) * 15) / 2 + 4;
    lines.forEach((line, i) => sc.texts.push(text(at[0], start + i * 15, line, { size: 12, anchor: "middle" })));
  };
  s.sets.forEach((set, i) => {
    const [cx, cy] = centres[i], st = ROLE_STYLE[set.role];
    sc.strokes.push(stroke(`M${f1(cx - r)} ${f1(cy)} A${f1(r)} ${f1(r)} 0 1 0 ${f1(cx + r)} ${f1(cy)} A${f1(r)} ${f1(r)} 0 1 0 ${f1(cx - r)} ${f1(cy)} Z`, st.color, 1.8, st.dash));
    const below = three && i === 2, labelY = below ? cy + r + 18 : cy - r - 8;
    sc.texts.push(text(cx, labelY, set.label, { fill: st.color, size: 14, weight: 700, anchor: "middle" }));
    list(set.items || [], away([cx, cy], mid, r * (three ? 0.45 : 0.42)), r * 0.62);
  });
  (s.overlaps || []).forEach(o => {
    const members = o.sets.map(i => centres[i]);
    const centre = [members.reduce((a, c) => a + c[0], 0) / members.length, members.reduce((a, c) => a + c[1], 0) / members.length];
    const other = centres.find((_, i) => !o.sets.includes(i));
    list(o.items, other ? away(centre, other, r * 0.3) : centre, r * (o.sets.length === 3 ? 0.5 : 0.75));
  });
  sc.legend = [];
  return finish(sc, W, (three ? top + 3 * r + 26 : top + 2 * r + 8));
}

/** A comparison table; long cells wrap, and a row's text takes its role's colour. */
export function tableScene(s:TableSpec, width?:number) {
  const W = sceneWidth(width), pad = 2, cols = s.columns.length, cw = (W - 2 * pad) / cols, size = 13, sc = emptyScene(W, 0);
  const cell = (t:string, bold:boolean) => wrapLines(t, cw - 14, size, bold ? 2 : 5);
  const header = s.columns.map(c => cell(c, true)), body = s.rows.map(row => row.cells.map(c => cell(c, false)));
  const heights = [header, ...body].map(row => 14 + Math.max(...row.map(lines => Math.max(1, lines.length))) * size * 1.35);
  let y = pad;
  [header, ...body].forEach((row, r) => {
    const role = r ? s.rows[r - 1].role : "given", st = ROLE_STYLE[role];
    row.forEach((lines, c) => lines.forEach((line, i) => sc.texts.push(text(pad + c * cw + 7, y + 7 + (i + 1) * size * 1.35 - 4, line, { fill: st.color, size, weight: r ? 400 : 700 }))));
    y += heights[r];
    if (r < heights.length - 1) sc.plain.push(stroke(`M${f1(pad)} ${f1(y)} H${f1(W - pad)}`, PENCIL, r ? 0.8 : 1.4));
  });
  sc.strokes.push({ ...stroke(roundedBox(pad, pad, W - 2 * pad, y - pad, 6), "given", 1.4), fill: VELLUM });
  for (let c = 1; c < cols; c++) sc.plain.push(stroke(`M${f1(pad + c * cw)} ${f1(pad)} V${f1(y)}`, PENCIL, 0.8));
  sc.legend = legendFor(s.rows.map(row => row.role));
  // The frame is filled, so it goes under the grid lines and the text.
  sc.curves = []; sc.strokes.unshift(sc.strokes.pop()!);
  return finish(sc, W, y + pad);
}

/** Free shapes on a 100-wide canvas, scaled to the card. The path parser scales coordinates and only accepts
 * move / line / curve commands (validated in shared/diagramKinds.ts). */
export function sketchScene(s:SketchSpec, width?:number) {
  const W = sceneWidth(width), pad = 8, k = (W - 2 * pad) / 100, X = (v:number) => pad + v * k, Y = (v:number) => pad + v * k, sc = emptyScene(W, 0);
  const scalePath = (d:string) => (d.match(/[a-zA-Z][^a-zA-Z]*/g) || []).map(part => {
    const cmd = part[0], nums = (part.slice(1).match(/-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/gi) || []).map(Number), abs = cmd === cmd.toUpperCase();
    const mapped = nums.map((v, i) => !abs ? v * k : cmd === "H" ? X(v) : cmd === "V" ? Y(v) : i % 2 === 0 ? X(v) : Y(v));
    return `${cmd}${mapped.map(f1).join(" ")}`;
  }).join(" ");
  const SIZE = { small: 12, medium: 14, large: 17 };
  s.shapes.forEach(shape => {
    const role = shape.role || "given", st = ROLE_STYLE[role], dash = shape.dashed ? "6 4" : st.dash;
    const fill = shape.fill === "soft" ? VELLUM : shape.fill === "solid" ? st.color : undefined;
    const draw = (d:string, closed = false) => sc.strokes.push({ ...stroke(d, st.color, 1.7, dash), ...(closed && fill ? { fill } : {}) });
    let centre:number[] | null = null;
    switch (shape.kind) {
      case "rect": draw(`M${f1(X(shape.x))} ${f1(Y(shape.y))} H${f1(X(shape.x + shape.w))} V${f1(Y(shape.y + shape.h))} H${f1(X(shape.x))} Z`, true); centre = [X(shape.x + shape.w / 2), Y(shape.y + shape.h / 2)]; break;
      case "circle": case "ellipse": {
        const rx = (shape.kind === "circle" ? shape.r : shape.rx) * k, ry = (shape.kind === "circle" ? shape.r : shape.ry) * k, cx = X(shape.cx), cy = Y(shape.cy);
        draw(`M${f1(cx - rx)} ${f1(cy)} A${f1(rx)} ${f1(ry)} 0 1 0 ${f1(cx + rx)} ${f1(cy)} A${f1(rx)} ${f1(ry)} 0 1 0 ${f1(cx - rx)} ${f1(cy)} Z`, true); centre = [cx, cy]; break;
      }
      case "arc": {
        const r = shape.r * k, cx = X(shape.cx), cy = Y(shape.cy), a0 = (shape.start * Math.PI) / 180, a1 = (shape.end * Math.PI) / 180;
        const sweep = ((shape.end - shape.start) % 360 + 360) % 360;
        draw(`M${f1(cx + r * Math.cos(a0))} ${f1(cy - r * Math.sin(a0))} A${f1(r)} ${f1(r)} 0 ${sweep > 180 ? 1 : 0} 0 ${f1(cx + r * Math.cos(a1))} ${f1(cy - r * Math.sin(a1))}`);
        const am = a0 + ((sweep / 2) * Math.PI) / 180; centre = [cx + (r + 12) * Math.cos(am), cy - (r + 12) * Math.sin(am) + 4]; break;
      }
      case "line": case "arrow": {
        const [x0, y0] = [X(shape.from[0]), Y(shape.from[1])], [x1, y1] = [X(shape.to[0]), Y(shape.to[1])];
        draw(`M${f1(x0)} ${f1(y0)} L${f1(x1)} ${f1(y1)}`);
        const len = Math.hypot(x1 - x0, y1 - y0) || 1;
        if (shape.kind === "arrow") sc.strokes.push(stroke(arrowHead(x1, y1, (x1 - x0) / len, (y1 - y0) / len, 9), st.color, 1.7));
        centre = [(x0 + x1) / 2 - ((y1 - y0) / len) * 10, (y0 + y1) / 2 + ((x1 - x0) / len) * 10 + 4]; break;
      }
      case "polyline": case "polygon":
        draw(shape.points.map(([px, py], i) => `${i ? "L" : "M"}${f1(X(px))} ${f1(Y(py))}`).join(" ") + (shape.kind === "polygon" ? " Z" : ""), shape.kind === "polygon");
        centre = [shape.points.reduce((a, p) => a + X(p[0]), 0) / shape.points.length, shape.points.reduce((a, p) => a + Y(p[1]), 0) / shape.points.length]; break;
      case "path": {
        draw(scalePath(shape.d), /[zZ]\s*$/.test(shape.d));
        // A path's label sits at the average of its absolute points (relative ones would need the running position).
        const points = (shape.d.match(/[MLCSQT][^a-zA-Z]*/g) || []).flatMap(part => {
          const nums = (part.slice(1).match(/-?(?:\d+\.?\d*|\.\d+)/g) || []).map(Number), pairs: number[][] = [];
          for (let i = 0; i + 1 < nums.length; i += 2) pairs.push([X(nums[i]), Y(nums[i + 1])]);
          return pairs;
        });
        if (points.length) centre = [points.reduce((a, p) => a + p[0], 0) / points.length, points.reduce((a, p) => a + p[1], 0) / points.length];
        break;
      }
      case "text": if (shape.text) sc.texts.push(text(X(shape.x), Y(shape.y), shape.text, { fill: st.color, size: SIZE[shape.size || "medium"], weight: shape.size === "large" ? 700 : 400, anchor: shape.anchor || "middle" })); break;
    }
    if (shape.label && centre) sc.texts.push(text(centre[0], centre[1] + 4, shape.label, { fill: st.color, size: 12.5, anchor: "middle" }));
  });
  sc.legend = [];
  return finish(sc, W, s.height * k + 2 * pad);
}
