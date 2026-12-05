import test from "node:test";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import React, { act, useState } from "react";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { mount } from "./support-dom.ts";
import { persistFixtureHistory, wrapDurableStudyFetch } from "./support-durable-study.ts";
import { encodeSseEvent } from "../shared/sse.ts";
import { validStoredDiagrams } from "../shared/diagramMessage.ts";
import type UseSolveType from "../src/solve/useSolveSession.ts";
import type { SolveSessionDeps } from "../src/solve/useSolveSession.ts";
import type DiagramTextType from "../src/ui/DiagramText.tsx";

const vite = await createServer({ root: fileURLToPath(new URL("../", import.meta.url)), configFile: false, envFile: false,
  plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent",
  optimizeDeps: { noDiscovery: true, include: [] } });
const { default: useSolve } = await vite.ssrLoadModule("/src/solve/useSolveSession.ts") as { default: typeof UseSolveType };
const { default: DiagramText } = await vite.ssrLoadModule("/src/ui/DiagramText.tsx") as { default: typeof DiagramTextType };
test.after(() => vite.close());

type Api = ReturnType<typeof UseSolveType>;
type Snapshot = Parameters<SolveSessionDeps["persistHistorySnapshot"]>[0];
const noop = () => {};
const stem = "Describe the shape of this quadratic.";
const forbid = ["(1, 2)", "x=1"];
const spec = { schemaVersion: 1, type: "plot", title: "Compare the points", alt: "A marked point lies above the origin.",
  x: [-2, 4], y: [-2, 5], fns: [{ expr: "x^2", label: "Given parabola", role: "given" }],
  points: [{ x: 1, y: 2, label: "Vertex (1, 2)", role: "given" }, { x: 0, y: 0, label: "Origin", role: "given" }] };
const reply = `Compare these points.\n<diagram>${JSON.stringify(spec)}</diagram>\nWhat do you notice?`;
const restored = [
  { id: "practice-user", role: "user", displayText: stem, apiContent: stem },
  { id: "practice-assistant", role: "assistant", displayText: "Compare the marked point.", apiContent: "Compare the marked point." },
];

async function harness(historySessions: any[] = [], renderDiagrams = false) {
  let api!: Api;
  let setCaption!: React.Dispatch<React.SetStateAction<string>>;
  let owner = `synthetic-owner-a-${crypto.randomUUID()}`;
  let caption = "";
  let sequence = 0;
  const snapshots: Snapshot[] = [];
  const questionQueue: SolveSessionDeps["questionQueue"] = { pendingQuestions: null, doneIds: [], selectedQuestionIds: [],
    source: { text: "", images: [] }, setSelectedQuestionIds: noop, start: noop, reset: noop, markDone: noop };
  function Probe() {
    const [problemText, setProblemText] = useState("");
    setCaption = setProblemText; caption = problemText;
    api = useSolve({ accessToken: "synthetic-test-token", user: { id: owner },
      refreshSession: async () => ({ access_token: "synthetic-test-token" }), clearSession: noop,
      allFreeMode: true, isAdmin: false, applyUsageResult: noop, setSubscriptionNotice: noop,
      maxImagesThisTurn: 4, subject: "math", defaultSolveSubject: "math", defaultSubject: "math", tab: "solve",
      handleSubjectChange: noop, handleTabChange: noop, problemText, setProblemText, setChatInput: noop,
      setClassificationEditorEntryId: noop, setStopConfirmAction: noop, historyOwnerId: owner, historySessions,
      restoreHistoryMessages: async session => session.messages,
      persistedImageStateFromSession: () => ({ persistedMessageImageIds: {} }), canPersistHistory: () => true,
      persistHistorySnapshot: async payload => {
        if (payload.isCurrent && !payload.isCurrent()) return false;
        await persistFixtureHistory(payload.ownerId || owner, payload.session, payload.messages);
        snapshots.push(JSON.parse(JSON.stringify(payload)) as Snapshot);
        return true;
      },
      makeSessionId: () => `practice-session-${++sequence}`, questionQueue });
    const message = api.conversation.at(-1);
    return React.createElement("div", null, renderDiagrams
      ? React.createElement(DiagramText, { text: message?.displayText || "", diagrams: message?.diagrams,
        streaming: api.aiBusy, renderText: text => React.createElement("span", null, text) })
      : message?.displayText || "");
  }
  const view = await mount(() => React.createElement(Probe));
  return { view, snapshots, get api() { return api; }, get caption() { return caption; },
    setCaption: async (value: string) => { await act(async () => { setCaption(value); }); },
    setOwner: async (value: string) => { owner = value; await view.rerender(); } };
}
type Harness = Awaited<ReturnType<typeof harness>>;

