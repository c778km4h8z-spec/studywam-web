import test from "node:test";
import assert from "node:assert/strict";
import { validateSpec, extractDiagram } from "../shared/diagramSpec.ts";
import { buildScene } from "../src/ui/diagramScene.ts";
import { PRESETS } from "./diagram-fixtures.ts";
import { renderRichTextHtml } from "../src/ui/mathText.ts";
import type { ForceSpec } from "../shared/diagramSpec.ts";
import type { Scene, SceneText } from "../src/ui/diagramScene.ts";
for(const name of ["plot","leak","line","incline","floor","vt","chem","bio"] as const) test(`scene ${name} preserves roles and finite coordinates`,()=>{
  const preset=PRESETS.find(p=>p.key===name)!;const fragment=extractDiagram(preset.reply).find(f=>f.kind==="diagram");assert.ok(fragment&&fragment.kind==="diagram");const result=validateSpec(fragment.json,{student:preset.student,forbid:preset.forbid.split("\n")});assert.ok(result.spec&&result.ok);
  const scene=buildScene(result.spec);assert.ok(scene.strokes.length>0&&scene.texts.length>0);assert.ok(!JSON.stringify(scene).match(/NaN|Infinity|#[0-9a-f]{6}/i));assert.ok(scene.curves.every(p=>["given","student","highlight"].includes(p.stroke)));assert.ok(scene.texts.every(t=>t.size>=15));
});
test("function discontinuities remain separate subpaths",()=>{const result=validateSpec(JSON.stringify({schemaVersion:1,type:"plot",title:"Reciprocal",alt:"Two branches",x:[-1,1],y:[-10,10],fns:[{expr:"1/x",role:"given",label:"Reciprocal"}]}));assert.ok(result.spec);assert.ok((buildScene(result.spec).curves[0].d.match(/M/g)||[]).length>=2);});
for(const ce of [String.raw`\ce{2H2 + O2 -> 2H2O}`,String.raw`\ce{Fe^3+}`,String.raw`\ce{CuSO4.5H2O}`,String.raw`\ce{A <=> B}`])test(`chemistry ${ce} renders`,()=>{const html=renderRichTextHtml(`$${ce}$`);assert.ok(html.includes('class="katex"'));assert.ok(!html.includes('katex-error'));});

const forceBase:ForceSpec = {
  schemaVersion: 1, type: "force", title: "Forces", alt: "A ball moving up, with two downward forces.",
  body: { shape: "ball" }, motion: { angleDeg: 90, label: "Up" },
  forces: [
    { name: "G", angleDeg: -90, size: "medium", role: "given", note: "Gravity" },
    { name: "Drag", angleDeg: 270, size: "medium", role: "highlight", note: "Air drag" },
  ],
};
const shafts = (scene:Scene) => scene.strokes.filter((s) => s.sw === 2.4 && /^M[-\d.]+ [-\d.]+ L[-\d.]+ [-\d.]+$/.test(s.d)).map((s) => s.d.match(/-?\d+(?:\.\d+)?/g)!.map(Number));
const textBox = (t:SceneText) => {
  const width = [...t.t].length * t.size * 0.9, x = +t.x;
  const left = t.anchor === "start" ? x : t.anchor === "end" ? x - width : x - width / 2;
  return [left, +t.y - t.size, left + width, +t.y + 4];
};
function assertSeparatedText(scene:Scene) {
  const boxes = scene.texts.filter((t) => t.fill !== "pencilText").map(textBox);
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => {
    assert.ok(a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1], "force names and note lines have disjoint bounds");
  }));
}
function assertForceBounds(scene:Scene) {
  assert.ok(!/NaN|Infinity/.test(JSON.stringify(scene)));
  const [x, y, w, h] = scene.viewBox.split(" ").map(Number);
  assert.ok([x, y, w, h].every(Number.isFinite) && w > 0 && h > 0);
  const inside = (px:number, py:number) => assert.ok(px >= x && px <= x + w && py >= y && py <= y + h, `${px},${py} fits ${scene.viewBox}`);
  [...scene.strokes, ...scene.plain].forEach((s) => {
    const coords = s.d.replace(/A[^MLCQZ]*/g, " ").match(/-?\d+(?:\.\d+)?/g)!.map(Number);
    for (let i = 0; i + 1 < coords.length; i += 2) inside(coords[i], coords[i + 1]);
  });
  scene.dots.forEach((dot) => { inside(+dot.cx - dot.r, +dot.cy - dot.r); inside(+dot.cx + dot.r, +dot.cy + dot.r); });
  scene.texts.forEach((t) => { const [l, top, r, bottom] = textBox(t); inside(l, top); inside(r, bottom); });
}

