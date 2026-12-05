/** Offline by default. --live is an explicit guard, never permission to spend. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseOptions, selectScenarios } from "./learningCli.ts";
import { estimateCalls, readRecording, RecordingProvider, replayLearningEval, runLearningEval } from "./learningEngine.ts";
import { CompatibleProvider, evaluatorIdentity } from "./learningProvider.ts";
import { buildReport, compareReports, markdownComparison, markdownReport, type LearningReport } from "./learningReport.ts";
import { LEARNING_SCENARIOS } from "./scenarios/index.ts";
import { parseManifest } from "./learningValidation.ts";
import type { RunManifest } from "./learningTypes.ts";
import { loadTeachingRoot } from "./learningRoot.ts";

const USAGE = `Learning evaluation (offline by default):
  node --experimental-strip-types scripts/prompt-eval/learningRun.ts [--estimate] [--only id1,id2] [--levels weak,medium,careless] [--repeat 1] [--max-rounds 8]
  node --experimental-strip-types scripts/prompt-eval/learningRun.ts --replay <recording-directory> --out <new-report-directory> [--compare <earlier-report.json>] [--locale zh|en]
  Only AFTER explicit paid-run authorization:
  node --experimental-strip-types scripts/prompt-eval/learningRun.ts --live --budget-calls <N> --out <new-directory> [--root <older-worktree>] [--diagrams]
  DEEPSEEK_API_KEY; optional STUDENT/GRADER_BASE_URL, STUDENT/GRADER_MODEL, STUDENT/GRADER_API_KEY.
  Never use production credentials other than explicitly authorized model API keys. No retries.`;

async function main() {
  const options = parseOptions(process.argv.slice(2));
  if (options.help) { console.log(USAGE); return; }
  const scenarios = selectScenarios(LEARNING_SCENARIOS, options.only);
  if (!options.live && !options.replay) {
    console.log(JSON.stringify({ mode: "estimate-only", networkRequests: 0, ...estimateCalls(scenarios.length, options.levels.length, options.repeat, options.maxRounds), pricing: "Estimate token use with your authorized provider rates; no live prices queried." }, null, 2));
    return;
  }
  const out = resolve(options.out!);
  if (existsSync(out)) throw new Error("Output directory already exists; choose a new directory to preserve evidence");
  mkdirSync(out, { recursive: true });
  let manifest: RunManifest;
  let results;
  let calls;
  if (options.replay) {
    const recording = readRecording(resolve(options.replay));
    manifest = recording.manifest;
    results = await replayLearningEval(recording);
    calls = recording.calls;
  } else {
    const root = resolve(options.root || resolve(import.meta.dirname, "../.."));
    const { teacherSystems, firstTurnNote } = await loadTeachingRoot(root, scenarios, options.diagrams);
    // Keep the current online provider/model fixed while comparing old prompts.
    const nativeProvider = await import("../../cloudflare/api/ai/deepseek-billing.js");
    manifest = parseManifest({ schemaVersion: 1, rubricVersion: "1.0", label: options.label, provenance: "live", root, revision: execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(), maxRounds: options.maxRounds, repeat: options.repeat, levels: options.levels, scenarios, teacherSystems, firstTurnNote, evaluator: evaluatorIdentity(process.env), createdAt: new Date().toISOString() });
    const estimated = estimateCalls(scenarios.length, options.levels.length, options.repeat, options.maxRounds);
    if (options.budget! < estimated.maxCalls) throw new Error(`Budget below planned worst-case ${estimated.maxCalls}; reduce selection or explicitly raise authorized cap`);
    const provider = new RecordingProvider(new CompatibleProvider(process.env, options.budget!, nativeProvider.createDeepSeekRequest), join(out, "recording"), manifest);
    results = await runLearningEval(manifest, provider, result => { console.log(`${result.scenarioId}/${result.level}/${result.repeat}/${result.arm}`); });
    calls = provider.calls;
  }
  const report = buildReport(manifest, results, calls);
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
  writeFileSync(join(out, "report.md"), markdownReport(report, options.locale));
  if (options.compare) {
    const comparison = compareReports(JSON.parse(readFileSync(resolve(options.compare), "utf8")) as LearningReport, report);
    writeFileSync(join(out, "comparison.json"), JSON.stringify(comparison, null, 2));
    writeFileSync(join(out, "comparison.md"), markdownComparison(comparison, options.locale));
  }
  console.log(`Reports: ${out}; model responses: ${calls.length}; paid requests in this replay: ${options.replay ? 0 : calls.length}`);
}

main().catch(error => { console.error(error instanceof Error ? error.message : "Learning evaluation failed"); process.exitCode = 1; });
