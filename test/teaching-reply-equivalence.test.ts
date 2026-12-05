import test from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import React, { act } from "react";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
import { encodeStudyStreamEvent } from "../shared/studyStreamEvents.ts";
import { correctAnswerClarificationText } from "../shared/solveReply.ts";
import { visibleStudyAnswer } from "../shared/studyAnswerText.ts";
import { parseSolveReply } from "../shared/solveReply.ts";
import { parseGeneratedHistoryTitle } from "../src/history.ts";
import { parseProblemTranscript } from "../src/solve/prompts.ts";
import { buildHistoryMessageRecords } from "../src/history/historyPersistence.ts";
import { oldSolveProjection, oldSolveFinal, oldSolveStop, fixtures, diagram, validMarker, badMarker, student, target } from "./teaching-reply-equivalence-reference.ts";
import { wrapDurableStudyFetch, persistFixtureHistory } from "./support-durable-study.ts";

for (const fixture of fixtures) {
  test(`frozen pre-5b solve reference: ${fixture.name}`, () => {
    const result = oldSolveFinal(fixture.raw, fixture.context, fixture.target);
    const expectedText = fixture.expected.replyKind === "correct_answer_clarification"
      ? correctAnswerClarificationText() : fixture.expected.text;
    assert.equal(result.displayText, expectedText);
    assert.equal(result.apiContent, expectedText);
    assert.equal(result.evaluation?.verdict, fixture.expected.verdict);
    if (fixture.expected.verdict) assert.equal(result.evaluation?.targetMessageId, target);
    assert.equal(result.diagrams?.length || 0, fixture.expected.diagrams || 0);
    assert.equal(result.title, fixture.expected.title || "");
    assert.equal(result.transcript, fixture.expected.transcript || "");
    assert.equal(result.hasFigure, fixture.expected.hasFigure ?? true);
    assert.equal(result.replyKind, fixture.expected.replyKind || "guidance");
    const record = buildHistoryMessageRecords([{ id: "reference-answer", role: "assistant", ...result }], { diagramForbid: fixture.context?.forbid })[0];
    assert.equal(record.displayText, expectedText);
    assert.deepEqual(record.evaluation, result.evaluation);
    assert.equal(record.diagrams?.length || 0, fixture.expected.diagrams || 0);
    if (fixture.expected.pending) {
      const live = oldSolveProjection(fixture.raw, fixture.context, true);
      assert.equal(live.displayText, `${expectedText}<diagram>`);
      assert.equal(live.diagrams?.[0].pending, true);
      assert.equal(oldSolveStop(fixture.raw, fixture.context).diagrams, undefined);
    }
    if (fixture.name === "diagram forbidden answer label") {
      const spec = result.diagrams?.[0].spec;
      assert.ok(spec?.type === "plot");
      assert.equal(spec.points?.[0].label, "");
      assert.equal(spec.fns?.[0].role, "student");
    }
    if (fixture.name === "unsupported student role") {
      const spec = result.diagrams?.[0].spec;
      assert.ok(spec?.type === "plot");
      assert.equal(spec.fns?.[0].role, "given");
    }
  });
}

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: useSolve } = await vite.ssrLoadModule("/src/solve/useSolveSession.ts");
const { ChatMessages } = await vite.ssrLoadModule("/src/solve/conversationParts.tsx");
test.after(() => vite.close());
const noop = () => {};
const initial = [
  { id: "question", role: "user", displayText: "Compare the lines.", apiContent: "Compare the lines.", imageDataUrls: [] },
  { id: "first-answer", role: "assistant", displayText: "Check the signs.", apiContent: "Check the signs.", imageDataUrls: [] },
];
const session = { id: "reply-equivalence", title: "Compare", subject: "math", problem: "Compare the lines.", hadImage: false, diagramForbid: ["(1, 2)"] };

