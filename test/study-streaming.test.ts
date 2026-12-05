import nodeTest from "node:test";
import assert from "node:assert/strict";
import { encodeSseEvent, SseParser } from "../shared/sse.ts";
import { createStudyStreamingBody } from "../shared/studyStreaming.ts";
import {
  readStudyApiStream,
  StudyApiError,
} from "../src/ai/studyApi.ts";
import { renderRichTextHtml } from "../src/ui/mathText.ts";
import * as workerProvider from "../cloudflare/api/ai/deepseek-billing.js";
import * as workerAI from "../cloudflare/api/ai/study-answer.js";

process.env.DEEPSEEK_API_KEY = "test-deepseek-key";

function chunkedBody(value: string, splitAt: number[] = []): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(value);
  const boundaries = [0, ...splitAt, bytes.length]
    .filter((boundary, index, all) => boundary >= 0 && boundary <= bytes.length && all.indexOf(boundary) === index)
    .sort((a, b) => a - b);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (let index = 1; index < boundaries.length; index += 1) {
        controller.enqueue(bytes.slice(boundaries[index - 1], boundaries[index]));
      }
      controller.close();
    },
  });
}

async function bodyText(body: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(body).text();
}

nodeTest("SseParser 保留跨 network chunk 的半个 event，并支持多事件和多字节文本", () => {
  const parser = new SseParser();
  assert.deepEqual(parser.push("event: delta\ndata: {\"text\":\"你"), []);
  assert.deepEqual(parser.push("好\"}\n\nevent: done\ndata: {\"finishReason\":\"stop\"}"), [
    { event: "delta", data: "{\"text\":\"你好\"}" },
  ]);
  assert.deepEqual(parser.end(), [{ event: "done", data: "{\"finishReason\":\"stop\"}" }]);
});

nodeTest("StudyWAM streaming body 只发送新增 delta，并在完成后只调用一次结算回调", async () => {
  let completeCalls = 0;
  let failureCalls = 0;
  const body = createStudyStreamingBody({
    requestId: "stream-test",
    providerStream: async function* () {
      yield { text: "我们" };
      yield { text: "先" };
      yield { text: "看看", usage: { prompt_tokens: 2, completion_tokens: 3 }, finishReason: "stop" };
    },
    onComplete: async (state) => {
      completeCalls += 1;
      assert.equal(state.text, "我们先看看");
      return { usage: { remaining: 9 } };
    },
    onFailure: async () => {
      failureCalls += 1;
      return undefined;
    },
  });

  const parser = new SseParser();
  const events = parser.push(await bodyText(body)).concat(parser.end());
  assert.deepEqual(events.map((event) => event.event), ["start", "delta", "delta", "delta", "usage", "done"]);
  assert.deepEqual(events.filter((event) => event.event === "delta").map((event) => JSON.parse(event.data).text), ["我们", "先", "看看"]);
  assert.equal(JSON.parse(events.at(-1)!.data).finishReason, "stop");
  assert.equal(completeCalls, 1);
  assert.equal(failureCalls, 0);
});

nodeTest("StudyWAM streaming body 保留 partial text，并把失败归一为稳定 error event", async () => {
  let failureCalls = 0;
  const body = createStudyStreamingBody({
    requestId: "partial-test",
    providerStream: async function* () {
      yield { text: "已经收到" };
      throw Object.assign(new Error("private provider detail"), { reason: "provider_network_error" });
    },
    onComplete: async () => {
      throw new Error("must not settle success");
    },
    onFailure: async (error, state) => {
      failureCalls += 1;
      assert.equal(state.text, "已经收到");
      assert.equal(error.reason, "provider_network_error");
      return { usageRefunded: true };
    },
  });

  const parser = new SseParser();
  const events = parser.push(await bodyText(body)).concat(parser.end());
  assert.deepEqual(events.map((event) => event.event), ["start", "delta", "error"]);
  assert.equal(JSON.parse(events[1].data).text, "已经收到");
  assert.deepEqual(JSON.parse(events[2].data), {
    code: "provider_network_error",
    usageRefunded: true,
  });
  assert.equal(failureCalls, 1);
});

nodeTest("abort 会停止 provider、关闭 response，并且不伪造 done/error", async () => {
  const requestController = new AbortController();
  let failureCalls = 0;
  const body = createStudyStreamingBody({
    requestId: "abort-test",
    requestSignal: requestController.signal,
    providerStream: async function* ({ signal }) {
      yield { text: "已经收到" };
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    },
    onComplete: async () => {
      throw new Error("abort must not complete");
    },
    onFailure: async (error) => {
      failureCalls += 1;
      assert.equal(error.reason, "stream_aborted");
    },
  });

  const reader = body.getReader();
  assert.equal((await reader.read()).done, false);
  assert.equal((await reader.read()).done, false);
  requestController.abort();
  const final = await reader.read();
  assert.equal(final.done, true);
  assert.equal(failureCalls, 1);
});

