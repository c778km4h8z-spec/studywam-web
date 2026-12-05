import test from "node:test";
import assert from "node:assert/strict";
import { createSideChatHandler, type SideChatOptions } from "../cloudflare/api/handlers/side-chat.ts";
import { SIDE_OUTPUT_TOKENS, SIDE_SYSTEM, parseSideChatRequest } from "../shared/sideChat.ts";
import { localizeResponse } from "../cloudflare/api/localize.ts";

const env = { DEEPSEEK_API_KEY: "test-key" } as never;
const input = { snapshot: { messages: [{ role: "user", text: "fixed problem" }, { role: "assistant", text: "fixed answer" }], omitted: 0 }, pairs: [], question: "why?" };
const post = (body: unknown = input, signal?: AbortSignal, en = false) => new Request("https://studywam.test/api/side-chat", { method: "POST", headers: { "Content-Type": "application/json", ...(en ? { "X-StudyWAM-Locale": "en" } : {}) }, body: JSON.stringify(body), signal });
function harness({ fail = false, empty = false, tool = false, truncated = false, max = SIDE_OUTPUT_TOKENS, productMode = "subscriptions", authFail = false, featureFail = false, reserveFail = false, settleFail = false, overBudget = false, wait = false } = {}) {
  const calls: string[] = [];
  let options: Record<string, unknown> = {};
  let messages: unknown;
  let signal: AbortSignal | undefined;
  const handler = createSideChatHandler({
    getClient: () => ({}) as never,
    requireUser: async () => { if (authFail) throw Object.assign(new Error("denied"), { statusCode: 401 }); return { id: "owner" } as never; },
    getMode: async () => productMode as never,
    assertFeature: async (_c, user, mode) => { assert.equal(user, "owner"); assert.equal(mode, "chat"); calls.push("feature"); if (featureFail) throw Object.assign(new Error("locked"), { statusCode: 403 }); return {} as never; },
    stream: (async function* (m, system, opts) {
      assert.ok(opts);
      assert.ok("signal" in opts && opts.signal instanceof AbortSignal);
      calls.push("provider"); messages = m; options = opts; signal = opts.signal;
      assert.equal(system, SIDE_SYSTEM);
      if (wait) await new Promise<void>((_resolve, reject) => { if (signal!.aborted) reject(new Error("aborted")); else signal!.addEventListener("abort", () => reject(new Error("aborted")), { once: true }); });
      if (fail) throw new Error("provider down");
      if (tool) yield { toolCalls: [{ id: "x", function: { name: "writeMemory" } }] };
      if (!empty) yield { text: "side answer" };
      yield { finishReason: truncated ? "length" : "stop", usage: { prompt_tokens: 80, completion_tokens: 10 } };
    }) as SideChatOptions["stream"],
    billing: {
      reserve: (async (_c: unknown, user: unknown, model: unknown, _p: unknown, args: { imageCount: number }) => { assert.equal(user, "owner"); assert.equal(model, "default"); assert.equal(args.imageCount, 0); calls.push("reserve"); if (reserveFail) throw Object.assign(new Error("billing down"), { statusCode: 503 }); return { reservationKey: "hold", maxTokens: max }; }) as never,
      started: (async () => { calls.push("started"); }) as never,
      settle: (async () => { calls.push("settle"); if (settleFail) throw new Error("settle down"); return { usage: { remainingPercent: 99 }, overBudget }; }) as never,
      release: (async () => { calls.push("release"); }) as never,
    },
  });
  return { handler, calls, get options() { return options; }, get messages() { return messages; }, get signal() { return signal; } };
}
const finish = async (h: ReturnType<typeof harness>, body: unknown = input) => { const response = await h.handler(post(body), env); return { response, data: await response.json() as Record<string, unknown> }; };

