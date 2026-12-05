import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseOptions, selectScenarios } from "../scripts/prompt-eval/learningCli.ts";
import { handwrittenRecording } from "../scripts/prompt-eval/fixtures/handwritten.ts";
import { replayLearningEval } from "../scripts/prompt-eval/learningEngine.ts";
import { buildReport } from "../scripts/prompt-eval/learningReport.ts";
import { LEVELS, type Scenario } from "../scripts/prompt-eval/learningTypes.ts";

const entry = new URL("../scripts/prompt-eval/learningRun.ts", import.meta.url).href;
const repository = new URL("..", import.meta.url).pathname;

// Run the real executable with both network and credential reads made fatal.
// Only local hand-written recording/report files may be read by this test.
function runCli(args: string[]) {
  const bootstrap = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const originalEnv = process.env;
    process.env = new Proxy(originalEnv, { get(target, key) {
      if (typeof key === "string" && /API_KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL/i.test(key)) throw new Error("CLI attempted credential access: " + key);
      return Reflect.get(target, key);
    } });
    const originalRead = fs.readFileSync;
    fs.readFileSync = function(file, ...options) {
      if (/(?:^|[\\/])\\.env(?:\\.|$)|credential|secret/i.test(String(file))) throw new Error("CLI attempted credential file access");
      return originalRead.call(this, file, ...options);
    };
    syncBuiltinESMExports();
    globalThis.fetch = async () => { throw new Error("CLI attempted network access"); };
    process.argv = [process.execPath, ${JSON.stringify(entry)}, ...${JSON.stringify(args)}];
    await import(${JSON.stringify(entry)});
  `;
  return spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", bootstrap], {
    cwd: repository, env: { PATH: "/usr/bin:/bin", NODE_NO_WARNINGS: "1" }, encoding: "utf8", timeout: 30_000,
  });
}

test("learning CLI defaults to all three levels, eight rounds and offline estimation", () => {
  const options = parseOptions([]);
  assert.equal(options.live, false);
  assert.equal(options.replay, undefined);
  assert.equal(options.budget, undefined);
  assert.deepEqual(options.levels, [...LEVELS]);
  assert.equal(options.maxRounds, 8);
  assert.equal(options.repeat, 1);
  assert.equal(options.diagrams, false);
  assert.equal(options.locale, "zh");
});

test("the real default CLI estimates the full bank without network or credential access", () => {
  const result = runCli([]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.error, undefined);
  const estimate = JSON.parse(result.stdout) as { mode: string; networkRequests: number; pairs: number; minCalls: number; maxCalls: number; maxOutputTokens: number };
  assert.equal(estimate.mode, "estimate-only");
  assert.equal(estimate.networkRequests, 0);
  assert.equal(estimate.pairs, 240, "80 scenarios multiplied by three levels");
  assert.equal(estimate.minCalls, 1_920);
  assert.equal(estimate.maxCalls, 5_280);
  assert.equal(estimate.maxOutputTokens, 22_848_000);
});

test("explicit estimate and help remain offline even with a nonexistent old root", () => {
  const estimate = runCli(["--estimate", "--levels", "careless,weak", "--repeat", "2", "--max-rounds", "3", "--root", "/nonexistent-learning-eval-root"]);
  assert.equal(estimate.status, 0, estimate.stderr);
  const data = JSON.parse(estimate.stdout) as { pairs: number; maxCalls: number; networkRequests: number };
  assert.equal(data.pairs, 320);
  assert.equal(data.maxCalls, 3_840);
  assert.equal(data.networkRequests, 0);
  const help = runCli(["--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /offline by default/);
  assert.match(help.stdout, /explicit paid-run authorization/);
});

test("learning CLI accepts explicit bounded live configuration but it is not authorization", () => {
  const options = parseOptions(["--live", "--budget-calls", "22", "--out", "/tmp/new-fixture-output", "--root", "/tmp/old-worktree", "--only", "one,two", "--levels", "medium", "--repeat", "2", "--max-rounds", "4", "--label", "paired-run", "--locale", "en", "--diagrams"]);
  assert.equal(options.live, true);
  assert.equal(options.budget, 22);
  assert.deepEqual(options.only, ["one", "two"]);
  assert.deepEqual(options.levels, ["medium"]);
  assert.equal(options.root, "/tmp/old-worktree");
  assert.equal(options.repeat, 2);
  assert.equal(options.maxRounds, 4);
  assert.equal(options.label, "paired-run");
  assert.equal(options.locale, "en");
  assert.equal(options.diagrams, true);
});

const badArguments: Array<{ label: string; args: string[] }> = [
  { label: "unknown option", args: ["--mystery"] },
  { label: "positional argument", args: ["file"] },
  { label: "repeated flag", args: ["--estimate", "--estimate"] },
  { label: "repeated value option", args: ["--levels", "weak", "--levels", "medium"] },
  { label: "missing value", args: ["--out"] },
  { label: "flag used as value", args: ["--out", "--estimate"] },
  { label: "invalid level", args: ["--levels", "expert"] },
  { label: "empty level", args: ["--levels", "weak,"] },
  { label: "duplicate level", args: ["--levels", "weak,weak"] },
  { label: "empty scenario id", args: ["--only", "one,"] },
  { label: "duplicate scenario id", args: ["--only", "one,one"] },
  { label: "nine rounds", args: ["--max-rounds", "9"] },
  { label: "zero rounds", args: ["--max-rounds", "0"] },
  { label: "fractional rounds", args: ["--max-rounds", "1.5"] },
  { label: "NaN repeat", args: ["--repeat", "NaN"] },
  { label: "too many repeats", args: ["--repeat", "21"] },
  { label: "live without budget", args: ["--live", "--out", "/tmp/out"] },
  { label: "live without output", args: ["--live", "--budget-calls", "22"] },
  { label: "replay without output", args: ["--replay", "/tmp/fixture"] },
  { label: "budget without live", args: ["--budget-calls", "22"] },
  { label: "zero budget", args: ["--live", "--budget-calls", "0", "--out", "/tmp/out"] },
  { label: "unbounded budget", args: ["--live", "--budget-calls", "100001", "--out", "/tmp/out"] },
  { label: "live and replay", args: ["--live", "--replay", "/tmp/fixture", "--budget-calls", "22", "--out", "/tmp/out"] },
  { label: "estimate and replay", args: ["--estimate", "--replay", "/tmp/fixture", "--out", "/tmp/out"] },
  { label: "estimate and live", args: ["--estimate", "--live", "--budget-calls", "22", "--out", "/tmp/out"] },
  { label: "compare without results", args: ["--compare", "/tmp/report.json"] },
  { label: "invalid locale", args: ["--locale", "fr"] },
];

for (const item of badArguments) test(`learning CLI rejects ${item.label} before model access`, () => { assert.throws(() => parseOptions(item.args)); });

for (const [name, value] of [["root", "/tmp/root"], ["only", "one"], ["levels", "weak"], ["repeat", "2"], ["max-rounds", "2"], ["budget-calls", "22"]]) {
  test(`learning replay forbids --${name} overriding recorded configuration`, () => {
    assert.throws(() => parseOptions(["--replay", "/tmp/fixture", "--out", "/tmp/out", `--${name}`, value]), /overrides are forbidden/);
  });
}

test("learning replay forbids diagram override and permits output locale and comparison only", () => {
  assert.throws(() => parseOptions(["--replay", "/tmp/fixture", "--out", "/tmp/out", "--diagrams"]), /overrides are forbidden/);
  const options = parseOptions(["--replay", "/tmp/fixture", "--out", "/tmp/out", "--compare", "/tmp/report.json", "--locale", "en"]);
  assert.equal(options.replay, "/tmp/fixture");
  assert.equal(options.compare, "/tmp/report.json");
  assert.equal(options.locale, "en");
});

test("scenario selection preserves bank ordering and rejects unknown ids", () => {
  const bank = [{ id: "one" }, { id: "two" }, { id: "three" }] as Scenario[];
  assert.equal(selectScenarios(bank), bank);
  assert.deepEqual(selectScenarios(bank, ["three", "one"]).map(scenario => scenario.id), ["one", "three"]);
  assert.throws(() => selectScenarios(bank, ["one", "unknown"]), /Unknown scenarios: unknown/);
});

test("the real CLI rejects malformed arguments without creating evidence or reading credentials", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "learning-eval-cli-invalid-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const out = join(directory, "out");
  const result = runCli(["--live", "--out", out]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /disabled without --budget-calls/);
  assert.doesNotMatch(result.stderr, /attempted credential|attempted network/);
  assert.equal(existsSync(out), false);
});

test("the real CLI preserves an existing output directory before attempting any model access", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "learning-eval-cli-preserve-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const sentinel = join(directory, "evidence.txt");
  writeFileSync(sentinel, "preserve old evidence");
  const result = runCli(["--live", "--budget-calls", "22", "--out", directory]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Output directory already exists/);
  assert.doesNotMatch(result.stderr, /attempted credential|attempted network/);
  assert.equal(readFileSync(sentinel, "utf8"), "preserve old evidence");
});

test("the real CLI replays all fixture subjects and levels offline and emits JSON, Markdown and comparison", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "learning-eval-cli-replay-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const recording = await handwrittenRecording("after");
  const recordingDirectory = join(directory, "recording");
  mkdirSync(recordingDirectory);
  writeFileSync(join(recordingDirectory, "manifest.json"), JSON.stringify(recording.manifest));
  writeFileSync(join(recordingDirectory, "calls.jsonl"), recording.calls.map(call => JSON.stringify(call)).join("\n") + "\n");
  const before = await handwrittenRecording("before");
  const beforeReport = buildReport(before.manifest, await replayLearningEval(before), before.calls);
  const earlierReportPath = join(directory, "earlier-report.json");
  writeFileSync(earlierReportPath, JSON.stringify(beforeReport));
  const out = join(directory, "out");
  const result = runCli(["--replay", recordingDirectory, "--out", out, "--compare", earlierReportPath, "--locale", "en"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /paid requests in this replay: 0/);
  const report = JSON.parse(readFileSync(join(out, "report.json"), "utf8")) as ReturnType<typeof buildReport>;
  const expected = buildReport(recording.manifest, await replayLearningEval(recording), recording.calls);
  assert.deepEqual(report, expected);
  assert.equal(report.results.length, 18, "three subjects multiplied by three levels and two arms");
  assert.equal(report.usefulness.useful, false, "handwritten examples cannot establish real usefulness");
  assert.equal(report.manifest.provenance, "handwritten-fixture");
  assert.ok(readFileSync(join(out, "report.md"), "utf8").includes("fixture"));
  const comparison = JSON.parse(readFileSync(join(out, "comparison.json"), "utf8")) as { fixtureOnly: boolean; compatibility: { complete: boolean; scenarioCount: number } };
  assert.equal(comparison.fixtureOnly, true);
  assert.equal(comparison.compatibility.complete, true);
  assert.equal(comparison.compatibility.scenarioCount, 3);
  assert.ok(readFileSync(join(out, "comparison.md"), "utf8").length > 100);
});

test("the real CLI fails closed on a tampered replay and does not emit a partial report", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "learning-eval-cli-tampered-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const recording = await handwrittenRecording("after");
  const recordingDirectory = join(directory, "recording");
  mkdirSync(recordingDirectory);
  recording.calls[0].request.messages[1].content += " changed request";
  writeFileSync(join(recordingDirectory, "manifest.json"), JSON.stringify(recording.manifest));
  writeFileSync(join(recordingDirectory, "calls.jsonl"), recording.calls.map(call => JSON.stringify(call)).join("\n"));
  const out = join(directory, "out");
  const result = runCli(["--replay", recordingDirectory, "--out", out]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Replay mismatch/);
  assert.doesNotMatch(result.stderr, /attempted credential|attempted network/);
  assert.equal(existsSync(join(out, "report.json")), false);
  assert.equal(existsSync(join(out, "report.md")), false);
});
