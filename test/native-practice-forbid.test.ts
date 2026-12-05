import test from "node:test";
import assert from "node:assert/strict";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";
import { extractDiagram } from "../shared/diagramSpec.ts";
import { SseParser } from "../shared/sse.ts";

const providerUsage = {
  prompt_tokens: 38,
  completion_tokens: 19,
  completion_tokens_details: { reasoning_tokens: 5 },
};
const diagram = {
  schemaVersion: 1,
  type: "plot",
  title: "Compare the curve",
  alt: "Compare the marked points with the given curve.",
  x: [-2, 4],
  fns: [{ expr: "x^2-2*x+3", label: "Given parabola", role: "given" }],
  points: [
    { x: 1, y: 2, label: "Vertex (1, 2)", role: "given" },
    { x: 1, y: 3, label: "x = 1", role: "given" },
    { x: 2, y: 3, label: "x = 10", role: "given" },
    { x: 3, y: 3, label: "y = 2", role: "given" },
  ],
};
const before = "Compare these marks.\n";
const after = '\n<node-evaluation>{"schemaVersion":1,"source":"ai","verdict":"stuck"}</node-evaluation>\nTitle: Curve comparison';
const reply = `${before}<diagram>\n${JSON.stringify(diagram, null, 2)}\n</diagram>${after}`;
const requestBody = {
  subject: "math",
  mode: "solve",
  modelKey: "default",
  thinking: false,
  memoryTools: false,
  messages: [{ role: "user", content: "I tried completing the square." }],
};

function providerStream(text: string): string {
  const chunks: string[] = [];
  for (let offset = 0; offset < text.length; offset += 7) {
    chunks.push(`data: ${JSON.stringify({
      id: "native-provider",
      choices: [{ delta: { content: text.slice(offset, offset + 7) }, finish_reason: null }],
    })}\n\n`);
  }
  chunks.push(`data: ${JSON.stringify({
    id: "native-provider",
    choices: [{ delta: {}, finish_reason: "stop" }],
    usage: providerUsage,
  })}\n\ndata: [DONE]\n\n`);
  return chunks.join("");
}

