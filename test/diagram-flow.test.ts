import test from "node:test";
import assert from "node:assert/strict";
import { validateSpec, type FlowSpec } from "../shared/diagramSpec.ts";
import { buildScene } from "../src/ui/diagramScene.ts";
import { diagramPromptSuffix } from "../shared/copy/diagram.ts";

const gpcr = {
  schemaVersion: 1, type: "flow", title: "GPCR 信号通路", alt: "配体结合受体，G 蛋白换上 GTP 后解离，激活效应酶，GTP 水解后复位。",
  steps: [
    { label: "静息", note: "Gα 结合 GDP，与 Gβγ 在一起", role: "given" },
    { label: "配体结合", note: "受体构象改变", role: "given" },
    { label: "换核苷酸", note: "GDP 换成 GTP，Gα 与 Gβγ 解离", role: "highlight" },
    { label: "效应", note: "激活腺苷酸环化酶，生成 cAMP", role: "given" },
  ],
  loop: { label: "GTP 水解" },
};

test("a flow chart has 2–6 steps with short labels; a loop is optional", () => {
  const ok = validateSpec(JSON.stringify(gpcr));
  assert.equal(ok.ok, true, ok.errors.join());
  assert.deepEqual((ok.spec as FlowSpec).loop, { label: "GTP 水解" });
  assert.equal(validateSpec(JSON.stringify({ ...gpcr, loop: undefined })).ok, true);
  assert.equal((validateSpec(JSON.stringify({ ...gpcr, steps: gpcr.steps.map(({ role: _role, ...step }) => step) })).spec as FlowSpec).steps[0].role, "given", "Role defaults to given");
  for (const [bad, reason] of [
    [{ ...gpcr, steps: gpcr.steps.slice(0, 1) }, "steps:count"],
    [{ ...gpcr, steps: [...gpcr.steps, ...gpcr.steps] }, "steps:count"],
    [{ ...gpcr, steps: [{ label: "" }, gpcr.steps[1]] }, "steps[0].label:empty"],
    [{ ...gpcr, loop: "yes" }, "loop:invalid_object"],
  ] as const) assert.ok(validateSpec(JSON.stringify(bad)).errors.includes(reason), reason);
  // A label too long for its box is shortened, not the whole diagram lost; English counts by the width it takes.
  const long = validateSpec(JSON.stringify({ ...gpcr, steps: [{ label: "一二三四五六七八九十一二三" }, gpcr.steps[1]], loop: { label: "这一条回环的说明太长了" } }));
  assert.equal(long.ok, true, long.errors.join());
  assert.equal((long.spec as FlowSpec).steps[0].label, "一二三四五六七八九十一…"); assert.equal((long.spec as FlowSpec).loop?.label, "这一条回环的说明太…");
  assert.ok(long.fixes.includes("steps[0].label:clipped"));
  const english = validateSpec(JSON.stringify({ ...gpcr, title: "GPCR signalling pathway", steps: [{ label: "Adenylyl cyclase" }, { label: "Second messenger" }] }));
  assert.equal(english.ok, true, english.errors.join()); assert.deepEqual(english.fixes, [], "English terms fit without clipping");
  const forbidden = validateSpec(JSON.stringify(gpcr), { forbid: ["cAMP"] });
  assert.equal((forbidden.spec as FlowSpec).steps[3].note, "", "A note that gives away the answer being asked is removed");
});

