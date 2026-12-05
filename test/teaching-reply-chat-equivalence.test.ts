import test from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import React, { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";
import { encodeStudyStreamEvent } from "../shared/studyStreamEvents.ts";
import { createTeachingReplyProjector } from "../shared/teachingReply.ts";
import { projectDiagramMessage, restoreDiagramMarkers, validStoredDiagrams } from "../shared/diagramMessage.ts";
import { buildHistoryMessageRecords } from "../src/history/historyPersistence.ts";
import { buildExplainHistoryMessages } from "../src/explain/explainHistory.ts";
import { restoreHistoryMessages } from "../src/history/historyRestoration.ts";
import { requestContentFor } from "../src/solve/evaluationMarker.ts";
import { wrapDurableStudyFetch, persistFixtureHistory } from "./support-durable-study.ts";
import {
  oldConversationLive, oldConversationStop, oldChatFinal, oldExplainFollowUpFinal, oldChatRequestContent,
  conversationFixtures, legacyStudent, legacyDiagram, legacyBadNode, legacyValidNode, legacyPlot,
} from "./teaching-reply-chat-equivalence-reference.ts";

const vite = await createServer({ configFile: false, envFile: false, server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: DiagramText } = await vite.ssrLoadModule("/src/ui/DiagramText.tsx");
const { default: MathText } = await vite.ssrLoadModule("/src/ui/MathText.tsx");
const { default: Transcript } = await vite.ssrLoadModule("/src/ui/WorkingLineTranscript.tsx");
const { ChatMessages } = await vite.ssrLoadModule("/src/solve/conversationParts.tsx");
const { default: useChat } = await vite.ssrLoadModule("/src/chat/useChatThread.ts");
const { default: useExplain } = await vite.ssrLoadModule("/src/explain/useExplainSession.ts");
test.after(() => vite.close());

type Display = { displayText: string; apiContent?: unknown; diagrams?: unknown };
type Visible = { text: string; cards: (string | null)[]; html: string };
const visibleCache = new Map<string, Visible>();
function visibleHtml(message: Display, streaming: boolean, student = legacyStudent) {
  // React's known SSR layout-effect warning carries no visibility information.
  const original = console.error;
  console.error = (...args) => { if (!String(args[0]).startsWith("Warning: useLayoutEffect does nothing on the server")) original(...args); };
  try {
    return renderToStaticMarkup(React.createElement(DiagramText, {
      text: message.displayText, diagrams: message.diagrams, studentText: student, streaming,
      renderText: (text: string) => React.createElement(MathText, { text }),
    }));
  } finally { console.error = original; }
}
function visible(message: Display, streaming: boolean, student = legacyStudent): Visible {
  // Exhaustive splits repeatedly visit the exact same completed input. Cache
  // only identical renderer inputs; every distinct prefix is still rendered.
  const key = JSON.stringify([message.displayText, message.diagrams, streaming, student]);
  const cached = visibleCache.get(key); if (cached) return cached;
  const host = window.document.createElement("div"); host.innerHTML = visibleHtml(message, streaming, student);
  // React useId follows the fragment tree. Removing an invisible pending
  // fragment can renumber a visible SVG clip without changing its appearance.
  // Normalize both the definitions and their references, retaining geometry.
  Array.from(host.querySelectorAll("svg clipPath[id]")).forEach((clip, index) => {
    const oldId = clip.getAttribute("id")!; const stableId = `diagram-clip-${index}`;
    clip.setAttribute("id", stableId);
    host.querySelectorAll("[clip-path]").forEach(element => {
      if (element.getAttribute("clip-path") === `url(#${oldId})`) element.setAttribute("clip-path", `url(#${stableId})`);
    });
  });
  const result = { text: host.textContent || "", cards: Array.from(host.querySelectorAll(".msc-diagram")).map(card => card.getAttribute("data-state")),
    html: host.innerHTML };
  visibleCache.set(key, result); return result;
}
function finalFor(mode: "chat" | "explain", raw: string) {
  return mode === "chat" ? oldChatFinal(raw, { student: legacyStudent }) : oldExplainFollowUpFinal(raw, { student: legacyStudent });
}

for (const fixture of conversationFixtures) {
  test(`frozen pre-5c chat / explain reference: ${fixture.name}`, () => {
    for (const mode of ["chat", "explain"] as const) {
      const final = finalFor(mode, fixture.raw);
      assert.equal(final.displayText, fixture.finalText);
      assert.equal(final.apiContent, fixture.finalText);
      assert.equal(final.diagrams?.length || 0, fixture.diagrams || 0);
      assert.equal("evaluation" in final, false);
      if (mode === "chat") assert.equal((final as ReturnType<typeof oldChatFinal>).title, fixture.title || "");
      const record = buildHistoryMessageRecords([{ id: "answer", role: "assistant", ...final }])[0];
      assert.equal(record.displayText, fixture.finalText);
      assert.equal(record.diagrams?.length || 0, fixture.diagrams || 0);
      assert.equal(record.evaluation, undefined);
    }
    // Every possible two-part boundary, including the opening '<node-' prefix.
    for (let cut = 0; cut <= fixture.raw.length; cut++) {
      let raw = "";
      for (const delta of [fixture.raw.slice(0, cut), fixture.raw.slice(cut)]) {
        raw += delta;
        const live = oldConversationLive(raw);
        const rendered = visible(live, true);
        assert.doesNotMatch(rendered.text, /node-evaluation|<node-|schemaVersion|"verdict"|"fns"/i, `${fixture.name} at ${cut}`);
        assert.equal("evaluation" in live, false);
      }
      const stopped = oldConversationStop(raw);
      assert.doesNotMatch(visible(stopped, false).text, /node-evaluation|<node-|schemaVersion|"verdict"|"fns"/i);
      assert.equal(visible(stopped, false).cards.includes("drawing"), false);
      assert.equal("evaluation" in stopped, false);
    }
  });
}

const minimalDifferences = [
  { name: "title", raw: "Title:x", oldText: "Title:x", newText: "" },
  { name: "transcript", raw: "<题目原文>x</题目原文>y", oldText: "<题目原文>x</题目原文>y", newText: "y" },
  { name: "correct marker", raw: "<已正确待确认/>", oldText: "<已正确待确认/>", newText: "这道题你看起来做对了，是还有哪里想知道/不确定的吗？" },
  { name: "trailing space DOM", raw: "a ", oldText: "a ", newText: "a" },
  { name: "invalid diagram without alt", raw: "<diagram>{}</diagram>", oldText: "图 · 示意图这张图暂时无法可靠画出", newText: "图 · 示意图这张图暂时无法可靠画出" },
];
for (const difference of minimalDifferences) {
  // T4 user decision (2026-10-19): a closed empty-alt failure keeps its card.
  test(`${difference.name === "invalid diagram without alt" ? "T4 approved closed failure retention" : "frozen 5b difference evidence before the user decision"}: ${difference.name}`, () => {
    const projector = createTeachingReplyProjector({ student: legacyStudent, evaluation: false });
    const oldLive = visible(oldConversationLive(difference.raw), true);
    const newLive = visible(projector.push(difference.raw), true);
    assert.equal(oldLive.text, difference.oldText); assert.equal(newLive.text, difference.newText);
    if (difference.name === "invalid diagram without alt") assert.deepEqual(oldLive, newLive);
    else assert.notDeepEqual(oldLive, newLive);
    assert.equal(visible(oldConversationStop(difference.raw), false).text, difference.oldText);
    assert.equal(visible(projector.snapshotForStop(), false).text, difference.newText);
    if (difference.name === "invalid diagram without alt") {
      assert.deepEqual(oldLive.cards, ["failed"]); assert.deepEqual(newLive.cards, ["failed"]);
      assert.deepEqual(projector.snapshotForStop().diagrams, [{ at: 0, rejected: true, alt: "" }]);
    }
  });
}
test("T4 legacy displayOnly retained card restores as one safe durable failure", () => {
  const legacy = { displayText: "BeforeAfter", diagrams: [{ at: 6, rejected: true as const, alt: "", displayOnly: true as const, failedTitle: "Invalid range" }], hasInlineDiagram: true as const };
  const projector = createTeachingReplyProjector({ student: legacyStudent, evaluation: false, conversationDiagramCompatibility: true, retained: legacy });
  const live = projector.push("");
  const stop = projector.snapshotForStop();
  for (const snapshot of [live, stop]) {
    assert.deepEqual(snapshot.diagrams, [{ at: 6, rejected: true, alt: "", failedTitle: "Invalid range" }]);
    assert.deepEqual(visible(snapshot, false).cards, ["failed"]);
    assert.equal(visible(snapshot, false).text.includes("Invalid range"), true);
    const record = recordsFor(snapshot)!;
    assert.deepEqual(record.diagrams, [{ at: 6, rejected: true, alt: "" }]);
    assert.equal(validStoredDiagrams(record.diagrams, record.displayText), true);
    assert.deepEqual(projectDiagramMessage(restoreDiagramMarkers(record.displayText, record.diagrams), { student: legacyStudent }).diagrams,
      [{ at: 6, rejected: true, alt: "" }]);
    assert.doesNotMatch(JSON.stringify(record), /displayOnly|failedTitle|bad-json/);
  }
});
test("old explain follow-up final ignores title metadata; final DOM is unchanged", () => {
  const raw = "y\nTitle:x";
  const old = oldExplainFollowUpFinal(raw, { student: legacyStudent });
  const next = createTeachingReplyProjector({ student: legacyStudent, evaluation: false }).finish(raw);
  assert.equal("title" in old, false); assert.equal(next.title, "x");
  assert.deepEqual(visible(old, false), visible(next, false));
});

function conversationProjector(retained?: { displayText?: unknown; diagrams?: unknown }) {
  return createTeachingReplyProjector({ student: legacyStudent, evaluation: false, expectedTargetMessageId: "current-student",
    conversationDiagramCompatibility: true, retained });
}
function recordsFor(message: Display & Record<string, unknown>) {
  return buildHistoryMessageRecords([{ id: "synthetic-student", role: "user", displayText: legacyStudent },
    { id: "synthetic-answer", role: "assistant", ...message }]).at(-1);
}

// The oracle above remains frozen. T4 explicitly permits one new durable card
// for each closed failure without alt; all other graph and whitespace behavior stays equal.
const invalidRangeWithAlt = `<diagram>${JSON.stringify({ ...legacyPlot, title: "Invalid range", alt: "Read the words instead.", x: [1, 1] })}</diagram>`;
const invalidRangeWithoutAlt = `<diagram>${JSON.stringify({ ...legacyPlot, title: "Invalid range", alt: "", x: [1, 1] })}</diagram>`;
const graphFixtures = [
  ...conversationFixtures.filter(fixture => !["title", "transcript", "correct-marker"].includes(fixture.decision || "")),
  { name: "pure complete diagram", raw: legacyDiagram },
  { name: "pure pending diagram", raw: '<diagram>{"schemaVersion":1,"type":"plot",' },
  { name: "pure rejected diagram with description", raw: '<diagram>{"schemaVersion":9,"alt":"Use the explanation."}</diagram>' },
  { name: "diagram positions around a failed card", raw: `Left ${legacyDiagram} middle <diagram>{}</diagram> right.` },
  { name: "known plot invalid range title and description", raw: `Before ${invalidRangeWithAlt} after.` },
  { name: "known plot invalid range title without description", raw: `Before ${invalidRangeWithoutAlt} after.` },
  { name: "failed graph titles keep card order", raw: `Left ${legacyDiagram} middle ${invalidRangeWithAlt} next ${invalidRangeWithoutAlt} right.` },
  { name: "ordinary leading and trailing whitespace", raw: " \nCompare x < 2. \t\n" },
];
const t4EmptyAltPositions: Record<string, number[]> = {
  "closed invalid diagram without description": [0],
  "diagram positions around a failed card": ["Left  middle ".length],
  "known plot invalid range title without description": ["Before ".length],
  "failed graph titles keep card order": ["Left  middle  next ".length],
};
function t4ExpectedFinal(oldFinal: ReturnType<typeof finalFor>, positions: number[]) {
  const diagrams = [...(oldFinal.diagrams || []), ...positions.map(at => ({ at, rejected: true as const, alt: "" }))]
    .sort((a, b) => a.at - b.at);
  return { ...oldFinal, diagrams };
}
for (const fixture of graphFixtures) {
  test(`conversation candidate preserves old graph / whitespace rendering, saves and requests at every cut: ${fixture.name}`, () => {
    for (let cut = 0; cut <= fixture.raw.length; cut++) {
      const projector = conversationProjector();
      let raw = "";
      for (const delta of [fixture.raw.slice(0, cut), fixture.raw.slice(cut)]) {
        raw += delta;
        const next = projector.push(delta);
        const old = oldConversationLive(raw);
        assert.deepEqual(visible(next, true), visible(old, true), `live ${fixture.name}:${cut}`);
        assert.equal("evaluation" in next, false);
        assert.doesNotMatch(next.displayText, /node-evaluation|schemaVersion|"fns"|"verdict"/i);
        const partialStop = projector.snapshotForStop();
        const oldPartialStop = oldConversationStop(raw);
        assert.deepEqual(visible(partialStop, false), visible(oldPartialStop, false), `prefix stop ${fixture.name}:${cut}`);
        assert.deepEqual(recordsFor({ ...partialStop, generationStatus: "incomplete" }), recordsFor({ ...oldPartialStop, generationStatus: "incomplete" }), `prefix save ${fixture.name}:${cut}`);
        const savedPartial = recordsFor(partialStop); const savedOldPartial = recordsFor(oldPartialStop);
        assert.deepEqual(requestContentFor({ role: "assistant", ...savedPartial, apiContent: savedPartial?.displayText }),
          oldChatRequestContent({ role: "assistant", ...savedOldPartial, apiContent: savedOldPartial?.displayText }), `prefix outbound ${fixture.name}:${cut}`);
        // Empty / pure-diagram drafts are also tested through the mounted
        // transcript below, whose visibility depends on the legacy trim check.
      }
      const stopped = projector.snapshotForStop();
      const oldStopped = oldConversationStop(raw);
      assert.deepEqual(visible(stopped, false), visible(oldStopped, false), `stop ${fixture.name}:${cut}`);
      assert.deepEqual(recordsFor({ ...stopped, generationStatus: "incomplete" }), recordsFor({ ...oldStopped, generationStatus: "incomplete" }));
      assert.equal("evaluation" in stopped, false);
      assert.deepEqual(requestContentFor({ role: "assistant", ...recordsFor(stopped), apiContent: recordsFor(stopped)?.displayText }),
        oldChatRequestContent({ role: "assistant", ...recordsFor(oldStopped), apiContent: recordsFor(oldStopped)?.displayText }));
      const final = projector.finish();
      for (const mode of ["chat", "explain"] as const) {
        const oldFinal = finalFor(mode, raw);
        const positions = t4EmptyAltPositions[fixture.name];
        const expected = positions ? t4ExpectedFinal(oldFinal, positions) : oldFinal;
        if (positions) {
          assert.deepEqual(final.diagrams, expected.diagrams, `T4 card offsets ${mode} ${fixture.name}:${cut}`);
          assert.deepEqual(final.diagrams?.filter(card => card.rejected && card.alt === "").map(card => card.at), positions);
        }
        assert.deepEqual(visible(final, false), visible(expected, false), `final ${mode} ${fixture.name}:${cut}`);
        assert.deepEqual(recordsFor(final), recordsFor(expected));
      }
      assert.equal(final.evaluation, undefined);
      assert.equal("hasInlineDiagram" in final, false, "ephemeral legacy-render flag must not be attached to final results");
    }
  });
}

for (const fixture of conversationFixtures.filter(item => ["title", "transcript", "correct-marker"].includes(item.decision || ""))) {
  test(`approved internal-text cleanup is explicit, not graph equivalence: ${fixture.name}`, () => {
    const projector = conversationProjector();
    const oldText = visible(oldConversationLive(fixture.raw), true).text;
    const live = projector.push(fixture.raw);
    assert.equal(visible(live, true).text, fixture.finalText);
    assert.notEqual(visible(live, true).text, oldText);
    assert.equal(visible(projector.snapshotForStop(), false).text, fixture.finalText);
    assert.equal(projector.finish().evaluation, undefined);
    // Each possible boundary must finish with the same explicitly approved body.
    for (let cut = 0; cut <= fixture.raw.length; cut++) {
      const split = conversationProjector(); split.push(fixture.raw.slice(0, cut));
      const second = split.push(fixture.raw.slice(cut));
      assert.equal(visible(second, true).text, fixture.finalText);
      assert.equal(visible(split.snapshotForStop(), false).text, fixture.finalText);
      assert.equal(visible(split.finish(), false).text, fixture.finalText);
    }
  });
}

test("unchanged node-only delivery fixtures match 5b projector at every cut, without evaluation", () => {
  for (const fixture of conversationFixtures.filter(item => item.name.startsWith("node ") || item.name === "valid node is hidden without judgment")) {
    for (let cut = 0; cut <= fixture.raw.length; cut++) {
      const projector = createTeachingReplyProjector({ student: legacyStudent, evaluation: false, expectedTargetMessageId: "current-student" });
      let raw = "";
      for (const delta of [fixture.raw.slice(0, cut), fixture.raw.slice(cut)]) {
        raw += delta;
        assert.deepEqual(visible(projector.push(delta), true), visible(oldConversationLive(raw), true), `${fixture.name}:${cut}`);
      }
      assert.deepEqual(visible(projector.snapshotForStop(), false), visible(oldConversationStop(raw), false));
      const final = projector.finish();
      const oldFinal = oldChatFinal(raw, { student: legacyStudent });
      assert.equal(final.evaluation, undefined);
      assert.deepEqual(visible(final, false), visible(oldFinal, false));
      assert.deepEqual(buildHistoryMessageRecords([{ id: "answer", role: "assistant", ...final }])[0],
        buildHistoryMessageRecords([{ id: "answer", role: "assistant", ...oldFinal }])[0]);
    }
  }
});

test("outbound chat context preserves users and restores assistant diagrams without importing stored evaluation", () => {
  const diagramAnswer = oldChatFinal(`Before ${legacyDiagram} after.`, { student: legacyStudent });
  const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } };
  for (const apiContent of [
    `${legacyBadNode}Visible.`,
    [{ type: "text", text: "<node-" }, { type: "text", text: legacyBadNode.slice("<node-".length) + "Visible." }, image],
    diagramAnswer.apiContent,
  ]) {
    const assistant = { role: "assistant", apiContent, diagrams: typeof apiContent === "string" && apiContent === diagramAnswer.apiContent ? diagramAnswer.diagrams : undefined,
      evaluation: { schemaVersion: 1, source: "ai", verdict: "got_it", targetMessageId: "old-student" } };
    assert.deepEqual(requestContentFor({ ...assistant, evaluation: undefined }), oldChatRequestContent(assistant));
    const user = { role: "user", apiContent, diagrams: diagramAnswer.diagrams };
    assert.deepEqual(requestContentFor(user), oldChatRequestContent(user));
  }
});