test("equal downward gravity and drag expose distinct arrowheads and labels while motion stays upward", () => {
  const scene = buildScene(forceBase), lines = shafts(scene);
  assert.equal(lines.length, 2);
  lines.forEach(([x0, y0, x1, y1]) => { assert.equal(x0, x1); assert.equal(y0, 165); assert.equal(y1 - y0, 82); });
  assert.equal(Math.abs(lines[0][0] - lines[1][0]), 18);
  assert.equal((lines[0][0] + lines[1][0]) / 2, 260);
  const heads = scene.strokes.filter((s) => s.sw === 2.4 && (s.d.match(/L/g) || []).length === 2);
  assert.equal(heads.length, 2);
  assert.notEqual(heads[0].d, heads[1].d);
  assert.ok(scene.dots.filter((d) => d.r === 2.6).every((d) => +d.cx === 260 && +d.cy === 165));
  assert.equal(scene.plain.filter((s) => s.d.startsWith("M260 165 ")).length, 2, "both lanes point back to the exact center");
  assert.ok(scene.plain.some((s) => s.d === "M260 91 L260 21" && s.dash === "5 5"));
  for (const value of ["G", "Drag", "Gravity", "Air drag"]) assert.ok(scene.texts.some((t) => t.t === value));
  assertSeparatedText(scene);
  assertForceBounds(scene);
});

for (const count of [3, 6]) test(`${count} collinear forces retain lengths and separate every arrowhead and multiline note`, () => {
  const spec:ForceSpec = { ...forceBase, motion: undefined, forces: Array.from({ length: count }, (_, i) => ({
    name: `F${i}`, angleDeg: -90, size: "medium", role: "given", note: "甲乙丙丁戊己庚辛壬癸子丑",
  })) };
  for (const width of [220, 320, 460]) {
    const scene = buildScene(spec, { width }), lines = shafts(scene);
    assert.equal(lines.length, count);
    assert.equal(new Set(lines.map((line) => line[0])).size, count);
    lines.forEach(([x0, y0, x1, y1]) => { assert.equal(x0, x1); assert.equal(y1 - y0, 82); assert.ok(Math.abs(x0 - 260) <= 22); });
    const heads = scene.strokes.filter((s) => s.sw === 2.4 && (s.d.match(/L/g) || []).length === 2);
    const ranges = heads.map((head) => {
      const xs = head.d.match(/-?\d+(?:\.\d+)?/g)!.map(Number).filter((_, i) => i % 2 === 0);
      return [Math.min(...xs), Math.max(...xs)];
    }).sort((a, b) => a[0] - b[0]);
    ranges.slice(1).forEach((range, i) => assert.ok(range[0] > ranges[i][1], "arrowhead outlines do not cover each other"));
    assert.equal(scene.texts.filter((t) => t.weight === 700).length, count);
    const labels = scene.texts.filter((t) => t.fill === "given");
    for (let i = 0; i < count; i++) {
      const start = labels.findIndex((t) => t.t === `F${i}`);
      const end = i + 1 < count ? labels.findIndex((t) => t.t === `F${i + 1}`) : labels.length;
      const note = labels.slice(start + 1, end);
      assert.ok(note.length >= 2, "long notes wrap without hiding any text");
      assert.equal(note.map((t) => t.t).join(""), spec.forces[i].note);
    }
    assertSeparatedText(scene);
    assertForceBounds(scene);
    const renderedScale = width / Number(scene.viewBox.split(" ")[2]);
    assert.ok(scene.texts.every((t) => t.size * renderedScale >= 14.9), "narrow labels retain a readable rendered size after viewbox fitting");
  }
});

