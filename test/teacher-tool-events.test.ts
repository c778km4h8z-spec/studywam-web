import test from "node:test";
import assert from "node:assert/strict";
import { SseParser, encodeSseEvent } from "../shared/sse.ts";
import {
  STUDY_STREAM_EVENT_NAMES,
  decodeStudyStreamEvent,
  encodeStudyStreamEvent,
} from "../shared/studyStreamEvents.ts";
import { TEACHER_CONSENT_TOKEN_MAX, TEACHER_FOLLOW_UP_KINDS, TEACHER_TOOL_KINDS, type TeacherToolKind } from "../shared/teacherTools.ts";
import { buildStudyTurnBody } from "../shared/studyTurn.ts";
import { askClaude, readStudyApiStream, type StudyMode } from "../src/ai/studyApi.ts";
import { isImmediateStatusPhase, statusPhraseFor, statusPhrasesFor } from "../src/ui/statusPhrases.ts";
import { teacherToolsCopy } from "../src/copy/teacherTools.ts";
import { teacherFollowUpTarget } from "../src/teacherTools/followUpTarget.ts";
import {
  EMPTY_TEACHER_TURN,
  MAX_TEACHER_FOLLOW_UPS,
  hasTeacherActions,
  phaseForTeacherEvent,
  reduceTeacherTurn,
  teacherToolKindOfPhase,
  teacherToolPhase,
  type TeacherStreamEvent,
} from "../src/teacherTools/teacherTurn.ts";
import {
  clearTeacherTurn,
  getTeacherTurn,
  handleTeacherStreamEvent,
  recordTeacherEvent,
  resetTeacherTurns,
  setTeacherOfferState,
} from "../src/teacherTools/teacherTurnStore.ts";

const sse = (event: string, data: string) => ({ event, data });
const decode = (event: string, data: unknown) => decodeStudyStreamEvent(sse(event, JSON.stringify(data)));
const token = "eyJ2IjoxfQ.signature";

// ---------------------------------------------------------------------------
// 协议（docs/TEACHER_TOOLS_PLAN.md §3.2）：字段名一字不差

test("the four teacher events are part of the shared stream vocabulary and survive an encode / decode round trip", () => {
  for (const name of ["teacherTool", "offer", "followUp", "placement"]) assert.ok((STUDY_STREAM_EVENT_NAMES as readonly string[]).includes(name), name);
  const samples = {
    teacherTool: { status: "running", kind: "insight" },
    offer: { token, action: "generate_practice", costPoints: 5 },
    followUp: { items: [{ kind: "open_report" }, { kind: "open_shelf", notebookId: "book-1" }] },
    placement: { notebookId: "book-1", studyMode: "review" },
  } as const;
  for (const [name, data] of Object.entries(samples)) {
    const [parsed] = new SseParser().push(encodeStudyStreamEvent(name as "offer", data as never));
    assert.deepEqual(decodeStudyStreamEvent(parsed), { event: name, data }, name);
  }
});

test("teacherTool: every status and kind of the protocol decodes; invalid fields are ignored", () => {
  for (const status of ["running", "done", "failed"]) for (const kind of TEACHER_TOOL_KINDS) {
    assert.deepEqual(decode("teacherTool", { status, kind }), { event: "teacherTool", data: { status, kind } });
  }
  assert.deepEqual([...TEACHER_TOOL_KINDS], ["records", "insight", "cards", "practice", "shelf", "explain"]);
  for (const bad of [{ status: "queued", kind: "insight" }, { status: "running", kind: "weak_knowledge" }, { status: "running" }, { kind: "cards" }, {}]) {
    assert.deepEqual(decode("teacherTool", bad), { event: "unknown", name: "teacherTool" }, JSON.stringify(bad));
  }
  assert.equal(decodeStudyStreamEvent(sse("teacherTool", "[1]")), null);
  assert.equal(decodeStudyStreamEvent(sse("teacherTool", "not json")), null);
});

