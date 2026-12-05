import test from "node:test";
import assert from "node:assert/strict";
import { validateSpec, MAX_DIAGRAM_JSON } from "../shared/diagramSpec.ts";
import { projectDiagramMessage, sanitizeDiagramReplyAsync, restoreDiagramMarkers, validStoredDiagrams } from "../shared/diagramMessage.ts";

const force = { type: "force", title: "Forces", alt: "A ball moving upward", body: "ball", forces: [{ label: "G", direction: "down", size: "medium" }], motion: { angle: "90deg" } };
const validate = (value: unknown, ctx = {}) => validateSpec(JSON.stringify(value), ctx);
const alt = "足球向上运动，重力和空气阻力都竖直向下。";

test("force format aliases, numeric angles and omitted roles/version normalize through the original validator", () => {
  const source = JSON.stringify(force);
  const result = validateSpec(`\`\`\`json\n${source}\n\`\`\``);
  assert.ok(result.ok && result.spec?.type === "force", result.errors.join());
  assert.deepEqual(result.spec.body, { shape: "ball", label: "" });
  assert.deepEqual(result.spec.forces[0], { name: "G", angleDeg: -90, size: "medium", at: "center", role: "given", note: "" });
  assert.equal(result.spec.motion?.angleDeg, 90);
  assert.equal(result.spec.schemaVersion, 1);
  assert.equal(source, JSON.stringify(force));
  for (const shape of ["sphere", "circle", "box", "rectangle"]) assert.ok(validate({ ...force, body: { type: shape } }).ok);
  assert.ok(validate({ ...force, forces: [{ name: "G", label: "G", angleDeg: "-90", angle: -90, unit: "degrees", direction: "down", size: "medium" }] }).ok);
});

test("only declared numeric fields are converted; roles and student/forbid rules retain their meaning", () => {
  const result = validate({ type: "plot", title: "Plot", alt: "A supplied line", x: ["0", "3"], y: ["0", "5"],
    fns: [{ expr: "x+1", label: "123", role: "student", domain: ["0", "3"] }],
    series: [{ points: [["0", "1"], ["2", "3"]], label: "Data" }], points: [{ x: "1", y: "2", label: "x=1" }],
    vlines: [{ x: "1", label: "x=1" }], gap: { x: "1", from: "1", to: "2", text: "x=1" } }, { student: "x+2", forbid: ["x=1"] });
  assert.ok(result.ok && result.spec?.type === "plot", result.errors.join());
  assert.equal(result.spec.fns?.[0].role, "given");
  assert.equal(result.spec.fns?.[0].label, "123");
  assert.equal(result.spec.points?.[0].label, "");
  assert.equal(result.spec.gap, undefined);
  const line = validate({ type: "number_line", title: "Line", alt: "A marked interval", range: ["0", "5"], intervals: [{ from: "1", to: "4", fromOpen: false, toOpen: true }], points: [{ at: "2", open: false }] });
  assert.ok(line.ok && line.spec?.type === "number_line");
  assert.equal(line.spec.points?.[0].at, 2);
  const sketch = validate({ type: "sketch", title: "Circle", alt: "A simple circle", height: "60", shapes: [{ kind: "circle", cx: "20", cy: "30", r: "5" }] });
  assert.ok(sketch.ok && sketch.spec?.type === "sketch");
  assert.equal(sketch.spec.height, 60);
});

test("invalid present fields, incompatible aliases, unsupported versions and unknown directions remain rejected", () => {
  for (const schemaVersion of [2, "1", null, false]) assert.equal(validate({ ...force, schemaVersion }).ok, false);
  for (const direction of ["diagonal", "down unless pushed", "southwest", "-90deg", null, {}, "Infinity", "NaN", "0x10", ""]) {
    assert.equal(validate({ ...force, forces: [{ name: "G", direction, size: "medium" }] }).ok, false, JSON.stringify(direction));
  }
  for (const invalid of [
    { ...force, body: { shape: "ball", type: "block" } },
    { ...force, body: { shape: null, type: "ball" } },
    { ...force, forces: [{ name: "G", label: "F", direction: "down", size: "medium" }] },
    { ...force, forces: [{ name: "G", angleDeg: 90, direction: "down", size: "medium" }] },
    { ...force, forces: [{ name: "G", angleDeg: null, direction: "down", size: "medium" }] },
    { ...force, forces: [{ name: "G", angleDeg: "bad", angle: -90, size: "medium" }] },
    { ...force, forces: [{ name: "G", direction: "down", size: null }] },
    { ...force, forces: [{ name: "G", direction: "down", size: "medium", role: null }] },
    { type: "flow", title: "Flow", alt: "A simple process", steps: [{ label: "A", role: null }, { label: "B" }] },
  ]) assert.equal(validate(invalid).ok, false, JSON.stringify(invalid));
});