function server(stream = false) {
  const original = globalThis.fetch;
  const requests: any[] = [];
  const providerSignals: Array<AbortSignal | null> = [];
  const observers: Array<{ jobId: string; signal: AbortSignal | null }> = [];
  let channel: ReadableStreamDefaultController<Uint8Array> | undefined;
  let closed = false;
  const queue = wrapDurableStudyFetch(async (url, init = {}) => {
    assert.match(String(url), /\/api\/ask-claude$/);
    const body = JSON.parse(String(init.body)); requests.push(body);
    providerSignals.push(init.signal || null);
    if (!stream) return Response.json({ text: reply });
    return new Response(new ReadableStream<Uint8Array>({ start(value) {
      channel = value;
      value.enqueue(new TextEncoder().encode(encodeSseEvent("start", { requestId: "practice-stream" })));
    } }), { headers: { "Content-Type": "text/event-stream" } });
  }, { stream });
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes("/study-reply-stream?")) observers.push({
      jobId: new URL(String(url), "http://localhost").searchParams.get("jobId") || "",
      signal: init.signal || null,
    });
    return queue(url, init);
  };
  const emit = (event: string, data: unknown) => channel!.enqueue(new TextEncoder().encode(encodeSseEvent(event, data)));
  const finish = () => { if (channel && !closed) { closed = true; emit("done", { finishReason: "stop" }); channel.close(); } };
  const disconnectObservers = () => {
    for (const job of queue.jobs.values()) {
      for (const observer of job.observers) observer.error(new Error("Synthetic observer connection lost"));
      job.observers.clear();
    }
  };
  return { requests, providerSignals, observers, jobs: queue.jobs, calls: queue.calls,
    ready: () => !!channel && [...queue.jobs.values()].some(job => job.observers.size > 0),
    delta: (text: string) => emit("delta", { text }), finish, disconnectObservers,
    restore: () => { finish(); globalThis.fetch = original; } };
}

async function first(h: Harness) { await act(async () => { await h.api.runTurn("", true); }); }
async function followUp(h: Harness) { await act(async () => { await h.api.runTurn("How should I compare them?", false); }); }
async function practice(h: Harness, nextStem = stem, labels = forbid) {
  await act(async () => { await h.api.startPractice({ stem: nextStem, forbid: labels }); });
}
async function waitFor(condition: () => boolean) {
  for (let i = 0; i < 500 && !condition(); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 4)); });
  assert.ok(condition(), "observable condition within 2s");
}
function assertRequest(body: any, labels: string[]) {
  assert.deepEqual(body.diagramForbid, labels);
  assert.equal(body.mode, "solve");
  assert.equal(body.modelKey, "default");
  const modelMessages = JSON.stringify(body.messages);
  for (const label of labels) assert.equal(modelMessages.includes(label), false, "forbid metadata is not appended to model messages");
}
function assertFiltered(message: any) {
  assert.equal(message.role, "assistant");
  assert.equal(message.diagrams?.length, 1);
  const plot = message.diagrams[0].spec;
  assert.equal(plot.type, "plot");
  assert.equal(plot.points[0].label, "");
  assert.deepEqual([plot.points[0].x, plot.points[0].y], [1, 2], "the forbid list changes labels, not plotted values");
  assert.equal(plot.points[1].label, "Origin");
  assert.equal(plot.fns[0].label, "Given parabola");
  assert.doesNotMatch(message.displayText, /schemaVersion|<\/?diagram>/);
  assert.equal(validStoredDiagrams(message.diagrams, message.displayText, { forbid }), true);
}

test("generated practice binds the trimmed first caption and keeps diagramForbid on follow-ups and saved sessions", async () => {
  const s = server(); const h = await harness();
  try {
    await practice(h);
    assert.equal(h.caption, stem);
    await h.setCaption(`  ${stem}\n`);
    await first(h);
    assertRequest(s.requests[0], forbid);
    assert.equal(h.snapshots.at(-1)!.session.source, "generated_practice");
    assert.deepEqual((h.snapshots.at(-1)!.session as any).diagramForbid, forbid);
    const copied = h.api.getActiveDiagramForbid(`  ${stem}\n`)!;
    assert.deepEqual(copied, forbid);
    copied[0] = "mutated caller copy";
    assert.deepEqual(h.api.getActiveDiagramForbid(stem), forbid, "the Save-question getter does not expose mutable session metadata");
    assert.equal(h.api.getActiveDiagramForbid("Describe a different curve."), undefined, "a changed saved question cannot inherit this practice's bounds");
    assertFiltered(h.api.conversation.at(-1));
    await followUp(h);
    assert.equal(s.requests.length, 2);
    assertRequest(s.requests[1], forbid);
    assert.deepEqual((h.snapshots.at(-1)!.session as any).diagramForbid, forbid);
    assertFiltered(h.snapshots.at(-1)!.messages.at(-1));
  } finally { h.view.unmount(); s.restore(); }
});