test("offer: needs a token, one of the three actions and a non-negative whole cost", () => {
  for (const action of ["insight_long_term_report", "insight_batch_wrong_book", "generate_practice"]) {
    assert.deepEqual(decode("offer", { token, action, costPoints: 8 }), { event: "offer", data: { token, action, costPoints: 8 } });
  }
  for (const bad of [
    { token: "", action: "generate_practice", costPoints: 5 },
    { token: "x".repeat(TEACHER_CONSENT_TOKEN_MAX + 1), action: "generate_practice", costPoints: 5 },
    { token, action: "generate_cards", costPoints: 3 },
    { token, action: "generate_practice", costPoints: -1 },
    { token, action: "generate_practice", costPoints: 2.5 },
    { token, action: "generate_practice", costPoints: "5" },
    { action: "generate_practice", costPoints: 5 },
  ]) assert.deepEqual(decode("offer", bad), { event: "unknown", name: "offer" }, JSON.stringify(bad).slice(0, 80));
  assert.notEqual(decode("offer", { token: "x".repeat(TEACHER_CONSENT_TOKEN_MAX), action: "generate_practice", costPoints: 0 }), null, "2048 characters is the limit");
});

test("followUp: unknown kinds are skipped so a newer server never breaks this client; a bad shape is ignored", () => {
  assert.deepEqual([...TEACHER_FOLLOW_UP_KINDS], ["open_report", "open_cards", "open_practice", "open_shelf", "open_review"]);
  assert.deepEqual(decode("followUp", { items: [{ kind: "open_cards" }, { kind: "open_the_moon" }, "x", { kind: "open_shelf", notebookId: "b1", extra: 1 }, { kind: "open_shelf", notebookId: 7 }, { kind: "open_review", notebookId: "nope" }] }),
    { event: "followUp", data: { items: [{ kind: "open_cards" }, { kind: "open_shelf", notebookId: "b1" }, { kind: "open_shelf" }, { kind: "open_review" }] } });
  assert.deepEqual(decode("followUp", { items: [] }), { event: "unknown", name: "followUp" });
  assert.deepEqual(decode("followUp", { items: "open_report" }), { event: "unknown", name: "followUp" });
  assert.deepEqual(decode("followUp", {}), { event: "unknown", name: "followUp" });
});

test("placement: a notebook id and one of the five study modes", () => {
  for (const studyMode of ["preview", "learn", "review", "practice", "ask"]) {
    assert.deepEqual(decode("placement", { notebookId: "book-1", studyMode }), { event: "placement", data: { notebookId: "book-1", studyMode } });
  }
  for (const bad of [{ notebookId: "book-1", studyMode: "cram" }, { notebookId: "", studyMode: "review" }, { studyMode: "review" }, { notebookId: 3, studyMode: "review" }]) {
    assert.deepEqual(decode("placement", bad), { event: "unknown", name: "placement" }, JSON.stringify(bad));
  }
});

// ---------------------------------------------------------------------------
// 读流：事件交给 onTeacherEvent，只影响本轮，不改回答

function wire(...events: string[]) {
  return new Response(events.join(""), { headers: { "Content-Type": "text/event-stream" } });
}

test("the stream reader hands teacher events including choices to onTeacherEvent in order and never touches the answer text", async () => {
  const seen: TeacherStreamEvent[] = [];
  const result = await readStudyApiStream("/api/ask-claude", "token", {
    fetchImpl: async () => wire(
      encodeSseEvent("start", { requestId: "r" }),
      encodeSseEvent("teacherTool", { status: "running", kind: "records" }),
      encodeSseEvent("teacherTool", { status: "done", kind: "records" }),
      encodeSseEvent("offer", { token, action: "insight_long_term_report", costPoints: 8 }),
      encodeSseEvent("choices", { options: [{ label: "A" }, { label: "B" }] }),
      encodeSseEvent("delta", { text: "我可以帮你做" }),
      encodeSseEvent("followUp", { items: [{ kind: "open_report" }] }),
      encodeSseEvent("placement", { notebookId: "book-1", studyMode: "review" }),
      encodeSseEvent("done", { finishReason: "stop" }),
    ),
    onDelta: () => {},
    onTeacherEvent: event => { seen.push(event); },
  }, { method: "POST" });
  assert.equal(result.text, "我可以帮你做");
  assert.deepEqual(seen.map(event => event.event), ["teacherTool", "teacherTool", "offer", "choices", "followUp", "placement"]);
  assert.deepEqual(seen[2], { event: "offer", data: { token, action: "insight_long_term_report", costPoints: 8 } });
});

test("a teacher event that arrives before start is ignored, not an error", async () => {
  const seen: string[] = [];
  const early = await readStudyApiStream("/api/ask-claude", "token", {
    fetchImpl: async () => wire(
      encodeSseEvent("teacherTool", { status: "running", kind: "cards" }),
      encodeSseEvent("choices", { options: [{ label: "A" }, { label: "B" }] }),
      encodeSseEvent("start", { requestId: "r" }),
      encodeSseEvent("delta", { text: "好" }),
      encodeSseEvent("done", { finishReason: "stop" }),
    ),
    onDelta: () => {},
    onTeacherEvent: event => { seen.push(event.event); },
  }, { method: "POST" });
  assert.equal(early.text, "好");
  assert.deepEqual(seen, []);
});

