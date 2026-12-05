import assert from "node:assert/strict";
import test from "node:test";
import { validateSpec } from "../shared/diagramSpec.ts";
import { PRESETS } from "./diagram-fixtures.ts";
import { extractDiagram } from "../shared/diagramSpec.ts";

// 验收 P1-1：401 点网格画不出的高频振动必须判不合格（回退文字版），不能画出假的形状或纵轴。
const plot = (expr: string, x: [number, number]) => JSON.stringify({
  schemaVersion: 1, type: "plot", title: "曲线", alt: "一条曲线。", x,
  fns: [{ expr, label: "y", role: "given" }],
});

for (const [expr, x] of [
  ["sin(125.6x)", [0, 10]],
  ["sin(60x)", [0, 20]],
  ["sin(1000x)", [0, 1]],
  ["sin(100000x)", [0, 10]],
] as const) {
  test(`采样不足的 ${expr} 在 [${x}] 上判不合格`, () => {
    const result = validateSpec(plot(expr, [...x]));
    assert.equal(result.ok, false);
    assert.ok(result.errors.includes("fns[0].expr:undersampled"), JSON.stringify(result.errors));
  });
}

for (const [expr, x] of [
  ["sin(314x)", [0, 1]],
  ["sin(314x)", [0, 0.04]],
  ["sin(30x)", [0, 10]],
  ["tan(x)", [-3, 3]],
  ["1/x", [-2, 2]],
  ["abs(x-1)", [-2, 3]],
  ["sqrt(x-1)", [0, 5]],
  ["ln(x)", [0, 5]],
  ["exp(x)", [0, 15]],
  ["x^3-3x", [-2, 2]],
] as const) {
  test(`能画清楚的 ${expr} 在 [${x}] 上照常通过`, () => {
    const result = validateSpec(plot(expr, [...x]));
    assert.equal(result.errors.includes("fns[0].expr:undersampled"), false, JSON.stringify(result.errors));
  });
}

test("参考样例不受采样检查影响", () => {
  for (const preset of PRESETS) {
    if (preset.key === "stream" || preset.key === "bad") continue;
    const fragment = extractDiagram(preset.reply).find((f) => f.kind === "diagram");
    assert.ok(fragment?.kind === "diagram");
    const result = validateSpec(fragment.json, { student: preset.student });
    assert.equal(result.ok, true, `${preset.key}: ${JSON.stringify(result.errors)}`);
  }
});
