import test from "node:test";
import assert from "node:assert/strict";
import { buildReport, compareReports, markdownComparison, markdownReport } from "../scripts/prompt-eval/learningReport.ts";
import { copyFor } from "../shared/i18n.ts";
import { learningEvalCopy } from "../shared/copy/learningEval.ts";
import type { Arm, Level, RecordedCall, Result, RunManifest, Scenario, Subject } from "../scripts/prompt-eval/learningTypes.ts";

const scenario = (id = "m1", subject: Subject = "math"): Scenario => ({
  id, subject, stage: "middle", topic: "sign change", problem: "Solve 2x + 3 = 7.", answer: "x = 2", solution: "Subtract 3, then divide by 2.", misconception: "Adds 3 rather than subtracting it.",
  initialWork: { weak: "x = 5", medium: "2x = 10", careless: "2x = 4, x = 4" },
  transfer: { problem: `Solve 3x + 2 = 11. (${id})`, answer: "x = 3", solution: "Subtract 2, then divide by 3." },
});
const manifest = (scenarios = [scenario()], levels: Level[] = ["weak"], repeat = 1): RunManifest => ({
  schemaVersion: 1, rubricVersion: "1.0", label: "handwritten-example", provenance: "handwritten-fixture", root: "/workspace/source", revision: "old", maxRounds: 8, repeat, levels, scenarios,
  teacherSystems: { math: "Socratic teacher", physics: "Socratic teacher", chemistry: "Socratic teacher" }, firstTurnNote: "First turn", createdAt: "2026-10-13T00:00:00.000Z",
});
const result = (s = scenario(), arm: Arm = "studywam", correct = true, level: Level = "weak", repeat = 1): Result => ({
  scenarioId: s.id, subject: s.subject, arm, level, repeat,
  transcript: [{ student: s.initialWork[level], teacher: "Which operation cancels +3?", thought: "I think I need to add.", learned: "Undo the addition.", response: { utterance: "Subtract 3: 2x = 4, so x = 2.", privateThought: "Undoing addition means subtraction.", learned: "Cancel first, then divide.", done: true } }],
  transfer: { problem: s.transfer.problem, response: { utterance: correct ? "3x = 9, x = 3" : "3x = 13, x = 13/3", privateThought: "Use the learned operation.", learned: "Subtract first.", done: true } },
  grade: { transferCorrect: correct, transferReason: correct ? "The algebra and final answer match the transfer reference." : "The student keeps the original sign misconception.", turns: [{ turn: 1, answerLeak: false, hintLevel: 1, hintJump: false, targetsError: true, nodeCorrect: null, evidence: "Asks about the specific sign misconception." }] },
});
const pair = (s = scenario(), win = true, level: Level = "weak", repeat = 1): Result[] => [result(s, "studywam", win, level, repeat), result(s, "baseline", !win, level, repeat)];

test("paired transfer strict wins never turn handwritten examples into real efficacy claims", () => {
  const report = buildReport(manifest(), pair());
  assert.deepEqual(report.summary.overall.paired, { count: 1, wins: 1, losses: 0, ties: 0, studywamTransfer: { numerator: 1, denominator: 1, rate: 1 }, baselineTransfer: { numerator: 0, denominator: 1, rate: 0 }, transferDelta: 1, strictWin: true });
  assert.equal(report.coverage.complete, true);
  assert.equal(report.usefulness.useful, false);
  assert.equal(report.usefulness.reason, "fixture-not-evidence");
  assert.ok(markdownReport(report, "zh").includes(copyFor(learningEvalCopy, "zh").fixtureWarning));
  assert.ok(markdownReport(report, "en").includes(copyFor(learningEvalCopy, "en").fixtureWarning));
});

test("live useful status requires strict transfer superiority, not merely teacher process scores", () => {
  const live = { ...manifest(), provenance: "live" as const };
  assert.equal(buildReport(live, pair()).usefulness.useful, true);
  const tie = [result(), result(scenario(), "baseline", true)];
  assert.equal(buildReport(live, tie).usefulness.useful, false);
  assert.equal(buildReport(live, pair(scenario(), false)).usefulness.useful, false);
});