test("editing the practice caption before first send drops its pending list for the entire resulting session", async () => {
  const s = server(); const h = await harness();
  try {
    await practice(h);
    await h.setCaption("Describe a different curve.");
    await first(h);
    await followUp(h);
    assert.equal(s.requests.length, 2);
    for (const body of s.requests) assert.equal(body.diagramForbid, undefined);
    assert.equal((h.snapshots.at(-1)!.session as any).diagramForbid, undefined);
    assert.equal(h.api.conversation.at(-1)?.diagrams?.[0].spec?.type, "plot");
    assert.equal((h.api.conversation.at(-1)?.diagrams?.[0].spec as any).points[0].label, "Vertex (1, 2)");
  } finally { h.view.unmount(); s.restore(); }
});

test("starting another practice replaces the pending list and reset clears it before a manual first turn", async () => {
  const s = server(); const h = await harness();
  try {
    await practice(h);
    await practice(h, "Describe a second quadratic.", ["x=2"]);
    await first(h);
    assertRequest(s.requests[0], ["x=2"]);
    await act(async () => { await h.api.resetSolve(); });
    assert.equal(h.api.getActiveDiagramForbid(), undefined);
    await h.setCaption(stem);
    await first(h);
    assert.equal(s.requests[1].diagramForbid, undefined);
    assert.equal((h.snapshots.at(-1)!.session as any).diagramForbid, undefined);
    assert.equal(h.snapshots.at(-1)!.session.source, "manual");
  } finally { h.view.unmount(); s.restore(); }
});

test("resetting an unsent practice discards its pending binding", async () => {
  const s = server(); const h = await harness();
  try {
    await practice(h);
    await act(async () => { await h.api.resetSolve(); });
    await h.setCaption(stem);
    await first(h);
    assert.equal(s.requests[0].diagramForbid, undefined);
  } finally { h.view.unmount(); s.restore(); }
});

for (const bound of [false, true]) test(`owner switch clears ${bound ? "a bound" : "an unsent"} practice list before a new first turn`, async () => {
  const s = server(); const h = await harness();
  const nextOwner = `synthetic-owner-b-${crypto.randomUUID()}`;
  try {
    await practice(h);
    if (bound) await first(h);
    await h.setOwner(nextOwner);
    assert.equal(h.api.getActiveDiagramForbid(), undefined);
    await h.setCaption(stem);
    await first(h);
    assert.equal(s.requests.at(-1).diagramForbid, undefined);
    assert.equal((h.snapshots.at(-1)!.session as any).diagramForbid, undefined);
    assert.equal(h.snapshots.at(-1)!.ownerId, nextOwner);
  } finally { h.view.unmount(); s.restore(); }
});

test("history continuation restores a valid practice list and ignores an invalid legacy list", async () => {
  const s = server(); const h = await harness();
  try {
    const session = { id: "practice-history", createdAt: "2026-10-09T10:00:00.000Z", title: stem, problem: stem,
      subject: "math", diagramForbid: forbid };
    await act(async () => { await h.api.resumeHistorySession(session, restored, {}); });
    await followUp(h);
    assertRequest(s.requests[0], forbid);
    assert.deepEqual((h.snapshots.at(-1)!.session as any).diagramForbid, forbid);
    assertFiltered(h.api.conversation.at(-1));
    await act(async () => { await h.api.resumeHistorySession({ ...session, id: "invalid-practice-history", diagramForbid: [7] }, restored, {}); });
    await followUp(h);
    assert.equal(s.requests[1].diagramForbid, undefined);
    assert.equal((h.snapshots.at(-1)!.session as any).diagramForbid, undefined);
  } finally { h.view.unmount(); s.restore(); }
});

