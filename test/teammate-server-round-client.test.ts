import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB } from "fake-indexeddb";
Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });
const memory = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
  getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { memory.set(key, String(value)); },
  removeItem: (key: string) => { memory.delete(key); }, clear: () => memory.clear(), key: () => null, get length() { return memory.size; } } });

const bus = new EventTarget();
Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: globalThis.localStorage, dispatchEvent: bus.dispatchEvent.bind(bus),
  addEventListener: bus.addEventListener.bind(bus), removeEventListener: bus.removeEventListener.bind(bus) } });
const { saveHistorySession, readHistorySessionRaw } = await import("../src/localStudyStorage.ts");
const { fetchServerRound, stopServerRound, mergeServerRound, serverRoundFor, serverRounds, submitServerRound, syncServerRounds, ServerRoundUnavailable } = await import("../src/teammates/serverRound.ts");
const { readRoster, saveRoster } = await import("../src/teammates/rosterStorage.ts");
const { readTeammateConversation } = await import("../src/teammates/teammateConversation.ts");
const { finishAsk, finishTurn, nextStep } = await import("../shared/teammateRoundSteps.ts");
const { pairTarget } = await import("../shared/teammateRoster.ts");
const { A, B, answer, roundIds, roundJob, roster } = await import("./support-teammate-round.ts");
import type { TeammateRoundJob } from "../shared/teammateRoundJob.ts";

const OWNER = "owner-1";
const ids = roundIds();
function play(job: TeammateRoundJob, replies: ReturnType<typeof answer>[]) {
  for (const reply of replies) {
    const { job: started, step } = nextStep(job, ids);
    job = step.kind === "ask" ? finishAsk(started, step.ask, reply, ids) : step.kind === "reply" ? finishTurn(started, step.turn, reply, ids) : started;
  }
  return job;
}
/** fetch answering the rounds endpoint from `routes` (method + path prefix), recording each call. */
function mockFetch(routes: Record<string, (url: URL, init: RequestInit) => Response>) {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://studywam.test"), method = init.method || "GET";
    calls.push(`${method} ${url.pathname}${url.search}`);
    const route = Object.entries(routes).find(([key]) => `${method} ${url.pathname}${url.search}`.startsWith(key));
    return route ? route[1](url, init) : new Response("{}", { status: 404 });
  }) as typeof fetch;
  return calls;
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const auth = { accessToken: "token" };
async function seed(job: TeammateRoundJob) {
  await saveHistorySession({ ownerId: OWNER, id: job.sessionId, historyType: "chat", subject: "general", title: "Study", problem: "", messages: [], teammates: job.room }, { prune: false });
  saveRoster(OWNER, roster);
}
const { version, id, status, createdAt, updatedAt, turns, privateAsks, events, error, ...submission } = roundJob();

test("Submitting remembers the round per account; an unavailable server means the browser runs it", async () => {
  memory.clear();
  mockFetch({ "POST /api/teammate-rounds": () => json(202, { round: { id: "33333333-3333-4333-8333-333333333333" } }) });
  assert.equal(await submitServerRound(OWNER, submission, [], auth), "33333333-3333-4333-8333-333333333333");
  assert.equal(serverRoundFor(OWNER, submission.sessionId)?.roundId, "33333333-3333-4333-8333-333333333333");
  assert.equal(serverRoundFor("someone-else", submission.sessionId), undefined, "Per account");
  for (const status of [404, 503, 413, 400, 500]) {
    mockFetch({ "POST /api/teammate-rounds": () => json(status, { reason: "x" }) });
    await assert.rejects(submitServerRound(OWNER, submission, [], auth), (cause: unknown) => cause instanceof ServerRoundUnavailable, String(status));
  }
  globalThis.fetch = (async () => { throw new TypeError("offline"); }) as typeof fetch;
  await assert.rejects(submitServerRound(OWNER, submission, [], auth), (cause: unknown) => cause instanceof ServerRoundUnavailable);
  mockFetch({ "POST /api/teammate-rounds": () => json(409, { reason: "round_already_running", error: "busy" }) });
  await assert.rejects(submitServerRound(OWNER, submission, [], auth), (cause: any) => !(cause instanceof ServerRoundUnavailable) && cause.reason === "round_already_running");
});