const noop = () => {};
const initial = [
  { id: "question", role: "user", displayText: legacyStudent, apiContent: legacyStudent, imageDataUrls: [] },
  { id: "first-answer", role: "assistant", displayText: "Check the signs.", apiContent: "Check the signs.", imageDataUrls: [] },
];
const session = { id: "conversation-equivalence", createdAt: "2026-10-10T00:00:00Z", title: "Compare", subject: "math", problem: "Compare the lines.",
  explanation: legacyStudent, feedbackRaw: "Check the signs.", hadImage: false };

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
  return { requests, emit: (text: string) => event("delta", { text }),
    finish: () => { event("done", { finishReason: "stop" }); controller.close(); },
    fail: () => { event("error", { code: "provider_network_error" }); controller.close(); },
    dropObservers: () => { for (const job of transport.jobs.values()) { for (const observer of job.observers) observer.close(); job.observers.clear(); } },
    transport,
    restore: () => { globalThis.fetch = previous; } };
}
async function waitFor(condition: () => boolean) {
  for (let n = 0; n < 1500 && !condition(); n++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 2)); });
  assert.ok(condition(), "observable state within 3s");
}
let ownerCount = 0;
async function harness(mode: "chat" | "explain") {
  let api: any;
  const ownerId = `synthetic-conversation-owner-${++ownerCount}`;
  const writes: { session: any; messages: any[]; records: ReturnType<typeof buildHistoryMessageRecords> }[] = [];
  const save = async (messages: any[], currentSession: any) => {
    writes.push({ session: { ...currentSession }, messages: structuredClone(messages), records: buildHistoryMessageRecords(messages) });
    return persistFixtureHistory(ownerId, currentSession, writes.at(-1)!.records);
  };
  const deps = {
    accessToken: "synthetic-chat-equivalence-token", user: { id: ownerId }, refreshSession: async () => ({ access_token: "synthetic-chat-equivalence-token" }), clearSession: noop,
    authSessionMessage: "expired", allFreeMode: true, isAdmin: false, applyUsageResult: noop, onQuotaExhausted: noop,
    setSubscriptionNotice: noop, maxImagesThisTurn: 4, subject: "math", defaultSolveSubject: "math", defaultSubject: "math",
    handleSubjectChange: noop, handleTabChange: noop, tab: "explain", problemText: session.problem, setProblemText: noop, setChatInput: noop,
    setClassificationEditorEntryId: noop, setStopConfirmAction: noop, historyOwnerId: ownerId, historySessions: [],
    canPersistHistory: () => true, persistHistorySnapshot: async (p: any) => save(p.messages, p.session),
    persistChatHistory: async (s: any, m: any[]) => save(m, s),
    persistExplainHistory: async (p: any) => save(buildExplainHistoryMessages({ question: p.question, explanation: p.explanation, feedback: p.feedback,
      images: p.images, followUps: p.followUps, baseMessageIds: p.session.baseMessageIds, generationStatus: p.generationStatus,
      revisions: p.revisions, revisionId: p.revisionId }), p.session),
    makeSessionId: () => "synthetic-new-session", confirmStop: (run: () => void) => run(),
    questionQueue: { pendingQuestions: [], doneIds: [], selectedQuestionIds: [], setSelectedQuestionIds: noop, start: noop, reset: noop, markDone: noop },
  };
  function Probe() {
    api = (mode === "chat" ? useChat : useExplain)(deps);
    if (mode === "chat") return React.createElement(ChatMessages, { conversation: api.conversation, aiBusy: api.busy, transcriptMode: "chat", statusPool: "chat",
      sessionId: session.id, apiError: api.error, retryContext: api.retryContext, solveThinkingPhase: api.phase, onRetry: api.retry, MathText });
    return React.createElement(Transcript, { messages: api.messages, mode,
      initialStudentText: mode === "explain" ? legacyStudent : "", sessionId: session.id, MathText });
  }
  const view = await mount(() => React.createElement(Probe));
  await persistFixtureHistory(ownerId, session, buildHistoryMessageRecords(initial));
  await act(async () => { await api.resume(session, initial); });
  return { view, writes, get api() { return api; }, messages: () => mode === "chat" ? api.conversation : api.messages,
    send: async (question = "Continue x+1.") => {
      if (mode === "chat") { await act(async () => { api.setInput(question); }); return api.send(); }
      return api.followUp(question);
    }, resume: async (s: any, m: any[]) => { await act(async () => { await api.resume(s, m); }); } };
}

