import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
import { createDiagramStreamFilter, projectDiagramMessage, restoreDiagramMarkers } from "../shared/diagramMessage.ts";
import { evalExpr, parseExpr, validateSpec, type PlotSpec } from "../shared/diagramSpec.ts";
import { createStudyAnswerText } from "../shared/studyAnswerText.ts";
import { parseSolveReply } from "../shared/solveReply.ts";
import { encodeSseEvent } from "../shared/sse.ts";
import { buildScene } from "../src/ui/diagramScene.ts";
import { buildHistoryMessageRecords } from "../src/history/historyPersistence.ts";
import { restoreHistoryMessages } from "../src/history/historyRestoration.ts";
import { requestContentFor } from "../src/solve/evaluationMarker.ts";
import { persistFixtureHistory, wrapDurableStudyFetch } from "./support-durable-study.ts";

// The user's chemistry example is an illustrative proportional relationship,
// not measured data or a claim about a numerical rate constant.
const chemistryPlot: PlotSpec = {
  schemaVersion: 1,
  type: "plot",
  title: "环丙烷浓度与速率",
  alt: "相对浓度越高，相对速率越大；这是过原点的正比例关系示意。",
  x: [0, 1],
  y: [0, 1],
  axes: { x: "环丙烷浓度", y: "相对速率" },
  fns: [{ expr: "x", label: "正比例关系示意", role: "given" }],
};
const studentId = "chemistry-current-step";
const drawRequest = "画个图我看看：横轴 cyclopropane 浓度，纵轴速率，画过原点的直线。";
const before = String.raw`用相对量示意 $v\propto c$，不设定实验速率常数。`;
const after = "\n你能从斜率看出什么？";
const diagramMarker = `<diagram>${JSON.stringify(chemistryPlot)}</diagram>`;
const metadata = '{"schemaVersion":1,"source":"ai","verdict":"got_it"}';
const standardMarker = `<node-evaluation>${metadata}</node-evaluation>`;
// Screenshot transcription: its extra quote must never become node evidence.
const screenshotMarker = '<node-evaluation">{"schemaVersion":1,"source":"ai","verdict":"stuck"}</node-evaluation>';
const leakedFields = /<\s*\/?\s*node-|node-evaluation|schemaVersion|"source"|"verdict"|<\/?diagram>|"fns"|"expr"/i;
const nodeFields = /<\s*\/?\s*node-|node-evaluation|"source"|"verdict"/i;
const noImages = { getImage: async () => null, readImage: async () => assert.fail("this text-only fixture has no image assets") };

function assertProjectedClean(message: { displayText: string; apiContent: unknown }) {
  assert.doesNotMatch(message.displayText, leakedFields);
  assert.doesNotMatch(String(message.apiContent), leakedFields);
}

function projectedReply(raw: string, target = studentId) {
  const parsed = parseSolveReply(raw, target);
  return {
    id: "chemistry-answer",
    role: "assistant" as const,
    ...projectDiagramMessage(parsed.text, { student: drawRequest }),
    ...(parsed.evaluation ? { evaluation: parsed.evaluation } : {}),
  };
}

test("on-demand chemistry plot: relative straight line crosses the origin and labels both requested axes", () => {
  const validated = validateSpec(JSON.stringify(chemistryPlot), { student: drawRequest });
  assert.equal(validated.ok, true);
  assert.ok(validated.spec?.type === "plot");
  const plot = validated.spec;
  assert.deepEqual(plot.x, [0, 1]);
  assert.deepEqual(plot.y, [0, 1]);
  assert.equal(plot.fns?.[0].expr, "x");
  assert.deepEqual(plot.series, [], "the illustration does not invent measured points");
  const expression = parseExpr(plot.fns![0].expr);
  for (const x of [0, 0.25, 0.5, 1]) assert.equal(evalExpr(expression, x), x);

  const scene = buildScene(plot);
  assert.equal(scene.curves.length, 1);
  assert.ok(scene.texts.some(text => text.t === "环丙烷浓度"));
  assert.ok(scene.texts.some(text => text.t === "相对速率"));
  assert.ok(scene.texts.some(text => text.t === "0"));
  assert.equal(scene.curves[0].stroke, "given");
  const curveStart = scene.curves[0].d.match(/^M([\d.-]+) ([\d.-]+)/);
  const horizontalAxis = scene.strokes[0].d.match(/^M[\d.-]+ ([\d.-]+)/);
  const verticalAxis = scene.strokes[2].d.match(/^M([\d.-]+) /);
  assert.ok(curveStart && horizontalAxis && verticalAxis);
  assert.equal(curveStart[1], verticalAxis[1], "the drawn line starts on the vertical axis");
  assert.equal(curveStart[2], horizontalAxis[1], "the drawn line starts on the horizontal axis");
  assert.doesNotMatch(JSON.stringify(scene), /NaN|Infinity/);
});