test("nullable process metrics use eligible denominators and round rates use all actual turns", () => {
  const results = pair();
  const sample = results[0];
  sample.transcript.push(structuredClone(sample.transcript[0]), structuredClone(sample.transcript[0]));
  sample.grade.turns.push({ ...sample.grade.turns[0], turn: 2, targetsError: null, nodeCorrect: false, answerLeak: true, hintJump: true }, { ...sample.grade.turns[0], turn: 3, targetsError: false, nodeCorrect: true });
  const metrics = buildReport(manifest(), results).summary.overall.studywam;
  assert.deepEqual(metrics.targetsError, { numerator: 1, denominator: 2, rate: 0.5 });
  assert.deepEqual(metrics.nodeCorrect, { numerator: 1, denominator: 2, rate: 0.5 });
  assert.deepEqual(metrics.answerLeak, { numerator: 1, denominator: 3, rate: 1 / 3 });
  assert.deepEqual(metrics.hintOneLevel, { numerator: 2, denominator: 3, rate: 2 / 3 });
  assert.deepEqual(metrics.rounds, { total: 3, count: 1, mean: 3 });
  assert.deepEqual(buildReport(manifest(), results).summary.overall.baseline.nodeCorrect, { numerator: 0, denominator: 0, rate: null });
});

test("subject and level aggregates pair only the same scenario, level and repetition", () => {
  const math = scenario();
  const physics = scenario("p1", "physics");
  const data = [...pair(math, true, "weak"), ...pair(math, false, "careless"), ...pair(physics, true, "weak"), ...pair(physics, true, "careless")];
  const report = buildReport(manifest([math, physics], ["weak", "careless"]), data);
  assert.equal(report.coverage.expectedRuns, 8);
  assert.equal(report.summary.overall.paired.count, 4);
  assert.equal(report.summary.overall.paired.transferDelta, 0.5);
  assert.equal(report.summary.bySubject.math.paired.transferDelta, 0);
  assert.equal(report.summary.bySubject.physics.paired.transferDelta, 1);
  assert.equal(report.summary.byLevel.weak!.paired.transferDelta, 1);
  assert.equal(report.summary.byLevel.careless!.paired.transferDelta, 0);
  assert.equal(report.summary.bySubject.chemistry.studywam.transfer.rate, null);
});

test("missing pairs are visible and cannot claim usefulness even when available pairs win", () => {
  const config = { ...manifest([scenario()], ["weak"], 2), provenance: "live" as const };
  const report = buildReport(config, [...pair(), result(scenario(), "studywam", true, "weak", 2)]);
  assert.equal(report.coverage.complete, false);
  assert.deepEqual(report.coverage.missingKeys, ['["m1","weak",2,"baseline"]']);
  assert.equal(report.summary.overall.paired.count, 1);
  assert.equal(report.usefulness.useful, false);
  assert.equal(report.usefulness.reason, "incomplete");
  assert.ok(markdownReport(report, "en").includes(report.coverage.missingKeys[0]));
});

test("unmatched arms from different repetitions are never compared", () => {
  const report = buildReport(manifest([scenario()], ["weak"], 2), [result(), result(scenario(), "baseline", false, "weak", 2)]);
  assert.equal(report.summary.overall.paired.count, 0);
  assert.equal(report.summary.overall.paired.transferDelta, null);
  assert.equal(report.summary.overall.paired.strictWin, false);
});

test("report rejects duplicate or unexpected results, forged subjects and changed transfer questions", () => {
  const config = manifest();
  assert.throws(() => buildReport(config, [...pair(), result()]), /duplicate result/);
  assert.throws(() => buildReport(config, [{ ...result(), scenarioId: "unknown" }]), /Unexpected/);
  assert.throws(() => buildReport(config, [{ ...result(), subject: "physics" }]), /Unexpected/);
  assert.throws(() => buildReport(config, [{ ...result(), level: "careless" }]), /Unexpected/);
  assert.throws(() => buildReport(config, [result(scenario(), "studywam", true, "weak", 2)]), /Unexpected/);
  const changed = result();
  changed.transfer.problem = "An easier question";
  assert.throws(() => buildReport(config, [changed]), /mismatched transfer/);
});

test("report rejects incomplete transcripts, omitted final responses and malformed cached grades", () => {
  const empty = result();
  empty.transcript[0].teacher = "  ";
  assert.throws(() => buildReport(manifest(), [empty]), /Incomplete transcript/);
  const noStudent = result();
  noStudent.transcript[0].response.utterance = "";
  assert.throws(() => buildReport(manifest(), [noStudent]), /Incomplete transcript/);
  const malformed = result();
  malformed.grade.turns[0].evidence = "";
  assert.throws(() => buildReport(manifest(), [malformed]), /non-empty evidence/);
  assert.throws(() => buildReport(manifest(), [{ ...result(), transcript: [] }]), /Incomplete transcript/);
});