async function waitForProjectedReply(app: Awaited<ReturnType<typeof harness>>, raw: string) {
  const expected = visible(oldConversationLive(raw), true);
  // Queue admission, observer replay and the client's 40ms buffer each have
  // their own scheduling. Wait for the frozen projection to be delivered.
  await waitFor(() => isDeepStrictEqual(visible(app.messages().at(-1), true), expected));
}

const mountedCardCases = [
  { name: "pure complete graph", raw: legacyDiagram, end: "complete", live: "done", stopped: "done" },
  { name: "pure failed graph without description", raw: "<diagram>{}</diagram>", end: "stop", live: "failed", stopped: "failed" },
  { name: "failed graph persists on final", raw: "<diagram>{}</diagram>", end: "complete", live: "failed", stopped: "failed" },
  { name: "pure graph drawing placeholder", raw: '<diagram>{"schemaVersion":1,"type":"plot",', end: "stop", live: "drawing", stopped: undefined },
  { name: "failed known plot title with description", raw: `Before ${invalidRangeWithAlt} after.`, end: "stop", live: "failed", stopped: "failed", title: "Invalid range" },
  { name: "failed known plot title without description", raw: `Before ${invalidRangeWithoutAlt} after.`, end: "stop", live: "failed", stopped: "failed", title: "Invalid range" },
] as const;
for (const mode of ["chat", "explain"] as const) {
  for (const fixture of mountedCardCases) {
    test(`actual mounted ${mode} preserves ${fixture.name} from delivery to ${fixture.end} and canonical save`, async () => {
      const provider = remote(); const app = await harness(mode);
      let sending!: Promise<void>;
      try {
        await act(async () => { sending = app.send(); }); await waitFor(() => provider.requests.length === 1);
        await act(async () => { provider.emit(fixture.raw); });
        await waitForProjectedReply(app, fixture.raw);
        await waitFor(() => {
          const answer = app.messages().at(-1);
          const card = app.view.container.querySelector(`[data-study-message-id="${answer.id}"] .msc-diagram`);
          return card?.getAttribute("data-state") === fixture.live;
        });
        const liveAnswer = app.messages().at(-1);
        const liveElement = app.view.container.querySelector(`[data-study-message-id="${liveAnswer.id}"]`);
        assert.ok(liveElement);
        assert.deepEqual(Array.from(liveElement.querySelectorAll(".msc-diagram")).map(card => card.getAttribute("data-state")), [fixture.live]);
        if ("title" in fixture) assert.equal(liveElement.querySelector(".msc-diagram-title")?.textContent, `图 · ${fixture.title}`);
        assert.doesNotMatch(liveElement.textContent || "", /schemaVersion|node-evaluation|"fns"/i);
        assert.equal(liveAnswer.evaluation, undefined);
        if (fixture.end === "complete") await act(async () => { provider.finish(); await sending; });
        else await act(async () => { app.api.stop(); await sending; });
        const answer = app.messages().at(-1);
        const oldExpected = fixture.end === "complete" ? finalFor(mode, fixture.raw) : oldConversationStop(fixture.raw);
        const expected = fixture.end === "complete" && fixture.raw === "<diagram>{}</diagram>"
          ? { ...oldExpected, diagrams: [{ at: 0, rejected: true as const, alt: "" }] } : oldExpected;
        assert.deepEqual(visible(answer, false), visible(expected, false));
        if (fixture.raw === "<diagram>{}</diagram>") {
          assert.deepEqual(answer.diagrams?.map((card: { at: number; rejected?: true; alt?: string }) =>
            ({ at: card.at, rejected: card.rejected, alt: card.alt })), [{ at: 0, rejected: true, alt: "" }]);
        }
        const answerElement = app.view.container.querySelector(`[data-study-message-id="${answer.id}"]`);
        assert.ok(answerElement);
        assert.deepEqual(Array.from(answerElement.querySelectorAll(".msc-diagram")).map(card => card.getAttribute("data-state")), fixture.stopped ? [fixture.stopped] : []);
        assert.equal(answer.evaluation, undefined);
        const saved = app.writes.at(-1)!;
        assert.deepEqual(saved.records.at(-1), buildHistoryMessageRecords([...saved.messages.slice(0, -1), { id: answer.id, role: "assistant", ...expected,
          ...(fixture.end === "complete" ? {} : { generationStatus: "incomplete" }) }]).at(-1));
        assert.doesNotMatch(JSON.stringify(saved.records.at(-1)), /displayOnly|hasInlineDiagram|failedTitle|pending/);
      } finally { app.view.unmount(); provider.restore(); }
    });
  }
  test(`actual mounted ${mode} observer reconnect replays the original graph once and continues the same task`, async () => {
    const provider = remote(); const app = await harness(mode);
    let sending!: Promise<void>;
    const raw = `Before ${legacyDiagram} after.`;
    try {
      await act(async () => { sending = app.send(); }); await waitFor(() => provider.requests.length === 1);
      await act(async () => { provider.emit(raw); });
      await waitForProjectedReply(app, raw);
      const originalId = app.messages().at(-1).id;
      assert.equal(app.view.container.querySelectorAll('.msc-diagram[data-state="done"]').length, 1);
      await act(async () => { provider.dropObservers(); });
      await waitFor(() => provider.transport.calls.filter(call => call.path.includes("study-reply-stream")).length === 2);
      await waitForProjectedReply(app, raw);
      assert.equal(app.messages().at(-1).id, originalId);
      assert.deepEqual(visible(app.messages().at(-1), false), visible(oldConversationStop(raw), false));
      assert.equal(app.view.container.querySelectorAll('.msc-diagram[data-state="done"]').length, 1);
      await act(async () => { provider.emit(" Continue."); provider.finish(); await sending; });
      assert.deepEqual(visible(app.messages().at(-1), false), visible(finalFor(mode, raw + " Continue."), false));
      assert.equal(provider.requests.length, 1, "read-only reconnect cannot re-run the provider");
      assert.equal(app.view.container.querySelectorAll('.msc-diagram').length, 1);
      assert.equal(app.writes.at(-1)!.records.at(-1)?.diagrams?.length, 1);
      assert.equal(app.messages().at(-1).id, originalId);
      assert.equal(app.messages().at(-1).evaluation, undefined);
    } finally { app.view.unmount(); provider.restore(); }
  });
  for (const fixture of [
    { name: "with description", raw: `Before ${invalidRangeWithAlt} after.`, savedGraphs: 1, ending: "failure" },
    { name: "without description", raw: `Before ${invalidRangeWithoutAlt} after.`, savedGraphs: 1, ending: "stop" },
  ]) {
    test(`actual mounted ${mode} ${fixture.ending} failed plot ${fixture.name} keeps its old title on same-generation no-delta retry; reopened history follows old rules`, async () => {
      const provider = remote(); const app = await harness(mode);
      let sending!: Promise<void>;
      const expected = oldConversationStop(fixture.raw);
      try {
        await act(async () => { sending = app.send(); }); await waitFor(() => provider.requests.length === 1);
        await act(async () => { provider.emit(fixture.raw); });
        await waitForProjectedReply(app, fixture.raw);
        await act(async () => { if (fixture.ending === "failure") provider.fail(); else app.api.stop(); await sending; });
        const originalId = app.messages().at(-1).id;
        assert.deepEqual(visible(app.messages().at(-1), false), visible(expected, false));
        assert.equal(app.view.container.querySelector(`[data-study-message-id="${originalId}"] .msc-diagram-title`)?.textContent, "图 · Invalid range");
        await act(async () => { await (mode === "chat" ? app.api.retry() : app.api.followUp("Continue x+1.")); });
        assert.equal(provider.requests.length, 1, "terminal tasks cannot start another same-generation provider request");
        assert.equal(app.messages().at(-1).id, originalId);
        assert.deepEqual(visible(app.messages().at(-1), false), visible(expected, false), "same-generation retry's initial snapshot keeps the old failed title and description");
        assert.equal(app.view.container.querySelector(`[data-study-message-id="${originalId}"] .msc-diagram-title`)?.textContent, "图 · Invalid range");
        assert.deepEqual(visible(app.messages().at(-1), false), visible(expected, false), "stop before a new delta keeps the same failed card");
        const saved = app.writes.at(-1)!;
        const expectedRecord = buildHistoryMessageRecords([...saved.messages.slice(0, -1), { id: originalId, role: "assistant", ...expected, generationStatus: "incomplete" }]).at(-1);
        assert.deepEqual(saved.records.at(-1), expectedRecord);
        assert.equal(saved.records.at(-1)?.diagrams?.length || 0, fixture.savedGraphs);
        assert.doesNotMatch(JSON.stringify(saved.records.at(-1)), /failedTitle|displayOnly|hasInlineDiagram|Invalid range/);
        const restored = await restoreHistoryMessages({ ...saved.session, messages: saved.records }, { getImage: async () => null, readImage: async () => { assert.fail("text-only fixture cannot read an image"); } });
        await app.resume({ ...session, ...saved.session }, restored);
        const restoredAnswer = app.messages().at(-1);
        assert.equal(restoredAnswer.id, originalId);
        assert.equal(app.view.container.querySelectorAll('.msc-diagram[data-state="failed"]').length, fixture.savedGraphs);
        if (fixture.savedGraphs) assert.equal(app.view.container.querySelector(`[data-study-message-id="${originalId}"] .msc-diagram-title`)?.textContent, "图 · 示意图", "old stored rejected diagrams retain the description, not the original invalid spec title");
        await act(async () => { await (mode === "chat" ? app.api.retry() : app.api.followUp("Continue x+1.")); });
        assert.equal(provider.requests.length, 1);
        assert.equal(app.messages().at(-1).id, originalId);
        assert.equal(app.view.container.querySelectorAll('.msc-diagram').length, fixture.ending === "stop" ? 1 : 0,
          "a stopped task cannot restart or lose its restored T4 failure card");
        assert.equal(app.messages().at(-1).evaluation, undefined);
      } finally { app.view.unmount(); provider.restore(); }
    });
  }
  test(`actual mounted ${mode} applies approved metadata cleanup and preserves title / no-judgment behavior`, async () => {
    const provider = remote(); const app = await harness(mode);
    let sending!: Promise<void>;
    const raw = `${legacyValidNode}<题目原文>x</题目原文>Visible.<已正确待确认/>\nTitle:New title`;
    const expectedBody = "Visible.这道题你看起来做对了，是还有哪里想知道/不确定的吗？";
    try {
      await act(async () => { sending = app.send(); }); await waitFor(() => provider.requests.length === 1);
      await act(async () => { provider.emit(raw); });
      await waitFor(() => app.messages().at(-1).displayText.trim() === expectedBody);
      let answer = app.messages().at(-1);
      assert.equal(answer.displayText.trim(), expectedBody);
      assert.equal(answer.evaluation, undefined);
      assert.doesNotMatch(app.view.container.querySelector(`[data-study-message-id="${answer.id}"]`)?.textContent || "", /node-evaluation|题目原文|已正确待确认|Title:New/);
      await act(async () => { provider.finish(); await sending; });
      answer = app.messages().at(-1);
      assert.equal(answer.displayText, expectedBody); assert.equal(answer.evaluation, undefined);
      // 这是已有对话的第二轮：模型即使又写了标题行，也只从显示里去掉，不改历史标题（只有第一轮定标题）。
      assert.equal(app.writes.at(-1)!.session.title, session.title);
    } finally { app.view.unmount(); provider.restore(); }
  });
}
for (const mode of ["chat", "explain"] as const) {
  for (const ending of ["complete", "stop", "failure"] as const) {
    test(`actual mounted ${mode} matches frozen graph rendering, ${ending}, save, reopen and follow-up`, async () => {
      const provider = remote(); const app = await harness(mode);
      let sending!: Promise<void>;
      try {
        await act(async () => { sending = app.send(); }); await waitFor(() => provider.requests.length === 1);
        let raw = "";
        const parts = ["<", "node-", legacyBadNode.slice("<node-".length), "Before $x<2$. ", "<diagram>", legacyDiagram.slice("<diagram>".length, -"</diagram>".length), "</diagram>", " after."];
        if (ending !== "complete") parts.push('<diagram>{"schemaVersion":1,"type":"plot",');
        for (const part of parts) {
          raw += part;
          await act(async () => { provider.emit(part); });
          await waitForProjectedReply(app, raw);
          const answer = app.messages().at(-1);
          assert.deepEqual(visible(answer, true), visible(oldConversationLive(raw), true));
          assert.equal(answer.evaluation, undefined);
          const rendered = app.view.container.querySelector(`[data-study-message-id="${answer.id}"]`);
          assert.ok(rendered); assert.doesNotMatch(rendered.textContent || "", /<node-|node-evaluation|schemaVersion|"verdict"|"fns"/i);
          assert.equal(rendered.querySelectorAll('.msc-diagram[data-state="drawing"]').length, visible(oldConversationLive(raw), true).cards.filter(state => state === "drawing").length);
        }
        if (ending === "complete") await act(async () => { provider.finish(); await sending; });
        else if (ending === "stop") await act(async () => { app.api.stop(); await sending; });
        else await act(async () => { provider.fail(); await sending; });
        const answer = app.messages().at(-1);
        const expected = ending === "complete" ? finalFor(mode, raw) : oldConversationStop(raw);
        assert.deepEqual(visible(answer, false), visible(expected, false));
        assert.equal(answer.evaluation, undefined); assert.equal(answer.generationStatus, ending === "complete" ? undefined : "incomplete");
        assert.equal(app.api.busy, false); assert.equal(Boolean(app.api.error), ending !== "complete");
        assert.equal(app.view.container.querySelectorAll('.msc-diagram[data-state="drawing"]').length, 0);
        assert.equal(app.view.container.querySelectorAll('.msc-diagram[data-state="done"]').length, 1);
        const saved = app.writes.at(-1)!;
        assert.deepEqual(saved.records.at(-1), buildHistoryMessageRecords([...saved.messages.slice(0, -1), { id: answer.id, role: "assistant", ...expected,
          ...(ending === "complete" ? {} : { generationStatus: "incomplete" }) }]).at(-1));
        const restored = await restoreHistoryMessages({ ...saved.session, messages: saved.records }, { getImage: async () => null, readImage: async () => { assert.fail("text-only fixture cannot read an image"); } });
        await app.resume({ ...session, ...saved.session }, restored);
        assert.equal(app.view.container.querySelectorAll('.msc-diagram[data-state="done"]').length, 1);
        assert.equal(app.messages().at(-1).evaluation, undefined);
        const userText = `Next ${legacyValidNode}`;
        await act(async () => { sending = app.send(userText); }); await waitFor(() => provider.requests.length === 2);
        const history = provider.requests[1].messages.filter(message => message.role === "assistant");
        assert.ok(history.some(message => typeof message.content === "string" && message.content.includes("<diagram>")), "reopened diagram is restored for model context");
        assert.ok(history.every(message => !JSON.stringify(message.content).includes("node-evaluation")));
        assert.ok(provider.requests[1].messages.some(message => message.role === "user" && JSON.stringify(message.content).includes("node-evaluation")), "user content stays unchanged");
        await act(async () => { provider.emit("Continue."); provider.finish(); await sending; });
      } finally { app.view.unmount(); provider.restore(); }
    });
  }
}