test("invalid teacher fields and unknown future events are ignored while the answer completes", async () => {
  const seen: TeacherStreamEvent[] = [];
  const continued = await readStudyApiStream("/api/ask-claude", "token", {
    fetchImpl: async () => wire(
      encodeSseEvent("start", { requestId: "r" }),
      encodeSseEvent("teacherTool", { status: "running", kind: "nonsense" }),
      encodeSseEvent("offer", { token: "", action: "generate_practice", costPoints: 5 }),
      encodeSseEvent("followUp", { items: "open_report" }),
      encodeSseEvent("placement", { notebookId: "book-1", studyMode: "cram" }),
      encodeSseEvent("choices", { options: [{ label: "Only one" }] }),
      encodeSseEvent("choices", ["not an object"]),
      "event: choices\ndata: not json\n\n",
      encodeSseEvent("delta", { text: "继续回答" }),
      encodeSseEvent("done", { finishReason: "stop" }),
    ),
    onDelta: () => {},
    onTeacherEvent: event => { seen.push(event); },
  }, { method: "POST" });
  assert.deepEqual(seen, []);
  assert.equal(continued.text, "继续回答");
  assert.deepEqual(decodeStudyStreamEvent(sse("choices", "not json")), { event: "unknown", name: "choices" });
  assert.deepEqual(decodeStudyStreamEvent(sse("choices", "null")), { event: "unknown", name: "choices" });
  const result = await readStudyApiStream("/api/ask-claude", "token", {
    fetchImpl: async () => wire(
      encodeSseEvent("start", { requestId: "r" }),
      encodeSseEvent("teacherNote", { anything: true }),
      encodeSseEvent("delta", { text: "好" }),
      encodeSseEvent("done", { finishReason: "stop" }),
    ),
    onDelta: () => {},
  }, { method: "POST" });
  assert.equal(result.text, "好");
});

// ---------------------------------------------------------------------------
// 请求：toolConsent（§3.3）只在学生点过「好，开始」的那一轮

test("buildStudyTurnBody carries toolConsent only when given, ahead of timeZone", () => {
  const base = { subject: "math", mode: "chat", messages: [], modelKey: "default" };
  assert.equal(Object.hasOwn(buildStudyTurnBody(base), "toolConsent"), false);
  assert.equal(Object.hasOwn(buildStudyTurnBody({ ...base, toolConsent: { token: "" } }), "toolConsent"), false);
  const body = buildStudyTurnBody({ ...base, toolConsent: { token }, timeZone: "Asia/Shanghai" });
  assert.deepEqual(body.toolConsent, { token });
  // Consent forces stream so soloTeacher can run the agreed action on the server.
  assert.equal(body.stream, true);
  assert.deepEqual(Object.keys(body), ["subject", "mode", "messages", "modelKey", "stream", "toolConsent", "timeZone"]);
});

test("askClaude forces stream when toolConsent is present even without onReply", async () => {
  const messages = [{ role: "user", content: "OK, go ahead" }];
  let body: Record<string, unknown> = {};
  await askClaude(messages, "general", "chat" as StudyMode, "offline", "default", {
    toolConsent: { token },
    fetchImpl: async (_path, init) => { body = JSON.parse(String(init?.body)); return Response.json({ text: "Done." }); },
  });
  assert.deepEqual(body.toolConsent, { token });
  assert.equal(body.stream, true);
});

test("askClaude sends toolConsent on an answer turn and never on recognition, batch or teammate turns", async () => {
  const messages = [{ role: "user", content: "好，开始吧" }];
  const sent = async (mode: StudyMode, options: Record<string, unknown>) => {
    let body: Record<string, unknown> = {};
    await askClaude(messages, "general", mode, "offline", "default", { ...options, toolConsent: { token },
      fetchImpl: async (_path, init) => { body = JSON.parse(String(init?.body)); return Response.json({ text: "好的。" }); } });
    return body;
  };
  assert.deepEqual((await sent("chat" as StudyMode, {})).toolConsent, { token });
  assert.deepEqual((await sent("solve", {})).toolConsent, { token });
  assert.equal(Object.hasOwn(await sent("batch_check", {}), "toolConsent"), false);
  assert.equal(Object.hasOwn(await sent("solve", { phase: "question_extraction" }), "toolConsent"), false);
  assert.equal(Object.hasOwn(await sent("chat" as StudyMode, { teammate: { version: 1, id: "mate-0000a002" } }), "toolConsent"), false);
  let plain: Record<string, unknown> = {};
  await askClaude(messages, "general", "chat" as StudyMode, "offline", "default", { fetchImpl: async (_path, init) => { plain = JSON.parse(String(init?.body)); return Response.json({ text: "好的。" }); } });
  assert.equal(Object.hasOwn(plain, "toolConsent"), false);
});