function remote() {
  const previous = globalThis.fetch;
  const requests: { requestKey: string; messages: { role: string; content: unknown }[] }[] = [];
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const event = (name: "delta" | "done" | "error", value: any) => controller.enqueue(new TextEncoder().encode(encodeStudyStreamEvent(name, value)));
  const transport = wrapDurableStudyFetch(async (input, init = {}) => {
    assert.equal(new URL(String(input), "http://localhost").pathname, "/api/ask-claude");
    assert.equal(init.method, "POST");
    const payload = JSON.parse(String(init.body)); requests.push(payload);
    return new Response(new ReadableStream<Uint8Array>({ start(streamController) {
      controller = streamController;
      controller.enqueue(new TextEncoder().encode(encodeStudyStreamEvent("start", { requestId: payload.requestKey })));
    } }), { headers: { "Content-Type": "text/event-stream" } });
  }, { preserveWhitespace: true });
  globalThis.fetch = transport;
  return {
    requests,
    emit: (text: string) => event("delta", { text }),
    finish: () => { event("done", { finishReason: "stop" }); controller.close(); },
    fail: () => { event("error", { code: "provider_network_error" }); controller.close(); },
    dropObservers: () => { for (const job of transport.jobs.values()) { for (const observer of job.observers) observer.close(); job.observers.clear(); } },
    transport,
    restore: () => { globalThis.fetch = previous; },
  };
}

let ownerCount = 0;
async function harness() {
  let api: any;
  const ownerId = `synthetic-equivalence-owner-${++ownerCount}`;
  const writes: { session: any; messages: any[]; records: ReturnType<typeof buildHistoryMessageRecords> }[] = [];
  function Probe() {
    api = useSolve({
      accessToken: "synthetic-equivalence-token", user: { id: ownerId }, refreshSession: async () => ({ access_token: "synthetic-equivalence-token" }), clearSession: noop,
      allFreeMode: true, isAdmin: false, applyUsageResult: noop, setSubscriptionNotice: noop,
      maxImagesThisTurn: 4, subject: "math", defaultSolveSubject: "math", defaultSubject: "math", tab: "solve",
      handleSubjectChange: noop, handleTabChange: noop, problemText: session.problem, setProblemText: noop, chatInput: "", setChatInput: noop,
      setClassificationEditorEntryId: noop, setStopConfirmAction: noop, historyOwnerId: ownerId, historySessions: [],
      canPersistHistory: () => true, persistHistorySnapshot: async (payload: any) => {
        writes.push({ session: { ...payload.session }, messages: structuredClone(payload.messages),
          records: buildHistoryMessageRecords(payload.messages, { diagramForbid: payload.session.diagramForbid }) });
        return persistFixtureHistory(ownerId, payload.session, writes.at(-1)!.records);
      }, makeSessionId: () => "synthetic-equivalence-new",
      questionQueue: { pendingQuestions: [], doneIds: [], selectedQuestionIds: [], setSelectedQuestionIds: noop, start: noop, reset: noop, markDone: noop },
    });
    return React.createElement(ChatMessages, { conversation: api.conversation, aiBusy: api.aiBusy, transcriptMode: "solve", statusPool: "solve",
      sessionId: session.id, apiError: api.apiError, retryContext: api.retryContext, solveThinkingPhase: api.solveThinkingPhase,
      thinkingStartedAt: api.thinkingStartedAt, MathText: ({ text }: { text: string }) => React.createElement("span", null, text) });
  }
  const view = await mount(() => React.createElement(Probe));
  await persistFixtureHistory(ownerId, session, buildHistoryMessageRecords(initial));
  await act(async () => { await api.resumeHistorySession(session, initial, {}); });
  return { view, writes, get api() { return api; } };
}

function comparable(message: any) {
  return { displayText: message.displayText, apiContent: message.apiContent,
    diagrams: message.diagrams, evaluation: message.evaluation, replyKind: message.replyKind };
}

async function expectDeliveredProjection(app: Awaited<ReturnType<typeof harness>>, expected: unknown) {
  // Wait for the observable 40ms delivery rather than assuming the fixed 50ms
  // sleep also lets the stream reader run under the full suite's CPU load.
  for (let attempt = 0; attempt < 100 && !isDeepStrictEqual(comparable(app.api.conversation.at(-1)), expected); attempt += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  }
  assert.deepEqual(comparable(app.api.conversation.at(-1)), expected);
}

