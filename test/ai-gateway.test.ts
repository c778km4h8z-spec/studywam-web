import test from "node:test";
import assert from "node:assert/strict";
import { fetchDeepSeekChat, withAiGateway } from "../cloudflare/api/ai/aiGateway.ts";
import type { AiGatewayBinding, CloudflareEnv } from "../cloudflare/api/types.ts";
import { callDeepSeek, callQwen, streamDeepSeek } from "../cloudflare/api/ai/deepseek-billing.js";

const url = "https://api.deepseek.com/chat/completions";
const body = { model: "fixture", messages: [{ role: "user", content: "private prompt" }], stream: true };
const init: RequestInit = { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer fixture-key" }, body: JSON.stringify(body) };
type Run = ReturnType<AiGatewayBinding["gateway"]>["run"];
function env(run: Run, id?: string): Pick<CloudflareEnv, "AI" | "AI_GATEWAY_ENABLED" | "AI_GATEWAY_ID"> {
  return { AI_GATEWAY_ENABLED: "1", AI_GATEWAY_ID: id, AI: { gateway: gatewayId => {
    assert.equal(gatewayId, id || "studywam");
    return { run };
  } } };
}
const forbiddenFetch: typeof fetch = async () => { throw new Error("unexpected direct fetch"); };
async function warnings(run: (seen: string[]) => Promise<void>) {
  const original = console.warn;
  const seen: string[] = [];
  console.warn = (...args) => { assert.equal(args.length, 1); seen.push(String(args[0])); };
  try { await run(seen); } finally { console.warn = original; }
}

for (const flag of [undefined, "0", "false", "TRUE", "", "yes"]) {
  test(`disabled flag ${String(flag)} passes the original direct fetch arguments`, async () => {
    const response = new Response("direct");
    const config = env(async () => { throw new Error("unexpected gateway"); });
    config.AI_GATEWAY_ENABLED = flag;
    assert.equal(await withAiGateway(config, () => fetchDeepSeekChat(url, init, async (input, options) => {
      assert.equal(input, url);
      assert.equal(options, init);
      return response;
    })), response);
  });
}

test("missing binding uses the direct request unchanged", async () => {
  const response = new Response("direct");
  assert.equal(await withAiGateway({ AI_GATEWAY_ENABLED: "true" }, () => fetchDeepSeekChat(url, init, async (input, options) => {
    assert.equal(input, url); assert.equal(options, init); return response;
  })), response);
});

for (const flag of ["1", "true"]) {
  test(`enabled flag ${flag} sends the same body/auth through gateway`, async () => {
    const controller = new AbortController();
    const response = new Response("gateway");
    const config = env(async (request, options) => {
      assert.equal(request.provider, "deepseek");
      assert.equal(request.endpoint, "chat/completions");
      assert.deepEqual(request.query, body);
      assert.deepEqual(new Headers(request.headers), new Headers(init.headers));
      assert.equal(options?.signal, controller.signal);
      assert.deepEqual(options?.gateway, { skipCache: true, retries: { maxAttempts: 1 } });
      return response;
    }, flag === "true" ? "custom-gateway" : undefined);
    config.AI_GATEWAY_ENABLED = flag;
    assert.equal(await withAiGateway(config, () => fetchDeepSeekChat(url, { ...init, signal: controller.signal }, forbiddenFetch)), response);
    assert.equal(response.bodyUsed, false);
  });
}

for (const status of [undefined, 401, 403, 404, 500, 503]) {
  test(`gateway ${status ?? "throw"} falls back once with a content-free warning`, async () => {
    await warnings(async seen => {
      let direct = 0;
      let cancelled = false;
      const response = new Response("direct");
      assert.equal(await withAiGateway(env(async () => {
        if (status === undefined) throw new Error("private prompt fixture-key");
        return new Response(new ReadableStream({ cancel() { cancelled = true; } }), { status });
      }), () => fetchDeepSeekChat(url, init, async (input, options) => {
        direct++; assert.equal(input, url); assert.equal(options, init); return response;
      })), response);
      assert.equal(direct, 1);
      assert.equal(cancelled, status !== undefined);
      assert.deepEqual(seen.map(entry => JSON.parse(entry)), [{ event: "ai_gateway_fallback", reason: status === undefined ? "exception" : "status", ...(status === undefined ? {} : { status }) }]);
    });
  });
}

for (const status of [200, 400, 402, 422, 429]) {
  test(`gateway ${status} response passes through without fallback`, async () => {
    await warnings(async seen => {
      const response = new Response("provider", { status });
      assert.equal(await withAiGateway(env(async () => response), () => fetchDeepSeekChat(url, init, forbiddenFetch)), response);
      assert.equal(response.bodyUsed, false);
      assert.equal(seen.length, 0);
    });
  });
}

test("already aborted signal calls neither transport", async () => {
  await warnings(async seen => {
    const controller = new AbortController(); controller.abort();
    await assert.rejects(withAiGateway(env(async () => { throw new Error("unexpected gateway"); }), () =>
      fetchDeepSeekChat(url, { ...init, signal: controller.signal }, forbiddenFetch)), { name: "AbortError" });
    assert.equal(seen.length, 0);
  });
});

test("abort races a binding ignoring signal, and discards its late response without fallback", async () => {
  await warnings(async seen => {
    const controller = new AbortController();
    let resolve!: (response: Response) => void;
    let started!: () => void;
    const ready = new Promise<void>(r => { started = r; });
    const pending = withAiGateway(env(() => { started(); return new Promise(r => { resolve = r; }); }), () =>
      fetchDeepSeekChat(url, { ...init, signal: controller.signal }, forbiddenFetch));
    await ready;
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    let cancelled = false;
    resolve(new Response(new ReadableStream({ cancel() { cancelled = true; } })));
    await new Promise(r => setImmediate(r));
    assert.equal(cancelled, true);
    assert.equal(seen.length, 0);
  });
});

test("abort coinciding with fallback status prevents direct retry", async () => {
  await warnings(async seen => {
    const controller = new AbortController();
    await assert.rejects(withAiGateway(env(async () => { controller.abort(); return new Response(null, { status: 503 }); }), () =>
      fetchDeepSeekChat(url, { ...init, signal: controller.signal }, forbiddenFetch)), { name: "AbortError" });
    assert.equal(seen.length, 0);
  });
});

test("a gateway internal timeout without caller abort falls back", async () => {
  await warnings(async seen => {
    await withAiGateway(env(async () => { throw new DOMException("internal", "TimeoutError"); }), () =>
      fetchDeepSeekChat(url, init, async () => new Response("direct")));
    assert.equal(seen.length, 1);
  });
});

test("SSE body passes through and a subsequent stream failure never triggers fallback", async () => {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(new ReadableStream<Uint8Array>({ start(value) { controller = value; } }), { headers: { "Content-Type": "text/event-stream" } });
  const received = await withAiGateway(env(async () => response), () => fetchDeepSeekChat(url, init, forbiddenFetch));
  assert.equal(received, response);
  const reader = received.body!.getReader();
  controller.enqueue(new TextEncoder().encode("data: hello\n\n"));
  assert.equal(new TextDecoder().decode((await reader.read()).value), "data: hello\n\n");
  controller.error(new Error("stream failed"));
  await assert.rejects(reader.read(), /stream failed/);
});

const messages = [{ role: "user", content: "fixture" }];
test("shared non-stream and stream DeepSeek callers inherit the Worker scope; Qwen remains direct", async () => {
  let calls = 0;
  await withAiGateway(env(async request => {
    calls++;
    const query = request.query as { stream?: boolean };
    assert.equal(new Headers(request.headers).get("authorization"), "Bearer fixture-key");
    if (query.stream) return new Response('data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: [DONE]\n\n', { headers: { "Content-Type": "text/event-stream" } });
    return Response.json({ choices: [{ message: { content: "hello" } }] });
  }), async () => {
    await callDeepSeek(messages, "system", { apiKey: "fixture-key", fetchImpl: forbiddenFetch });
    const deltas = [];
    for await (const delta of streamDeepSeek(messages, "system", { apiKey: "fixture-key", fetchImpl: forbiddenFetch })) deltas.push(delta);
    assert.equal(deltas[0].text, "hello");
    const qwenOptions = {
      apiKey: "qwen-key",
      fetchImpl: async (_input: RequestInfo | URL, init?: RequestInit) => {
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer qwen-key");
        return Response.json({ choices: [{ message: { content: "qwen" } }] });
      },
    };
    await callQwen(messages, "system", qwenOptions);
  });
  assert.equal(calls, 2);
});

for (const streaming of [false, true]) {
  test(`existing ${streaming ? "stream" : "JSON"} timeout aborts the gateway without direct fallback`, async () => {
    await warnings(async seen => {
      await withAiGateway(env(() => new Promise<Response>(() => {})), async () => {
        const options = { apiKey: "fixture-key", fetchImpl: forbiddenFetch, timeoutMs: 20 };
        const run = async () => {
          if (streaming) { for await (const _ of streamDeepSeek(messages, "system", options)) {} }
          else await callDeepSeek(messages, "system", options);
        };
        await assert.rejects(run(), (error: { reason?: string }) => error.reason === "ai_provider_timeout");
      });
      assert.equal(seen.length, 0);
    });
  });
}

test("concurrent invocation scopes retain their own binding across awaits", async () => {
  const result = await Promise.all(["first", "second"].map(id => withAiGateway(env(async () => new Response(id), id), async () => {
    await new Promise(r => setImmediate(r));
    return (await fetchDeepSeekChat(url, init, forbiddenFetch)).text();
  })));
  assert.deepEqual(result, ["first", "second"]);
  assert.equal(await (await fetchDeepSeekChat(url, init, async () => new Response("outside"))).text(), "outside");
});
