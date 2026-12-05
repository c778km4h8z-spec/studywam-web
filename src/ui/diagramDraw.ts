import type { DiagramRole } from "../../shared/diagramSpec.ts";

/* Drawing primitives shared by every diagram scene (diagramScene.ts, diagramShapes.ts). */
export type SceneColor = DiagramRole | "pencil" | "pencilText" | "vellum";
export type SceneStroke = { d:string; stroke:SceneColor; sw:number; dash:string; fill?:SceneColor };
export type SceneDot = { cx:string; cy:string|number; r:number; fill:SceneColor; stroke:SceneColor; sw:number };
export type SceneText = { x:string; y:string; t:string; fill:SceneColor; size:number; weight:number; anchor:"start"|"middle"|"end" };
export type Scene = { w:number; h:number; viewBox:string; clip:{x:number;y:number;w:number;h:number}; curves:SceneStroke[]; strokes:SceneStroke[]; plain:SceneStroke[]; dots:SceneDot[]; texts:SceneText[]; legend:{label:string;color:DiagramRole;dashed:boolean}[] };
export const ROLE_STYLE:Record<DiagramRole,{color:DiagramRole;dash:string}> = {given:{color:"given",dash:""},student:{color:"student",dash:"7 5"},highlight:{color:"highlight",dash:""}};
export const PENCIL:SceneColor="pencil", PENCIL_TEXT:SceneColor="pencilText", VELLUM:SceneColor="vellum";
export const f1 = (v:number) => (Math.round(v * 10) / 10).toString();
export function arrowHead(tx:number, ty:number, dx:number, dy:number, size = 10) {
  const a = Math.atan2(dy, dx);
  const p1 = [tx - size * Math.cos(a - 0.45), ty - size * Math.sin(a - 0.45)];
  const p2 = [tx - size * Math.cos(a + 0.45), ty - size * Math.sin(a + 0.45)];
  return `M${f1(p1[0])} ${f1(p1[1])} L${f1(tx)} ${f1(ty)} L${f1(p2[0])} ${f1(p2[1])}`;
}

/** 默认画布 460 宽；图卡更窄时按实际宽度排版，字号保持细则规定的像素值（R1-01 §3「可调」）。 */
export const BASE_WIDTH = 460;
export type SceneOptions = { width?: number };
export const sceneWidth = (width?: number) => width === undefined || width >= BASE_WIDTH ? BASE_WIDTH : Math.max(220, Math.round(width));
export function emptyScene(w:number, h:number):Scene {
  return { w, h, viewBox: `0 0 ${w} ${h}`, clip: { x: 0, y: 0, w, h }, curves: [], strokes: [], plain: [], dots: [], texts: [], legend: [] };
}
export const stroke = (d:string, color:SceneColor, sw = 1.4, dash = ""):SceneStroke => ({ d, stroke: color, sw, dash });
export const text = (x:number, y:number, t:string, o:Partial<Omit<SceneText,"x"|"y"|"t">> = {}):SceneText => ({ x: f1(x), y: f1(y), t, fill: o.fill || PENCIL_TEXT, size: o.size || 15, weight: o.weight || 400, anchor: o.anchor || "start" });
/** Approximate rendered width: a CJK character is about one em wide, Latin about half. */
export const textWidth = (t:string, size:number) => [...t].reduce((sum, c) => sum + (/[\u2e80-\uffff]/.test(c) ? size : size * 0.58), 0);
/** Greedy line wrap for SVG text: a CJK character is about one em wide, Latin about half; Latin words stay whole. */
export function wrapLines(t:string, maxWidth:number, size:number, maxLines:number):string[] {
  const lines:string[] = []; let line = "", used = 0;
  for (const part of t.match(/[\u2e80-\uffff]|[^\s\u2e80-\uffff]+|\s+/g) || []) {
    const w = textWidth(part, size);
    // Closing punctuation never starts a line: it stays with the word before it, slightly over the width.
    if (used + w > maxWidth && line.trim() && !/^[，。、；：！？）」』》,.;:!?)]$/.test(part)) { lines.push(line.trim()); line = ""; used = 0; if (!part.trim()) continue; }
    line += part; used += w;
  }
  if (line.trim()) lines.push(line.trim());
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = `${[...kept[maxLines - 1]].slice(0, -1).join("")}…`;
  return kept;
}
export const roundedBox = (x:number, y:number, w:number, h:number, r = 8) =>
  `M${f1(x + r)} ${f1(y)} H${f1(x + w - r)} Q${f1(x + w)} ${f1(y)} ${f1(x + w)} ${f1(y + r)} V${f1(y + h - r)} Q${f1(x + w)} ${f1(y + h)} ${f1(x + w - r)} ${f1(y + h)} H${f1(x + r)} Q${f1(x)} ${f1(y + h)} ${f1(x)} ${f1(y + h - r)} V${f1(y + r)} Q${f1(x)} ${f1(y)} ${f1(x + r)} ${f1(y)} Z`;