for (const ending of ["complete", "stop", "failure"] as const) {
  test(`actual mounted solve matches frozen reference at observed prefixes and ${ending} persistence`, async () => {
    const provider = remote(); const app = await harness();
    const context = { student: `${initial[0].displayText}\n${student}`, forbid: session.diagramForbid };
    let sending!: Promise<void>;
    try {
      await act(async () => { sending = app.api.runTurn(student, false, []); });
      for (let attempt = 0; attempt < 400 && provider.requests.length === 0; attempt += 1) {
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); });
      }
      assert.equal(provider.requests.length, 1);
      const studentMessageId = app.api.conversation.at(-2).id;
      let raw = "";
      const parts = ["<", "node-", (ending === "complete" ? validMarker : badMarker).slice("<node-".length), "Before $x<2$. ", "<diagram>", diagram.slice("<diagram>".length, -"</diagram>".length), "</diagram>", " after."];
      if (ending === "complete") parts.push('\n<题目原文 图形="有">Read the figure.</题目原文>', "\nTitle: Ignore on follow-up");
      else parts.push('<diagram>{"schemaVersion":1,"type":"plot",');
      for (const part of parts) {
        raw += part;
        await act(async () => { provider.emit(part); await new Promise(resolve => setTimeout(resolve, 50)); });
        await expectDeliveredProjection(app, comparable(oldSolveProjection(raw, context, true)));
        const answer = app.api.conversation.at(-1);
        const rendered = app.view.container.querySelector(`[data-study-message-id="${answer.id}"]`);
        assert.ok(rendered);
        assert.doesNotMatch(rendered.textContent || "", /node-evaluation|schemaVersion|"verdict"|"fns"/i);
      }
      if (ending === "complete") await act(async () => { provider.finish(); await sending; });
      else if (ending === "stop") await act(async () => { app.api.stopSolveGeneration(); await sending; });
      else await act(async () => { provider.fail(); await sending; });
      const answer = app.api.conversation.at(-1);
      const expected = ending === "complete" ? oldSolveFinal(raw, context, studentMessageId) : oldSolveStop(raw, context);
      assert.deepEqual(comparable(answer), comparable(expected));
      assert.equal(answer.generationStatus, ending === "complete" ? undefined : "incomplete");
      assert.equal(app.api.aiBusy, false);
      assert.equal(Boolean(app.api.retryContext), ending === "failure",
        "persistent Stop keeps the frozen reply projection and removes generation Retry");
      if (ending === "stop") assert.equal(app.view.container.querySelectorAll(".msc-ai-error button").length, 0);
      assert.equal(Boolean(app.api.apiError), ending !== "complete");
      assert.equal(app.view.container.querySelectorAll('.msc-diagram[data-state="drawing"]').length, 0);
      assert.equal(app.view.container.querySelectorAll('.msc-diagram[data-state="done"]').length, 1);
      const saved = app.writes.at(-1)!;
      const expectedRecord = buildHistoryMessageRecords([...app.api.conversation.slice(0, -1), { id: answer.id, role: "assistant", ...expected,
        ...(ending === "complete" ? {} : { generationStatus: "incomplete" }) }], { diagramForbid: context.forbid }).at(-1);
      assert.deepEqual(saved.records.at(-1), expectedRecord);
      assert.equal(saved.session.title, session.title, "a follow-up title cannot rename the existing history session");
      if (ending !== "complete") {
        const originalAnswerId = answer.id;
        const submissionsBeforeRetry = provider.transport.calls.filter(call => call.path.includes("study-reply-submit")).length;
        await act(async () => { await app.api.retryAssistantReply(); });
        assert.equal(provider.requests.length, 1, "a stopped or terminal failed task cannot start another provider execution");
        if (ending === "stop") assert.equal(provider.transport.calls.filter(call => call.path.includes("study-reply-submit")).length,
          submissionsBeforeRetry, "a stopped task cannot submit another execution through a stale Retry callback");
        assert.deepEqual(comparable(app.api.conversation.at(-1)), comparable(expected), "a same-task retry keeps its saved draft");
        assert.equal(app.api.conversation.at(-1).id, originalAnswerId);
        if (ending === "stop") {
          await act(async () => { provider.emit("Late answer."); provider.finish(); });
          assert.deepEqual(comparable(app.api.conversation.at(-1)), comparable(expected), "Stop rejects a later completed provider response");
        }
        assert.equal(app.api.conversation.filter((message: any) => message.role === "user" && message.displayText === student).length, 1);
      }
    } finally { app.view.unmount(); provider.restore(); }
  });
}

