import test from "node:test";
import assert from "node:assert/strict";
import {
  ASK_REQUEST_MAX_BYTES,
  PAYMENT_REQUEST_MAX_BYTES,
  SMALL_REQUEST_MAX_BYTES,
  readBoundedRequestBody,
  RequestBodyTooLargeError,
  REQUEST_BODY_TOO_LARGE,
} from "../cloudflare/api/requestBody.ts";
import { createAskClaudeRequestHandler } from "../cloudflare/api/handlers/ask-claude.ts";
import { createAppSettingsRequestHandler, createManualPaymentRequestHandler } from "../cloudflare/api/handlers/billing-admin.ts";
import { createCheckUsageHandler } from "../cloudflare/api/handlers/check-usage.ts";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";
import { LOCALE_HEADER } from "../shared/i18n.ts";

const env = { ASSETS: { fetch: async () => new Response("asset") } } as CloudflareEnv;
const url = "https://candidate.example/api/test";

function streamRequest(chunks: Uint8Array[], cancelled: () => void, headers: Record<string, string> = {}, close = false) {
  return new Request(url, {
    method: "POST", headers,
    body: new ReadableStream<Uint8Array>({
      start(controller) { for (const chunk of chunks) controller.enqueue(chunk); if (close) controller.close(); },
      cancel: cancelled,
    }),
    duplex: "half",
  } as RequestInit & { duplex: "half" });
}

async function expectTooLarge(response: Response) {
  assert.equal(response.status, 413);
  const body = await response.json() as { reason: string; error: string };
  assert.equal(body.reason, REQUEST_BODY_TOO_LARGE);
  assert.ok(body.error);
}

test("bounded reader counts exact UTF-8 bytes across chunks and preserves text", async () => {
  const encoder = new TextEncoder();
  const bytes = encoder.encode("a你🙂");
  const chunks = [bytes.slice(0, 2), bytes.slice(2, 4), bytes.slice(4, 6), bytes.slice(6)];
  assert.equal(await readBoundedRequestBody(streamRequest(chunks, () => {}, {}, true), bytes.length), "a你🙂");
  let cancelled = false;
  await assert.rejects(readBoundedRequestBody(streamRequest(chunks, () => { cancelled = true; }), bytes.length - 1), RequestBodyTooLargeError);
  assert.equal(cancelled, true);
});

test("bounded reader rejects declared excess before reading and cancels unknown-length overflow", async () => {
  let pulled = false;
  const declared = new Request(url, { method: "POST", headers: { "content-length": "11" }, body: new ReadableStream<Uint8Array>({ pull() { pulled = true; } }, { highWaterMark: 0 }), duplex: "half" } as RequestInit & { duplex: "half" });
  await assert.rejects(readBoundedRequestBody(declared, 10), RequestBodyTooLargeError);
  assert.equal(pulled, false);
  let cancelled = false;
  await assert.rejects(readBoundedRequestBody(streamRequest([new Uint8Array(6), new Uint8Array(5)], () => { cancelled = true; }), 10), RequestBodyTooLargeError);
  assert.equal(cancelled, true);
});

test("ask rejects declared and streamed excess before auth or provider", async () => {
  let clients = 0; let provider = 0;
  const handler = createAskClaudeRequestHandler({
    getClient: () => { clients++; return {} as never; },
    fetchImpl: (async () => { provider++; throw new Error("unexpected provider call"); }) as typeof fetch,
  });
  const header = new Request(url, { method: "POST", headers: { "content-length": String(ASK_REQUEST_MAX_BYTES + 1), [LOCALE_HEADER]: "en" }, body: "{}" });
  const headerResponse = await handler(header, env);
  await expectTooLarge(headerResponse.clone());
  assert.match(JSON.stringify(await headerResponse.json()), /Request is too large/);
  let cancelled = false;
  const streamed = streamRequest([new Uint8Array(ASK_REQUEST_MAX_BYTES + 1)], () => { cancelled = true; });
  await expectTooLarge(await handler(streamed, env));
  assert.equal(cancelled, true);
  assert.equal(clients, 0);
  assert.equal(provider, 0);
});

test("ask reads a normal body through the legacy parser", async () => {
  let authenticated = 0;
  const handler = createAskClaudeRequestHandler({
    getClient: () => ({} as never),
    requireUser: async () => { authenticated++; return { id: "test-user" } as never; },
  });
  const response = await handler(new Request(url, { method: "POST", body: "{" }), { ...env, CONTEXT: "dev", UNLIMITED_MODE: "true" });
  assert.equal(response.status, 400);
  assert.equal(authenticated, 1);
});

test("billing legacy adapters reject excess before auth while preserving their normal route", async () => {
  for (const [factory, limit] of [[createAppSettingsRequestHandler, SMALL_REQUEST_MAX_BYTES], [createManualPaymentRequestHandler, PAYMENT_REQUEST_MAX_BYTES]] as const) {
    let auth = 0;
    const handler = factory({ requireUser: async () => { auth++; return {}; }, requireAdmin: async () => { auth++; return {}; } });
    await expectTooLarge(await handler(new Request(url, { method: "POST", headers: { "content-length": String(limit + 1) }, body: "{}" }), env));
    let cancelled = false;
    await expectTooLarge(await handler(streamRequest([new Uint8Array(limit + 1)], () => { cancelled = true; }), env));
    assert.equal(cancelled, true);
    assert.equal(auth, 0);
  }
});

test("manual-payment still accepts a request above 64 KiB for proof compatibility", async () => {
  const handler = createManualPaymentRequestHandler({
    getClient: () => ({}), getRepository: () => ({}), getClaimSecret: () => "test-claim-secret",
  });
  const response = await handler(new Request(url, { method: "POST", body: JSON.stringify({ action: "unsupported", proofDataUrl: "a".repeat(100 * 1024) }) }), env);
  assert.equal(response.status, 400);
  assert.equal((await response.json() as { reason: string }).reason, "unknown_action");
});

test("check-usage authenticates first, then rejects both forms of excess", async () => {
  let auth = 0;
  const handler = createCheckUsageHandler({
    getClient: () => ({} as never),
    requireUser: async () => { auth++; return { id: "test-user" } as never; },
  });
  await expectTooLarge(await handler(new Request(url, { method: "POST", headers: { "content-length": String(SMALL_REQUEST_MAX_BYTES + 1) }, body: "{}" }), env));
  let cancelled = false;
  await expectTooLarge(await handler(streamRequest([new Uint8Array(SMALL_REQUEST_MAX_BYTES + 1)], () => { cancelled = true; }), env));
  assert.equal(auth, 2);
  assert.equal(cancelled, true);
});

test("check-usage keeps normal authenticated local read behavior", async () => {
  const handler = createCheckUsageHandler({ getClient: () => ({} as never), requireUser: async () => ({ id: "test-user" } as never) });
  const response = await handler(new Request(url, { method: "POST", body: "{}" }), { ...env, CONTEXT: "dev", UNLIMITED_MODE: "true" });
  assert.equal(response.status, 200);
});