function fixture(text = reply, collectVisible = false) {
  const requests: Record<string, any>[] = [];
  const receipts: Record<string, any>[] = [];
  const visible: string[] = [];
  const handler = createAskClaudeHandler({
    env: { DEEPSEEK_API_KEY: "native-mocked-key" },
    getClient: () => ({}),
    requireUser: async () => ({ id: "native-student", user_metadata: {} }),
    unlimitedMode: true,
    loadPromptMemories: async () => null,
    now: () => 0,
    onProviderResult: async ({ data }: { data: Record<string, any> }) => {
      receipts.push(data);
    },
    ...(collectVisible ? { onVisibleDelta: (text: string) => { visible.push(text); } } : {}),
    fetchImpl: async (_url: RequestInfo | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body));
      requests.push(request);
      if (request.stream) {
        return new Response(providerStream(text), {
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return Response.json({
        id: "native-provider",
        choices: [{ message: { content: text }, finish_reason: "stop" }],
        usage: providerUsage,
      });
    },
  } as any);
  return {
    requests,
    receipts,
    visible,
    async request(extra: Record<string, unknown> = {}) {
      return handler({
        httpMethod: "POST",
        headers: {},
        body: JSON.stringify({ ...requestBody, ...extra }),
      });
    },
  };
}

function diagramLabels(text: string): string[] {
  const fragment = extractDiagram(text).find(fragment => fragment.kind === "diagram");
  assert.ok(fragment?.kind === "diagram");
  const parsed = JSON.parse(fragment.json);
  assert.equal(parsed.fns[0].label, "Given parabola");
  return parsed.points.map((point: { label?: string }) => point.label || "");
}

async function streamResponse(f: ReturnType<typeof fixture>, extra: Record<string, unknown> = {}) {
  const response = await f.request({ stream: true, ...extra });
  assert.equal(response.statusCode, 200);
  assert.ok(response.headers);
  assert.match(response.headers["Content-Type"], /text\/event-stream/);
  assert.ok(response.body instanceof ReadableStream);
  const wire = await new Response(response.body).text();
  const parser = new SseParser();
  const events = [...parser.push(wire), ...parser.end()];
  const deltas = events.filter(event => event.event === "delta").map(event => JSON.parse(event.data).text);
  return { events, deltas, text: deltas.join("") };
}

async function jsonResponse(f: ReturnType<typeof fixture>, extra: Record<string, unknown> = {}) {
  const response = await f.request(extra);
  assert.equal(response.statusCode, 200);
  assert.ok(response.headers);
  assert.ok(typeof response.body === "string");
  return { ...response, headers: response.headers, body: response.body };
}

test("native JSON filters normalized forbidden diagram labels before its durable result callback", async () => {
  const baseline = fixture();
  const originalResponse = await jsonResponse(baseline);
  const f = fixture();
  const response = await jsonResponse(f, { diagramForbid: ["  (1, 2)  ", "  x = 1  "] });
  assert.equal(response.statusCode, 200);
  const result = JSON.parse(response.body);
  assert.deepEqual(diagramLabels(result.content[0].text), ["", "", "x = 10", "y = 2"]);
  assert.ok(result.content[0].text.startsWith(before));
  assert.ok(result.content[0].text.endsWith(after));
  assert.equal(f.receipts[0].content[0].text, result.content[0].text);
  const { content: originalContent, ...originalMetadata } = baseline.receipts[0];
  const { content: filteredContent, ...filteredMetadata } = f.receipts[0];
  assert.deepEqual(filteredMetadata, originalMetadata);
  assert.deepEqual(result.usage, JSON.parse(originalResponse.body).usage);
  assert.deepEqual(f.requests, baseline.requests, "filter-only request metadata never reaches the provider");
  assert.doesNotMatch(JSON.stringify(f.requests), /diagramForbid|Vertex|\(1, 2\)/);
  assert.equal(f.requests.length, 1);
  assert.equal(originalContent[0].text, reply);
  assert.notEqual(filteredContent[0].text, reply);
});

test("native SSE never emits forbidden labels even across split diagram boundaries", async () => {
  const baseline = fixture();
  const original = await streamResponse(baseline);
  const f = fixture();
  const filtered = await streamResponse(f, { diagramForbid: ["(1, 2)", "x = 1"] });
  assert.deepEqual(diagramLabels(filtered.text), ["", "", "x = 10", "y = 2"]);
  assert.doesNotMatch(filtered.text, /Vertex/);
  assert.ok(filtered.text.startsWith(before));
  assert.ok(filtered.text.endsWith(after));
  assert.equal(f.receipts[0].content[0].text, filtered.text);
  assert.deepEqual(f.receipts[0].providerUsage, providerUsage);
  assert.equal(f.receipts[0].finishReason, "stop");
  assert.equal(f.receipts[0].providerRequestId, "native-provider");
  assert.deepEqual(filtered.events.filter(event => ["usage", "done"].includes(event.event)),
    original.events.filter(event => ["usage", "done"].includes(event.event)));
  assert.deepEqual(f.requests, baseline.requests);
  assert.equal(f.requests.length, 1);
});

test("native authenticated visible-delta collection shares the filtered durable JSON result", async () => {
  const f = fixture(reply, true);
  const response = await jsonResponse(f, { diagramForbid: ["(1, 2)", "x = 1"] });
  assert.equal(response.statusCode, 200);
  const result = JSON.parse(response.body);
  assert.deepEqual(diagramLabels(f.visible.join("")), ["", "", "x = 10", "y = 2"]);
  assert.deepEqual(diagramLabels(result.content[0].text), ["", "", "x = 10", "y = 2"]);
  assert.equal(f.receipts[0].content[0].text, result.content[0].text);
  assert.ok(result.content[0].text.endsWith(after));
  assert.doesNotMatch(f.visible.join(""), /node-evaluation|Title:/);
  assert.equal(f.requests.length, 1);
});

test("native absent and empty forbid retain JSON bytes and individual SSE deltas", async () => {
  const jsonBaseline = fixture();
  const original = await jsonResponse(jsonBaseline);
  const empty = fixture();
  const emptyResponse = await jsonResponse(empty, { diagramForbid: [] });
  assert.equal(emptyResponse.body, original.body);
  assert.equal(JSON.parse(emptyResponse.body).content[0].text, reply);
  assert.deepEqual(empty.requests, jsonBaseline.requests);
  const streamBaseline = fixture();
  const originalStream = await streamResponse(streamBaseline);
  const emptyStream = fixture();
  const unchangedStream = await streamResponse(emptyStream, { diagramForbid: [] });
  assert.equal(originalStream.text, reply);
  assert.deepEqual(unchangedStream.deltas, originalStream.deltas);
  assert.deepEqual(emptyStream.requests, streamBaseline.requests);
});

test("native invalid forbid is ignored without changing JSON/SSE or logging answer labels", async () => {
  const invalidLists: unknown[] = [null, "private-answer-label", ["private-answer-label", 1], [" "], ["x".repeat(41)], Array(13).fill("private-answer-label")];
  const warnings: unknown[][] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  try {
    const baseline = fixture();
    const original = await jsonResponse(baseline);
    for (const diagramForbid of invalidLists) {
      const f = fixture();
      const response = await jsonResponse(f, { diagramForbid });
      assert.equal(response.statusCode, 200);
      assert.equal(response.body, original.body);
      assert.deepEqual(f.requests, baseline.requests);
    }
    const originalStream = await streamResponse(fixture());
    const invalidStream = await streamResponse(fixture(), { diagramForbid: ["private-answer-label", null] });
    assert.deepEqual(invalidStream.deltas, originalStream.deltas);
    assert.equal(warnings.length, invalidLists.length + 1);
    assert.deepEqual(warnings, Array.from({ length: warnings.length }, () => ["invalid_diagram_forbid"]));
  } finally {
    console.warn = originalWarn;
  }
});

test("native question-extraction phase keeps its existing provider options and JSON transport", async () => {
  const baseline = fixture();
  const original = await jsonResponse(baseline, { phase: "question_extraction", stream: true });
  const f = fixture();
  const response = await jsonResponse(f, { phase: "question_extraction", stream: true, diagramForbid: ["(1, 2)"] });
  assert.equal(response.statusCode, 200);
  assert.match(response.headers["Content-Type"], /application\/json/);
  assert.deepEqual(f.requests, baseline.requests);
  assert.equal(f.requests[0].stream, undefined);
  assert.deepEqual(f.requests[0].thinking, { type: "disabled" });
  assert.equal(f.requests[0].reasoning_effort, undefined);
  assert.deepEqual(JSON.parse(response.body).usage, JSON.parse(original.body).usage);
});