test("mounted solve observer reconnect replays the same canonical prefix without duplicate diagrams or provider execution", async () => {
  const provider = remote(); const app = await harness(); let sending!: Promise<void>;
  const context = { student: `${initial[0].displayText}\n${student}`, forbid: session.diagramForbid };
  const prefix = `Before ${diagram} after.`;
  try {
    await act(async () => { sending = app.api.runTurn(student, false, []); });
    for (let attempt = 0; attempt < 1000 && provider.requests.length === 0; attempt++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); });
    assert.equal(provider.requests.length, 1);
    await act(async () => { provider.emit(prefix); await new Promise(resolve => setTimeout(resolve, 50)); });
    await expectDeliveredProjection(app, comparable(oldSolveProjection(prefix, context, true)));
    const answerId = app.api.conversation.at(-1).id;
    const studentId = app.api.conversation.at(-2).id;
    await act(async () => { provider.dropObservers(); });
    for (let attempt = 0; attempt < 1500 && provider.transport.calls.filter(call => call.path.includes("study-reply-stream")).length < 2; attempt++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); });
    assert.equal(provider.transport.calls.filter(call => call.path.includes("study-reply-stream")).length, 2);
    await expectDeliveredProjection(app, comparable(oldSolveProjection(prefix, context, true)));
    await act(async () => { provider.emit(" Continue."); provider.finish(); await sending; });
    assert.deepEqual(comparable(app.api.conversation.at(-1)), comparable(oldSolveFinal(prefix + " Continue.", context, studentId)));
    assert.equal(app.api.conversation.at(-1).id, answerId);
    assert.equal(provider.requests.length, 1);
    assert.equal(app.api.conversation.at(-1).diagrams.length, 1);
    assert.deepEqual(app.writes.at(-1)!.records.at(-1), buildHistoryMessageRecords([...app.api.conversation.slice(0, -1), { id: answerId, role: "assistant", ...oldSolveFinal(prefix + " Continue.", context, studentId) }], { diagramForbid: context.forbid }).at(-1));
  } finally { app.view.unmount(); provider.restore(); }
});

for (const ending of ["stop", "failure"] as const) {
  test(`actual mounted solve ${ending} before the 40ms UI delivery preserves the original buffer contract`, async () => {
    const provider = remote(); const app = await harness();
    let sending!: Promise<void>;
    try {
      await act(async () => { sending = app.api.runTurn(student, false, []); });
      for (let attempt = 0; attempt < 400 && provider.requests.length === 0; attempt += 1) {
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); });
      }
      assert.equal(provider.requests.length, 1);
      const raw = `Buffered ${badMarker}${diagram}`;
      await act(async () => {
        provider.emit(raw);
        await new Promise(resolve => setTimeout(resolve, 10));
        if (ending === "stop") app.api.stopSolveGeneration();
        else provider.fail();
        await sending;
      });
      const expected = oldSolveStop(ending === "stop" ? "" : raw, { student, forbid: session.diagramForbid });
      const answer = app.api.conversation.at(-1);
      assert.deepEqual(comparable(answer), comparable(expected));
      assert.equal(answer.generationStatus, "incomplete");
      const expectedRecord = buildHistoryMessageRecords([...app.api.conversation.slice(0, -1), {
        id: answer.id, role: "assistant", ...expected, generationStatus: "incomplete",
      }], { diagramForbid: session.diagramForbid }).at(-1);
      assert.deepEqual(app.writes.at(-1)!.records.at(-1), expectedRecord);
    } finally { app.view.unmount(); provider.restore(); }
  });
}

