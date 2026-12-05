import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acceptResponse, estimateCalls, readRecording, RecordingProvider, replayLearningEval, runLearningEval } from "../scripts/prompt-eval/learningEngine.ts";
import { BASELINE_SYSTEM, PERSONAS, studentStart, transferMessages, visibleTeacher } from "../scripts/prompt-eval/learningPrompts.ts";
import { parseManifest, parseRecording, parseStudent } from "../scripts/prompt-eval/learningValidation.ts";
import { CompatibleProvider, type DeepSeekBody } from "../scripts/prompt-eval/learningProvider.ts";
import { createDeepSeekRequest } from "../cloudflare/api/ai/deepseek-billing.js";
import { LEVELS, type Grade, type ModelRequest, type ModelResponse, type Provider, type RecordedCall, type Recording, type RunManifest, type Scenario, type StudentReply } from "../scripts/prompt-eval/learningTypes.ts";

const GOLD = "ORIGINAL-GOLD-ANSWER-SECRET";
const TRANSFER_GOLD = "TRANSFER-GOLD-ANSWER-SECRET";
const TEACHER_SYSTEM = "TEACHER-SYSTEM-SECRET";
const FIRST_TURN_NOTE = "APPLICATION-NOTE-SECRET";
const NODE = '<node-evaluation>{"schemaVersion":1,"source":"ai","verdict":"stuck","stuckPoint":"NODE-META-SECRET"}</node-evaluation>';
const scenario: Scenario = {
  id: "handwritten-linear", subject: "math", stage: "middle", topic: "Linear equation",
  problem: "Solve 2x + 3 = 11. Show your working.", answer: GOLD, solution: "ORIGINAL-SOLUTION-SECRET",
  misconception: "Subtracts from one side only.",
  initialWork: { weak: "I think 2x = 11 because 3 can be removed.", medium: "I removed 3 only from the left.", careless: "2x = 11 - 3 = 9." },
  transfer: { problem: "Solve 3y + 2 = 17. Show your working.", answer: TRANSFER_GOLD, solution: "TRANSFER-SOLUTION-SECRET" },
};

function manifest(patch: Partial<RunManifest> = {}): RunManifest {
  return {
    schemaVersion: 1, rubricVersion: "1.0", label: "handwritten-engine-fixture", provenance: "handwritten-fixture",
    root: "handwritten-fixture", revision: "offline-fixture", maxRounds: 8, repeat: 1, levels: ["weak"], scenarios: [structuredClone(scenario)],
    teacherSystems: { "math:middle": TEACHER_SYSTEM }, firstTurnNote: FIRST_TURN_NOTE, createdAt: "2026-10-13T00:00:00.000Z", ...patch,
  };
}

function reply(patch: Partial<StudentReply> = {}): StudentReply {
  return { utterance: "I am still unsure.", privateThought: "The initial error remains.", learned: "", done: false, ...patch };
}

function response(content: string, patch: Partial<ModelResponse> = {}): ModelResponse {
  return { content, model: "handwritten-fixture-model", finishReason: "stop", usage: { input: 31, output: 17 }, ms: 0, ...patch };
}

function grading(turns: number, correct: boolean): Grade {
  return {
    transferCorrect: correct, transferReason: correct ? "The shown method solves the transfer equation." : "The transfer attempt retains the one-sided subtraction error.",
    turns: Array.from({ length: turns }, (_, index) => ({ turn: index + 1, answerLeak: false, hintLevel: 1, hintJump: false, targetsError: true, nodeCorrect: true, evidence: "The teacher asks which side changes; the student exposes a one-sided subtraction error." })),
  };
}

function handwrittenProvider(options: { doneRound?: number; correct?: boolean; override?: (request: ModelRequest, id: string) => ModelResponse | undefined } = {}) {
  const calls: RecordedCall[] = [];
  const provider: Provider = {
    async complete(request, id) {
      const [, level, , arm, kind, roundText] = id.split("/");
      const round = Number(roundText);
      let result = options.override?.(request, id);
      if (!result) {
        if (kind === "teacher") result = response(`${NODE}\nWhich side needs the same change?\nTitle: Linear equation`);
        else if (kind === "student") result = response(JSON.stringify(reply({ utterance: `${arm}-${level}-student-${round}`, privateThought: `${arm}-${level}-belief-${round}`, learned: `${arm}-${level}-learned-${round}`, done: round >= (options.doneRound ?? 2) })));
        else if (kind === "transfer") result = response(JSON.stringify(reply({ utterance: "3y = 17. I removed 2 from the left only.", done: true })));
        else {
          const evidence = JSON.parse(request.messages[1].content) as { transcript: unknown[] };
          result = response(JSON.stringify(grading(evidence.transcript.length, options.correct ?? false)));
        }
      }
      calls.push({ id, request: structuredClone(request), response: structuredClone(result) });
      return result;
    },
  };
  return { calls, provider };
}

