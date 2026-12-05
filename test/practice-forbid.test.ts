import assert from "node:assert/strict";
import test from "node:test";
import { isDiagramForbidList, normalizeDiagramForbidList, practiceForbidLabels } from "../shared/practiceForbid.ts";

test("practice labels ignore absent and nonnumeric answers", () => {
  for (const answer of [undefined, null, 2, {}, "", "A", "向左"]) {
    assert.deepEqual(practiceForbidLabels(answer), []);
  }
});

test("practice labels exclude bare numbers, fractions and radicals", () => {
  for (const answer of ["2", "2.", "2。", "-2.5", "+2", ".5", "1/2", "1/2.", "−1 / 2", "√2", "√2!", "2√3", "√2/2", "(2)", "(1/2)", "$\\frac{1}{2}$", "$\\sqrt{2}$"]) {
    assert.deepEqual(practiceForbidLabels(answer), [], answer);
  }
});

test("coordinate commas never produce partial coordinate labels", () => {
  for (const answer of ["(1，2)", "（-1，2）", "(1, 2)"]) {
    assert.deepEqual(practiceForbidLabels(answer), [answer]);
  }
});

test("complete numeric descriptions and equations remain useful", () => {
  assert.deepEqual(practiceForbidLabels("顶点为（1，2）；对称轴 x = 1"), [
    "顶点为（1，2）；对称轴 x = 1", "顶点为（1，2）", "对称轴 x = 1", "（1，2）", "x = 1",
  ]);
  assert.deepEqual(practiceForbidLabels("长度为 2"), ["长度为 2"]);
});

test("LaTeX fractions, radicals and subscripts produce complete equations", () => {
  assert.deepEqual(practiceForbidLabels("$x = \\frac{1}{2}$；$x_1 = -\\sqrt{3}$"), [
    "x = 1/2；x_1 = -√3", "x = 1/2", "x_1 = -√3",
  ]);
  assert.deepEqual(practiceForbidLabels("x₁ = 2"), ["x₁ = 2"]);
});

test("newlines separate complete clauses without changing coordinate contents", () => {
  assert.deepEqual(practiceForbidLabels("x=1\ny=2"), ["x=1\ny=2", "x=1", "y=2"]);
});

test("long answers retain complete equations without partial right-hand sides", () => {
  const prefix = "A long answer description without numeric content. ".repeat(2);
  assert.deepEqual(practiceForbidLabels(`${prefix}x = 1 / 2`), ["x = 1 / 2"]);
  assert.deepEqual(practiceForbidLabels(`${prefix}x=1.`), ["x=1"]);
  for (const suffix of ["x=1/2+3", "x=1/2x", "dy=2", "2y=2", "_y=2"]) {
    assert.deepEqual(practiceForbidLabels(prefix + suffix), [], suffix);
  }
});

test("practice label extraction deduplicates and respects item bounds", () => {
  assert.deepEqual(practiceForbidLabels("x=1；x = 1；X=1"), ["x=1；x = 1；X=1", "x=1"]);
  const labels = practiceForbidLabels(Array.from({ length: 15 }, (_, i) => `x=${i}`).join("；"));
  assert.equal(labels.length, 12);
  assert.ok(labels.every(label => label.length <= 40));
});

test("list validation uses trimmed item lengths and allows an explicit empty list", () => {
  assert.ok(isDiagramForbidList([]));
  assert.ok(isDiagramForbidList(["2", " x=1 "]));
  assert.ok(isDiagramForbidList([` ${"x".repeat(40)} `]));
  for (const value of [undefined, null, {}, "x=1", [2], [""], ["   "], ["x".repeat(41)], Array(13).fill("x=1"), Array(1)]) {
    assert.equal(isDiagramForbidList(value), false);
    assert.equal(normalizeDiagramForbidList(value), null);
  }
});

test("list normalization returns a trimmed copy without filtering explicit labels", () => {
  const input = [" x=1 ", " 2 "];
  const normalized = normalizeDiagramForbidList(input);
  assert.deepEqual(normalized, ["x=1", "2"]);
  assert.notEqual(normalized, input);
  assert.deepEqual(input, [" x=1 ", " 2 "]);
  assert.deepEqual(normalizeDiagramForbidList([]), []);
});
