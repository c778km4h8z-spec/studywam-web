import { compatibleDiagramData, unwrapDiagramJson } from "./diagramCompatibility.ts";
import { validateKind, DIAGRAM_KINDS } from "./diagramKinds.ts";
import { assessPlotSampling, samplePlotFunction, type PlotFunctionSamples, type PlotSamplingCandidate } from "./diagramSampling.ts";
/** Bounded diagram data; never accepts executable SVG or JavaScript. */
export type DiagramRole = "given" | "student" | "highlight";
export type DiagramBase = { schemaVersion: 1; title: string; alt: string };
export type PlotSpec = DiagramBase & {
  type: "plot"; x: [number, number]; y?: [number, number]; axes?: { x?: string; y?: string };
  fns?: { expr: string; label: string; role: DiagramRole; domain?: [number, number] }[];
  series?: { points: [number, number][]; label: string; role: DiagramRole; smooth?: boolean; markers?: boolean }[];
  points?: { x: number; y: number; label?: string; role: DiagramRole }[];
  gap?: { x: number; from: number; to: number; text: string }; vlines?: { x: number; label?: string }[];
};
export type NumberLineSpec = DiagramBase & {
  type: "number_line"; range: [number, number];
  intervals?: { from: number | "-inf"; to: number | "inf"; fromOpen: boolean; toOpen: boolean; role: DiagramRole; label?: string }[];
  points?: { at: number; open: boolean; label?: string; role: DiagramRole }[];
};
export type ForceSpec = DiagramBase & {
  type: "force"; body: { shape: "block" | "ball"; label?: string };
  surface?: { kind: "floor" | "incline" | "wall" | "none"; angleDeg?: number };
  forces: { name: string; angleDeg: number; size: "small" | "medium" | "large"; at?: "center" | "contact"; role: DiagramRole; note?: string }[];
  motion?: { angleDeg: number; label?: string };
};
/** Steps of a process (a pathway, a cycle, an experiment), in order; the app draws the boxes and arrows. */
export type FlowSpec = DiagramBase & {
  type: "flow"; steps: { label: string; note?: string; role: DiagramRole }[];
  /** An arrow from the last step back to the first, for cycles. */
  loop?: { label?: string };
};
/** Ideas and how they relate: a concept map, cause and effect, a food web, states and transitions. */
export type GraphSpec = DiagramBase & {
  type: "graph"; directed?: boolean;
  nodes: { id: string; label: string; note?: string; role: DiagramRole }[];
  edges: { from: string; to: string; label?: string; dashed?: boolean }[];
};
/** A hierarchy, drawn as an indented outline: classification, the structure of an essay, a mind map. */
export type TreeNode = { label: string; note?: string; role: DiagramRole; children?: TreeNode[] };
export type TreeSpec = DiagramBase & { type: "tree"; root: TreeNode };
/** Events in time order: history, a life cycle, the stages of an experiment. */
export type TimelineSpec = DiagramBase & { type: "timeline"; events: { when: string; label: string; note?: string; role: DiagramRole }[] };
/** Two or three overlapping sets; `overlaps` lists what is shared by the sets at those indexes. */
export type VennSpec = DiagramBase & {
  type: "venn"; sets: { label: string; items?: string[]; role: DiagramRole }[];
  overlaps?: { sets: number[]; items: string[] }[];
};
/** A comparison table: two to four columns, the first row of headers. */
export type TableSpec = DiagramBase & { type: "table"; columns: string[]; rows: { cells: string[]; role: DiagramRole }[] };
/** Anything else, drawn from simple shapes on a canvas 100 wide and `height` tall (y grows downwards):
 * geometry, a cell, a circuit, a map, apparatus. Only these shapes exist; nothing is executable. */