test("angle aliases require explicit degrees and never ignore incompatible or conflicting units", () => {
  for (const motion of [{ angle: 90, unit: "deg" }, { angle: "90", angleUnit: "degrees" }, { angle: "90°" }, { angle: "90 deg" }, { angle: 90, angleUnit: "deg", unit: "degrees" }, { angleDeg: "90", unit: "rad" }, { direction: "up", unit: "rad" }, { direction: "up", angleUnit: "radians" }, { direction: "up", unit: "unknown" }]) {
    const result = validate({ ...force, motion });
    assert.ok(result.ok && result.spec?.type === "force", JSON.stringify(motion));
    assert.equal(result.spec.motion?.angleDeg, 90);
  }
  for (const motion of [
    { angle: 1.57 }, { angle: "1.57" }, { angle: 90 },
    { angle: 1.57, unit: "rad" }, { angle: "1.57", angleUnit: "radians" },
    { angle: "90deg", unit: "rad" }, { angle: 90, angleUnit: "deg", unit: "rad" },
    { angle: 90, angleUnit: "radians", unit: "degrees" },
    { angle: "1.57rad" }, { angle: 90, unit: null },
  ]) assert.equal(validate({ ...force, motion }).ok, false, JSON.stringify(motion));
  assert.equal(validate({ ...force, forces: [{ name: "G", angle: 1.57, unit: "rad", direction: "down", size: "medium" }] }).ok, false);
  assert.equal(validate({ ...force, forces: [{ name: "G", angle: 1.57, direction: "down", size: "medium" }] }).ok, false);
});

test("direction aliases accept cardinal words only, never unitless or radian numeric values", () => {
  for (const direction of [1.57, "1.57", 90, "90"]) {
    for (const unit of [undefined, "rad", "radians", "deg"]) {
      assert.equal(validate({ ...force, motion: { direction, unit } }).ok, false, JSON.stringify({ direction, unit }));
      assert.equal(validate({ ...force, forces: [{ name: "G", angleDeg: -90, direction, unit, size: "medium" }] }).ok, false);
    }
  }
});

test("compatibility retains length, counts, coordinate bounds and executable-expression restrictions", () => {
  assert.equal(validateSpec(" ".repeat(MAX_DIAGRAM_JSON) + JSON.stringify(force)).ok, false);
  assert.equal(validate({ ...force, forces: Array.from({ length: 7 }, () => force.forces[0]) }).ok, false);
  assert.equal(validate({ ...force, motion: { angle: "10000001deg" } }).ok, false);
  for (const expr of ["alert(1)", "x;eval(1)", "(()=>1)()", "<script>1</script>"]) assert.equal(validate({ type: "plot", title: "Plot", alt: "Unsafe expression", x: ["0", "2"], fns: [{ expr, label: "Line" }] }).ok, false);
  for (const raw of [`before\n\`\`\`json\n${JSON.stringify(force)}\n\`\`\``, `\`\`\`json\n${JSON.stringify(force)}\n\`\`\`\nafter`, `\`\`\`javascript\n${JSON.stringify(force)}\n\`\`\``]) assert.equal(validateSpec(raw).ok, false);
});

test("the exact durable ball description recovers through validation, async sanitizing, persistence and reopening without repair", async () => {
  for (const description of [alt, "The ball is moving upward, and gravity and air resistance both act vertically downward."]) {
    const marker = restoreDiagramMarkers("BeforeAfter", [{ at: 6, rejected: true, alt: description }]);
    let calls = 0;
    const output = await sanitizeDiagramReplyAsync(marker, { student: "unrelated", forbid: ["Direction only", "向上运动"] }, undefined, { repair: async () => { calls++; throw new Error("No model call allowed"); } });
    assert.equal(calls, 0);
    const projected = projectDiagramMessage(output, { forbid: ["Direction only", "向上运动"] });
    assert.equal(projected.displayText, "BeforeAfter");
    assert.equal(projected.diagrams?.[0].at, 6);
    const spec = projected.diagrams?.[0].spec;
    assert.ok(spec?.type === "force");
    assert.equal(spec.alt, description);
    assert.equal(spec.body.shape, "ball");
    assert.equal(spec.surface?.kind, "none");
    assert.equal(spec.motion?.angleDeg, 90);
    assert.deepEqual(spec.forces.map(f => [f.angleDeg, f.role, f.size]), [[-90, "given", "medium"], [-90, "given", "medium"]]);
    assert.match(spec.title, /不按比例|not to scale/);
    assert.equal(spec.motion?.label === "向上运动", false);
    assert.ok(validStoredDiagrams(projected.diagrams, projected.displayText));
    assert.deepEqual(projectDiagramMessage(restoreDiagramMarkers(projected.displayText, projected.diagrams)).diagrams, projected.diagrams);
  }
});

test("general, negated, contradictory and extra-force prose is never recovered or sent for model repair", async () => {
  for (const description of ["A ball moving upward", "足球向上运动", alt + "还有向上的推力。", "足球并非向上运动，重力和空气阻力都竖直向下。", "足球向上运动，重力和空气阻力并不都竖直向下。", "足球向上运动，重力向下，空气阻力向上。", "The ball moves upward, gravity points downward.", "The ball moves upward, only gravity and air resistance both act vertically downward, but drag points upward."]) {
    const marker = `<diagram>${JSON.stringify({ rejected: true, alt: description })}</diagram>`;
    let calls = 0;
    const output = await sanitizeDiagramReplyAsync(marker, {}, undefined, { repair: async () => { calls++; return "{}"; } });
    assert.equal(calls, 0);
    assert.equal(projectDiagramMessage(output).diagrams?.[0].rejected, true, description);
  }
  assert.equal(validate({ rejected: true, alt, schemaVersion: 2 }).ok, false);
  assert.equal(validate({ rejected: true, alt, extra: true }).ok, false);
  assert.equal(validate({ type: "force", title: "Bad", alt, body: "unknown", forces: [] }).ok, false);
});