// ---------------------------------------------------------------------------
// 等待区：每种 kind 一个 phase，文案取 §3.4

const STATUS_TEXT: Record<TeacherToolKind, string> = {
  records: "正在看你的学习记录…",
  insight: "正在分析薄弱点…",
  cards: "正在准备复习卡…",
  practice: "正在准备练习…",
  shelf: "正在翻书架…",
  explain: "老师在看你的思路…",
};

test("a running teacherTool event switches the waiting area to that kind's phrase (§3.4); done and failed go back to thinking", () => {
  for (const kind of TEACHER_TOOL_KINDS) {
    const phase = phaseForTeacherEvent({ event: "teacherTool", data: { status: "running", kind } });
    assert.equal(phase, teacherToolPhase(kind));
    assert.equal(teacherToolKindOfPhase(phase), kind);
    for (const pool of ["solve", "chat", "explain"]) assert.equal(statusPhraseFor(pool, phase!), STATUS_TEXT[kind], `${pool}/${kind}`);
    assert.deepEqual(statusPhrasesFor("chat", phase!), [STATUS_TEXT[kind]], "one fixed phrase, not a rotating pool");
    assert.equal(isImmediateStatusPhase(phase!), true, "shown at once, like recalling");
    for (const status of ["done", "failed"] as const) assert.equal(phaseForTeacherEvent({ event: "teacherTool", data: { status, kind } }), "reasoning");
  }
  assert.equal(phaseForTeacherEvent({ event: "offer", data: { token, action: "generate_practice", costPoints: 5 } }), null);
  assert.equal(teacherToolKindOfPhase("recalling"), null);
  assert.equal(teacherToolKindOfPhase("teacherTool:nonsense"), null);
  assert.equal(teacherToolKindOfPhase(undefined), null);
  assert.equal(isImmediateStatusPhase("reasoning"), false);
  assert.equal(isImmediateStatusPhase("searching"), true);
  assert.equal(isImmediateStatusPhase("recalling"), true);
});

test("the waiting copy has one line per kind and never shows a tool name", () => {
  assert.deepEqual(Object.keys(teacherToolsCopy.status), [...TEACHER_TOOL_KINDS]);
  for (const text of Object.values(teacherToolsCopy.status)) assert.doesNotMatch(text, /insight_|generate_|shelf_|notebook_|weak_knowledge|token/);
});

// ---------------------------------------------------------------------------
// 本轮状态

test("offer, follow-ups and placement fold into one per-turn view; follow-ups merge without duplicates", () => {
  let view = reduceTeacherTurn(undefined, { event: "teacherTool", data: { status: "running", kind: "insight" } });
  assert.equal(view, EMPTY_TEACHER_TURN, "a status line alone leaves nothing under the answer");
  assert.equal(hasTeacherActions(view), false);
  view = reduceTeacherTurn(view, { event: "offer", data: { token, action: "generate_practice", costPoints: 5 } });
  assert.deepEqual(view.offer, { token, action: "generate_practice", costPoints: 5, state: "open" });
  view = reduceTeacherTurn(view, { event: "followUp", data: { items: [{ kind: "open_cards" }, { kind: "open_shelf", notebookId: "a" }] } });
  view = reduceTeacherTurn(view, { event: "followUp", data: { items: [{ kind: "open_cards" }, { kind: "open_shelf", notebookId: "b" }, { kind: "open_shelf", notebookId: "a" }] } });
  assert.deepEqual(view.followUps, [{ kind: "open_cards" }, { kind: "open_shelf", notebookId: "a" }, { kind: "open_shelf", notebookId: "b" }]);
  const same = reduceTeacherTurn(view, { event: "followUp", data: { items: [{ kind: "open_cards" }] } });
  assert.equal(same, view, "nothing new, nothing changes");
  view = reduceTeacherTurn(view, { event: "placement", data: { notebookId: "a", studyMode: "review" } });
  assert.deepEqual(view.placement, { notebookId: "a", studyMode: "review" });
  assert.equal(hasTeacherActions(view), true);
  const many = reduceTeacherTurn(undefined, { event: "followUp", data: { items: Array.from({ length: 10 }, (_, index) => ({ kind: "open_shelf" as const, notebookId: `n${index}` })) } });
  assert.equal(many.followUps.length, MAX_TEACHER_FOLLOW_UPS);
});