export type SketchShape = { role?: DiagramRole; dashed?: boolean; fill?: "none" | "soft" | "solid"; label?: string } & (
  | { kind: "rect"; x: number; y: number; w: number; h: number }
  | { kind: "circle"; cx: number; cy: number; r: number }
  | { kind: "ellipse"; cx: number; cy: number; rx: number; ry: number }
  | { kind: "arc"; cx: number; cy: number; r: number; start: number; end: number }
  | { kind: "line" | "arrow"; from: [number, number]; to: [number, number] }
  | { kind: "polyline" | "polygon"; points: [number, number][] }
  | { kind: "path"; d: string }
  | { kind: "text"; x: number; y: number; text: string; size?: "small" | "medium" | "large"; anchor?: "start" | "middle" | "end" });
export type SketchSpec = DiagramBase & { type: "sketch"; height: number; shapes: SketchShape[] };
export type DiagramSpec = PlotSpec | NumberLineSpec | ForceSpec | FlowSpec | GraphSpec | TreeSpec | TimelineSpec | VennSpec | TableSpec | SketchSpec;
export type DiagramFragment = { kind: "text"; text: string } | { kind: "diagram"; json: string; closed: boolean };
export type DiagramFragments = DiagramFragment[] & { dropped: number };
export const MAX_DIAGRAMS = 3;
export const MAX_DIAGRAM_JSON = 32_768;
export const MAX_DIAGRAM_COORDINATE = 1e7;
export const isDiagramSample = (value: number): boolean => Number.isFinite(value) && Math.abs(value) <= MAX_DIAGRAM_COORDINATE;
/** Escape tag openings in canonical JSON without changing decoded label text. */
export function diagramJson(value: unknown): string { return (JSON.stringify(value) ?? "null").replace(/</g, "\\u003c"); }
/** Closing tags count only outside descriptor strings, including outer JSON escapes. */
export function createDiagramBoundaryScanner(encoded = false) {
  let quoted = false, escaped = false;
  let outerEscape = false, unicode: string | null = null;
  const logical = (character: string) => {
    if(quoted){if(escaped)escaped=false;else if(character==="\\")escaped=true;else if(character==='"')quoted=false;}
    else if(character==='"')quoted=true;
  };
  return {
    canClose: () => !quoted && !outerEscape && unicode === null,
    canEndOuterString: () => !outerEscape && unicode === null,
    push(character: string) {
      if(!encoded){logical(character);return;}
      if(unicode!==null){
        unicode+=character;
        if(unicode.length===4){if(/^[a-f\d]{4}$/i.test(unicode))logical(String.fromCharCode(parseInt(unicode,16)));unicode=null;}
        return;
      }
      if(outerEscape){
        outerEscape=false;
        if(character==="u"){unicode="";return;}
        const values:Record<string,string>={'"':'"',"\\":"\\","/":"/",n:"\n",r:"\r",t:"\t",b:"\b",f:"\f"};
        logical(values[character]??character);return;
      }
      if(character==="\\")outerEscape=true;else logical(character);
    },
  };
}
function closingDiagramAt(source: string, start: number): number {
  const scanner=createDiagramBoundaryScanner();
  for(let i=start;i<source.length;i++){if(source.startsWith("</diagram>",i)&&scanner.canClose())return i;scanner.push(source[i]);}
  return -1;
}
/** Only sample the part of a function's domain visible on the stated axes. */
export function visiblePlotDomain(x: [number, number], domain?: [number, number]): [number, number] {
  return domain ? [Math.max(x[0], domain[0]), Math.min(x[1], domain[1])] : x;
}
const functions = { sin: Math.sin, cos: Math.cos, tan: Math.tan, sqrt: Math.sqrt, abs: Math.abs, ln: Math.log, log: Math.log10, exp: Math.exp };
type FunctionName = keyof typeof functions;
export type Expr = { op: "num"; v: number } | { op: "x" } | { op: "neg"; a: Expr } | { op: "+" | "-" | "*" | "/" | "^"; a: Expr; b: Expr } | { op: "fn"; f: FunctionName; a: Expr };
type Token = { t: string; v?: number | string };
const names = ["sqrt", "sin", "cos", "tan", "abs", "exp", "log", "ln", "pi", "x", "e"];
export function normalizeExpr(s: unknown): string {
  return String(s ?? "").replace(/\s+/g, "").replace(/[−–—]/g, "-").replace(/[×·∙]/g, "*").replace(/÷/g, "/").replace(/²/g, "^2").replace(/³/g, "^3").replace(/\*\*/g, "^").replace(/π/g, "pi").replace(/^(y|f\(x\))=/i, "");
}
function tokenize(s: string): Token[] {
  const out: Token[] = [];
  for (let i = 0; i < s.length;) {
    const ch = s[i];
    if (/[0-9.]/.test(ch)) {
      let j = i; while (j < s.length && /[0-9.]/.test(s[j])) j++;
      const value = s.slice(i, j); if (!/^(\d+\.?\d*|\.\d+)$/.test(value) || !Number.isFinite(Number(value))) throw new Error("invalid_number");
      out.push({ t: "num", v: Number(value) }); i = j;
    } else if (/[a-z]/i.test(ch)) {
      let j = i; while (j < s.length && /[a-z]/i.test(s[j])) j++;
      const word = s.slice(i, j);
      for (let k = 0; k < word.length;) {
        const name = names.find(n => word.slice(k, k+n.length).toLowerCase() === n);
        if (name) { out.push({ t: name in functions ? "fn" : "id", v: name }); k += name.length; }
        else { out.push({ t: "id", v: word[k] }); k++; }
      }
      i = j;
    } else if ("+-*/^()".includes(ch)) { out.push({ t: ch }); i++; }
    else throw new Error("unsupported_character");
  }
  return out;
}
function parseExpression(src: unknown): { tree: Expr; variable?: string } {
  if (typeof src !== "string" || !src.trim() || src.length > 512) throw new Error("invalid_expression_length");
  const tokens = tokenize(normalizeExpr(src)); let p = 0;
  const variables = new Set(tokens.filter(token => token.t === "id" && token.v !== "pi" && token.v !== "e").map(token => token.v as string));
  if (variables.size > 1) throw new Error("multiple_variables");
  const variable = variables.values().next().value as string | undefined;
  const peek = () => tokens[p];
  const eat = (t: string) => { if (peek()?.t !== t) throw new Error("missing_token"); return tokens[p++]; };
  function expr(): Expr { let n = term(); while (peek()?.t === "+" || peek()?.t === "-") { const op = tokens[p++].t as "+" | "-"; n = { op, a: n, b: term() }; } return n; }
  function term(): Expr {
    let n = unary(); for (;;) { const k = peek();
      if (k?.t === "*" || k?.t === "/") { p++; n = { op: k.t, a: n, b: unary() }; }
      else if (k && ["num", "id", "fn", "("].includes(k.t)) n = { op: "*", a: n, b: power() };
      else return n;
    }
  }
  function unary(): Expr { const k = peek(); if (k?.t === "-" || k?.t === "+") { p++; const a = unary(); return k.t === "-" ? { op: "neg", a } : a; } return power(); }
  function power(): Expr { const a = primary(); if (peek()?.t === "^") { p++; return { op: "^", a, b: unary() }; } return a; }
  function primary(): Expr {
    const k = tokens[p++]; if (!k) throw new Error("unfinished_expression");
    if (k.t === "num") return { op: "num", v: k.v as number };
    if (k.t === "id") return k.v === "pi" || k.v === "e" ? { op: "num", v: k.v === "pi" ? Math.PI : Math.E } : { op: "x" };
    if (k.t === "fn") { eat("("); const a = expr(); eat(")"); return { op: "fn", f: k.v as FunctionName, a }; }
    if (k.t === "(") { const a = expr(); eat(")"); return a; }
    throw new Error("unexpected_token");
  }
  const tree = expr(); if (p !== tokens.length) throw new Error("extra_token"); return { tree, variable };
}
export function parseExpr(src: unknown): Expr { return parseExpression(src).tree; }
/** Restrict a sparse finite run to its existing visible domain, with at most 40 boundary probes. */
function repairedPlotDomain(samples: PlotFunctionSamples, evaluate: (x: number) => number): [number, number] | undefined {
  const finite = samples.values.map(isDiagramSample);
  let start = -1, end = -1, bestStart = -1, bestEnd = -1;
  for (let k = 0; k <= finite.length; k++) {
    if (k < finite.length && finite[k]) { if (start < 0) start = k; end = k; }
    else if (start >= 0) { if (bestStart < 0 || end - start > bestEnd - bestStart) { bestStart = start; bestEnd = end; } start = -1; }
  }
  if (bestStart < 0) return undefined;
  const [a,b] = samples.domain;
  const at = (index:number) => index === 0 ? a : index === 400 ? b : a+(b-a)*index/400;
  let left = at(bestStart), right = at(bestEnd);
  if (bestStart > 0) {
    let invalid = at(bestStart-1);
    for (let k=0;k<20;k++) { const middle=(invalid+left)/2; if (isDiagramSample(evaluate(middle))) left=middle; else invalid=middle; }
  }
  if (bestEnd < 400) {
    let invalid = at(bestEnd+1);
    for (let k=0;k<20;k++) { const middle=(right+invalid)/2; if (isDiagramSample(evaluate(middle))) right=middle; else invalid=middle; }
  }
  return right-left >= .0001 && right > left && left >= a && right <= b ? [left,right] : undefined;
}
export function evalExpr(n: Expr, x: number): number {
  switch (n.op) {
    case "num": return n.v; case "x": return x; case "neg": return -evalExpr(n.a, x);
    case "+": return evalExpr(n.a,x)+evalExpr(n.b,x); case "-": return evalExpr(n.a,x)-evalExpr(n.b,x);
    case "*": return evalExpr(n.a,x)*evalExpr(n.b,x); case "/": return evalExpr(n.a,x)/evalExpr(n.b,x);
    case "^": return Math.pow(evalExpr(n.a,x),evalExpr(n.b,x)); case "fn": return functions[n.f](evalExpr(n.a,x));
  }
}
const record = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const normText = (v: string) => normalizeExpr(v).replace(/，/g, ",").replace(/（/g, "(").replace(/）/g, ")").toLowerCase();
/** Keep word boundaries and the y= prefix; ignore internal spaces while matching. */
const labelKey = (value: string) => value.replace(/\s+/g, " ").replace(/[−–—]/g, "-").replace(/[×·∙]/g, "*").replace(/÷/g, "/")
  .replace(/²/g, "^2").replace(/³/g, "^3").replace(/，/g, ",").replace(/（/g, "(").replace(/）/g, ")").toLowerCase();

