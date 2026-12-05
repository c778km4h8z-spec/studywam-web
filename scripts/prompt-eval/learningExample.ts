import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { handwrittenRecording } from "./fixtures/handwritten.ts";
import { replayLearningEval } from "./learningEngine.ts";
import { buildReport, compareReports, markdownComparison, markdownReport, type LearningReport } from "./learningReport.ts";

async function main() {
  if (process.argv.length !== 4 || process.argv[2] !== "--out") throw new Error("Usage: learningExample.ts --out <new-directory>");
  const out = resolve(process.argv[3]);
  if (existsSync(out)) throw new Error("Example directory already exists");
  mkdirSync(out, { recursive: true });
  const reports: LearningReport[] = [];
  for (const version of ["before", "after"] as const) {
    const recording = await handwrittenRecording(version);
    const dir = join(out, version);
    mkdirSync(dir);
    mkdirSync(join(dir, "recording"));
    writeFileSync(join(dir, "recording", "manifest.json"), JSON.stringify(recording.manifest, null, 2));
    writeFileSync(join(dir, "recording", "calls.jsonl"), recording.calls.map(call => JSON.stringify(call)).join("\n") + "\n");
    const results = await replayLearningEval(recording);
    const report = buildReport(recording.manifest, results, recording.calls);
    reports.push(report);
    writeFileSync(join(dir, "report.json"), JSON.stringify(report, null, 2));
    for (const locale of ["zh", "en"] as const) writeFileSync(join(dir, `report-${locale}.md`), markdownReport(report, locale));
  }
  const comparison = compareReports(reports[0], reports[1]);
  writeFileSync(join(out, "comparison.json"), JSON.stringify(comparison, null, 2));
  for (const locale of ["zh", "en"] as const) writeFileSync(join(out, `comparison-${locale}.md`), markdownComparison(comparison, locale));
  console.log(`Handwritten examples only; ZERO model requests: ${out}`);
}
main().catch(error => { console.error((error as Error).message); process.exitCode = 1; });