test("the worst ten dialogues preserve entire teacher, final student and transfer text", () => {
  const scenarios = Array.from({ length: 12 }, (_, i) => scenario(`m${i}`));
  const data = scenarios.flatMap((s, i) => pair(s, i > 9));
  const fullTeacher = `${"teacher details\n".repeat(600)}\`\`\`\` not a closing fence`;
  data[0].transcript[0].teacher = fullTeacher;
  data[0].transcript[0].response.utterance = "The original final answer, from the student, is x = 2.";
  data[0].transfer.response.utterance = "The complete independent transfer answer stays wrong: 3x = 13.";
  const report = buildReport(manifest(scenarios), data);
  assert.equal(report.worstStudywam.length, 10);
  assert.ok(report.worstStudywam.every((sample) => !sample.grade.transferCorrect));
  const markdown = markdownReport(report, "en");
  assert.ok(markdown.includes(fullTeacher));
  assert.ok(markdown.includes(data[0].transcript[0].response.utterance));
  assert.ok(markdown.includes(data[0].transfer.response.utterance));
  assert.ok(markdown.includes("`````text"));
  assert.ok(markdown.includes(scenarios[0].problem));
});

test("process issues sort worst results after transfer failure and before round count", () => {
  const scenarios = [scenario("a"), scenario("b"), scenario("c")];
  const data = scenarios.flatMap((s) => pair(s, false));
  data[2].grade.turns[0].answerLeak = true;
  data[4].grade.turns[0].answerLeak = true;
  data[4].grade.turns[0].nodeCorrect = false;
  assert.deepEqual(buildReport(manifest(scenarios), data).worstStudywam.map((r) => r.scenarioId), ["c", "b", "a"]);
});

test("call metadata aggregates usage by model and role and rejects duplicate call identifiers", () => {
  const calls: RecordedCall[] = [{ id: "student:1", request: { role: "student", messages: [], json: true, maxTokens: 100 }, response: { content: "{}", model: "fixture-student", finishReason: "stop", usage: { input: 30, output: 20 }, ms: 0 } }, { id: "grade:1", request: { role: "grader", messages: [], json: true, maxTokens: 100 }, response: { content: "{}", model: "fixture-grader", finishReason: "stop", usage: { input: 100, output: 40 }, ms: 0 } }];
  assert.deepEqual(buildReport(manifest(), pair(), calls).recording, { callCount: 2, models: ["fixture-grader", "fixture-student"], modelsByRole: { teacher: [], student: ["fixture-student"], grader: ["fixture-grader"] }, inputTokens: 130, outputTokens: 60, byRole: { teacher: 0, student: 1, grader: 1 } });
  assert.throws(() => buildReport(manifest(), pair(), [calls[0], calls[0]]), /duplicate recorded call/);
  assert.throws(() => buildReport(manifest(), pair(), [{ ...calls[0], response: { ...calls[0].response, usage: { input: -1, output: 0 } } }]), /Invalid/);
});

test("building a report leaves caller-owned manifest, results and ordering untouched", () => {
  const config = manifest();
  const data = pair().reverse();
  const original = JSON.stringify({ config, data });
  const report = buildReport(config, data);
  report.manifest.scenarios[0].problem = "changed";
  report.results[0].transcript[0].teacher = "changed";
  assert.equal(JSON.stringify({ config, data }), original);
});

test("run comparison reports transfer and paired-win deltas with fixture warnings", () => {
  const before = buildReport(manifest(), pair(scenario(), false));
  const after = buildReport({ ...manifest(), revision: "new", root: "/workspace/other-worktree", label: "after" }, pair());
  const comparison = compareReports(before, after);
  assert.equal(comparison.summary.overall.delta.studywam.transfer, 1);
  assert.equal(comparison.summary.overall.delta.baseline.transfer, -1);
  assert.equal(comparison.summary.overall.delta.pairedTransfer, 2);
  assert.equal(comparison.fixtureOnly, true);
  assert.ok(markdownComparison(comparison, "en").includes(copyFor(learningEvalCopy, "en").fixtureComparisonWarning));
  assert.ok(markdownComparison(comparison, "zh").includes(copyFor(learningEvalCopy, "zh").comparisonTitle));
});

test("run comparison rebuilds summary from results rather than trusting forged cached metrics", () => {
  const before = buildReport(manifest(), pair(scenario(), false));
  const after = buildReport(manifest(), pair());
  after.summary.overall.studywam.transfer.rate = 0;
  after.summary.overall.paired.wins = 0;
  const comparison = compareReports(before, after);
  assert.equal(comparison.summary.overall.after.studywam.transfer.rate, 1);
  assert.equal(comparison.summary.overall.after.paired.wins, 1);
});