test("steps are drawn as boxes in a snake with arrows between them, and a cycle arrow back to the first", () => {
  const spec = validateSpec(JSON.stringify(gpcr)).spec!;
  const wide = buildScene(spec);
  const boxes = wide.strokes.filter(item => item.fill === "vellum");
  assert.equal(boxes.length, 4);
  const origin = (d: string) => d.match(/^M(-?[\d.]+) (-?[\d.]+)/)!.slice(1).map(Number);
  const [first, second, third, fourth] = boxes.map(box => origin(box.d));
  assert.ok(second[0] > first[0] && third[0] > second[0] && Math.abs(first[1] - third[1]) < 1, "The first row runs left to right");
  assert.ok(fourth[1] > first[1] && Math.abs(fourth[0] - third[0]) < 1, "The fourth step sits under the third: the next row starts on the right");
  assert.equal(wide.plain.filter(item => item.dash === "").length, 2 * 3 + 1, "Three arrows (line and head) plus the head of the cycle arrow");
  assert.ok(wide.plain.some(item => item.dash === "5 5"), "The cycle arrow is dashed");
  assert.ok(wide.texts.some(item => item.t === "GTP 水解"));
  assert.deepEqual(wide.legend.map(item => item.color), ["given", "highlight"]);
  // Every line of text stays inside the drawing.
  for (const scene of [wide, buildScene(spec, { width: 340 }), buildScene(spec, { width: 240 })]) {
    const [, , w, h] = scene.viewBox.split(" ").map(Number);
    for (const item of scene.texts) { assert.ok(+item.x > 0 && +item.x < w, item.t); assert.ok(+item.y > 0 && +item.y <= h, item.t); }
  }
  assert.ok(wide.texts.every(item => !/^[，。、；：,.;:]/.test(item.t)), "No line starts with punctuation");
  const narrow = buildScene(spec, { width: 240 });
  const columns = new Set(narrow.strokes.filter(item => item.fill === "vellum").map(box => origin(box.d)[0]));
  assert.equal(columns.size, 1, "A very narrow card stacks the steps");
});

test("the diagram prompt offers the flow chart in both languages, and its example passes validation", () => {
  for (const locale of ["zh", "en"] as const) {
    const prompt = diagramPromptSuffix("biology", "chat", { diagramsEnabled: true, locale });
    const line = prompt.split("\n").find(item => item.startsWith('{"schemaVersion":1,"type":"flow"'));
    assert.ok(line, locale);
    assert.equal(validateSpec(line).ok, true, locale);
  }
});

test("audit fixes: long English alts sync, clipped labels cannot leak answers, ids and paths are never cut", async () => {
  const { validStoredDiagrams } = await import("../shared/diagramMessage.ts");
  const alt = "A plot of the cost function against the number of units produced, with the minimum marked.";
  assert.ok([...alt].length > 80);
  const failed = validateSpec(JSON.stringify({ schemaVersion: 1, type: "plot", title: "Cost", alt, x: [0, 10], fns: [{ expr: "x^^2" }] }));
  assert.equal(failed.ok, false);
  assert.equal(validStoredDiagrams([{ at: 0, rejected: true, alt: failed.alt }], "text"), true, "A failed card with a long English alt still passes the sync check");
  const leak = validateSpec(JSON.stringify({ schemaVersion: 1, type: "plot", title: "t", alt: "a", x: [0, 20], fns: [{ expr: "(x-12.5)^2" }],
    points: [{ x: 12.5, y: 0, label: "图里这个最低点的位置在 x=12.5处" }] }), { forbid: ["12.5"] });
  assert.equal((leak.spec as { points: { label: string }[] }).points[0].label, "", "The full label is checked before clipping, so no half answer shows");
  const longIds = { schemaVersion: 1, type: "graph", title: "t", alt: "a",
    nodes: [{ id: "protein_kinase_A_regulatory_1", label: "PKA R1" }, { id: "protein_kinase_A_regulatory_2", label: "PKA R2" }],
    edges: [{ from: "protein_kinase_A_regulatory_1", to: "protein_kinase_A_regulatory_2" }] };
  assert.equal(validateSpec(JSON.stringify(longIds)).ok, true, "Long ids are kept whole, so they no longer collide");
  assert.ok(validateSpec(JSON.stringify({ ...longIds, nodes: [{ id: "x".repeat(33), label: "A" }, longIds.nodes[1]] })).errors.includes("nodes[0].id:length"));
  const sketch = (d: string) => validateSpec(JSON.stringify({ schemaVersion: 1, type: "sketch", title: "t", alt: "a", height: 60, shapes: [{ kind: "path", d }] }));
  assert.ok(sketch("M10 1e1 L20 20").errors.includes("shapes[0].d:invalid_path"), "Exponents would be read as commands");
  assert.ok(sketch(`M0 0 ${"L1 1 ".repeat(130)}`).errors.includes("shapes[0].d:length"), "A long path is refused, not cut");
});
