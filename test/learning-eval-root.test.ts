import test from "node:test";
import assert from "node:assert/strict";
import { loadTeachingRoot } from "../scripts/prompt-eval/learningRoot.ts";
import { LEARNING_SCENARIOS } from "../scripts/prompt-eval/scenarios/index.ts";
import { LEGACY_APP_INSTRUCTIONS } from "../shared/appNote.ts";
import { getStudySystemPrompt } from "../cloudflare/compat/_lib/study-prompts.js";
import { solveFirstTurnNote } from "../src/solve/firstTurnPrompt.ts";
import { evaluatorIdentity } from "../scripts/prompt-eval/learningProvider.ts";
import { handwrittenRecording } from "../scripts/prompt-eval/fixtures/handwritten.ts";
import { replayLearningEval } from "../scripts/prompt-eval/learningEngine.ts";
import { buildReport, compareReports } from "../scripts/prompt-eval/learningReport.ts";

test("old prompt roots without firstTurnPrompt use the original legacy note and old title instruction", async () => {
  const loaded: string[] = [];
  const result = await loadTeachingRoot("unused-old-root", LEARNING_SCENARIOS.slice(0, 1), false, async path => {
    loaded.push(path);
    if (path === "cloudflare/compat/_lib/study-prompts.js") return { getStudySystemPrompt: () => "Old teacher policy" };
    if (path === "src/history.ts") return { HISTORY_TITLE_INSTRUCTION: "Old title protocol" };
    throw new Error(`Unexpected import ${path}`);
  }, () => false);
  assert.deepEqual(loaded, ["cloudflare/compat/_lib/study-prompts.js", "src/history.ts"]);
  assert.equal(result.firstTurnNote, `${LEGACY_APP_INSTRUCTIONS[0]}\n\nOld title protocol`);
  assert.equal(result.teacherSystems["math:middle"], "Old teacher policy");
});

test("current root reads actual production prompts and client note, without a provider request", async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("No network permitted"); };
  try {
    const root = new URL("..", import.meta.url).pathname;
    const result = await loadTeachingRoot(root, LEARNING_SCENARIOS, false);
    assert.equal(result.firstTurnNote, solveFirstTurnNote());
    // The existing JS export infers stage from its null default; its runtime contract accepts stage strings.
    const actualPrompt = getStudySystemPrompt as (...args: any[]) => string | null;
    for (const scenario of LEARNING_SCENARIOS) assert.equal(result.teacherSystems[`${scenario.subject}:${scenario.stage}`], actualPrompt(scenario.subject, "solve", scenario.stage, { diagramsEnabled: false, locale: "zh" }));
  } finally { globalThis.fetch = previous; }
});

test("root with missing prompts or legacy title instructions fails before any call", async () => {
  await assert.rejects(loadTeachingRoot("unused", LEARNING_SCENARIOS.slice(0, 1), false, async () => ({ getStudySystemPrompt: () => null }), () => false), /Missing teaching prompt/);
  await assert.rejects(loadTeachingRoot("unused", LEARNING_SCENARIOS.slice(0, 1), false, async () => ({ getStudySystemPrompt: () => "policy" }), () => false), /Missing first-turn/);
});

test("evaluator fingerprint preserves public configuration and never depends on credentials", () => {
  const first = evaluatorIdentity({ DEEPSEEK_API_KEY: "private-one" });
  const second = evaluatorIdentity({ DEEPSEEK_API_KEY: "private-two" });
  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(first).includes("private"), false);
  assert.match(first.protocolHash, /^[a-f0-9]{64}$/);
});

test("same-named models from different evaluator endpoints or changed protocol cannot be compared", async () => {
  const fixture = await handwrittenRecording();
  const results = await replayLearningEval(fixture);
  const before = buildReport({ ...fixture.manifest, evaluator: evaluatorIdentity({}) }, results, fixture.calls);
  for (const change of [
    { ...before.manifest.evaluator!, student: { ...before.manifest.evaluator!.student, endpoint: "https://different.invalid/chat/completions" } },
    { ...before.manifest.evaluator!, protocolHash: "0".repeat(64) },
    undefined,
  ]) {
    const after = buildReport({ ...fixture.manifest, evaluator: change }, results, fixture.calls);
    assert.throws(() => compareReports(before, after), /evaluator endpoints/);
  }
});