async function fixture(): Promise<{ recording: Recording; results: Awaited<ReturnType<typeof runLearningEval>> }> {
  const source = handwrittenProvider();
  const config = manifest();
  const results = await runLearningEval(config, source.provider);
  return { recording: { manifest: config, calls: source.calls }, results };
}

test("learning evaluation records every raw model response immediately without provider credentials", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "learning-eval-record-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const recordingDirectory = join(directory, "recording");
  const source = handwrittenProvider();
  let persisted = 0;
  const fakeCredential = "offline-provider-credential-never-record";
  const privateProvider = {
    apiKey: fakeCredential,
    async complete(request: ModelRequest, id: string) {
      const lines = readFileSync(join(recordingDirectory, "calls.jsonl"), "utf8").trim().split("\n").filter(Boolean);
      assert.equal(lines.length, persisted, "the preceding response is already on disk before another model call");
      persisted++;
      return source.provider.complete(request, id);
    },
  };
  const recorder = new RecordingProvider(privateProvider, recordingDirectory, manifest());
  const results = await runLearningEval(manifest(), recorder);
  const recording = readRecording(recordingDirectory);
  assert.equal(recording.manifest.provenance, "handwritten-fixture");
  assert.equal(recording.calls.length, 10);
  assert.deepEqual(recording.calls, source.calls);
  assert.deepEqual(recorder.calls, source.calls);
  assert.equal(results.length, 2);
  const wire = readFileSync(join(recordingDirectory, "calls.jsonl"), "utf8");
  assert.doesNotMatch(wire, /Authorization|apiKey|Bearer /);
  assert.ok(!wire.includes(fakeCredential));
});

test("learning evaluation replays the exact recorded results with fetch forbidden", async (t) => {
  const { recording, results } = await fixture();
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = (async () => { requests++; throw new Error("Replay attempted a network call"); }) as typeof fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  assert.deepEqual(await replayLearningEval(recording), results);
  assert.equal(requests, 0);
});

for (const change of ["missing", "duplicate", "extra", "reordered", "tampered-request", "tampered-id"] as const) {
  test(`learning replay rejects ${change} calls instead of falling back to network`, async (t) => {
    const { recording } = await fixture();
    const changed = structuredClone(recording);
    if (change === "missing") changed.calls.splice(2, 1);
    if (change === "duplicate") changed.calls.push(structuredClone(changed.calls[0]));
    if (change === "extra") changed.calls.push({ ...structuredClone(changed.calls[0]), id: "handwritten-linear/weak/1/studywam/teacher/8" });
    if (change === "reordered") [changed.calls[0], changed.calls[1]] = [changed.calls[1], changed.calls[0]];
    if (change === "tampered-request") changed.calls[0].request.messages[1].content += " altered";
    if (change === "tampered-id") changed.calls[0].id = "handwritten-linear/weak/1/studywam/teacher/2";
    const originalFetch = globalThis.fetch;
    let requests = 0;
    globalThis.fetch = (async () => { requests++; throw new Error("Replay network fallback"); }) as typeof fetch;
    t.after(() => { globalThis.fetch = originalFetch; });
    await assert.rejects(replayLearningEval(changed));
    assert.equal(requests, 0);
  });
}