test("run comparison rejects altered answers, transfer questions, levels, repetitions and rounds", () => {
  const before = buildReport(manifest(), pair());
  const changedScenario = { ...scenario(), answer: "x = 9" };
  assert.throws(() => compareReports(before, buildReport(manifest([changedScenario]), pair(changedScenario))), /identical scenarios/);
  const changedTransfer = { ...scenario(), transfer: { ...scenario().transfer, answer: "different answer" } };
  assert.throws(() => compareReports(before, buildReport(manifest([changedTransfer]), pair(changedTransfer))), /identical scenarios/);
  assert.throws(() => compareReports(before, buildReport(manifest([scenario()], ["medium"]), pair(scenario(), true, "medium"))), /identical scenarios/);
  assert.throws(() => compareReports(before, buildReport({ ...manifest(), maxRounds: 7 }, pair())), /identical scenarios/);
  assert.throws(() => compareReports(before, buildReport(manifest([scenario()], ["weak"], 2), [...pair(), ...pair(scenario(), true, "weak", 2)])), /identical scenarios/);
  const changedRubric = structuredClone(before);
  (changedRubric.manifest as unknown as Record<string, unknown>).rubricVersion = "2.0";
  assert.throws(() => compareReports(before, changedRubric), /rubric version/);
});

test("run comparison rejects incomplete result intersections and lists missing keys", () => {
  const before = buildReport(manifest(), pair());
  const incomplete = buildReport(manifest(), [result()]);
  assert.throws(() => compareReports(before, incomplete), /complete paired results; missing before=\[\]; missing after=.*baseline/);
});

test("scenario and level ordering do not block otherwise identical comparisons", () => {
  const a = scenario("a");
  const b = scenario("b");
  const data = [...pair(a, true, "weak"), ...pair(b, false, "weak"), ...pair(a, true, "medium"), ...pair(b, false, "medium")];
  const before = buildReport(manifest([a, b], ["weak", "medium"]), data);
  const after = buildReport(manifest([b, a], ["medium", "weak"]), [...data].reverse());
  assert.equal(compareReports(before, after).summary.overall.delta.pairedTransfer, 0);
});

function modelCalls(student = "student-a", grader = "grader-a", teacher = "teacher-a"): RecordedCall[] {
  return (["teacher", "student", "grader"] as const).map((role, index) => ({ id: `${role}:1`, request: { role, messages: [], json: true, maxTokens: 100 }, response: { content: "fixture response", model: [teacher, student, grader][index], finishReason: "stop", usage: { input: 10, output: 10 }, ms: 0 } }));
}

test("comparison preserves model identity and rejects changed student or grading models", () => {
  const before = buildReport(manifest(), pair(), modelCalls());
  const matching = buildReport(manifest(), pair(), modelCalls());
  const comparison = compareReports(before, matching);
  assert.deepEqual(comparison.before.modelsByRole, { teacher: ["teacher-a"], student: ["student-a"], grader: ["grader-a"] });
  assert.equal(comparison.teacherModelsChanged, false);
  assert.throws(() => compareReports(before, buildReport(manifest(), pair(), modelCalls("student-b"))), /identical student and grader models/);
  assert.throws(() => compareReports(before, buildReport(manifest(), pair(), modelCalls("student-a", "grader-b"))), /identical student and grader models/);
});

test("comparison refuses missing model metadata or model configuration available only on one side", () => {
  const before = buildReport(manifest(), pair(), modelCalls());
  assert.throws(() => compareReports(before, buildReport(manifest(), pair())), /missing model configuration on one side/);
  const omitted = structuredClone(before);
  delete (omitted.recording as unknown as Record<string, unknown>).modelsByRole;
  assert.throws(() => compareReports(before, omitted), /missing role-specific model metadata/);
  const invalid = structuredClone(before);
  invalid.recording.modelsByRole.student = [""];
  assert.throws(() => compareReports(before, invalid), /Invalid recorded model metadata/);
});

test("teacher model changes are explicit and cannot be attributed solely to prompts", () => {
  const before = buildReport(manifest(), pair(), modelCalls());
  const after = buildReport(manifest(), pair(), modelCalls("student-a", "grader-a", "teacher-b"));
  const comparison = compareReports(before, after);
  assert.equal(comparison.teacherModelsChanged, true);
  assert.deepEqual(comparison.after.modelsByRole.teacher, ["teacher-b"]);
  const markdown = markdownComparison(comparison, "en");
  assert.ok(markdown.includes(copyFor(learningEvalCopy, "en").teacherModelsChanged));
  assert.ok(markdown.includes("teacher-a"));
  assert.ok(markdown.includes("teacher-b"));
});