test("a later choices card replaces the earlier one without creating a status phase", () => {
  const first: TeacherStreamEvent = { event: "choices", data: { options: [{ label: "A" }, { label: "B" }] } };
  assert.equal(phaseForTeacherEvent(first), null);
  let view = reduceTeacherTurn(undefined, first);
  assert.equal(hasTeacherActions(view), true);
  view = reduceTeacherTurn(view, { event: "choices", data: { question: "Which?", options: [{ label: "C" }, { label: "D" }] } });
  assert.deepEqual(view.choices, { question: "Which?", options: [{ label: "C" }, { label: "D" }] });
});

test("the in-memory store keeps turns by answer id, records only what applied, and can be cleared for a retry", () => {
  resetTeacherTurns();
  recordTeacherEvent("", { event: "followUp", data: { items: [{ kind: "open_report" }] } });
  recordTeacherEvent("a1", { event: "teacherTool", data: { status: "running", kind: "cards" } });
  assert.equal(getTeacherTurn("a1"), undefined, "a status line is not stored");
  const phases: string[] = [];
  handleTeacherStreamEvent({ event: "teacherTool", data: { status: "running", kind: "cards" } }, { messageId: "a1", setPhase: phase => phases.push(phase) });
  handleTeacherStreamEvent({ event: "followUp", data: { items: [{ kind: "open_cards" }] } }, { messageId: "a1" });
  handleTeacherStreamEvent({ event: "teacherTool", data: { status: "done", kind: "cards" } }, { messageId: "a1", setPhase: phase => phases.push(phase) });
  assert.deepEqual(phases, ["teacherTool:cards", "reasoning"]);
  assert.deepEqual(getTeacherTurn("a1")?.followUps, [{ kind: "open_cards" }]);
  handleTeacherStreamEvent({ event: "placement", data: { notebookId: "x", studyMode: "ask" } }, { messageId: "a1", applyPlacement: () => false });
  assert.equal(getTeacherTurn("a1")?.placement, null, "a mode that was not switched is never announced");
  handleTeacherStreamEvent({ event: "placement", data: { notebookId: "x", studyMode: "ask" } }, { messageId: "a1" });
  assert.equal(getTeacherTurn("a1")?.placement, null, "no way to switch means no line");
  handleTeacherStreamEvent({ event: "placement", data: { notebookId: "x", studyMode: "ask" } }, { messageId: "a1", applyPlacement: () => true });
  assert.deepEqual(getTeacherTurn("a1")?.placement, { notebookId: "x", studyMode: "ask" });
  recordTeacherEvent("a1", { event: "offer", data: { token, action: "generate_practice", costPoints: 5 } });
  setTeacherOfferState("a1", "sending");
  assert.equal(getTeacherTurn("a1")?.offer?.state, "sending");
  clearTeacherTurn("a1");
  assert.equal(getTeacherTurn("a1"), undefined);
  for (let index = 0; index < 40; index += 1) recordTeacherEvent(`m${index}`, { event: "followUp", data: { items: [{ kind: "open_report" }] } });
  assert.equal(getTeacherTurn("m0"), undefined, "old turns are forgotten");
  assert.notEqual(getTeacherTurn("m39"), undefined);
  resetTeacherTurns();
});

test("follow-up buttons go to existing pages: report, cards, the shelf's practice, and the notebook", () => {
  assert.deepEqual(teacherFollowUpTarget({ kind: "open_report" }), { pathname: "/reports", search: "" });
  assert.deepEqual(teacherFollowUpTarget({ kind: "open_cards" }), { pathname: "/notebooks", search: "?tab=cards" });
  assert.deepEqual(teacherFollowUpTarget({ kind: "open_practice" }), { pathname: "/notebooks", search: "" });
  assert.deepEqual(teacherFollowUpTarget({ kind: "open_shelf", notebookId: "book 1/x" }), { pathname: "/notebooks/book%201%2Fx", search: "" });
  assert.deepEqual(teacherFollowUpTarget({ kind: "open_shelf" }), { pathname: "/notebooks", search: "" });
  assert.deepEqual(teacherFollowUpTarget({ kind: "open_review" }), { pathname: "/review", search: "" });
});
