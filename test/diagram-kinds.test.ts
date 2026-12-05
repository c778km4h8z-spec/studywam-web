import test from "node:test";
import assert from "node:assert/strict";
import { validateSpec } from "../shared/diagramSpec.ts";
import { buildScene } from "../src/ui/diagramScene.ts";

const base = { schemaVersion: 1, title: "t", alt: "a" };
export const KIND_SAMPLES = {
  graph: { ...base, type: "graph", nodes: [{ id: "sun", label: "Sun" }, { id: "grass", label: "Grass", note: "producer" }, { id: "rabbit", label: "Rabbit" }, { id: "fox", label: "Fox", role: "highlight" }],
    edges: [{ from: "sun", to: "grass", label: "energy" }, { from: "grass", to: "rabbit" }, { from: "rabbit", to: "fox", label: "eaten by" }] },
  cycle: { ...base, type: "graph", nodes: [{ id: "a", label: "蒸发" }, { id: "b", label: "凝结" }, { id: "c", label: "降水" }, { id: "d", label: "径流" }],
    edges: [{ from: "a", to: "b" }, { from: "b", to: "c" }, { from: "c", to: "d" }, { from: "d", to: "a" }] },
  tree: { ...base, type: "tree", root: { label: "生物", children: [{ label: "原核生物", note: "无成形细胞核", children: [{ label: "细菌" }] }, { label: "真核生物", children: [{ label: "植物" }, { label: "动物" }, { label: "真菌", role: "highlight" }] }] } },
  timeline: { ...base, type: "timeline", events: [{ when: "1840", label: "鸦片战争", note: "中国近代史开端" }, { when: "1894–1895", label: "甲午战争" }, { when: "1911", label: "辛亥革命", role: "highlight" }] },
  venn: { ...base, type: "venn", sets: [{ label: "有丝分裂", items: ["两个子细胞"] }, { label: "减数分裂", items: ["四个子细胞", "同源染色体配对"] }], overlaps: [{ sets: [0, 1], items: ["DNA 复制一次"] }] },
  venn3: { ...base, type: "venn", sets: [{ label: "A" }, { label: "B" }, { label: "C", items: ["c1"] }], overlaps: [{ sets: [0, 1, 2], items: ["all"] }, { sets: [0, 2], items: ["ac"] }] },
  table: { ...base, type: "table", columns: ["", "有丝分裂", "减数分裂"], rows: [{ cells: ["子细胞数", "2", "4"] }, { cells: ["染色体数", "不变", "减半"], role: "highlight" }] },
  sketch: { ...base, type: "sketch", height: 70, shapes: [
    { kind: "polygon", points: [[10, 60], [90, 60], [30, 10]], label: "△ABC" },
    { kind: "text", x: 6, y: 66, text: "A" }, { kind: "text", x: 94, y: 66, text: "B" }, { kind: "text", x: 30, y: 6, text: "C" },
    { kind: "line", from: [30, 10], to: [30, 60], dashed: true, role: "highlight", label: "h" },
    { kind: "arc", cx: 10, cy: 60, r: 8, start: 0, end: 50 }, { kind: "circle", cx: 70, cy: 30, r: 6, fill: "soft" },
    { kind: "path", d: "M60 50 C65 40 75 40 80 50" }, { kind: "arrow", from: [50, 20], to: [62, 26] }] },
} as const;

test("every new kind validates, and is drawn with every text inside the canvas at wide and narrow widths", () => {
  for (const [name, sample] of Object.entries(KIND_SAMPLES)) {
    const result = validateSpec(JSON.stringify(sample));
    assert.equal(result.ok, true, `${name}: ${result.errors.join()}`);
    for (const width of [460, 340, 240]) {
      const scene = buildScene(result.spec!, { width });
      const [, , w, h] = scene.viewBox.split(" ").map(Number);
      assert.ok(scene.texts.length > 0, name);
      for (const item of scene.texts) { assert.ok(+item.x >= 0 && +item.x <= w, `${name} ${width} x ${item.t}`); assert.ok(+item.y > 0 && +item.y <= h + 1, `${name} ${width} y ${item.t}`); }
    }
  }
});