test("side chat authenticates, gates chat, reserves default model, starts and settles real usage", async () => {
  const h = harness(); const { response, data } = await finish(h, { ...input, pairs: [{ question: "earlier side?", answer: "earlier answer" }] });
  assert.equal(response.status, 200); assert.equal(data.answer, "side answer");
  assert.deepEqual(h.calls, ["feature", "reserve", "started", "provider", "settle"]);
  assert.equal(h.options.tools, null); assert.equal(h.options.thinkingEnabled, false); assert.equal(h.options.maxTokens, SIDE_OUTPUT_TOKENS); assert.ok(h.options.signal instanceof AbortSignal);
  assert.match(JSON.stringify(h.messages), /fixed problem/); assert.match(JSON.stringify(h.messages), /earlier answer/);
});
test("auth and entitlement rejection never invokes or bills a provider", async () => {
  for (const flag of ["authFail", "featureFail"]) { const h = harness({ [flag]: true }); const { response } = await finish(h); assert.equal(response.status, flag === "authFail" ? 401 : 403); assert.ok(!h.calls.includes("reserve")); assert.ok(!h.calls.includes("provider")); }
});
test("request budget, role and extra tool fields are rejected before billing", async () => {
  const h = harness();
  for (const body of [{ ...input, tools: [] }, { ...input, question: "x".repeat(2001) }, { ...input, snapshot: { ...input.snapshot, messages: [{ role: "system", text: "x" }] } }, { ...input, snapshot: { ...input.snapshot, messages: [{ role: "user", text: "中".repeat(8000) }] } }, { ...input, pairs: Array.from({ length: 8 }, () => ({ question: "a", answer: "b" })) }]) assert.equal((await finish(h, body)).response.status, 400);
  assert.equal(h.calls.length, 0); assert.equal(parseSideChatRequest({ ...input, pairs: [{ question: "q", answer: "x".repeat(8001) }] }), null);
});
test("reservation failure and zero balance never start the provider", async () => {
  const fail = harness({ reserveFail: true }); assert.equal((await finish(fail)).response.status, 503); assert.ok(!fail.calls.includes("provider"));
  const zero = harness({ max: 0 }); assert.equal((await finish(zero)).response.status, 429); assert.deepEqual(zero.calls, ["feature", "reserve", "release"]);
});
test("reduced output reservation bounds model output", async () => { const h = harness({ max: 12 }); await finish(h); assert.equal(h.options.maxTokens, 12); });
test("provider failure, empty, truncation and unexpected tool calls refund without settling or delivering text", async () => {
  for (const flag of ["fail", "empty", "truncated", "tool"]) { const h = harness({ [flag]: true }); const { data } = await finish(h); assert.equal(data.ok, false); assert.equal(data.answer, undefined); assert.ok(h.calls.includes("release")); assert.ok(!h.calls.includes("settle")); }
});
test("settlement failure is not a successful answer; uncommitted hold is released", async () => { const h = harness({ settleFail: true }); const { data } = await finish(h); assert.equal(data.ok, false); assert.deepEqual(h.calls.slice(-2), ["settle", "release"]); });
test("over-budget settlement never double releases the hold or returns an answer", async () => { const h = harness({ overBudget: true }); const { data } = await finish(h); assert.equal(data.ok, false); assert.equal(data.status, 429); assert.ok(!h.calls.includes("release")); });
test("all_free retains auth/feature checks and skips charging", async () => { const h = harness({ productMode: "all_free" }); assert.equal((await finish(h)).data.ok, true); assert.deepEqual(h.calls, ["feature", "provider"]); });
test("cancelling response body aborts provider and releases its hold", async () => {
  const h = harness({ wait: true }); const response = await h.handler(post(), env);
  await new Promise(resolve => setImmediate(resolve)); assert.ok(h.signal); await response.body!.cancel();
  await new Promise(resolve => setImmediate(resolve)); assert.equal(h.signal!.aborted, true); assert.ok(h.calls.includes("release")); assert.ok(!h.calls.includes("settle"));
});
test("Request.signal abort also stops provider without committing a result", async () => {
  const h = harness({ wait: true }); const controller = new AbortController(); const response = await h.handler(post(input, controller.signal), env);
  await new Promise(resolve => setImmediate(resolve)); controller.abort(); await response.text(); assert.equal(h.signal!.aborted, true); assert.ok(h.calls.includes("release"));
});
test("English response remains cancellable through localization middleware", async () => {
  const h = harness({ wait: true }); const request = post(input, undefined, true); const response = await localizeResponse(request, await h.handler(request, env));
  await new Promise(resolve => setImmediate(resolve)); await response.body!.cancel(); await new Promise(resolve => setImmediate(resolve)); assert.equal(h.signal!.aborted, true);
});