// Added after the untouched pre-5b implementation passed the baseline suite.
// All expected values continue to come from the frozen old composition above.
for (const fixture of fixtures) {
  test(`teaching projector equals old solve at every split: ${fixture.name}`, async () => {
    const { createTeachingReplyProjector } = await import("../shared/teachingReply.ts");
    const context = fixture.context || {};
    const options = { student: context.student || "", forbid: context.forbid,
      expectedTargetMessageId: fixture.target, evaluation: true };
    const recordFor = (snapshot: any, incomplete = false) => buildHistoryMessageRecords([
      { id: fixture.target || target, role: "user", displayText: context.student || "" },
      { id: "answer", role: "assistant", ...snapshot, ...(incomplete ? { generationStatus: "incomplete" } : {}) },
    ], { diagramForbid: context.forbid });
    for (let split = 0; split <= fixture.raw.length; split += 1) {
      const first = fixture.raw.slice(0, split), second = fixture.raw.slice(split);
      const projector = createTeachingReplyProjector(options);
      const live = projector.push(first);
      const oldLive = oldSolveProjection(first, context, true);
      assert.deepEqual(comparable(live), comparable(oldLive), `live split ${split}`);
      const stopped = projector.snapshotForStop();
      const oldStopped = oldSolveStop(first, context);
      assert.deepEqual(comparable(stopped), comparable(oldStopped), `stop split ${split}`);
      assert.deepEqual(recordFor(stopped, true), recordFor(oldStopped, true), `saved stop split ${split}`);
      const completedLive = projector.push(second);
      assert.deepEqual(comparable(completedLive), comparable(oldSolveProjection(fixture.raw, context, true)), `second split ${split}`);
      const final = projector.finish();
      const oldFinal = oldSolveFinal(fixture.raw, context, fixture.target);
      assert.deepEqual(comparable(final), comparable(oldFinal), `final split ${split}`);
      assert.deepEqual(recordFor(final), recordFor(oldFinal), `saved final split ${split}`);
      assert.equal(final.title, oldFinal.title);
      assert.equal(final.transcript, oldFinal.transcript);
      assert.equal(final.hasFigure, oldFinal.hasFigure);
      // This is the original empty-answer check before diagram projection.
      const withoutTitle = parseGeneratedHistoryTitle(fixture.raw).text;
      const withoutTranscript = parseProblemTranscript(withoutTitle).text;
      const reply = parseSolveReply(withoutTranscript, fixture.target).text;
      assert.equal(final.hasVisibleAnswer, Boolean(visibleStudyAnswer(reply).trim()));
    }
  });
}

test("teaching projector canonical final replaces projected image deltas and retains raw metadata only for strict parsing", async () => {
  const { createTeachingReplyProjector } = await import("../shared/teachingReply.ts");
  const context = { student, forbid: ["(1, 2)"] };
  const projector = createTeachingReplyProjector({ ...context, expectedTargetMessageId: target, evaluation: true });
  const projectedDelta = `Before ${diagram} after.`;
  assert.deepEqual(comparable(projector.push(projectedDelta)), comparable(oldSolveProjection(projectedDelta, context, true)));
  const canonical = `${validMarker}${projectedDelta}\n<题目原文 图形="无">Solve x&lt;2.</题目原文>\nTitle: Canonical title`;
  const final = projector.finish(canonical);
  const expected = oldSolveFinal(canonical, context, target);
  assert.deepEqual(comparable(final), comparable(expected));
  assert.equal(final.title, expected.title);
  assert.equal(final.transcript, expected.transcript);
  assert.equal(final.hasFigure, false);
  assert.equal(final.diagrams?.length, 1);
  assert.equal(final.evaluation?.targetMessageId, target);
});

test("teaching projector retained draft matches old no-delta stop and first-delta replacement", async () => {
  const { createTeachingReplyProjector } = await import("../shared/teachingReply.ts");
  const context = { student };
  const retained = oldSolveProjection(`Original ${diagram} draft.`, context);
  const projector = createTeachingReplyProjector({ ...context, retained, expectedTargetMessageId: target, evaluation: true });
  assert.deepEqual(comparable(projector.push("")), comparable(oldSolveProjection(`Original ${diagram} draft.`, context, true)));
  assert.deepEqual(comparable(projector.snapshotForStop()), comparable(oldSolveStop("", context, retained)));
  assert.deepEqual(comparable(projector.push("Replacement.")), comparable(oldSolveProjection("Replacement.", context, true)));
  assert.deepEqual(comparable(projector.snapshotForStop()), comparable(oldSolveStop("Replacement.", context, retained)));
  assert.deepEqual(comparable(projector.finish()), comparable(oldSolveFinal("Replacement.", context, target)));
});