test("invalid diagrams of the new kinds are rejected with a field and a reason", () => {
  const reasons = (raw: unknown) => validateSpec(JSON.stringify(raw)).errors;
  assert.ok(reasons({ ...KIND_SAMPLES.graph, edges: [{ from: "sun", to: "moon" }] }).includes("edges[0]:unknown_node"));
  assert.ok(reasons({ ...KIND_SAMPLES.graph, nodes: [{ id: "a", label: "A" }, { id: "a", label: "B" }], edges: [{ from: "a", to: "a" }] }).includes("nodes:duplicate_id"));
  const deep = { label: "1", children: [{ label: "2", children: [{ label: "3", children: [{ label: "4", children: [{ label: "5" }] }] }] }] };
  assert.ok(reasons({ ...base, type: "tree", root: deep }).some(r => r.endsWith(":depth")));
  assert.ok(reasons({ ...base, type: "tree", root: { label: "only" } }).includes("root:count"));
  assert.ok(reasons({ ...KIND_SAMPLES.venn, overlaps: [{ sets: [0, 5], items: [] }] }).includes("overlaps[0].sets:invalid_sets"));
  assert.ok(reasons({ ...KIND_SAMPLES.table, rows: [{ cells: ["only one"] }] }).includes("rows[0].cells:count"));
  assert.ok(reasons({ ...KIND_SAMPLES.sketch, shapes: [{ kind: "path", d: "M0 0 A5 5 0 0 1 10 10" }] }).includes("shapes[0].d:invalid_path"), "Arcs in paths are refused");
  assert.ok(reasons({ ...KIND_SAMPLES.sketch, shapes: [{ kind: "path", d: "<script>" }] }).includes("shapes[0].d:invalid_path"));
  assert.ok(reasons({ ...KIND_SAMPLES.sketch, shapes: [{ kind: "circle", cx: 150, cy: 10, r: 5 }] }).includes("shapes[0].cx:outside_canvas"));
  assert.ok(reasons({ ...KIND_SAMPLES.sketch, shapes: [{ kind: "image", href: "x" }] }).includes("shapes[0].kind:unsupported"));
  assert.ok(reasons({ ...KIND_SAMPLES.sketch, height: 500 }).includes("height:range"));
});

test("graphs are laid out by structure: a chain goes down in layers, a cycle goes round", () => {
  const chain = buildScene(validateSpec(JSON.stringify(KIND_SAMPLES.graph)).spec!);
  const tops = chain.strokes.filter(item => item.fill === "vellum" && item.stroke !== "vellum").map(box => +box.d.match(/^M[-\d.]+ ([-\d.]+)/)![1]);
  assert.deepEqual(tops, [...tops].sort((a, b) => a - b), "Each step of the food chain sits below the one feeding it");
  assert.equal(new Set(tops).size, 4);
  const cycle = buildScene(validateSpec(JSON.stringify(KIND_SAMPLES.cycle)).spec!);
  const ys = cycle.strokes.filter(item => item.fill === "vellum").map(box => +box.d.match(/^M[-\d.]+ ([-\d.]+)/)![1]);
  assert.ok(ys[0] < ys[1] && ys[2] > ys[1] && Math.abs(ys[1] - ys[3]) < 1, "Round a circle: top, right, bottom, left");
  assert.ok(chain.texts.some(item => item.t === "eaten by"), "Link labels are drawn");
});

test("a sketch path is scaled to the card and keeps only move, line and curve commands", () => {
  const scene = buildScene(validateSpec(JSON.stringify(KIND_SAMPLES.sketch)).spec!, { width: 340 });
  const path = scene.strokes.find(item => item.d.startsWith("M") && item.d.includes("C"))!;
  assert.match(path.d, /^M[\d.]+ [\d.]+ C/);
  assert.ok(!scene.strokes.some(item => /[^MLHVCSQTAZmlhvcsqtaz0-9.\s-]/.test(item.d)));
});

test("the diagram prompt offers every kind in both languages, says anything can be drawn, and every template validates", async () => {
  const { diagramPromptSuffix } = await import("../shared/copy/diagram.ts");
  for (const locale of ["zh", "en"] as const) {
    const prompt = diagramPromptSuffix("history", "chat", { diagramsEnabled: true, locale });
    const templates = prompt.split("\n").filter(line => line.startsWith('{"schemaVersion":1,'));
    const kinds = templates.map(line => line.match(/"type":"(\w+)"/)?.[1]);
    for (const kind of ["plot", "number_line", "force", "flow", "graph", "tree", "timeline", "venn", "table", "sketch"]) assert.ok(kinds.includes(kind), `${locale} ${kind}`);
    for (const line of templates.filter(item => !/"type":"(plot|number_line|force)"/.test(item))) assert.equal(validateSpec(line).ok, true, `${locale} ${line}`);
    assert.match(prompt, locale === "zh" ? /任何学科/ : /Any subject/);
  }
});

test("a labelled sketch path shows its label near its points", () => {
  const spec = validateSpec(JSON.stringify({ ...base, type: "sketch", height: 60, shapes: [{ kind: "path", d: "M10 50 C20 10 40 10 50 50", label: "抛物线" }] })).spec!;
  const scene = buildScene(spec, { width: 340 });
  assert.ok(scene.texts.some(item => item.t === "抛物线"));
});