/** 标签里是否写出了答案。数字两侧看边界：「x=1」不命中「x=10」「x=1.5」，「2」不命中「12」。 */
export function labelRevealsAnswer(label: string, answer: string): boolean {
  const haystack = labelKey(label);
  const needle = labelKey(answer).replace(/\s+/g, "");
  if (!needle) return false;
  const digitStart = /[0-9.]/.test(needle[0]);
  const digitEnd = /[0-9]\.?$/.test(needle);
  const identifierStart = /[a-z_]/.test(needle[0]);
  for (let at = haystack.indexOf(needle[0]); at >= 0; at = haystack.indexOf(needle[0], at + 1)) {
    if (digitStart && at > 0 && /[0-9.]/.test(haystack[at - 1])) continue;
    if (identifierStart && at > 0 && /[a-z0-9_₀-₉]/.test(haystack[at - 1])) continue;
    let cursor = at;
    let matched = 0;
    while (cursor < haystack.length && matched < needle.length) {
      if (/\s/.test(haystack[cursor])) cursor++;
      else if (haystack[cursor] === needle[matched]) {
        cursor++;
        matched++;
      } else break;
    }
    if (matched !== needle.length) continue;
    const after = haystack[cursor];
    if (digitEnd && after !== undefined && /[a-z0-9_₀-₉]/.test(after)) continue;
    if (digitEnd && /^\s*(?:[0-9/√^*+-]|\.\s*[0-9])/.test(haystack.slice(cursor))) continue;
    return true;
  }
  return false;
}

