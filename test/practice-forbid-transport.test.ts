import test from "node:test";
import assert from "node:assert/strict";
import { askClaude } from "../src/ai/studyApi.ts";
import { createAskClaudeHandler as createNativeAnswer } from "../cloudflare/api/ai/study-answer.js";
import { createStudyJobHandlers } from "../cloudflare/compat/_lib/study-jobs.ts";
import { extractDiagram } from "../shared/diagramSpec.ts";
import { encodeSseEvent, SseParser } from "../shared/sse.ts";
import { studyJobDatabase } from "./support-study-job-db.ts";

const jobId = "11111111-1111-4111-8111-111111111111";
const otherJobId = "33333333-3333-4333-8333-333333333333";
const owner = "22222222-2222-4222-8222-222222222222";
const image = { type: "image", source: { type: "base64", media_type: "image/jpeg", data: btoa("mock-photo") } };
const messages = [{ role: "user", content: "Compare the marked point." }];
const photoMessages = [{ role: "user", content: [image, { type: "text", text: "Compare the marked point." }] }];
const diagram = {
  schemaVersion: 1,
  type: "plot",
  title: "Compare",
  alt: "Compare the marked point with the line.",
  x: [0, 3],
  y: [0, 4],
  fns: [{ expr: "x+1", label: "Given line", role: "given" }],
  points: [{ x: 1, y: 2, label: "Vertex (1, 2)", role: "given" }],
};
const reply = `Inspect this point.\n<diagram>\n${JSON.stringify(diagram, null, 2)}\n</diagram>\nWhat changed?`;
const usage = { prompt_tokens: 40, completion_tokens: 20 };

function label(text: string): string {
  const fragment = extractDiagram(text).find(item => item.kind === "diagram");
  assert.ok(fragment?.kind === "diagram");
  const spec = JSON.parse(fragment.json);
  assert.equal(spec.fns[0].label, "Given line");
  assert.deepEqual([spec.points[0].x, spec.points[0].y], [1, 2]);
  return spec.points[0].label;
}

function providerWire(text: string): string {
  const frames: string[] = [];
  for (let start = 0; start < text.length; start += 9) {
    frames.push(`data: ${JSON.stringify({ id: "mock-provider", choices: [{ delta: { content: text.slice(start, start + 9) }, finish_reason: null }] })}\n\n`);
  }
  frames.push(`data: ${JSON.stringify({ id: "mock-provider", choices: [{ delta: {}, finish_reason: "stop" }], usage })}\n\ndata: [DONE]\n\n`);
  return frames.join("");
}

function providerResponse(body: Record<string, any>): Response {
  return body.stream
    ? new Response(providerWire(reply), { headers: { "Content-Type": "text/event-stream" } })
    : Response.json({ id: "mock-provider", choices: [{ message: { content: reply }, finish_reason: "stop" }], usage });
}

async function sseText(body: ReadableStream<Uint8Array>) {
  const parser = new SseParser();
  const wire = await new Response(body).text();
  const events = [...parser.push(wire), ...parser.end()];
  assert.equal(events.at(-1)?.event, "done", wire);
  return { events, text: events.filter(event => event.event === "delta").map(event => JSON.parse(event.data).text).join("") };
}

for (const delivery of ["json", "sse", "image"] as const) {
  test(`client ${delivery} carries optional forbid outside unchanged messages`, async () => {
    for (const diagramForbid of [undefined, ["(1, 2)"]]) {
      const submitted: Record<string, any>[] = [];
      let submittedJobId = "";
      const snapshots: string[] = [];
      const fetchImpl = async (path: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "POST") {
          const body = JSON.parse(String(init.body));
          submitted.push(body);
          if (String(path).endsWith("study-reply-submit")) {
            submittedJobId = body.jobId;
            return Response.json({ jobId: submittedJobId, status: "queued" });
          }
          if (delivery === "sse") {
            return new Response(encodeSseEvent("start", { requestId: "client-mock" })
              + encodeSseEvent("delta", { text: "Inspect the point." })
              + encodeSseEvent("done", { finishReason: "stop" }), {
              headers: { "Content-Type": "text/event-stream" },
            });
          }
          return Response.json({ content: [{ type: "text", text: "Inspect the point." }] });
        }
        return Response.json({ jobId: submittedJobId, status: "succeeded", response: {
          statusCode: 200, body: JSON.stringify({ content: [{ type: "text", text: "Inspect the point." }] }),
        } });
      };
      const input = delivery === "image" ? photoMessages : messages;
      const result = await askClaude(input, "math", "solve", "mock-client-token", "default", {
        fetchImpl,
        ...(delivery === "sse" ? { onReply: (reply: { displayText: string }, kind?: string) => {
          if (kind === "delta") snapshots.push(reply.displayText);
        } } : {}),
        ...(diagramForbid === undefined ? {} : { diagramForbid }),
      });
      assert.equal(result.text, "Inspect the point.");
      assert.equal(submitted.length, 1);
      assert.deepEqual(submitted[0].messages, input);
      assert.deepEqual(submitted[0].diagramForbid, diagramForbid);
      assert.equal(Object.hasOwn(submitted[0], "diagramForbid"), diagramForbid !== undefined);
      assert.doesNotMatch(JSON.stringify(submitted[0].messages), /\(1, 2\)/);
      if (delivery === "sse") assert.equal(snapshots.at(-1), result.text);
    }
  });
}