// compat 的计费模块已转出原生实现（HARNESS_PLAN 第 4 批），只测一份。
for (const [runtime, provider] of [["Cloudflare", workerProvider]] as const) {
  nodeTest(`${runtime}: provider stream normalize DeepSeek SSE，并保留 UTF-8 与最终 usage`, async () => {
    const upstream = [
      "data: {\"id\":\"req-1\",\"choices\":[{\"delta\":{\"content\":\"我们\"},\"finish_reason\":null}]}\n\n",
      "data: {\"id\":\"req-1\",\"choices\":[{\"delta\":{\"content\":\"先\"},\"finish_reason\":null}]}\n\n",
      "data: {\"id\":\"req-1\",\"choices\":[{\"delta\":{\"content\":\"看看\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":4,\"completion_tokens\":3}}\n\n",
      "data: [DONE]\n\n",
    ].join("");
    let requestBody: Record<string, any> | undefined;
    const response = new Response(chunkedBody(upstream, [17, 61, 97]), {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
    const deltas: any[] = [];
    for await (const delta of provider.streamDeepSeek(
      [{ role: "user", content: "一道题" }],
      "引导学生",
      {
        apiKey: "test-key",
        fetchImpl: async (_input: RequestInfo | URL, init?: RequestInit) => {
          requestBody = JSON.parse(String(init?.body));
          return response;
        },
      },
    )) deltas.push(delta);

    assert.ok(requestBody);
    assert.equal(requestBody.stream, true);
    assert.deepEqual(requestBody.stream_options, { include_usage: true });
    assert.deepEqual(deltas.map((delta) => delta.text).filter(Boolean), ["我们", "先", "看看"]);
    assert.deepEqual(deltas.at(-1)?.usage, { prompt_tokens: 4, completion_tokens: 3 });
    assert.equal(deltas.at(-1)?.finishReason, "stop");
    assert.equal(deltas.at(-1)?.providerRequestId, "req-1");
  });
}

for (const [runtime, implementation] of [["Cloudflare", workerAI]] as const) {
  nodeTest(`${runtime}: handler streaming 只 reserve/started/record/settle 一次`, async () => {
    const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const usageRow = {
      ok: true,
      access_mode: "subscription",
      unlocked: false,
      plan_key: "pro",
      plan_label: "Pro",
      quota_limit: 300,
      quota_used: 10,
      remaining: 290,
      topup_balance: 0,
      topup_granted: 0,
      model_usage: {},
      period_ends_at: null,
      model_allowed: true,
      reason: null,
      used_topup: false,
      reservation_key: "stream-reservation",
      reserved_credits: 12,
    };
    const client = {
      rpc: async (name: string, args: Record<string, unknown>) => {
        rpcCalls.push({ name, args });
        if (name === "reserve_provider_token_usage") {
          return { data: [{ ...usageRow, reservation_key: args.p_reservation_key }], error: null };
        }
        if (name === "mark_deepseek_provider_started") {
          return { data: [{ ok: true, status: "provider_started", reservation_key: args.p_reservation_key }], error: null };
        }
        if (name === "record_deepseek_provider_usage") {
          return { data: [{ ok: true, status: "provider_completed", reservation_key: args.p_reservation_key }], error: null };
        }
        if (name === "settle_deepseek_token_usage") {
          return {
            data: [{
              ok: true,
              status: "settled",
              reservation_key: args.p_reservation_key,
              charged_credits: 1,
              released_credits: 11,
              quota_used: 11,
              topup_balance: 0,
              used_count: 1,
              model_usage: { default: 1 },
              reason: null,
            }],
            error: null,
          };
        }
        throw new Error(`unexpected RPC ${name}`);
      },
    };
    let providerRequest: Record<string, any> | undefined;
    const upstream = [
      "data: {\"id\":\"handler-stream-1\",\"choices\":[{\"delta\":{\"content\":\"先\"},\"finish_reason\":null}]}\n\n",
      "data: {\"id\":\"handler-stream-1\",\"choices\":[{\"delta\":{\"content\":\"看\"},\"finish_reason\":null}]}\n\n",
      "data: {\"id\":\"handler-stream-1\",\"choices\":[{\"delta\":{\"content\":\"这里\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":4,\"completion_tokens\":3}}\n\n",
      "data: [DONE]\n\n",
    ].join("");
    const handler = implementation.createAskClaudeHandler({
      env: { DEEPSEEK_API_KEY: "test-deepseek-key" },
      getClient: () => client,
      requireUser: async () => ({ id: "11111111-1111-4111-8111-111111111111", user_metadata: {} }),
      unlimitedMode: false,
      getProductMode: async () => "subscriptions",
      assertModeFeature: async () => {},
      tokenPricingForModel: () => ({
        provider: "deepseek",
        model: "deepseek-flash",
        rates: {
          inputPerToken: 1 / 24_000,
          cachedInputPerToken: 1 / 24_000,
          outputPerToken: 1 / 24_000,
          reasoningPerToken: 1 / 24_000,
          imagePerToken: 1 / 24_000,
        },
        imageTokenReservePerImage: 4096,
        maxCompletionTokens: 384_000,
      }),
      fetchImpl: async (_input: RequestInfo | URL, init?: RequestInit) => {
        providerRequest = JSON.parse(String(init?.body));
        return new Response(chunkedBody(upstream, [19, 71, 131]), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      },
    } as any);

    const result: any = await handler({
      httpMethod: "POST",
      body: JSON.stringify({
        subject: "math",
        mode: "solve",
        modelKey: "default",
        stream: true,
        messages: [{ role: "user", content: "一道题" }],
      }),
    } as any);
    assert.equal(result.statusCode, 200);
    const headers = result.headers as Record<string, string>;
    assert.match(String(headers["Content-Type"] || headers["content-type"]), /text\/event-stream/);
    const events = new SseParser();
    const parsed = events.push(await bodyText(result.body as ReadableStream<Uint8Array>)).concat(events.end());
    assert.deepEqual(parsed.map((event) => event.event), ["start", "delta", "delta", "delta", "usage", "done"]);
    assert.equal(parsed.filter((event) => event.event === "delta").map((event) => JSON.parse(event.data).text).join(""), "先看这里");
    assert.equal(providerRequest?.stream, true);
    assert.equal(rpcCalls.filter((call) => call.name === "reserve_provider_token_usage").length, 1);
    assert.equal(rpcCalls.filter((call) => call.name === "mark_deepseek_provider_started").length, 1);
    assert.equal(rpcCalls.filter((call) => call.name === "record_deepseek_provider_usage").length, 1);
    assert.equal(rpcCalls.filter((call) => call.name === "settle_deepseek_token_usage").length, 1);
    assert.equal(rpcCalls.filter((call) => call.name === "release_deepseek_token_usage").length, 0);
  });
}

nodeTest("前端 ReadableStream 以 40ms buffer 合并 delta，最终文本与协议一致", async () => {
  const protocol = [
    encodeSseEvent("start", { requestId: "client-test" }),
    encodeSseEvent("delta", { text: "我们" }),
    encodeSseEvent("delta", { text: "先看看" }),
    encodeSseEvent("usage", { usage: { remaining: 8 } }),
    encodeSseEvent("done", { finishReason: "stop" }),
  ].join("");
  const received: string[] = [];
  let requestInit: RequestInit | undefined;
  const result = await readStudyApiStream("/api/ask-claude", "token", {
    fetchImpl: async (_input, init) => {
      requestInit = init;
      return new Response(chunkedBody(protocol, [5, 23, 47]), { status: 200 });
    },
    onDelta: (text) => received.push(text),
  }, { method: "POST", body: JSON.stringify({ stream: true }) });

  assert.equal(JSON.parse(String(requestInit?.body)).stream, true);
  assert.equal(received.join(""), "我们先看看");
  assert.equal(result.text, "我们先看看");
  assert.deepEqual(result.usage, { remaining: 8 });
});

nodeTest("malformed StudyWAM stream event 不会导致 JSON.parse 崩溃，而是 controlled failure", async () => {
  const protocol = [
    encodeSseEvent("start", { requestId: "bad-test" }),
    "event: delta\ndata: {bad-json}\n\n",
  ].join("");
  await assert.rejects(
    () => readStudyApiStream("/api/ask-claude", "token", {
      fetchImpl: async () => new Response(chunkedBody(protocol), { status: 200 }),
      onDelta: () => {},
    }, { method: "POST" }),
    (error: unknown) => error instanceof StudyApiError && error.reason === "stream_malformed",
  );
});

nodeTest("incomplete LaTeX 在增量显示时保持安全文本，不让 MathText 抛错", () => {
  assert.doesNotThrow(() => renderRichTextHtml("先看这个公式：\\[x = \\frac{"));
});