for (const [name, marker, accepted] of [
  ["malformed screenshot", screenshotMarker, false],
  ["strict valid", standardMarker, true],
] as const) {
  test(`on-demand ${name}: every two-chunk boundary hides protocols while retaining the plot and strict binding`, () => {
    const raw = `${marker}${before}${diagramMarker}${after}`;
    for (let split = 0; split <= raw.length; split += 1) {
      const diagrams = createDiagramStreamFilter({ student: drawRequest });
      const answer = createStudyAnswerText();
      let visible = "";
      for (const part of [raw.slice(0, split), raw.slice(split)]) {
        visible += answer.push(diagrams.push(part));
        // These are the actual provider and client projections, not a second
        // implementation of their marker parsers.
        const live = projectDiagramMessage(visible, { student: drawRequest }, true);
        assertProjectedClean(live);
        assert.ok((live.diagrams?.length || 0) <= 1);
      }
      visible += answer.push(diagrams.finish()) + answer.finish();
      const final = projectDiagramMessage(visible, { student: drawRequest });
      assertProjectedClean(final);
      assert.equal(final.displayText, before + after, `split ${split}`);
      assert.equal(final.diagrams?.length, 1);
      assert.equal(final.diagrams?.[0].spec?.type, "plot");
      const parsed = parseSolveReply(raw, studentId);
      assert.equal(Boolean(parsed.evaluation), accepted);
      if (accepted) assert.equal(parsed.evaluation?.targetMessageId, studentId);
      assert.equal(parseSolveReply(raw, "").evaluation, undefined, "an unbound marker is never evidence");
    }
  });
}

test("on-demand old malformed history: save, reopen and next request keep the plot without cleaning user literals", async () => {
  const userLiteral = `${drawRequest}\n请解释这个原样字符串：${screenshotMarker}；$0<c<1$。`;
  const raw = `${before}${screenshotMarker}${diagramMarker}${after}`;
  // This is the previous durable shape: diagrams were already split out while
  // malformed node metadata polluted the assistant body and its offsets.
  const dirtyProjection = projectDiagramMessage(raw, { student: userLiteral });
  const old = { id: "chemistry-old-history", messages: [
    { id: studentId, role: "user", displayText: userLiteral },
    { id: "chemistry-answer", role: "assistant", ...dirtyProjection },
  ] };
  // Exercise the legacy read boundary before rewriting the in-memory snapshot.
  const read = await restoreHistoryMessages(old, noImages);
  assert.equal(read[0].displayText, userLiteral);
  assert.equal(requestContentFor({ ...read[0], role: "user" }), userLiteral);
  assertProjectedClean(read[1]);
  assert.equal(read[1].displayText, before + after);
  assert.equal(read[1].diagrams?.[0].at, before.length);
  assert.equal(read[1].evaluation, undefined);
  const records = buildHistoryMessageRecords(read);
  assert.equal(records[0].displayText, userLiteral);
  assert.deepEqual(records[1].diagrams, read[1].diagrams);
  assert.doesNotMatch(records[1].displayText, leakedFields);
  const reopened = await restoreHistoryMessages({ ...old, messages: records }, noImages);
  const content = String(requestContentFor({ ...reopened[1], role: "assistant" }));
  assert.doesNotMatch(content, nodeFields);
  assert.equal(content, restoreDiagramMarkers(before + after, records[1].diagrams));
  const replay = projectDiagramMessage(content, { student: userLiteral });
  assert.equal(replay.displayText, before + after);
  assert.deepEqual(replay.diagrams, records[1].diagrams);
  assert.equal(replay.diagrams?.[0].spec?.type, "plot");
});