export type DiagramContext = { student?: string; forbid?: string[] };
export type DiagramValidation = { ok: boolean; errors: string[]; fixes: string[]; spec: DiagramSpec | null; alt: string };
/** Limits are in CJK characters; Latin letters are drawn about 0.58 as wide (diagramDraw textWidth), so English terms
 * count by the space they take: "Adenylyl cyclase" fits a 12-character box. */
export const labelWidth = (text: string): number => [...text].reduce((sum, c) => sum + (/[\u2e80-\uffff]/.test(c) ? 1 : 0.58), 0);
export function validateSpec(raw: unknown, ctx: DiagramContext = {}): DiagramValidation {
  const errors: string[] = [], fixes: string[] = [];
  const reject = (reason: string): DiagramValidation => ({ ok: false, errors: [reason], fixes, spec: null, alt: "" });
  if (typeof raw !== "string" || raw.length > MAX_DIAGRAM_JSON) return reject("invalid_json_length");
  let parsed: unknown; try { parsed = JSON.parse(unwrapDiagramJson(raw)); } catch { return reject("invalid_json"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return reject("invalid_object");
  const compatibility = compatibleDiagramData(record(parsed));
  const s = compatibility.data; errors.push(...compatibility.errors); fixes.push(...compatibility.fixes);
  const fail = (name: string, reason: string) => { errors.push(`${name}:${reason}`); };
  // Clipped text remembers its full form, so the answer check below still sees what was cut off.
  const clippedFrom = new Map<string, string[]>();
  /** exact: identifiers and path data are never shortened (an id or a path cut short means something else). */
  const str = (v: unknown, max: number, name: string, required = true, exact = false): string => {
    if (v === undefined && !required) return "";
    if (typeof v !== "string") { fail(name,"invalid_text"); return ""; }
    const t=v.trim(); if (required && !t) fail(name,"empty");
    if (exact) { if ([...t].length>max) { fail(name,"length"); return ""; } return t; }
    if (labelWidth(t)<=max) return t;
    // Too long for its box: shortened with an ellipsis instead of losing the whole diagram (2026-10-17).
    fixes.push(`${name}:clipped`); let kept=""; for (const c of t) { if (labelWidth(kept+c)>max-1) break; kept+=c; }
    const clipped = `${kept.trimEnd()}…`; clippedFrom.set(clipped, [...(clippedFrom.get(clipped) || []), t]); return clipped;
  };
  const num = (v: unknown, name: string): number => { if (typeof v !== "number" || !isDiagramSample(v)) { fail(name,"invalid_number"); return 0; } return v; };
  const onAxis = (value: number, bounds: [number, number], name: string) => { if (value < bounds[0] || value > bounds[1]) fail(name, "outside_range"); };
  const range = (v: unknown,name: string,min=.0001,max=1e7): [number,number] => {
    if (!Array.isArray(v)||v.length!==2) { fail(name,"invalid_range"); return [0,1]; }
    const a=num(v[0],name),b=num(v[1],name); if (b<=a || b-a<min || b-a>max) fail(name,"invalid_range"); return [a,b];
  };
  const role = (v: unknown,name: string): DiagramRole => { if (v!=="given"&&v!=="student"&&v!=="highlight") { fail(name,"invalid_role"); return "given"; } return v; };
  const list = (v: unknown,name: string,min: number,max: number): Record<string,unknown>[] => {
    if (v===undefined&&min===0) return []; if (!Array.isArray(v)) { fail(name,"invalid_array"); return []; }
    if (v.length<min||v.length>max) fail(name,"count"); return v.slice(0,max).map(item=>{ if(!item||typeof item!=="object"||Array.isArray(item)) fail(name,"invalid_item"); return record(item); });
  };
  const bool = (v: unknown,name: string,fallback=false) => { if(v===undefined) return fallback; if(typeof v!=="boolean") {fail(name,"invalid_boolean");return fallback;} return v; };
  // §5.3：只删点、竖线、区间、注释这类标注上的答案，函数和数据的名字、力的名字不动（与参考实现一致）。
  const reveals = (label: string) => Boolean(label) && (ctx.forbid || []).filter(Boolean)
    .some(f => [label, ...(clippedFrom.get(label) || [])].some(text => labelRevealsAnswer(text, f)));
  const scrub = (label: string,name: string): string => { if (reveals(label)) { fixes.push(`${name}:answer_label_removed`); return ""; } return label; };
  const studentRole = (r: DiagramRole,evidence: string,name: string): DiagramRole => { if(r==="student"&&ctx.student!==undefined&&!normText(ctx.student).includes(normText(evidence))) { fixes.push(`${name}:student_role_corrected`); return "given"; } return r; };
  if(s.schemaVersion!==1) fail("schemaVersion","unsupported");
  const base: DiagramBase={schemaVersion:1,title:str(s.title,20,"title"),alt:str(s.alt,80,"alt")}; let spec: DiagramSpec|null=null;
  if(s.type==="plot") {
    const x=range(s.x,"x",.01,1e5), y=s.y===undefined?undefined:range(s.y,"y"), axes=record(s.axes);
    const candidates:PlotSamplingCandidate[]=[], variables:(string|undefined)[]=[];
    if(s.axes!==undefined && (!s.axes || typeof s.axes!=="object"||Array.isArray(s.axes))) fail("axes","invalid_object");
    const fns=list(s.fns,"fns",0,4).map((f,i)=>{
      const name=`fns[${i}]`, expression=str(f.expr,512,`${name}.expr`); let ast:Expr|undefined;
      try{const parsed=parseExpression(expression);ast=parsed.tree;variables.push(parsed.variable);}catch{fail(`${name}.expr`,"invalid_expression");variables.push(undefined);}
      let domain=f.domain===undefined?undefined:range(f.domain,`${name}.domain`);
      const [a,b]=visiblePlotDomain(x,domain);
      if(b<=a)fail(`${name}.domain`,"outside_range");
      if(ast&&b>a){
        const tree=ast,evaluate=(value:number)=>evalExpr(tree,value);
        let samples=samplePlotFunction(evaluate,[a,b],isDiagramSample);
        if(samples.legacyFinite<80&&samples.renderFinite<80){
          const repaired=repairedPlotDomain(samples,evaluate);
          if(repaired){
            const next=samplePlotFunction(evaluate,repaired,isDiagramSample);
            if(next.legacyFinite>=80&&next.renderFinite>=80&&next.adjacent){
              domain=repaired;samples=next;fixes.push(`${name}.domain:narrowed`);
            }
          }
        }
        candidates.push({samples,evaluate});
        if(samples.legacyFinite<80)fail(`${name}.expr`,"insufficient_finite_samples");
        if(samples.renderFinite<80||!samples.adjacent)fail(`${name}.expr`,"insufficient_render_samples");
      }
      return {expr:expression,label:str(f.label,24,`${name}.label`),role:studentRole(role(f.role,name),expression,name),...(domain?{domain}:{})};
    });
    const series=list(s.series,"series",0,4).map((sr,i)=>{
      const name=`series[${i}]`; const values=Array.isArray(sr.points)?sr.points:[];
      if(values.length<2||values.length>40)fail(`${name}.points`,"count");
      const points=values.slice(0,40).map((p,j):[number,number]=>{if(!Array.isArray(p)||p.length!==2){fail(name,"invalid_point");return[0,0];}return[num(p[0],`${name}.x${j}`),num(p[1],`${name}.y${j}`)];}).sort((a,b)=>a[0]-b[0]);
      return{points,label:str(sr.label,24,`${name}.label`),role:role(sr.role,name),smooth:bool(sr.smooth,name,true),markers:bool(sr.markers,name)};
    });
    if(fns.length+series.length<1||fns.length+series.length>4)fail("fns+series","count");
    const points=list(s.points,"points",0,6).map((p,i)=>{const name=`points[${i}]`,px=num(p.x,name),py=num(p.y,name);return{x:px,y:py,label:scrub(str(p.label,16,name,false),name),role:studentRole(role(p.role,name),`(${px},${py})`,name)};});
    const g=record(s.gap);
    let gap=s.gap===undefined?undefined:{x:num(g.x,"gap.x"),from:num(g.from,"gap.from"),to:num(g.to,"gap.to"),text:str(g.text,12,"gap.text")};
    // gap.text 是必填项：写出答案时整条差值标注一起去掉，保存后再校验仍然合法。
    if(gap&&reveals(gap.text)){fixes.push("gap:answer_label_removed");gap=undefined;}
    const vlines=list(s.vlines,"vlines",0,3).map(v=>({x:num(v.x,"vline.x"),label:scrub(str(v.label,12,"vline.label",false),"vline")}));
    points.forEach((point,i)=>{onAxis(point.x,x,`points[${i}].x`);if(y)onAxis(point.y,y,`points[${i}].y`);});
    vlines.forEach((line,i)=>onAxis(line.x,x,`vlines[${i}].x`));
    if(gap){onAxis(gap.x,x,"gap.x");if(y){onAxis(gap.from,y,"gap.from");onAxis(gap.to,y,"gap.to");}}
    const namedVariables=variables.filter((value):value is string=>Boolean(value));
    const commonVariable=namedVariables.length && namedVariables.every(value=>value===namedVariables[0]) ? namedVariables[0] : "x";
    spec={...base,type:"plot",x,...(y?{y}:{}),axes:{x:str(axes.x,12,"axes.x",false)||commonVariable,y:str(axes.y,12,"axes.y",false)||"y"},fns,series,points,vlines,...(gap?{gap}:{})};
    // Probe only fully validated data; malformed input never reaches geometry math.
    if(!errors.length)assessPlotSampling(spec,candidates,isDiagramSample).forEach((result,i)=>{if(!result.reliable)fail(`fns[${i}].expr`,"undersampled");});
  }else if(s.type==="number_line"){
    const axisRange=range(s.range,"range",1,1e4);
    const endpoint=(v:unknown,name:string,side:"from"|"to"):number|"-inf"|"inf"=>{if(v===(side==="from"?"-inf":"inf"))return v as "-inf"|"inf";return num(v,name);};
    const intervals=list(s.intervals,"intervals",0,4).map((iv,i)=>{
      const name=`intervals[${i}]`, from=endpoint(iv.from,name,"from"),to=endpoint(iv.to,name,"to");
      if(typeof from==="number"&&typeof to==="number"&&from>=to)fail(name,"invalid_interval");
      if(typeof from==="number")onAxis(from,axisRange,`${name}.from`);
      if(typeof to==="number")onAxis(to,axisRange,`${name}.to`);
      return{from:from as number|"-inf",to:to as number|"inf",fromOpen:bool(iv.fromOpen,name),toOpen:bool(iv.toOpen,name),role:role(iv.role,name),label:scrub(str(iv.label,16,name,false),name)};
    });
    const points=list(s.points,"points",0,6).map((p,i)=>{const name=`points[${i}]`,at=num(p.at,name);onAxis(at,axisRange,`${name}.at`);return{at,open:bool(p.open,name),label:scrub(str(p.label,16,name,false),name),role:studentRole(role(p.role,name),String(at),name)};});
    if(!intervals.length&&!points.length)fail("number_line","empty"); spec={...base,type:"number_line",range:axisRange,intervals,points};
  }else if(s.type==="force"){
    const b=record(s.body),surface=s.surface===undefined?{kind:"none"}:record(s.surface);
    if(b.shape!=="block"&&b.shape!=="ball")fail("body.shape","invalid_shape");
    if(!["floor","incline","wall","none"].includes(String(surface.kind)))fail("surface.kind","invalid_surface");
    const angle=surface.kind==="incline"?num(surface.angleDeg,"surface.angleDeg"):undefined;
    if(angle!==undefined&&(angle<5||angle>80))fail("surface.angleDeg","range");
    const forces=list(s.forces,"forces",1,6).map((f,i)=>{
      const name=`forces[${i}]`;if(!["small","medium","large"].includes(String(f.size)))fail(name,"invalid_size");if(f.at!==undefined&&f.at!=="center"&&f.at!=="contact")fail(name,"invalid_origin");
      return{name:str(f.name,4,name),angleDeg:num(f.angleDeg,name),size:f.size as "small"|"medium"|"large",at:f.at==="contact"?"contact" as const:"center" as const,role:role(f.role,name),note:scrub(str(f.note,12,name,false),name)};
    });
    const m=record(s.motion);spec={...base,type:"force",body:{shape:b.shape==="ball"?"ball":"block",label:str(b.label,6,"body.label",false)},surface:{kind:surface.kind as "floor"|"incline"|"wall"|"none",...(angle!==undefined?{angleDeg:angle}:{})},forces,...(s.motion!==undefined?{motion:{angleDeg:num(m.angleDeg,"motion.angleDeg"),label:scrub(str(m.label,8,"motion.label",false),"motion")}}:{})};
  }else if(s.type==="flow"){
    const steps=list(s.steps,"steps",2,6).map((st,i)=>{const name=`steps[${i}]`;return{label:str(st.label,12,`${name}.label`),note:scrub(str(st.note,40,`${name}.note`,false),name),role:role(st.role??"given",name)};});
    if(s.loop!==undefined&&(!s.loop||typeof s.loop!=="object"||Array.isArray(s.loop)))fail("loop","invalid_object");
    spec={...base,type:"flow",steps,...(s.loop!==undefined?{loop:{label:scrub(str(record(s.loop).label,10,"loop.label",false),"loop")}}:{})};
  }else if(DIAGRAM_KINDS.includes(s.type as typeof DIAGRAM_KINDS[number]))spec=validateKind(s,base,{str,num,role,list,bool,scrub,fail,record});
  else fail("type","unsupported");
  return{ok:errors.length===0,errors,fixes,spec,alt:base.alt};
}
/** Streaming splitter: hide partial markers and JSON, retain placement and a cap. */
export function extractDiagram(value: unknown): DiagramFragments {
  const src=typeof value==="string"?value:""; const fragments=Object.assign([] as DiagramFragment[],{dropped:0});let cursor=0,count=0;
  for(;;){const start=src.indexOf("<diagram>",cursor);if(start<0){let tail=src.slice(cursor);const partial=tail.match(/<d(?:i(?:a(?:g(?:r(?:a(?:m(?:>)?)?)?)?)?)?)?$/);if(partial)tail=tail.slice(0,-partial[0].length);if(tail)fragments.push({kind:"text",text:tail});return fragments;}
    if(start>cursor)fragments.push({kind:"text",text:src.slice(cursor,start)});
    const end=closingDiagramAt(src,start+9),closed=end>=0;const json=src.slice(start+9,closed?end:undefined);
    if(count++<MAX_DIAGRAMS)fragments.push({kind:"diagram",json,closed});else fragments.dropped++;
    if(!closed)return fragments;cursor=end+10;
  }
}