for (const mode of ["chat", "explain"] as const) {
  test(`preserved historical ${mode} retry drops a restored structured diagram before the first delta`, async () => {
    const provider = remote(); const app = await harness(mode);
    const question = { id: "follow-up-question", role: "user", apiContent: "Continue x+1.", displayText: "Continue x+1." };
    const draft = { id: "retained-answer", role: "assistant", ...oldChatFinal(`Before ${legacyDiagram} after.`, { student: legacyStudent }), generationStatus: "incomplete" };
    const records = buildHistoryMessageRecords([...initial, question, draft]);
    const restored = await restoreHistoryMessages({ ...session, messages: records }, { getImage: async () => null, readImage: async () => { assert.fail("text-only fixture cannot read an image"); } });
    let sending!: Promise<void>;
    try {
      await app.resume(session, restored);
      assert.equal(app.view.container.querySelectorAll('.msc-diagram[data-state="done"]').length, 1);
      await act(async () => { sending = mode === "chat" ? app.api.retry() : app.api.followUp(question.displayText); });
      await waitFor(() => provider.requests.length === 1);
      assert.equal(app.messages().at(-1).id, draft.id);
      assert.equal(app.messages().at(-1).diagrams, undefined);
      assert.equal(app.view.container.querySelectorAll('.msc-diagram').length, 0);
      const replacement = createTeachingReplyProjector({ student: legacyStudent, evaluation: false, retained: restored.at(-1) }).push("");
      assert.deepEqual(visible(replacement, false).cards, ["done"]);
      await act(async () => { app.api.stop(); await sending; });
    } finally { app.view.unmount(); provider.restore(); }
  });
}
