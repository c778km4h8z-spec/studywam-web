import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createSideSnapshot, parseSideChatRequest, SIDE_SNAPSHOT_CHARS, SIDE_SNAPSHOT_TOKENS, type SideChatRequest, type SideMessage } from "../shared/sideChat.ts";
import { estimateTextTokens } from "../shared/textTokenEstimate.ts";
import { SideChatController, requestSideChat, sideChatSessionGetter } from "../src/sideChat/client.ts";
import { sideSnapshotFromConversation } from "../src/sideChat/snapshot.ts";
const snapshot = () => createSideSnapshot([{ role: "user", text: "problem" }, { role: "assistant", text: "teacher answer" }]);

test("opening captures a stable snapshot of completed text; streaming and incomplete answers, images and system messages stay out", () => {
  const messages = [{ role: "system", text: "hidden" }, { role: "user", displayText: "problem", imageDataUrls: ["private-photo"] }, { role: "assistant", displayText: "finished" }, { role: "assistant", displayText: "failed partial", generationStatus: "incomplete" }, { role: "assistant", displayText: "live delta" }];
  const before = sideSnapshotFromConversation(messages, true);
  messages[1].displayText = "edited problem"; messages.push({ role: "user", displayText: "new main question" });
  assert.deepEqual(before.messages.map(m => m.text), ["problem", "finished"]);
  assert.doesNotMatch(JSON.stringify(before), /private-photo|hidden|delta|edited|new main/);
});
test("snapshot budget keeps whole formula/emoji messages in chronological order and reports omissions", () => {
  const messages: SideMessage[] = [{ role: "user", text: "first problem" }, { role: "assistant", text: "中".repeat(8_000) }, ...Array.from({ length: 10 }, (_, i) => ({ role: "user" as const, text: `${i}: $x^2 + y^2$ 😀 ${"word ".repeat(700)}` }))];
  const result = createSideSnapshot(messages);
  assert.ok(result.omitted > 0); assert.equal(result.messages[0].text, "first problem"); assert.equal(result.messages.at(-1)!.text, messages.at(-1)!.text);
  const text = result.messages.map(m => m.text).join("\n"); assert.ok(text.length <= SIDE_SNAPSHOT_CHARS); assert.ok(estimateTextTokens(text) <= SIDE_SNAPSHOT_TOKENS);
  assert.ok(result.messages.every(m => messages.some(original => original.text === m.text)));
});
test("followups retain the same frozen snapshot and only successful completed pairs", async () => {
  const original = snapshot(); const controller = new SideChatController(original, () => {}); const calls: SideChatRequest[] = [];
  original.messages[0].text = "mutated main";
  const call = async (input: SideChatRequest) => { calls.push(input); return `answer ${calls.length}`; };
  await controller.ask("one?", call); await controller.ask("two?", call);
  assert.equal(calls[1].snapshot.messages[0].text, "problem"); assert.deepEqual(calls[1].pairs, [{ question: "one?", answer: "answer 1" }]);
});
test("failed question can retry without a duplicate pair or a lost draft", async () => {
  const controller = new SideChatController(snapshot(), () => {});
  await controller.ask("kept question", async () => { throw new Error("offline"); });
  assert.equal(controller.state.question, "kept question"); assert.equal(controller.state.busy, false); assert.equal(controller.state.pairs.length, 0);
  await controller.ask(controller.state.question, async input => { assert.equal(input.pairs.length, 0); return "worked"; });
  assert.deepEqual(controller.state.pairs, [{ question: "kept question", answer: "worked" }]); assert.equal(controller.state.question, "");
});
test("stop aborts the transport and rejects late completion even when a provider ignores abort", async () => {
  const controller = new SideChatController(snapshot(), () => {}); let finish!: (value: string) => void; let signal!: AbortSignal;
  const pending = controller.ask("q", (_input, current) => { signal = current; return new Promise(resolve => { finish = resolve; }); });
  controller.stop(); assert.equal(signal.aborted, true); finish("late answer"); await pending;
  assert.equal(controller.state.busy, false); assert.equal(controller.state.question, "q"); assert.equal(controller.state.pairs.length, 0);
});
test("owner/session disposal aborts and never notifies or leaks a completed pair to the next controller", async () => {
  let changes = 0; const old = new SideChatController(snapshot(), () => { changes++; }); let finish!: (value: string) => void; let signal!: AbortSignal;
  const pending = old.ask("old account question", (_input, current) => { signal = current; return new Promise(resolve => { finish = resolve; }); });
  old.dispose(); const oldChanges = changes;
  const next = new SideChatController(createSideSnapshot([{ role: "user", text: "other session" }]), () => {});
  finish("old private answer"); await pending; assert.ok(signal.aborted); assert.equal(changes, oldChanges); assert.equal(next.state.pairs.length, 0); assert.doesNotMatch(JSON.stringify(next.state), /old account|old private/);
});
test("only one request at a time and bounded completed history prevent runaway side context", async () => {
  const controller = new SideChatController(snapshot(), () => {}); let finish!: (value: string) => void; let calls = 0;
  const first = controller.ask("q", async () => { calls++; return new Promise(resolve => { finish = resolve; }); });
  await controller.ask("duplicate", async () => { calls++; return "bad"; }); assert.equal(calls, 1); finish("a"); await first;
  for (let i = 0; i < 7; i++) await controller.ask(`q${i}`, async () => "a");
  assert.equal(controller.state.pairs.length, 8); let overLimitCalls = 0;
  await controller.ask("over limit", async () => { overLimitCalls++; return "must not call"; });
  assert.equal(overLimitCalls, 0); assert.equal(controller.state.pairs.length, 8); assert.equal(controller.state.busy, false); assert.ok(controller.state.error);
  assert.equal(parseSideChatRequest({ snapshot: snapshot(), pairs: [{ question: "q", answer: "中".repeat(5000) }], question: "q" }), null);
});
test("client preserves 403 business errors without refresh and passes a real cancellation signal", async () => {
  let refreshed = false; const abort = new AbortController();
  await assert.rejects(requestSideChat({ snapshot: snapshot(), pairs: [], question: "q" }, { accessToken: "old", getSession: async () => { refreshed = true; return { access_token: "new" }; }, signal: abort.signal,
    fetchImpl: async (_url, init) => { assert.ok(init?.signal); assert.match(JSON.stringify(init?.headers), /Bearer old/); return Response.json({ error: "model locked" }, { status: 403 }); },
  }), /model locked/); assert.equal(refreshed, false);
});
test("client cancels while awaiting response JSON and never turns cancellation into success", async () => {
  const abort = new AbortController(); let cancelled = false;
  const pending = requestSideChat({ snapshot: snapshot(), pairs: [], question: "q" }, { accessToken: "t", signal: abort.signal,
    fetchImpl: async (_url, init) => { init!.signal!.addEventListener("abort", () => { cancelled = true; }); return new Response(new ReadableStream({ start() {} })); },
  });
  await new Promise(resolve => setImmediate(resolve)); abort.abort(); await assert.rejects(pending); assert.ok(cancelled);
});
test("SolvePage wiring reads AuthContext directly, keys by owner and session, provides bilingual copy and never persists side text", async () => {
  const component = await readFile(new URL("../src/sideChat/SideChat.tsx", import.meta.url), "utf8");
  const page = await readFile(new URL("../src/solve/SolvePage.tsx", import.meta.url), "utf8");
  assert.match(page, /<SideChat sessionId=\{activeSessionId\}/); assert.match(component, /useOptionalAuth/); assert.match(component, /key=\{JSON.stringify\(\[auth.user.id, sessionId\]\)\}/); assert.match(component, /active.dispose\(\)/); assert.match(component, /sideChatSessionGetter\(auth.user\?\.id/);
  assert.doesNotMatch(component, /localStorage|indexedDB|sessionStorage|saveConversation/);
});


test("401 refresh forwards force and refuses credentials belonging to a different owner", async () => {
  let calls = 0;
  const same = sideChatSessionGetter("owner", async options => { assert.equal(options?.force, true); return { access_token: "new", user: { id: "owner" } }; });
  assert.equal((await same({ force: true }))?.access_token, "new");
  const different = sideChatSessionGetter("owner", async () => ({ access_token: "other-account-token", user: { id: "other" } }));
  await assert.rejects(requestSideChat({ snapshot: snapshot(), pairs: [], question: "private question" }, { accessToken: "old", getSession: different, fetchImpl: async () => { calls++; return Response.json({}, { status: 401 }); } }));
  assert.equal(calls, 1, "an old private snapshot never gets retried under another account");
});
