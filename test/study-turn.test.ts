// shared/studyTurn.ts 的单元测试（docs/HARNESS_PLAN.md 第 2 批）。
// 解析结果必须与原来逐处手写的校验完全一致；四种投递方式的端到端一致性见 study-turn-matrix.test.ts。
import test from "node:test";
import assert from "node:assert/strict";
import { buildStudyTurnBody, parseStudyTurnRequest, STUDY_TURN_BODY_FIELDS, type StudyTurnEntry } from "../shared/studyTurn.ts";
import { canonicalRequestValue } from "../cloudflare/api/ai/study-request.js";
import { CHAT_SUBJECT_KEYS, STUDY_MODE_KEYS, STUDY_REQUEST_PHASE_KEYS } from "../cloudflare/compat/_lib/study-prompts.js";

const entry: StudyTurnEntry = {
  subjects: CHAT_SUBJECT_KEYS,
  modes: STUDY_MODE_KEYS,
  phases: STUDY_REQUEST_PHASE_KEYS,
  movedModes: { batch_check: { status: 409, reason: "batch_check_async_required", copyKey: "batchCheckMoved" } },
};
const minimal = { subject: "math", mode: "solve", messages: [{ role: "user", content: "x+1" }] };

test("a minimal turn gets the documented defaults and ignores unknown fields", () => {
  const parsed = parseStudyTurnRequest({ ...minimal, system: "override", max_tokens: 9, temperature: 2 }, entry);
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.turn, {
    subject: "math", mode: "solve", modelKey: "default", phase: "default", messages: minimal.messages,
    wantsStream: false, wantsDurable: false, diagramForbid: [], diagramForbidInvalid: false, requestKey: undefined,
  });
});

test("whitelisted values are trimmed and lower-cased like canonicalRequestValue", () => {
  const parsed = parseStudyTurnRequest({ ...minimal, subject: " MATH ", mode: "Solve", phase: " Question_Extraction", modelKey: "DEFAULT" }, entry);
  assert.ok(parsed.ok);
  assert.equal(parsed.turn.subject, "math");
  assert.equal(parsed.turn.mode, "solve");
  assert.equal(parsed.turn.phase, "question_extraction");
  assert.equal(parsed.turn.modelKey, "default");
});

test("optional switches are carried only when the client sent them", () => {
  const parsed = parseStudyTurnRequest({ ...minimal, thinking: false, memoryTools: false, stream: true, requestKey: "key-1" }, entry);
  assert.ok(parsed.ok);
  assert.equal(parsed.turn.thinking, false);
  assert.equal(parsed.turn.memoryTools, false);
  assert.equal(parsed.turn.wantsStream, true);
  assert.equal(parsed.turn.requestKey, "key-1");
  const truthy = parseStudyTurnRequest({ ...minimal, stream: "true" }, entry);
  assert.ok(truthy.ok);
  assert.equal(truthy.turn.wantsStream, false, "only a literal true asks for streaming");
  const absent = parseStudyTurnRequest(minimal, entry);
  assert.ok(absent.ok);
  assert.equal(Object.hasOwn(absent.turn, "thinking"), false);
  assert.equal(Object.hasOwn(absent.turn, "memoryTools"), false);
});

test("forbid lists are normalized, and an invalid list is reported without failing the turn", () => {
  const valid = parseStudyTurnRequest({ ...minimal, diagramForbid: [" (1, 2) "] }, entry);
  assert.ok(valid.ok);
  assert.deepEqual(valid.turn.diagramForbid, ["(1, 2)"]);
  assert.equal(valid.turn.diagramForbidInvalid, false);
  for (const diagramForbid of [null, ["answer", 1], [" "], ["x".repeat(41)], Array(13).fill("answer")]) {
    const parsed = parseStudyTurnRequest({ ...minimal, diagramForbid }, entry);
    assert.ok(parsed.ok, JSON.stringify(diagramForbid));
    assert.deepEqual(parsed.turn.diagramForbid, []);
    assert.equal(parsed.turn.diagramForbidInvalid, true);
  }
});