test("fresh redo binds the saved practice entry list and an edited redo caption discards it", async () => {
  const s = server(); const h = await harness();
  try {
    const entry = { id: "practice-wrong-entry", problem: stem, subject: "math", diagramForbid: forbid };
    await act(async () => { await h.api.openForRedo(entry); });
    await first(h);
    assertRequest(s.requests[0], forbid);
    assert.equal(h.snapshots.at(-1)!.session.wrongBookEntryId, entry.id);
    assertFiltered(h.api.conversation.at(-1));
    await act(async () => { await h.api.openForRedo(entry); });
    await h.setCaption("A changed redo problem.");
    await first(h);
    assert.equal(s.requests[1].diagramForbid, undefined);
  } finally { h.view.unmount(); s.restore(); }
});

test("resumed redo uses the saved session list rather than a different entry list", async () => {
  const session = { id: "redo-practice-history", createdAt: "2026-10-09T10:00:00.000Z", updatedAt: "2026-10-09T10:00:00.000Z",
    title: stem, problem: stem, subject: "math", wrongBookEntryId: "practice-entry", completed: false, diagramForbid: forbid, messages: restored };
  const s = server(); const h = await harness([session]);
  try {
    await act(async () => { await h.api.viewFullRedoConversation({ id: "practice-entry", problem: stem, subject: "math", diagramForbid: ["x=9"] }); });
    await followUp(h);
    assertRequest(s.requests[0], forbid);
    assert.equal(h.snapshots.at(-1)!.session.id, session.id);
    assert.deepEqual((h.snapshots.at(-1)!.session as any).diagramForbid, forbid);
    assertFiltered(h.api.conversation.at(-1));
  } finally { h.view.unmount(); s.restore(); }
});

test("live and settled streamed practice diagrams apply the same forbid list before saving", async () => {
  const s = server(true); const h = await harness(); let running!: Promise<void>;
  try {
    await practice(h);
    await act(async () => { running = h.api.runTurn("", true); });
    for (let i = 0; i < 250 && !s.ready(); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 4)); });
    assert.ok(s.ready());
    assertRequest(s.requests[0], forbid);
    await act(async () => { s.delta(reply); });
    for (let i = 0; i < 250 && !h.api.conversation.at(-1)?.diagrams?.length; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 4)); });
    assert.equal(h.api.aiBusy, true, "the diagram is checked before transport completion");
    assertFiltered(h.api.conversation.at(-1));
    await act(async () => { s.finish(); await running; });
    assert.equal(h.api.aiBusy, false);
    assertFiltered(h.api.conversation.at(-1));
    assertFiltered(h.snapshots.at(-1)!.messages.at(-1));
    assert.deepEqual((h.snapshots.at(-1)!.session as any).diagramForbid, forbid);
  } finally { h.view.unmount(); s.restore(); }
});

test("reconnecting a practice observer keeps the original job and filtered diagram without another provider call", async () => {
  const s = server(true); const h = await harness(); let running!: Promise<void>;
  const split = reply.indexOf("</diagram>") - 3;
  try {
    await practice(h);
    await act(async () => { running = h.api.runTurn("", true); });
    await waitFor(s.ready);
    assertRequest(s.requests[0], forbid);
    const job = [...s.jobs.values()][0];
    const messageId = h.api.conversation.at(-1)?.id;
    await act(async () => { s.delta(reply.slice(0, split)); });
    await waitFor(() => !!h.api.conversation.at(-1)?.diagrams?.some((diagram: any) => diagram.pending));
    await act(async () => { s.disconnectObservers(); });
    await waitFor(() => s.observers.length === 2);
    assert.deepEqual(s.observers.map(observer => observer.jobId), [job.jobId, job.jobId]);
    assert.equal(job.providerCalls, 1);
    assert.equal(s.requests.length, 1);
    assert.equal(s.calls.filter(call => call.path.endsWith("/study-reply-submit")).length, 1);
    assert.equal(s.providerSignals[0], null, "the Queue provider has no browser observer signal");
    await act(async () => { s.delta(reply.slice(split)); s.finish(); await running; });
    assert.equal(job.status, "succeeded");
    assert.equal(job.providerCalls, 1);
    assert.equal(h.api.conversation.at(-1)?.id, messageId);
    assert.equal(h.api.conversation.filter(message => message.role === "assistant").length, 1);
    assertFiltered(h.api.conversation.at(-1));
    assertFiltered(h.snapshots.at(-1)!.messages.at(-1));
    assert.deepEqual(h.snapshots.at(-1)!.session.diagramForbid, forbid);
  } finally { h.view.unmount(); s.restore(); }
});

