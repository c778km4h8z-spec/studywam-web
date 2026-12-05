import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parseSolveReply } from "../../shared/solveReply.ts";
import { requestContentFor } from "../../src/solve/evaluationMarker.ts";
import { ProviderAttemptError } from "./learningProvider.ts";
import { parseGrade } from "./learningScoring.ts";
import { parseManifest, parseRecording, parseStudent } from "./learningValidation.ts";
import { BASELINE_SYSTEM, graderMessages, studentStart, transferMessages, visibleTeacher } from "./learningPrompts.ts";
import type { Arm, Level, Message, ModelRequest, ModelResponse, Provider, RecordedCall, Recording, Result, RunManifest, Scenario, StudentReply, TranscriptTurn } from "./learningTypes.ts";

export function acceptResponse(response: ModelResponse): ModelResponse {
  if (response.finishReason !== "stop" || !response.content.trim()) throw new Error(`Unusable model response: ${response.finishReason}`);
  return response;
}

export class RecordingProvider implements Provider {
  readonly calls: RecordedCall[] = [];
  private inner: Provider;
  private directory: string;
  constructor(inner: Provider, directory: string, manifest: RunManifest) {
    this.inner = inner;
    this.directory = directory;
    // A new directory is required: never silently destroy an earlier paid recording.
    mkdirSync(directory, { recursive: false });
    writeFileSync(join(directory, "manifest.json"), JSON.stringify(parseManifest(manifest), null, 2));
    writeFileSync(join(directory, "calls.jsonl"), "", { flag: "wx" });
  }
  async complete(request: ModelRequest, id: string) {
    let response;
    try { response = await this.inner.complete(request, id); }
    catch (error) {
      response = error instanceof ProviderAttemptError ? error.recordedResponse : { content: "Provider failed before returning a usable response", model: "unavailable", finishReason: "provider_error", usage: { input: 0, output: 0 }, ms: 0 };
      this.save(request, id, response);
      throw error;
    }
    this.save(request, id, response);
    return response;
  }
  private save(request: ModelRequest, id: string, response: ModelResponse) {
    const call = { id, request: structuredClone(request), response };
    this.calls.push(call);
    appendFileSync(join(this.directory, "calls.jsonl"), `${JSON.stringify(call)}\n`);
    // Store even malformed/truncated responses before the engine rejects them.
  }
}

export class ReplayProvider implements Provider {
  private cursor = 0;
  readonly recording: Recording;
  constructor(recording: Recording) { this.recording = parseRecording(recording); }
  async complete(request: ModelRequest, id: string) {
    const call = this.recording.calls[this.cursor];
    if (!call || call.id !== id || !isDeepStrictEqual(call.request, request)) throw new Error(`Replay mismatch at ${id}; no network fallback`);
    this.cursor++;
    return structuredClone(call.response);
  }
  assertConsumed() {
    if (this.cursor !== this.recording.calls.length) throw new Error("Unconsumed replay responses");
  }
}

export function readRecording(directory: string): Recording {
  const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
  const calls = readFileSync(join(directory, "calls.jsonl"), "utf8").split("\n").filter(line => line.trim()).map(line => JSON.parse(line));
  return parseRecording({ manifest, calls });
}

async function runArm(manifest: RunManifest, provider: Provider, scenario: Scenario, level: Level, repeat: number, arm: Arm): Promise<Result> {
  const prefix = `${scenario.id}/${level}/${repeat}/${arm}`;
  const teacherHistory: Message[] = [{ role: "system", content: arm === "studywam" ? manifest.teacherSystems[`${scenario.subject}:${scenario.stage}`] : BASELINE_SYSTEM }];
  const studentHistory = studentStart(scenario, level);
  let state: StudentReply = { utterance: scenario.initialWork[level], privateThought: scenario.initialWork[level], learned: "", done: false };
  const transcript: TranscriptTurn[] = [];
  const limit = arm === "baseline" ? 1 : manifest.maxRounds;
  for (let round = 1; round <= limit; round++) {
    teacherHistory.push({ role: "user", content: round === 1 ? `${scenario.problem}\n\n${state.utterance}${arm === "studywam" ? `\n\n${manifest.firstTurnNote}` : ""}` : state.utterance });
    const teacher = acceptResponse(await provider.complete({ role: "teacher", messages: structuredClone(teacherHistory), json: false, maxTokens: 8_000 }, `${prefix}/teacher/${round}`));
    const shown = visibleTeacher(teacher.content);
    if (!shown) throw new Error(`Empty visible teacher response: ${prefix}/${round}`);
    const precedingState = state;
    // Keep node markers in teacher history like the existing production client.
    const evaluation = parseSolveReply(teacher.content, `${prefix}-${round}`).evaluation;
    teacherHistory.push({ role: "assistant", content: String(requestContentFor({ role: "assistant", apiContent: shown, evaluation })) });
    studentHistory.push({ role: "user", content: JSON.stringify({ teacherReply: shown }) });
    const student = acceptResponse(await provider.complete({ role: "student", messages: structuredClone(studentHistory), json: true, maxTokens: 1_200 }, `${prefix}/student/${round}`));
    state = parseStudent(student.content);
    transcript.push({ student: precedingState.utterance, teacher: teacher.content, thought: precedingState.privateThought, learned: precedingState.learned, response: state });
    studentHistory.push({ role: "assistant", content: student.content });
    if (state.done) break;
  }
  const transferReply = acceptResponse(await provider.complete({ role: "student", messages: transferMessages(scenario, level, state), json: true, maxTokens: 1_200 }, `${prefix}/transfer/0`));
  const transfer = parseStudent(transferReply.content);
  const gradeReply = acceptResponse(await provider.complete({ role: "grader", messages: graderMessages(scenario, transcript, transfer), json: true, maxTokens: 5_000 }, `${prefix}/grade/0`));
  return { scenarioId: scenario.id, subject: scenario.subject, level, arm, repeat, transcript, transfer: { problem: scenario.transfer.problem, response: transfer }, grade: parseGrade(gradeReply.content, transcript.length) };
}

export async function runLearningEval(manifest: RunManifest, provider: Provider, onResult?: (result: Result) => void): Promise<Result[]> {
  parseManifest(manifest);
  const results: Result[] = [];
  for (const scenario of manifest.scenarios) for (const level of manifest.levels) for (let repeat = 1; repeat <= manifest.repeat; repeat++) {
    for (const arm of ["studywam", "baseline"] as const) {
      const result = await runArm(manifest, provider, scenario, level, repeat, arm);
      results.push(result);
      onResult?.(result);
    }
  }
  return results;
}

export async function replayLearningEval(recording: Recording) {
  const replay = new ReplayProvider(recording);
  const results = await runLearningEval(replay.recording.manifest, replay);
  replay.assertConsumed();
  return results;
}

export function estimateCalls(scenarios: number, levels: number, repeat: number, maxRounds: number) {
  const pairs = scenarios * levels * repeat;
  // Each arm: teacher+student each round, one unaided transfer, one grading call.
  return { pairs, minCalls: pairs * 8, maxCalls: pairs * (2 * maxRounds + 6), maxOutputTokens: pairs * ((maxRounds + 1) * 8_000 + (maxRounds + 3) * 1_200 + 10_000) };
}