test("contact groups retain the true incline contact and do not displace an independent center force", () => {
  const contactForces:ForceSpec["forces"] = [0, 1].map((i) => ({ name: `N${i}`, angleDeg: 120, size: "medium", at: "contact", role: "given" }));
  const spec:ForceSpec = { ...forceBase, body: { shape: "block" }, motion: undefined, surface: { kind: "incline", angleDeg: 30 },
    forces: [...contactForces, { name: "G", angleDeg: -90, size: "medium", role: "given" }] };
  const scene = buildScene(spec), lines = shafts(scene);
  const baseline = buildScene({ ...spec, forces: [spec.forces[2]] });
  assert.deepEqual(lines[2], shafts(baseline)[0]);
  const origins = scene.dots.filter((d) => d.r === 2.6);
  assert.equal(origins[0].cx, origins[1].cx);
  assert.equal(origins[0].cy, origins[1].cy);
  assert.notDeepEqual([origins[0].cx, origins[0].cy], [origins[2].cx, origins[2].cy]);
  lines.slice(0, 2).forEach(([x0, y0, x1, y1]) => {
    assert.ok(Math.abs(Math.hypot(x1 - x0, y1 - y0) - 82) < 0.15);
    assert.ok(Math.abs((x1 - x0) / 82 - Math.cos(120 * Math.PI / 180)) < 0.002);
    assert.ok(Math.abs((y1 - y0) / 82 + Math.sin(120 * Math.PI / 180)) < 0.002);
    assert.ok(Math.hypot(x0 - +origins[0].cx, y0 - +origins[0].cy) <= 9.1);
  });
  assertForceBounds(scene);
});

test("single and opposite directions keep the original center and contact geometry", () => {
  const single = buildScene({ ...forceBase, motion: undefined, forces: [forceBase.forces[0]] });
  assert.deepEqual(shafts(single), [[260, 165, 260, 247]]);
  assert.equal(single.plain.length, 0);
  assert.deepEqual(single.texts.map((t) => [t.x, t.y, t.anchor]), [["260", "272", "middle"], ["260", "292", "middle"]]);
  const sameOriginOpposite = buildScene({ ...forceBase, motion: undefined, forces: [forceBase.forces[0], { ...forceBase.forces[1], angleDeg: 90 }] });
  assert.deepEqual(shafts(sameOriginOpposite), [[260, 165, 260, 247], [260, 165, 260, 83]]);
  assert.equal(sameOriginOpposite.plain.length, 0);
  const spec:ForceSpec = { ...forceBase, motion: undefined, surface: { kind: "floor" }, forces: [
    { ...forceBase.forces[0], at: "center" },
    { ...forceBase.forces[0], name: "N", angleDeg: 90, at: "contact" },
  ] };
  const opposite = buildScene(spec);
  assert.deepEqual(shafts(opposite), [[260, 220, 260, 302], [260, 250, 260, 168]]);
  assert.equal(opposite.plain.length, 0);
  assertForceBounds(opposite);
});

test("near-parallel collision lanes keep each stated angle instead of merging directions", () => {
  const spec:ForceSpec = { ...forceBase, motion: undefined, forces: [forceBase.forces[0], { ...forceBase.forces[1], angleDeg: -88 }] };
  const scene = buildScene(spec), lines = shafts(scene);
  lines.forEach(([x0, y0, x1, y1], i) => {
    const radians = spec.forces[i].angleDeg * Math.PI / 180;
    assert.ok(Math.abs((x1 - x0) / 82 - Math.cos(radians)) < 0.002);
    assert.ok(Math.abs((y1 - y0) / 82 + Math.sin(radians)) < 0.002);
    assert.ok(Math.abs(Math.hypot(x1 - x0, y1 - y0) - 82) < 0.15);
  });
  assertSeparatedText(scene);
  assertForceBounds(scene);
});

test("crowded near-parallel rays order their lanes so angle differences do not cover arrowheads again", () => {
  const spec:ForceSpec = { ...forceBase, motion: undefined, forces: [-86.1, -90, -87, -89, -86.5, -88].map((angleDeg, i) => ({
    name: `F${i}`, angleDeg, size: "large", role: "given",
  })) };
  const scene = buildScene(spec), lines = shafts(scene);
  lines.forEach(([x0, y0, x1, y1], i) => {
    const radians = spec.forces[i].angleDeg * Math.PI / 180;
    assert.ok(Math.abs((x1 - x0) / 116 - Math.cos(radians)) < 0.002);
    assert.ok(Math.abs((y1 - y0) / 116 + Math.sin(radians)) < 0.002);
  });
  const heads = scene.strokes.filter((s) => s.sw === 2.4 && (s.d.match(/L/g) || []).length === 2);
  const ranges = heads.map((head) => {
    const xs = head.d.match(/-?\d+(?:\.\d+)?/g)!.map(Number).filter((_, i) => i % 2 === 0);
    return [Math.min(...xs), Math.max(...xs)];
  }).sort((a, b) => a[0] - b[0]);
  ranges.slice(1).forEach((range, i) => assert.ok(range[0] > ranges[i][1]));
  assertSeparatedText(scene);
  assertForceBounds(scene);
});