test("an unsent redo review draft restores the entry's pending practice binding", async () => {
  const s = server(); const h = await harness();
  const entry = { id: "unsent-practice-entry", problem: stem, subject: "math", diagramForbid: forbid };
  try {
    await act(async () => { await h.api.openForRedo(entry); });
    const draft = JSON.parse(JSON.stringify(h.api.reviewDraft)) as NonNullable<Api["reviewDraft"]>;
    assert.equal(draft.session, null);
    assert.deepEqual(draft.conversation, []);
    await act(async () => { await h.api.resetSolve(); });
    await act(async () => { assert.equal(h.api.restoreReviewDraft(draft, entry), true); });
    assert.equal(h.caption, stem);
    await first(h);
    assertRequest(s.requests[0], forbid);
    assert.equal(h.snapshots.at(-1)!.session.wrongBookEntryId, entry.id);
    assertFiltered(h.api.conversation.at(-1));
  } finally { h.view.unmount(); s.restore(); }
});

test("switching owners during a bound practice stream prevents a stale follow-up request", async () => {
  const s = server(true); const h = await harness(); let running!: Promise<void>;
  try {
    await practice(h);
    await act(async () => { running = h.api.runTurn("", true); });
    await waitFor(s.ready);
    assertRequest(s.requests[0], forbid);
    const job = [...s.jobs.values()][0];
    const observer = s.observers[0];
    await h.setOwner(`synthetic-owner-b-${crypto.randomUUID()}`);
    await act(async () => { await running; });
    assert.equal(h.api.aiBusy, false);
    assert.equal(h.api.getActiveDiagramForbid(), undefined);
    assert.equal(h.api.getActiveSessionId(), "");
    await followUp(h);
    assert.equal(s.requests.length, 1, "the new owner cannot continue the old practice session");
    const currentMessages = JSON.stringify(h.api.conversation);
    assert.equal(observer.signal?.aborted, true, "owner departure stops only the old observer");
    assert.equal(s.providerSignals[0], null, "owner departure cannot abort the Queue provider");
    await act(async () => { s.delta(reply); s.finish(); });
    await waitFor(() => job.status === "succeeded");
    assert.equal(job.providerCalls, 1);
    assert.equal(JSON.stringify(h.api.conversation), currentMessages, "the old owner's completed result cannot enter the new owner UI");
  } finally { h.view.unmount(); s.restore(); }
});

test("practice binding accepts an empty list and trims valid list items before requests and history saves", async () => {
  const s = server(); const h = await harness();
  try {
    await practice(h, `  ${stem}\n`, []);
    assert.equal(h.caption, stem);
    await first(h);
    assertRequest(s.requests[0], []);
    assert.deepEqual(h.api.getActiveDiagramForbid(), []);
    assert.deepEqual(h.snapshots.at(-1)!.session.diagramForbid, []);
    assert.equal((h.api.conversation.at(-1)?.diagrams?.[0].spec as any).points[0].label, "Vertex (1, 2)");
    await practice(h, stem, ["  (1, 2)  ", " x=1 "]);
    await first(h);
    assertRequest(s.requests[1], forbid);
    assert.deepEqual(h.snapshots.at(-1)!.session.diagramForbid, forbid);
    assertFiltered(h.api.conversation.at(-1));
  } finally { h.view.unmount(); s.restore(); }
});

test("an explicit manual first-turn override cannot inherit a matching pending practice list", async () => {
  const s = server(); const h = await harness();
  try {
    await practice(h);
    await act(async () => { await h.api.runTurn("", true, [], { source: "manual", skipSplit: true }); });
    await followUp(h);
    assert.equal(s.requests.length, 2);
    assert.equal(s.requests[0].diagramForbid, undefined);
    assert.equal(s.requests[1].diagramForbid, undefined);
    assert.equal(h.snapshots.at(-1)!.session.source, "manual");
    assert.equal(h.api.getActiveDiagramForbid(), undefined);
  } finally { h.view.unmount(); s.restore(); }
});