test("on-demand strict evaluation: history preserves the request-bound judgment and restores both protocols only for the next request", async () => {
  const raw = `${standardMarker}${before}${diagramMarker}${after}`;
  const message = projectedReply(raw);
  assertProjectedClean(message);
  assert.equal(message.evaluation?.targetMessageId, studentId);
  assert.equal(message.evaluation?.verdict, "got_it");
  const records = buildHistoryMessageRecords([{ id: studentId, role: "user", displayText: drawRequest }, message]);
  assert.doesNotMatch(records[1].displayText, leakedFields);
  assert.deepEqual(records[1].evaluation, message.evaluation);
  const restored = await restoreHistoryMessages({ id: "chemistry-valid-history", messages: records }, noImages);
  assertProjectedClean(restored[1]);
  assert.deepEqual(restored[1].evaluation, message.evaluation);
  const content = String(requestContentFor({ ...restored[1], role: "assistant" }));
  assert.equal(content, `${standardMarker}\n${restoreDiagramMarkers(before + after, records[1].diagrams)}`);
  assert.doesNotMatch(content, /targetMessageId/);
  const parsed = parseSolveReply(content, studentId);
  assert.deepEqual(parsed.evaluation, message.evaluation);
  const replay = projectDiagramMessage(parsed.text, { student: drawRequest });
  assert.equal(replay.displayText, before + after);
  assert.deepEqual(replay.diagrams, records[1].diagrams);
  const wrongTarget = raw.replace('"source":"ai"', '"source":"ai","targetMessageId":"old-step"');
  assert.equal(parseSolveReply(wrongTarget, studentId).evaluation, undefined);
});

test("on-demand optional drawing: plain prose, formulas and a table retain their text and acquire no diagram across history", async () => {
  const text = String.raw`浓度增大时，先比较速率。$0<c<1$ 与 $v\propto c$。

| 量 | 含义 |
| --- | --- |
| $c$ | 相对浓度 |
| $v$ | 相对速率 |`;
  const message = projectedReply(`${screenshotMarker}${text}`);
  assert.equal(message.displayText, text);
  assert.equal(message.diagrams, undefined);
  const records = buildHistoryMessageRecords([{ id: studentId, role: "user", displayText: "只用文字和表格说明。" }, message]);
  const restored = await restoreHistoryMessages({ id: "chemistry-no-diagram", messages: records }, noImages);
  assert.equal(restored[1].displayText, text);
  assert.equal(restored[1].diagrams, undefined);
  assert.equal(requestContentFor({ ...restored[1], role: "assistant" }), text);
});

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: useSolve } = await vite.ssrLoadModule("/src/solve/useSolveSession.ts");
const { ChatMessages } = await vite.ssrLoadModule("/src/solve/conversationParts.tsx");
test.after(() => vite.close());
const noop = () => {};
const initial = [
  { id: "chemistry-question", role: "user", displayText: "环丙烷浓度与反应速率有什么关系？", apiContent: "环丙烷浓度与反应速率有什么关系？", imageDataUrls: [] },
  { id: "chemistry-first-answer", role: "assistant", displayText: "先比较浓度与速率。", apiContent: "先比较浓度与速率。", imageDataUrls: [] },
];
const session = { id: "chemistry-mounted", title: "浓度与速率", subject: "chemistry", problem: initial[0].displayText, hadImage: false };

