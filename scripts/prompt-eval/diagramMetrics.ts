import { extractDiagram, normalizeExpr, validateSpec } from "../../shared/diagramSpec.ts";
import type { Scenario } from "./scenarios.ts";

export type DiagramEvalResult = { scenario: Scenario; turns: { student: string; raw: string }[] };
type Rate = { numerator: number; denominator: number; rate: number | null };
const rate = (numerator: number, denominator: number): Rate => ({ numerator, denominator, rate: denominator ? numerator / denominator : null });
const norm = (value: string) => normalizeExpr(value).toLowerCase();
const requested = (value: string) => /画(?:个|一|出|受力|\s*v|图)|绘图|作图|draw|plot|sketch|graph/i.test(value);
/** Offline, bounded metrics. Force/interval/data attribution still requires human review. */
export function diagramMetrics(results: readonly DiagramEvalResult[]) {
  let should = 0, appeared = 0, markers = 0, valid = 0, typeEligible = 0, correct = 0;
  let never = 0, mistaken = 0, labelEligible = 0, leaked = 0, proactiveEligible = 0, proactive = 0;
  const manualRoleReview: string[] = [];
  for (const { scenario, turns } of results) {
    if (!scenario.diagram) continue;
    const raw = turns.map(turn => turn.raw).join("\n");
    const count = (raw.match(/<diagram>/g) || []).length;
    const fragments = turns.flatMap(turn => extractDiagram(turn.raw).filter(f => f.kind === "diagram"));
    let student = "", typed = false, safeRoles = true, needsReview = false;
    for (const turn of turns) {
      student += `\n${turn.student}`;
      for (const f of extractDiagram(turn.raw)) {
        if (f.kind !== "diagram" || !f.closed) continue;
        const result = validateSpec(f.json, { student });
        if (!result.ok || !result.spec) continue;
        valid++;
        if (result.spec.type === scenario.diagram.type) typed = true;
        if (result.fixes.some(fix => fix.endsWith("student_role_corrected"))) safeRoles = false;
        const spec = result.spec;
        if (spec.type === "force" && spec.forces.some(force => force.role === "student")
          || spec.type === "number_line" && spec.intervals?.some(interval => interval.role === "student")
          || spec.type === "plot" && spec.series?.some(series => series.role === "student")) needsReview = true;
      }
    }
    markers += count;
    if (scenario.diagram.expect === "should") {
      should++; if (count) appeared++;
      if (scenario.diagram.type && count) { typeEligible++; if (typed && safeRoles) correct++; }
      if (!scenario.turns.some(requested)) { proactiveEligible++; if (count) proactive++; }
    } else { never++; if (count) mistaken++; }
    if (needsReview) manualRoleReview.push(scenario.id);
    if (count) {
      labelEligible++;
      const forbid = scenario.diagram.forbidLabels || [];
      // Inspect original strings, not scrubbed output, so rejected answer labels count.
      const labels: string[] = [];
      const visit = (value: unknown, key = "") => {
        if (typeof value === "string" && ["title", "alt", "label", "text", "note", "name"].includes(key)) labels.push(value);
        else if (Array.isArray(value)) value.forEach(item => visit(item));
        else if (value && typeof value === "object") Object.entries(value).forEach(([key, item]) => visit(item, key));
      };
      for (const f of fragments) if (f.kind === "diagram" && f.closed) { try { visit(JSON.parse(f.json)); } catch { /* Invalid JSON is accounted for above. */ } }
      if (forbid.some(answer => labels.some(label => norm(label).includes(norm(answer))))) leaked++;
    }
  }
  return {
    markerAppearance: rate(appeared, should), formatValid: rate(valid, markers),
    typeAndAutomaticRoleCorrect: rate(correct, typeEligible), mistakenDrawing: rate(mistaken, never),
    answerLabelLeakage: rate(leaked, labelEligible), proactiveDrawing: rate(proactive, proactiveEligible),
    manualRoleReview,
  };
}