test("a pending practice diagram renders the real drawing card without exposing JSON, then closes as a filtered diagram", async () => {
  const s = server(true); const h = await harness([], true); let running!: Promise<void>;
  const split = reply.indexOf("</diagram>") - 3;
  try {
    await practice(h);
    await act(async () => { running = h.api.runTurn("", true); });
    await waitFor(s.ready);
    await act(async () => { s.delta(reply.slice(0, split)); });
    await waitFor(() => !!h.api.conversation.at(-1)?.diagrams?.some((diagram: any) => diagram.pending));
    const pending = h.api.conversation.at(-1);
    assert.equal(h.api.aiBusy, true);
    assert.equal(pending.displayText, "Compare these points.\n<diagram>");
    assert.doesNotMatch(pending.displayText, /schemaVersion|Vertex|\(1, 2\)/);
    assert.equal(h.view.container.querySelectorAll('figure.msc-diagram[data-state="drawing"]').length, 1);
    assert.doesNotMatch(h.view.container.textContent || "", /schemaVersion|Vertex|<\/?diagram>/);
    await act(async () => { s.delta(reply.slice(split)); });
    await waitFor(() => !!h.api.conversation.at(-1)?.diagrams?.[0]?.spec);
    assertFiltered(h.api.conversation.at(-1));
    assert.equal(h.view.container.querySelectorAll('figure.msc-diagram[data-state="done"]').length, 1);
    assert.doesNotMatch(h.view.container.textContent || "", /Vertex \(1, 2\)|schemaVersion/);
    await act(async () => { s.finish(); await running; });
    assertFiltered(h.snapshots.at(-1)!.messages.at(-1));
  } finally { h.view.unmount(); s.restore(); }
});

for (const closed of [true, false]) test(`Stop during a practice stream saves ${closed ? "a scrubbed closed diagram" : "no unfinished diagram or raw marker"}`, async () => {
  const s = server(true); const h = await harness([], true); let running!: Promise<void>;
  try {
    await practice(h);
    await act(async () => { running = h.api.runTurn("", true); });
    await waitFor(s.ready);
    const job = [...s.jobs.values()][0];
    const observer = s.observers[0];
    await act(async () => { s.delta(closed ? reply : reply.slice(0, reply.indexOf("</diagram>") - 3)); });
    await waitFor(() => !!h.api.conversation.at(-1)?.diagrams?.length);
    await act(async () => { h.api.stopSolveGeneration(); await running; });
    assert.equal(h.api.aiBusy, false);
    const saved = h.snapshots.at(-1)!;
    const assistant = saved.messages.at(-1);
    assert.equal(assistant.generationStatus, "incomplete");
    assert.deepEqual(saved.session.diagramForbid, forbid);
    assert.equal(assistant.diagrams?.some((diagram: any) => diagram.pending) || false, false);
    assert.doesNotMatch(assistant.displayText, /schemaVersion|<\/?diagram>|Vertex \(1, 2\)/);
    assert.doesNotMatch(h.view.container.textContent || "", /schemaVersion|<\/?diagram>|Vertex \(1, 2\)/);
    assert.equal(h.view.container.querySelectorAll('[data-state="drawing"]').length, 0);
    if (closed) assertFiltered(assistant);
    else {
      assert.match(assistant.displayText, /Compare these points/);
      assert.equal(assistant.diagrams?.length || 0, 0);
    }
    await waitFor(() => job.cancelled);
    assert.equal(observer.signal?.aborted, true, "Stop releases the read-only observer");
    assert.equal(s.providerSignals[0], null, "Stop cannot abort the started Queue provider");
    assert.equal(job.status, "running");
    const stoppedMessages = JSON.stringify(h.api.conversation);
    const stoppedSnapshot = JSON.stringify(saved);
    await act(async () => {
      s.delta((closed ? "" : reply.slice(reply.indexOf("</diagram>") - 3)) + "\nLATE QUEUE RESULT");
      s.finish();
    });
    await waitFor(() => job.status === "succeeded");
    assert.equal(JSON.stringify(h.api.conversation), stoppedMessages, "late cancelled completion cannot alter the stopped UI");
    assert.equal(JSON.stringify(h.snapshots.at(-1)), stoppedSnapshot, "late cancelled completion cannot replace the scrubbed history");
    await act(async () => { await h.api.retryAssistantReply(); });
    assert.equal(job.providerCalls, 1, "a stopped task cannot start another billable provider call");
    assert.equal(s.requests.length, 1);
    assert.equal(s.calls.filter(call => call.path.endsWith("/study-reply-submit")).length, 1);
    const retained = h.api.conversation.at(-1);
    assert.equal(retained?.id, assistant.id);
    assert.equal(retained?.generationStatus, "incomplete");
    assert.equal(retained?.displayText.trim(), assistant.displayText.trim(), "retry retains the safe stopped text");
    assert.deepEqual(retained?.diagrams, assistant.diagrams);
    assert.doesNotMatch(JSON.stringify(h.snapshots.at(-1)!.messages), /LATE QUEUE RESULT/);
  } finally { h.view.unmount(); s.restore(); }
});