test("A graceful stop uses after-active and accepts the legacy running/stopped public shape", async () => {
  const job = roundJob();
  let status: "running" | "stopped" = "running";
  const calls = mockFetch({ [`DELETE /api/teammate-rounds?id=${job.id}`]: () => json(200, { round: { ...job, status } }) });
  assert.equal((await stopServerRound(job.id, auth, true))?.status, "running");
  status = "stopped";
  assert.equal((await stopServerRound(job.id, auth, true))?.status, "stopped");
  await stopServerRound(job.id, auth);
  assert.deepEqual(calls.map(call => new URL(call.slice(7), "https://studywam.test").searchParams.get("stop")), ["after-active", "after-active", "1"]);
});

test("Merging brings replies into the conversation and state into the roster, once; a finished round is then removed", async () => {
  memory.clear();
  const job0 = roundJob({ ids: [A, B] }, value => { value.sessionId = "mates-11111111111111111111111111111111"; value.id = "44444444-4444-4444-8444-444444444444"; });
  await seed(job0);
  mockFetch({ "POST /api/teammate-rounds": () => json(202, { round: { id: job0.id } }) });
  const { version, id, status, createdAt, updatedAt, turns, privateAsks, events, error, ...rest } = job0;
  await submitServerRound(OWNER, rest, [], auth);
  let job = play(job0, [answer("one", { level: "unsure", learner: "", remember: ["counted"] })]);
  const calls = mockFetch({});
  let room = await mergeServerRound(OWNER, job, auth);
  assert.deepEqual(room!.messages.map(message => message.text), ["why is it 3?", "one"]);
  assert.deepEqual(readRoster(OWNER).members.find(member => member.id === A)?.state?.memory, ["counted"]);
  room = await mergeServerRound(OWNER, job, auth);
  assert.equal(room!.messages.length, 2, "Merging again adds nothing");
  assert.deepEqual(readRoster(OWNER).members.find(member => member.id === A)?.state?.memory, ["counted"], "The state block is applied once");
  assert.deepEqual(calls, [], "Still running: the server copy stays");
  job = play(job, [answer("two"), answer("unused")]);
  assert.equal(job.status, "done");
  mockFetch({ [`DELETE /api/teammate-rounds?id=${job.id}`]: () => json(200, { ok: true }) });
  room = await mergeServerRound(OWNER, job, auth);
  assert.deepEqual(room!.messages.map(message => message.text), ["why is it 3?", "one", "two"]);
  assert.equal(serverRoundFor(OWNER, job.sessionId), undefined, "Forgotten once over and merged");
  const stored = await readHistorySessionRaw(OWNER, job.sessionId);
  assert.equal((stored?.teammates as { messages: unknown[] }).messages.length, 3);
});

test("A private ask's messages go into the pair's own conversation", async () => {
  memory.clear();
  const job0 = roundJob({ ids: [A] }, value => { value.sessionId = "mates-22222222222222222222222222222222"; });
  await seed(job0);
  const job = play(job0, [answer("asking", { remember: [], ask: { to: B, text: "how?" } }), answer("like this"), answer("he says like this")]);
  mockFetch({ "DELETE": () => json(200, { ok: true }) });
  await mergeServerRound(OWNER, job, auth);
  const pair = await readTeammateConversation(OWNER, pairTarget(A, B));
  assert.deepEqual(pair?.messages.map(message => [message.role, message.text]), [["user", "how?"], ["assistant", "like this"]]);
});

test("syncServerRounds merges every open round and drops ones the server no longer has", async () => {
  memory.clear();
  const job0 = roundJob({ ids: [A] }, value => { value.sessionId = "mates-33333333333333333333333333333333"; value.id = "55555555-5555-4555-8555-555555555555"; });
  await seed(job0);
  mockFetch({ "POST /api/teammate-rounds": () => json(202, { round: { id: job0.id } }) });
  const { version, id, status, createdAt, updatedAt, turns, privateAsks, events, error, ...rest } = job0;
  await submitServerRound(OWNER, rest, [], auth);
  await submitServerRound(OWNER, { ...rest, sessionId: "mates-44444444444444444444444444444444" }, [], auth);
  const gone = serverRounds(OWNER).length;
  assert.equal(gone, 1, "Same round id: one record");
  const done = play(job0, [answer("hello"), answer("unused")]);
  assert.equal(done.status, "done");
  mockFetch({ [`GET /api/teammate-rounds?id=${job0.id}`]: () => json(200, { round: done }), "DELETE": () => json(200, { ok: true }) });
  await syncServerRounds(OWNER, auth);
  assert.deepEqual(serverRounds(OWNER), []);
  const stored = await readHistorySessionRaw(OWNER, job0.sessionId);
  assert.ok(stored, "Session exists");
  mockFetch({ "GET /api/teammate-rounds": () => json(404, {}) });
  assert.equal(await fetchServerRound(job0.id, auth), null);
});