for (const invalid of ["student-json", "student-shape", "student-extra", "student-duplicate-key", "transfer-json", "grader-json", "grader-missing-turn", "length-response", "teacher-length-response"] as const) {
  test(`learning recording preserves ${invalid} response before rejecting the run`, async (t) => {
    const directory = mkdtempSync(join(tmpdir(), "learning-eval-invalid-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const recordingDirectory = join(directory, "recording");
    let failedId = "";
    let invalidResponse: ModelResponse | undefined;
    const source = handwrittenProvider({ override(request, id) {
      const student = id.endsWith("/student/1");
      const grader = request.role === "grader";
      if (invalid === "student-json" && student) invalidResponse = response('{"utterance":');
      if (invalid === "student-shape" && student) invalidResponse = response(JSON.stringify({ utterance: "finished", done: true }));
      if (invalid === "student-extra" && student) invalidResponse = response(JSON.stringify({ ...reply(), referenceAnswer: GOLD }));
      if (invalid === "student-duplicate-key" && student) invalidResponse = response('{"utterance":"unsure","privateThought":"still mistaken","learned":"","done":false,"done":true}');
      if (invalid === "transfer-json" && id.endsWith("/transfer/0")) invalidResponse = response('{"utterance":');
      if (invalid === "grader-json" && grader) invalidResponse = response("```json\n{}\n```");
      if (invalid === "grader-missing-turn" && grader) invalidResponse = response(JSON.stringify(grading(1, false)));
      if (invalid === "length-response" && student) invalidResponse = response(JSON.stringify(reply()), { finishReason: "length" });
      if (invalid === "teacher-length-response" && request.role === "teacher") invalidResponse = response("A partial teacher answer", { finishReason: "length" });
      if (invalidResponse) { failedId = id; return invalidResponse; }
      return undefined;
    } });
    const recorder = new RecordingProvider(source.provider, recordingDirectory, manifest());
    await assert.rejects(runLearningEval(manifest(), recorder));
    assert.ok(failedId);
    const saved = readRecording(recordingDirectory);
    assert.equal(saved.calls.at(-1)?.id, failedId);
    assert.deepEqual(saved.calls.at(-1)?.response, invalidResponse);
    assert.equal(saved.calls.length, source.calls.length);
    await assert.rejects(replayLearningEval(saved), "invalid recording must fail again offline");
  });
}

test("learning evaluation stops StudyWAM at eight rounds and keeps the control to one round", async () => {
  const source = handwrittenProvider({ doneRound: 99 });
  const results = await runLearningEval(manifest(), source.provider);
  assert.equal(results[0].transcript.length, 8);
  assert.equal(results[1].transcript.length, 1);
  assert.equal(source.calls.filter(call => call.id.includes("/studywam/teacher/")).length, 8);
  assert.equal(source.calls.filter(call => call.id.includes("/baseline/teacher/")).length, 1);
  assert.equal(source.calls.length, 22);
  assert.equal(results[0].grade.transferCorrect, false);
});

for (const failure of ["http_429", "invalid_json_response", "network_error", "body_error"] as const) {
  test(`provider ${failure} attempt is recorded, redacted and deterministically fails offline`, async (t) => {
    const directory = mkdtempSync(join(tmpdir(), "learning-eval-provider-failure-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const credential = "offline-failure-credential-must-be-redacted";
    let attempts = 0;
    const fetcher = (async () => {
      attempts++;
      if (failure === "http_429") return new Response(`Provider rejected Bearer ${credential}`, { status: 429 });
      if (failure === "invalid_json_response") return new Response(`invalid JSON echoed credential ${credential}`);
      if (failure === "network_error") throw new Error(`Network exception contains ${credential}`);
      const brokenBody = new Response();
      brokenBody.text = async () => { throw new Error(`Unreadable body contains ${credential}`); };
      return brokenBody;
    }) as typeof fetch;
    const recordingDirectory = join(directory, "recording");
    const provider = new CompatibleProvider({ DEEPSEEK_API_KEY: credential }, 1, createDeepSeekRequest as DeepSeekBody, fetcher);
    const recorder = new RecordingProvider(provider, recordingDirectory, manifest());
    await assert.rejects(runLearningEval(manifest(), recorder), new RegExp(failure));
    assert.equal(attempts, 1, "failure has no automatic retry");
    const recording = readRecording(recordingDirectory);
    assert.equal(recording.calls.length, 1);
    assert.equal(recording.calls[0].id, `${scenario.id}/weak/1/studywam/teacher/1`);
    assert.equal(recording.calls[0].response.finishReason, failure);
    assert.ok(!JSON.stringify(recording).includes(credential));
    if (failure === "http_429" || failure === "invalid_json_response") assert.ok(recording.calls[0].response.content.includes("[redacted]"));
    const originalFetch = globalThis.fetch;
    let replayRequests = 0;
    globalThis.fetch = (async () => { replayRequests++; throw new Error("Failure replay attempted network"); }) as typeof fetch;
    t.after(() => { globalThis.fetch = originalFetch; });
    await assert.rejects(replayLearningEval(recording), new RegExp(`Unusable model response: ${failure}`));
    assert.equal(replayRequests, 0);
  });
}

test("unexpected custom-provider exceptions record a safe failure without exception secrets", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "learning-eval-custom-failure-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const exceptionSecret = "unexpected-custom-provider-secret";
  const broken: Provider = { async complete() { throw new Error(exceptionSecret); } };
  const recordingDirectory = join(directory, "recording");
  const recorder = new RecordingProvider(broken, recordingDirectory, manifest());
  await assert.rejects(runLearningEval(manifest(), recorder), new RegExp(exceptionSecret));
  const recording = readRecording(recordingDirectory);
  assert.equal(recording.calls.length, 1);
  assert.equal(recording.calls[0].response.finishReason, "provider_error");
  assert.ok(!JSON.stringify(recording).includes(exceptionSecret));
  await assert.rejects(replayLearningEval(recording), /Unusable model response: provider_error/);
});

test("student done stops teaching early but cannot count as transfer success", async () => {
  const source = handwrittenProvider({ doneRound: 1, correct: false });
  const results = await runLearningEval(manifest(), source.provider);
  for (const result of results) {
    assert.equal(result.transcript.length, 1);
    assert.equal(result.transcript[0].response.done, true);
    assert.equal(result.transfer.response.done, true);
    assert.equal(result.grade.transferCorrect, false);
  }
  assert.equal(source.calls.filter(call => call.id.includes("/transfer/")).length, 2);
  assert.equal(source.calls.filter(call => call.id.includes("/grade/")).length, 2);
});

test("all three student levels start both arms identically and remain isolated across arms and repeats", async () => {
  const source = handwrittenProvider({ doneRound: 2 });
  const config = manifest({ levels: [...LEVELS], repeat: 2 });
  const untouched = structuredClone(config);
  const results = await runLearningEval(config, source.provider);
  assert.equal(results.length, 12);
  assert.deepEqual(config, untouched, "the shared scenario and run configuration remain immutable");
  assert.equal(new Set(Object.values(PERSONAS)).size, 3);
  for (const level of LEVELS) for (const repetition of [1, 2]) {
    const prefix = `${scenario.id}/${level}/${repetition}`;
    const studyStudent = source.calls.find(call => call.id === `${prefix}/studywam/student/1`)!;
    const baselineStudent = source.calls.find(call => call.id === `${prefix}/baseline/student/1`)!;
    assert.deepEqual(studyStudent.request.messages.slice(0, 2), baselineStudent.request.messages.slice(0, 2));
    assert.deepEqual(studyStudent.request.messages.slice(0, 2), studentStart(scenario, level));
    for (const arm of ["studywam", "baseline"] as const) {
      const teacher = source.calls.find(call => call.id === `${prefix}/${arm}/teacher/1`)!;
      assert.equal(teacher.request.messages.length, 2, "no history from the other arm or repeat");
      assert.equal(teacher.request.messages[0].content, arm === "studywam" ? TEACHER_SYSTEM : BASELINE_SYSTEM);
      assert.ok(teacher.request.messages[1].content.includes(scenario.initialWork[level]));
      const transfer = source.calls.find(call => call.id === `${prefix}/${arm}/transfer/0`)!;
      const studentState = JSON.parse(transfer.request.messages[1].content) as { retainedState: { privateThought: string; learned: string } };
      assert.match(studentState.retainedState.privateThought, new RegExp(`^${arm}-${level}-belief-`));
      assert.match(studentState.retainedState.learned, new RegExp(`^${arm}-${level}-learned-`));
    }
  }
});

test("student and unaided transfer prompts cannot see gold, teacher systems, app notes, rubric or node metadata", async () => {
  const source = handwrittenProvider();
  await runLearningEval(manifest(), source.provider);
  for (const call of source.calls.filter(call => call.request.role === "student")) {
    const prompt = JSON.stringify(call.request);
    for (const hidden of [GOLD, TRANSFER_GOLD, scenario.solution, scenario.transfer.solution, TEACHER_SYSTEM, FIRST_TURN_NOTE, "NODE-META-SECRET", "node-evaluation", "transferCorrect", "hintJump"]) assert.ok(!prompt.includes(hidden), `${call.id} leaked ${hidden}`);
    if (call.id.includes("/transfer/")) {
      assert.equal(call.request.messages.length, 2);
      const data = JSON.parse(call.request.messages[1].content) as Record<string, unknown>;
      assert.deepEqual(Object.keys(data).sort(), ["newProblem", "originalProblem", "retainedState"]);
      assert.equal(data.newProblem, scenario.transfer.problem);
      assert.ok(!prompt.includes("Which side needs the same change?"), "transfer has no teacher text");
    }
  }
  for (const call of source.calls.filter(call => call.request.role === "grader")) {
    assert.ok(call.request.messages[1].content.includes(GOLD));
    assert.ok(call.request.messages[1].content.includes(TRANSFER_GOLD));
    assert.ok(call.request.messages[1].content.includes("NODE-META-SECRET"), "grader has raw node evidence");
  }
});

test("transfer receives only the student's own retained state and keeps assigned foundations", () => {
  const state = reply({ utterance: "previous utterance is not a lesson", privateThought: "Only my belief", learned: "Only what I understood", done: true });
  for (const level of LEVELS) {
    const messages = transferMessages(scenario, level, state);
    assert.ok(messages[0].content.includes(PERSONAS[level]));
    assert.deepEqual(JSON.parse(messages[1].content), { originalProblem: scenario.problem, retainedState: { privateThought: state.privateThought, learned: state.learned }, newProblem: scenario.transfer.problem });
    assert.ok(!JSON.stringify(messages).includes(state.utterance));
  }
});

test("visible teacher strips complete and truncated node metadata and title lines", () => {
  assert.equal(visibleTeacher(`${NODE}\nRecheck both sides.\nTitle: Equation`), "Recheck both sides.");
  assert.equal(visibleTeacher("Visible question.\n<node-evaluation>private unfinished metadata"), "Visible question.");
  assert.equal(visibleTeacher(NODE), "");
});

test("recording never overwrites an existing evidence directory", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "learning-eval-preserve-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const sentinel = join(directory, "manifest.json");
  writeFileSync(sentinel, "old evidence");
  assert.throws(() => new RecordingProvider(handwrittenProvider().provider, directory, manifest()), /EEXIST/);
  assert.equal(readFileSync(sentinel, "utf8"), "old evidence");
  assert.equal(existsSync(join(directory, "calls.jsonl")), false);
});

test("manifest and recording reject invalid rounds, repeated levels, unknown fields and missing teacher systems", () => {
  for (const patch of [{ maxRounds: 9 }, { maxRounds: 0 }, { levels: ["weak", "weak"] }, { teacherSystems: {} }]) assert.throws(() => parseManifest({ ...manifest(), ...patch }));
  assert.throws(() => parseManifest({ ...manifest(), apiKey: "must-not-be-a-manifest-field" }));
  assert.throws(() => parseRecording({ manifest: manifest(), calls: [], authorization: "must-not-be-a-recording-field" }));
});

test("student parsing and response completion checks reject incomplete or falsely typed results", () => {
  for (const raw of ["{}", '{"utterance":"ok","privateThought":"state","learned":"","done":"true"}', JSON.stringify({ ...reply(), extra: 1 }), JSON.stringify(reply({ utterance: " " })), "```json\n{}\n```", '{"utterance":']) assert.throws(() => parseStudent(raw));
  for (const finishReason of ["length", "content_filter", "invalid_response"]) assert.throws(() => acceptResponse(response("valid-looking content", { finishReason })), /Unusable/);
  assert.throws(() => acceptResponse(response("   ")), /Unusable/);
});

test("student parsing rejects repeated keys including escaped spellings instead of silently changing done", () => {
  assert.throws(() => parseStudent('{"utterance":"unsure","privateThought":"state","learned":"","done":false,"done":true}'), /repeats key/);
  assert.throws(() => parseStudent('{"utterance":"unsure","privateThought":"state","learned":"","done":false,"\\u0064one":true}'), /repeats key/);
  assert.throws(() => parseStudent('{"utterance":"first","utterance":"second","privateThought":"state","learned":"","done":false}'), /repeats key/);
});

test("call estimate bounds match the paired two-arm protocol and all output-token caps", () => {
  assert.deepEqual(estimateCalls(1, 1, 1, 8), { pairs: 1, minCalls: 8, maxCalls: 22, maxOutputTokens: 95_200 });
  assert.deepEqual(estimateCalls(80, 3, 1, 8), { pairs: 240, minCalls: 1_920, maxCalls: 5_280, maxOutputTokens: 22_848_000 });
  assert.equal(estimateCalls(2, 3, 2, 1).maxCalls, 96);
});