function mockTextStream() {
  const originalFetch = globalThis.fetch;
  const requests: { messages: { role: string; content: unknown }[] }[] = [];
  let controller: ReadableStreamDefaultController<Uint8Array>;
  globalThis.fetch = async (input, options = {}) => {
    assert.equal(new URL(String(input), "http://localhost").pathname, "/api/ask-claude");
    assert.equal(options.method, "POST");
    requests.push(JSON.parse(String(options.body)));
    return new Response(new ReadableStream<Uint8Array>({ start(value) {
      controller = value;
      controller.enqueue(new TextEncoder().encode(encodeSseEvent("start", { requestId: "synthetic-chemistry-stream" })));
    } }), { headers: { "Content-Type": "text/event-stream" } });
  };
  globalThis.fetch = wrapDurableStudyFetch(globalThis.fetch, { preserveWhitespace: true });
  const event = (name: string, value: unknown) => controller.enqueue(new TextEncoder().encode(encodeSseEvent(name, value)));
  return {
    requests,
    emit: (text: string) => event("delta", { text }),
    finish: () => { event("done", { finishReason: "stop" }); controller.close(); },
    restore: () => { globalThis.fetch = originalFetch; },
  };
}

async function mountedSolve() {
  let api: any;
  const writes: { session: any; records: ReturnType<typeof buildHistoryMessageRecords> }[] = [];
  function Probe() {
    api = useSolve({
      accessToken: "synthetic-chemistry-token", user: { id: "synthetic-chemistry-owner" }, refreshSession: async () => ({ access_token: "synthetic-chemistry-token" }), clearSession: noop,
      allFreeMode: true, isAdmin: false, applyUsageResult: noop, setSubscriptionNotice: noop,
      maxImagesThisTurn: 4, subject: "chemistry", defaultSolveSubject: "chemistry", defaultSubject: "chemistry", tab: "solve",
      handleSubjectChange: noop, handleTabChange: noop, problemText: session.problem, setProblemText: noop, chatInput: "", setChatInput: noop,
      setClassificationEditorEntryId: noop, setStopConfirmAction: noop, historyOwnerId: "synthetic-chemistry-owner", historySessions: [],
      canPersistHistory: () => true, persistHistorySnapshot: async (payload: any) => {
        writes.push({ session: { ...payload.session }, records: buildHistoryMessageRecords(payload.messages) });
        return persistFixtureHistory("synthetic-chemistry-owner", payload.session, payload.messages);
      }, makeSessionId: () => "synthetic-chemistry-new",
      questionQueue: { pendingQuestions: [], doneIds: [], selectedQuestionIds: [], setSelectedQuestionIds: noop, start: noop, reset: noop, markDone: noop },
    });
    return React.createElement(ChatMessages, { conversation: api.conversation, aiBusy: api.aiBusy, transcriptMode: "solve", statusPool: "solve",
      sessionId: session.id, apiError: api.apiError, retryContext: api.retryContext, solveThinkingPhase: api.solveThinkingPhase,
      thinkingStartedAt: api.thinkingStartedAt, MathText: ({ text }: { text: string }) => React.createElement("span", null, text) });
  }
  const view = await mount(() => React.createElement(Probe));
  await act(async () => { await api.resumeHistorySession(session, initial, {}); });
  return { view, writes, get api() { return api; } };
}

async function startTurn(app: Awaited<ReturnType<typeof mountedSolve>>, remote: ReturnType<typeof mockTextStream>) {
  let sending!: Promise<void>;
  await act(async () => { sending = app.api.runTurn(drawRequest, false, []); });
  for (let attempt = 0; attempt < 400 && remote.requests.length === 0; attempt += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); });
  }
  assert.equal(remote.requests.length, 1);
  return { sending };
}

function assertMountedClean(app: Awaited<ReturnType<typeof mountedSolve>>) {
  const answer = app.api.conversation.at(-1);
  assert.equal(answer.role, "assistant");
  assert.doesNotMatch(answer.displayText, nodeFields);
  const element = app.view.container.querySelector(`[data-study-message-id="${answer.id}"]`);
  assert.ok(element);
  assert.doesNotMatch(element.textContent || "", leakedFields);
}

