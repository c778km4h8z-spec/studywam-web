import assert from "node:assert/strict";
import test from "node:test";
import { labelRevealsAnswer, validateSpec } from "../shared/diagramSpec.ts";
import { projectDiagramMessage, validStoredDiagrams } from "../shared/diagramMessage.ts";

for (const [label, answer, reveals] of [
  ["对称轴 x = 1", "x=1", true],
  ["x=10", "x=1", false],
  ["x=1.5", "x=1", false],
  ["x=1/2", "x=1", false],
  ["x=1 / 2", "x=1", false],
  ["dy=2", "y=2", false],
  ["d_y=2", "y=2", false],
  ["答案 y = 2", "y=2", true],
  ["at y = 2 then check", "y=2", true],
  ["at y = 2.", "y=2", true],
  ["2.5", "2.", false],
  ["x=1.5", "x=1.", false],
  ["标签 2", "y=2", false],
  ["顶点（1，2）", "(1, 2)", true],
  ["x = −1", "x=-1", true],
  ["x=1/20", "x=1/2", false],
  ["x=1/2.5", "x=1/2", false],
  ["x=√20", "x=√2", false],
  ["x_10=2", "x_1=2", false],
  ["", "", false],
] as const) {
  test(`complete answer match ${JSON.stringify({ label, answer })}`, () => {
    assert.equal(labelRevealsAnswer(label, answer), reveals);
  });
}

test("plot scrubbing removes annotations while preserving required names and stored validity", () => {
  const source = JSON.stringify({
    schemaVersion: 1, type: "plot", title: "Plot", alt: "A line and supplied data", x: [0, 3], y: [0, 4],
    fns: [{ expr: "x+1", label: "x=1", role: "given" }],
    series: [{ points: [[0, 1], [1, 2]], label: "x=1", role: "given" }],
    points: [{ x: 1, y: 2, label: "(1, 2)", role: "highlight" }],
    vlines: [{ x: 1, label: "x=1" }],
    gap: { x: 1, from: 2, to: 3, text: "x=1" },
  });
  const ctx = { forbid: ["x=1", "(1, 2)"] };
  const result = validateSpec(source, ctx);
  assert.ok(result.ok && result.spec?.type === "plot", result.errors.join(","));
  assert.equal(result.spec.fns?.[0].label, "x=1");
  assert.equal(result.spec.series?.[0].label, "x=1");
  assert.equal(result.spec.points?.[0].label, "");
  assert.equal(result.spec.vlines?.[0].label, "");
  assert.equal(result.spec.gap, undefined);
  const projected = projectDiagramMessage(`Before<diagram>${source}</diagram>After`, ctx);
  assert.ok(validStoredDiagrams(projected.diagrams, projected.displayText, ctx));
  assert.ok(validStoredDiagrams(projected.diagrams, projected.displayText));
});

test("intervals, force notes and motion are scrubbed while force names stay valid", () => {
  const line = validateSpec(JSON.stringify({
    schemaVersion: 1, type: "number_line", title: "Line", alt: "One interval", range: [0, 4],
    intervals: [{ from: 1, to: 3, fromOpen: false, toOpen: true, role: "given", label: "x=1" }],
    points: [{ at: 1, open: false, role: "given", label: "x=1" }],
  }), { forbid: ["x=1"] });
  assert.ok(line.ok && line.spec?.type === "number_line");
  assert.equal(line.spec.intervals?.[0].label, "");
  assert.equal(line.spec.points?.[0].label, "");

  const source = JSON.stringify({
    schemaVersion: 1, type: "force", title: "Forces", alt: "A supported block", body: { shape: "block" },
    forces: [{ name: "F=2", angleDeg: 0, size: "medium", role: "given", note: "F=2" }],
    motion: { angleDeg: 0, label: "F=2" },
  });
  const projected = projectDiagramMessage(`<diagram>${source}</diagram>`, { forbid: ["F=2"] });
  const force = projected.diagrams?.[0].spec;
  assert.ok(force?.type === "force");
  assert.equal(force.forces[0].name, "F=2");
  assert.equal(force.forces[0].note, "");
  assert.equal(force.motion?.label, "");
  assert.ok(validStoredDiagrams(projected.diagrams, projected.displayText, { forbid: ["F=2"] }));
});