for (const [name, raw, visible] of [
  ["metadata-only empty reply", `${validMarker}\nTitle: No public answer`, false],
  ["diagram-only successful reply", `${validMarker}${diagram}`, true],
] as const) {
  test(`teaching projector preserves old empty-answer criterion: ${name}`, async () => {
    const { createTeachingReplyProjector } = await import("../shared/teachingReply.ts");
    const context = { student, forbid: session.diagramForbid };
    const projector = createTeachingReplyProjector({ ...context, expectedTargetMessageId: target, evaluation: true });
    projector.push(raw);
    const final = projector.finish();
    assert.deepEqual(comparable(final), comparable(oldSolveFinal(raw, context, target)));
    assert.equal(final.displayText, "");
    assert.equal(final.hasVisibleAnswer, visible);
    assert.equal(final.diagrams?.length || 0, visible ? 1 : 0);
  });

  test(`actual mounted solve uses structured API result for ${name}`, async () => {
    const provider = remote(); const app = await harness();
    const context = { student: `${initial[0].displayText}\n${student}`, forbid: session.diagramForbid };
    let sending!: Promise<void>;
    try {
      await act(async () => { sending = app.api.runTurn(student, false, []); });
      for (let attempt = 0; attempt < 400 && provider.requests.length === 0; attempt += 1) {
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); });
      }
      assert.equal(provider.requests.length, 1);
      const studentMessageId = app.api.conversation.at(-2).id;
      await act(async () => { provider.emit(raw); await new Promise(resolve => setTimeout(resolve, 50)); });
      await act(async () => { provider.finish(); await sending; });
      const answer = app.api.conversation.at(-1);
      const expected = visible ? oldSolveFinal(raw, context, studentMessageId) : oldSolveStop(raw, context);
      assert.deepEqual(comparable(answer), comparable(expected));
      assert.equal(answer.generationStatus, visible ? undefined : "incomplete");
      assert.equal(Boolean(app.api.apiError), !visible);
      assert.equal(Boolean(app.api.retryContext), !visible);
      assert.equal(app.view.container.querySelectorAll('.msc-diagram[data-state="done"]').length, visible ? 1 : 0);
      assert.equal(app.view.container.querySelectorAll('.msc-diagram[data-state="drawing"]').length, 0);
      const expectedRecord = buildHistoryMessageRecords([...app.api.conversation.slice(0, -1), { id: answer.id, role: "assistant", ...expected,
        ...(visible ? {} : { generationStatus: "incomplete" }) }], { diagramForbid: context.forbid }).at(-1);
      assert.deepEqual(app.writes.at(-1)!.records.at(-1), expectedRecord);
    } finally { app.view.unmount(); provider.restore(); }
  });
}

test("actual mounted solve departure synchronously saves old stop projection before buffered diagram closure can become visible", async () => {
  const provider = remote(); const app = await harness();
  const context = { student: `${initial[0].displayText}\n${student}`, forbid: session.diagramForbid };
  let sending!: Promise<void>;
  try {
    await act(async () => { sending = app.api.runTurn(student, false, []); });
    for (let attempt = 0; attempt < 400 && provider.requests.length === 0; attempt += 1) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); });
    }
    assert.equal(provider.requests.length, 1);
    const json = diagram.slice("<diagram>".length, -"</diagram>".length);
    const delivered = `Kept ${diagram}<diagram>${json.slice(0, 30)}`;
    await act(async () => { provider.emit(delivered); });
    await expectDeliveredProjection(app, comparable(oldSolveProjection(delivered, context, true)));
    assert.equal(app.view.container.querySelectorAll('.msc-diagram[data-state="done"]').length, 1);
    assert.equal(app.view.container.querySelectorAll('.msc-diagram[data-state="drawing"]').length, 1);
    const answerId = app.api.conversation.at(-1).id;
    const base = app.api.conversation.slice(0, -1);
    const expected = oldSolveStop(delivered, context);
    await act(async () => {
      provider.emit(`${json.slice(30)}</diagram>Unshown $x<2$.`);
      await new Promise(resolve => setTimeout(resolve, 10));
      await app.api.resumeHistorySession({ ...session, id: "other-history-session" }, initial, {});
      await sending;
    });
    const saved = app.writes.at(-1)!;
    assert.equal(saved.session.id, session.id);
    const expectedRecord = buildHistoryMessageRecords([...base, { id: answerId, role: "assistant", ...expected,
      generationStatus: "incomplete" }], { diagramForbid: context.forbid }).at(-1);
    assert.deepEqual(saved.records.at(-1), expectedRecord);
    assert.equal(saved.records.at(-1)?.diagrams?.length, 1);
    assert.doesNotMatch(saved.records.at(-1)!.displayText, /Unshown|<diagram>|schemaVersion/);
    assert.equal(app.api.getActiveSessionId(), "other-history-session");
    assert.equal(app.api.conversation.length, initial.length);
  } finally { app.view.unmount(); provider.restore(); }
});