async function deliver(app: Awaited<ReturnType<typeof mountedSolve>>, remote: ReturnType<typeof mockTextStream>, parts: string[]) {
  for (const part of parts) {
    // Observe each prefix after the production client's 40ms UI buffer.
    await act(async () => { remote.emit(part); await new Promise(resolve => setTimeout(resolve, 50)); });
    assertMountedClean(app);
  }
}

for (const [name, marker, accepted] of [
  ["malformed node", screenshotMarker, false],
  ["strict node", standardMarker, true],
] as const) {
  test(`mounted on-demand chemistry ${name}: pending, final SVG and durable history keep the requested line`, async () => {
    const remote = mockTextStream(); const app = await mountedSolve();
    try {
      const { sending } = await startTurn(app, remote);
      await deliver(app, remote, [before, "<", "node-", marker.slice("<node-".length), "<diagram>", JSON.stringify(chemistryPlot).slice(0, 40)]);
      assert.ok(app.view.container.querySelector('.msc-diagram[data-state="drawing"]'));
      await deliver(app, remote, [JSON.stringify(chemistryPlot).slice(40), "</diagram>", after]);
      await act(async () => { remote.finish(); await sending; });
      assertMountedClean(app);
      const answer = app.api.conversation.at(-1);
      assert.equal(answer.displayText, before + after);
      assert.equal(answer.diagrams?.length, 1);
      assert.equal(Boolean(answer.evaluation), accepted);
      if (accepted) assert.equal(answer.evaluation.targetMessageId, app.api.conversation.at(-2).id);
      assert.ok(app.view.container.querySelector('.msc-diagram[data-state="done"] svg'));
      const saved = app.writes.at(-1)!;
      assert.doesNotMatch(saved.records.at(-1)!.displayText, leakedFields);
      const reopened = await restoreHistoryMessages({ ...saved.session, messages: saved.records }, noImages);
      await act(async () => { await app.api.resumeHistorySession(saved.session, reopened, {}); });
      assertMountedClean(app);
      assert.ok(app.view.container.querySelector('.msc-diagram[data-state="done"] svg'));
      assert.deepEqual(projectDiagramMessage(parseSolveReply(requestContentFor({ ...reopened.at(-1)!, role: "assistant" }), app.api.conversation.at(-2).id).text).diagrams, saved.records.at(-1)!.diagrams);
    } finally { app.view.unmount(); remote.restore(); }
  });
}

test("mounted on-demand chemistry stop: keeps a completed line, drops an unfinished second diagram and hides node metadata", async () => {
  const remote = mockTextStream(); const app = await mountedSolve();
  try {
    const { sending } = await startTurn(app, remote);
    await deliver(app, remote, [before, screenshotMarker, diagramMarker, after, '<diagram>{"schemaVersion":1,"type":"plot",']);
    assert.equal(app.view.container.querySelectorAll('.msc-diagram[data-state="done"]').length, 1);
    assert.equal(app.view.container.querySelectorAll('.msc-diagram[data-state="drawing"]').length, 1, JSON.stringify(app.api.conversation.at(-1)));
    await act(async () => { app.api.stopSolveGeneration(); await sending; });
    assertMountedClean(app);
    const answer = app.api.conversation.at(-1);
    assert.equal(answer.displayText, before + after);
    assert.equal(answer.generationStatus, "incomplete");
    assert.equal(answer.evaluation, undefined);
    assert.equal(answer.diagrams?.length, 1);
    assert.equal(app.view.container.querySelectorAll('.msc-diagram[data-state="drawing"]').length, 0);
    const saved = app.writes.at(-1)!;
    assert.doesNotMatch(saved.records.at(-1)!.displayText, leakedFields);
    assert.equal(saved.records.at(-1)!.diagrams?.length, 1);
    const reopened = await restoreHistoryMessages({ ...saved.session, messages: saved.records }, noImages);
    const request = String(requestContentFor({ ...reopened.at(-1)!, role: "assistant" }));
    assert.doesNotMatch(request, nodeFields);
    assert.equal((request.match(/<diagram>/g) || []).length, 1);
    assert.equal(projectDiagramMessage(request).displayText, before + after);
  } finally { app.view.unmount(); remote.restore(); }
});