// 纯文字 JSON / SSE 的过滤与非法列表处理由 native-practice-forbid.test.ts 覆盖；compat 入口已是原生处理器（HARNESS_PLAN 第 4 批）。

function queuedFixture() {
  const db = studyJobDatabase();
  const requests: Record<string, any>[] = [];
  const env = { URL: "https://queue.test", STUDY_WORKER_SECRET: "mock-secret", STUDY_TIMING_RUNTIME: "cloudflare", STUDY_IMAGE_STREAM_ENABLED: "1" };
  const handlers = createStudyJobHandlers({
    getClient: () => db.client,
    requireUser: async () => ({ id: owner }),
    env,
    getProductMode: async () => "subscriptions",
    assertModeFeature: async () => {},
    assertActive: async () => {},
    fetchImpl: async () => new Response(null, { status: 202 }),
    makeAnswer: (options: any) => createNativeAnswer({
      ...options,
      env: { DEEPSEEK_API_KEY: "mock-queued-key" },
      getProductMode: async () => "subscriptions",
      assertModeFeature: async () => {},
      loadPromptMemories: async () => null,
      tokenPricingForModel: () => ({
        provider: "deepseek", model: "deepseek-flash",
        rates: { inputPerToken: 1 / 24000, cachedInputPerToken: 1 / 24000, outputPerToken: 1 / 24000, reasoningPerToken: 1 / 24000, imagePerToken: 1 / 24000 },
        imageTokenReservePerImage: 4096, maxCompletionTokens: 384000,
      }),
      fetchImpl: async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        requests.push(body);
        return providerResponse(body);
      },
    } as any),
  } as any);
  const submit = (extra: Record<string, unknown> = {}) => handlers.submit({ httpMethod: "POST", body: JSON.stringify({
    jobId, subject: "math", mode: "solve", modelKey: "default", memoryTools: false, messages: photoMessages, ...extra,
  }) });
  return { db, requests, handlers, submit };
}

for (const stream of [false, true]) {
  test(`queued image ${stream ? "SSE" : "JSON"} preserves forbid through execution, persistence, and retry`, async () => {
    const f = queuedFixture();
    const first = await f.submit({ stream, diagramForbid: [" (1, 2) "] });
    assert.equal(first.statusCode, 202);
    assert.deepEqual(f.db.rows.get(jobId).request_payload.diagramForbid, ["(1, 2)"]);
    const retry = await f.submit({ stream, diagramForbid: ["(1, 2)"] });
    assert.equal(JSON.parse(retry.body).jobId, jobId);
    if (stream) {
      const response = await f.handlers.stream({ httpMethod: "GET", queryStringParameters: { jobId }, headers: {} });
      assert.equal(response.statusCode, 200);
      const delivered = await sseText(response.body);
      assert.equal(label(delivered.text), "");
      assert.equal(label(JSON.parse(delivered.events.at(-1)!.data).result.content[0].text), "");
    } else {
      const response = await f.handlers.worker({ httpMethod: "POST", headers: { "x-study-worker-secret": "mock-secret" }, body: JSON.stringify({ jobId }) });
      assert.equal(response.statusCode, 202, response.body);
    }
    const row = f.db.rows.get(jobId);
    assert.equal(row.status, "succeeded");
    assert.equal(label(JSON.parse(row.response.body).content[0].text), "");
    assert.equal(f.requests.length, 1);
    assert.equal(f.db.calls.filter(call => call.name === "settle_study_reply_token_usage_if_owner").length, 1);
    assert.doesNotMatch(JSON.stringify(f.requests), /diagramForbid|\(1, 2\)/);
    await f.submit({ stream, diagramForbid: ["(1, 2)"] });
    assert.equal(f.requests.length, 1, "retry reconnects without generation or a second charge");
  });
}

test("queued active-job recovery compares forbid in both directions", async () => {
  for (const [previous, incoming, resumes] of [
    [["(1, 2)"], [" (1, 2) "], true],
    [["(1, 2)"], ["x = 1"], false],
    [["(1, 2)"], undefined, false],
    [undefined, undefined, true],
  ] as const) {
    const f = queuedFixture();
    const first = await f.submit(previous ? { diagramForbid: previous } : {});
    assert.equal(first.statusCode, 202);
    const response = await f.submit({ jobId: otherJobId, recoveryProtocol: 1, ...(incoming ? { diagramForbid: incoming } : {}) });
    assert.equal(response.statusCode, 202);
    const receipt = JSON.parse(response.body);
    assert.equal(receipt.resumed === true, resumes);
    if (!resumes) assert.equal(receipt.status, "waiting_for_previous");
    assert.deepEqual(f.db.rows.get(jobId).request_payload.diagramForbid, previous);
    assert.equal(f.requests.length, 0);
  }
});

test("queued empty or invalid forbid is omitted from the persisted provider payload", async () => {
  const warnings: unknown[][] = [];
  const previousWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  try {
    const baseline = queuedFixture();
    assert.equal((await baseline.submit()).statusCode, 202);
    for (const diagramForbid of [[], null, ["private-answer", null], [" "]]) {
      const f = queuedFixture();
      const response = await f.submit({ diagramForbid });
      assert.equal(response.statusCode, 202);
      assert.deepEqual(f.db.rows.get(jobId).request_payload, baseline.db.rows.get(jobId).request_payload);
    }
    assert.deepEqual(warnings, Array.from({ length: 3 }, () => ["[study-diagram]", { reason: "invalid_diagram_forbid" }]));
  } finally {
    console.warn = previousWarn;
  }
});
