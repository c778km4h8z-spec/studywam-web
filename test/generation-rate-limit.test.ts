import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createAskClaudeRequestHandler } from "../cloudflare/api/handlers/ask-claude.ts";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";
import { GenerationRateLimiter, generationGate, isGeneratingAction, generationTimeoutMs } from "../cloudflare/api/generationRateLimit.ts";

test("generation sliding windows enforce independent account/IP budgets and exact expiry", () => {
  let now = 0;
  const limiter = new GenerationRateLimiter(() => now);
  for (let i = 0; i < 30; i++) assert.equal(limiter.take("account", "alice"), 0);
  assert.equal(limiter.take("account", "alice"), 60);
  assert.equal(limiter.take("account", "bob"), 0);
  for (let i = 0; i < 60; i++) assert.equal(limiter.take("ip", "alice"), 0);
  assert.equal(limiter.take("ip", "alice"), 60);
  now = 59_001; assert.equal(limiter.take("account", "alice"), 1);
  now = 60_000; assert.equal(limiter.take("account", "alice"), 0);
  now = 119_999; assert.equal(limiter.take("account", "alice"), 0);
});
test("IP blocks before auth, account uses verified identity, errors return Retry-After", async () => {
  const limiter = new GenerationRateLimiter(() => 0);
  const request = new Request("https://app.test", { headers: { "CF-Connecting-IP": "1.2.3.4" } });
  for (let i = 0; i < 30; i++) {
    const gate = generationGate(request, true, limiter);
    assert.equal(gate.blocked, undefined);
    await gate.wrap(async () => ({ id: "verified" }))();
  }
  const gate = generationGate(request, true, limiter);
  await assert.rejects(gate.wrap(async () => ({ id: "verified" }))(), { statusCode: 429 });
  const response = gate.finish(new Response("legacy", { status: 429 }));
  assert.equal(response.headers.get("Retry-After"), "60");
  assert.equal((await response.json()).reason, "generation_rate_limited");
  for (let i = 31; i < 60; i++) generationGate(request, true, limiter);
  assert.equal(generationGate(request, true, limiter).blocked?.status, 429);
  assert.equal(generationGate(new Request("https://app.test", { headers: { "X-Forwarded-For": "1.2.3.4" } }), true, limiter).blocked, undefined);
  const observation = generationGate(request, false, limiter);
  assert.equal(observation.blocked, undefined);
  await observation.wrap(async () => ({ id: "verified" }))();
});
test("non-generating actions are excluded, provider budget respects tighter limits", async () => {
  for (const action of ["list", "delete_cards", "delete_records", "clear_cards", "mark_added", "delete_questions", "clear_questions"]) {
    assert.equal(await isGeneratingAction(new Request("https://app.test", { method: "POST", body: JSON.stringify({ action }) }), ["submit", "replace", "regenerate"]), false);
  }
  for (const action of ["submit", "replace", "regenerate"]) assert.equal(await isGeneratingAction(new Request("https://app.test", { method: "POST", body: JSON.stringify({ action }) }), ["submit", "replace", "regenerate"]), true);
  for (const value of [undefined, 0, -1, Infinity, NaN, 720_000]) assert.equal(generationTimeoutMs(value), 60_000);
  assert.equal(generationTimeoutMs(1_000), 1_000);
});
test("all paid admissions share gate; status/cancel and admitted-job observers remain free", async () => {
  const source = await readFile(new URL("../cloudflare/api/handlers/async-jobs.ts", import.meta.url), "utf8");
  for (const name of ["StudyReplySubmit", "BatchCheckSubmit", "PracticeGeneration", "CardGeneration"]) {
    const part = source.split(`export async function handle${name}(`)[1].split("\nexport ")[0];
    assert.match(part, /generationGate\(request/); assert.match(part, /requireUser: gate.wrap\(/); assert.match(part, /gate.finish\(/);
  }
  for (const name of ["StudyReplyStatus", "StudyReplyCancel", "StudyReplyStream", "BatchCheckStatus"]) assert.doesNotMatch(source.split(`export async function handle${name}(`)[1].split("\nexport ")[0], /generationGate/);
  const direct = await readFile(new URL("../cloudflare/api/handlers/ask-claude.ts", import.meta.url), "utf8");
  assert.match(direct, /generationGate\(request\)/); assert.match(direct, /requireUser: gate.wrap\(/);
  const stream = (await readFile(new URL("../cloudflare/compat/_lib/study-jobs.ts", import.meta.url), "utf8")).split("const stream = guard")[1];
  assert.match(stream, /eq\("id", jobId\).eq\("user_id", user.id\)/);
  assert.match(stream, /if \(!job\) fail\(404/);
  for (const file of ["handlers/async-jobs.ts", "jobs/consumer.ts"]) assert.match(await readFile(new URL(`../cloudflare/api/${file}`, import.meta.url), "utf8"), /timeoutMs: generationTimeoutMs\(options.timeoutMs\)/);
});


test("ask handler blocks account request 31 and IP request 61 without provider work", async () => {
  let authenticated = 0, providers = 0;
  const env = { CONTEXT: "dev", UNLIMITED_MODE: "true" } as CloudflareEnv;
  const account = createAskClaudeRequestHandler({ getClient: () => ({} as never),
    requireUser: async () => { authenticated++; return { id: "rate-integration-account" } as never; },
    fetchImpl: async () => { providers++; throw new Error("provider must not run"); },
  });
  const request = (ip?: string) => new Request("https://app.test/api/ask-claude", { method: "POST", body: "{", ...(ip ? { headers: { "CF-Connecting-IP": ip } } : {}) });
  for (let i = 0; i < 30; i++) assert.equal((await account(request(), env)).status, 400);
  const denied = await account(request(), env);
  assert.equal(denied.status, 429);
  assert.ok(Number(denied.headers.get("Retry-After")) > 0);
  assert.equal((await denied.json()).reason, "generation_rate_limited");
  const ipHandler = createAskClaudeRequestHandler({ getClient: () => ({} as never),
    requireUser: async () => { authenticated++; return { id: `rate-integration-ip-${authenticated}` } as never; },
    fetchImpl: async () => { providers++; throw new Error("provider must not run"); },
  });
  for (let i = 0; i < 60; i++) assert.equal((await ipHandler(request("192.0.2.223"), env)).status, 400);
  const before = authenticated;
  const ipDenied = await ipHandler(request("192.0.2.223"), env);
  assert.equal(ipDenied.status, 429);
  assert.ok(Number(ipDenied.headers.get("Retry-After")) > 0);
  assert.equal(authenticated, before, "trusted IP is checked before expensive authentication");
  assert.equal(providers, 0);
});