test("invalid turns fail with the original status, reason and copy key", () => {
  const cases: Array<[unknown, number, string, string | undefined, string | undefined]> = [
    [null, 400, "invalid_request", "badRequest", undefined],
    [[], 400, "invalid_request", "badRequest", undefined],
    ["text", 400, "invalid_request", "badRequest", undefined],
    [{ ...minimal, memoryTools: "no" }, 400, "invalid_memory_tools", "badMemoryParam", undefined],
    [{ ...minimal, thinking: 1 }, 400, "invalid_thinking", "badThinkingParam", undefined],
    [{ ...minimal, subject: "astrology" }, 400, "invalid_subject", undefined, "subject"],
    [{ ...minimal, mode: 3 }, 400, "invalid_mode", undefined, "mode"],
    [{ ...minimal, phase: "later" }, 400, "invalid_phase", undefined, "phase"],
    [{ ...minimal, mode: "explain", phase: "question_extraction" }, 400, "invalid_phase", "badStage", undefined],
    [{ ...minimal, mode: "batch_check" }, 409, "batch_check_async_required", "batchCheckMoved", undefined],
    [{ ...minimal, modelKey: "gpt" }, 400, "invalid_model_key", undefined, "model_key"],
  ];
  for (const [raw, status, reason, copyKey, field] of cases) {
    const parsed = parseStudyTurnRequest(raw, entry);
    assert.equal(parsed.ok, false, JSON.stringify(raw));
    if (parsed.ok) continue;
    assert.equal(parsed.status, status, reason);
    assert.equal(parsed.reason, reason);
    assert.equal(parsed.copyKey, copyKey, reason);
    assert.equal(parsed.field?.name, field, reason);
  }
});

test("field failures agree with canonicalRequestValue so the server keeps its original message", () => {
  for (const [name, value, allowed] of [
    ["subject", "astrology", CHAT_SUBJECT_KEYS], ["mode", null, STUDY_MODE_KEYS], ["phase", "", STUDY_REQUEST_PHASE_KEYS],
  ] as const) {
    const parsed = parseStudyTurnRequest({ ...minimal, [name]: value }, entry);
    assert.equal(parsed.ok, false);
    if (parsed.ok) continue;
    assert.deepEqual(parsed.field, { name, value, allowed });
    assert.throws(() => canonicalRequestValue(parsed.field!.value, parsed.field!.allowed, parsed.field!.name),
      (error: any) => error.statusCode === 400 && error.reason === parsed.reason);
  }
});

test("with several invalid fields the first one in the documented order is reported", () => {
  const order = [
    ["memoryTools", "no", "invalid_memory_tools"],
    ["thinking", "yes", "invalid_thinking"],
    ["subject", "astrology", "invalid_subject"],
    ["mode", "dream", "invalid_mode"],
    ["phase", "later", "invalid_phase"],
    ["modelKey", "gpt", "invalid_model_key"],
  ] as const;
  for (let index = 0; index < order.length; index++) {
    const raw: Record<string, unknown> = { ...minimal };
    for (const [key, value] of order.slice(index)) raw[key] = value;
    const parsed = parseStudyTurnRequest(raw, entry);
    assert.equal(parsed.ok, false);
    if (!parsed.ok) assert.equal(parsed.reason, order[index][2]);
  }
});

test("an entry without moved modes rejects them as invalid instead of redirecting", () => {
  const parsed = parseStudyTurnRequest({ ...minimal, mode: "batch_check" }, { subjects: CHAT_SUBJECT_KEYS, modes: ["solve", "explain", "chat"], phases: STUDY_REQUEST_PHASE_KEYS });
  assert.equal(parsed.ok, false);
  if (!parsed.ok) assert.deepEqual([parsed.status, parsed.reason], [400, "invalid_mode"]);
});

test("the client body keeps the original key order and optional rules", () => {
  const input = { subject: "math", mode: "solve", messages: minimal.messages, modelKey: "default", thinking: true, memoryTools: false, diagramForbid: ["(1, 2)"] };
  assert.deepEqual(Object.keys(buildStudyTurnBody(input, { requestKey: "key-1", stream: true })),
    ["subject", "mode", "messages", "modelKey", "requestKey", "stream", "thinking", "memoryTools", "diagramForbid"]);
  assert.deepEqual(Object.keys(buildStudyTurnBody(input)),
    ["subject", "mode", "messages", "modelKey", "thinking", "memoryTools", "diagramForbid"]);
  const extraction = buildStudyTurnBody({ ...input, phase: "question_extraction" }, { requestKey: "key-1" });
  assert.equal(Object.hasOwn(extraction, "requestKey"), false, "question extraction never claims a text receipt");
  assert.equal(extraction.phase, "question_extraction");
  const minimalBody = buildStudyTurnBody({ subject: "math", mode: "chat", messages: [], modelKey: "default", memoryTools: true });
  assert.deepEqual(Object.keys(minimalBody), ["subject", "mode", "messages", "modelKey"], "memory tools can only be turned off");
});

test("every field the client builder can send is one the parser declares", () => {
  const body = buildStudyTurnBody({ subject: "math", mode: "solve", messages: [], modelKey: "default", phase: "question_extraction", thinking: true, memoryTools: false, diagramForbid: [] }, { requestKey: "k", stream: true });
  const textBody = buildStudyTurnBody({ subject: "math", mode: "solve", messages: [], modelKey: "default" }, { requestKey: "k" });
  for (const key of [...Object.keys(body), ...Object.keys(textBody)]) {
    assert.ok((STUDY_TURN_BODY_FIELDS as readonly string[]).includes(key), key);
  }
});
