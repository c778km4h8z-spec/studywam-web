import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createAskClaudeRequestHandler } from "../cloudflare/api/handlers/ask-claude.ts";
import { createAskClaudeHandler as createNativeAnswer } from "../cloudflare/api/ai/study-answer.js";
import { createStudyJobHandlers } from "../cloudflare/compat/_lib/study-jobs.ts";
import { getStudySystemPrompt } from "../cloudflare/compat/_lib/study-prompts.js";
import { MEMORY_TOOLS } from "../cloudflare/api/memory/tools.ts";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";
import { diagramPromptSuffix } from "../shared/copy/diagram.ts";
import { extractDiagram } from "../shared/diagramSpec.ts";
import { projectDiagramMessage } from "../shared/diagramMessage.ts";
import { LOCALE_HEADER, type Locale } from "../shared/i18n.ts";
import { parseSolveReply } from "../shared/solveReply.ts";
import { SseParser, type SseEvent } from "../shared/sse.ts";
import { studyJobDatabase } from "./support-study-job-db.ts";

// Both factories terminate at fetch doubles. Never read a real credential or
// contact a provider, account, database, queue service, or object store.
process.env.DEEPSEEK_API_KEY = "on-demand-offline-provider-key";
test.after(() => { delete process.env.DEEPSEEK_API_KEY; delete process.env.DIAGRAM_ENABLED; });

// compat 入口已是原生处理器加旧默认值（HARNESS_PLAN 第 4 批），这里只测原生一份。
type Runtime = "native";
type Mode = "solve" | "explain" | "chat";
type ProviderBody = { messages: Array<{ role: string; content: unknown }>; stream?: boolean; tools?: unknown };
const owner = "22222222-2222-4222-8222-222222222222";
const offlineUser: User = { id: owner, app_metadata: {}, user_metadata: { learning_stage: "high" },
  aud: "authenticated", created_at: "2026-10-10T00:00:00Z" };
const jobId = "11111111-1111-4111-8111-111111111111";
const usage = { prompt_tokens: 40, completion_tokens: 20 };
const usageWithRepair = { prompt_tokens: 80, completion_tokens: 40 };
const image = { type: "image", source: { type: "base64", media_type: "image/png", data: btoa("offline-request-image") } };
const plainReply = "Use the units in the table.\n\n| quantity | unit |\n|---|---|\n| distance | m |";
const studentText = "Compare x+1 and x+2.";
const userMessages = (withImage: boolean) => [{ role: "user", content: withImage ? [image, { type: "text", text: studentText }] : studentText }];
const subjectFor = (mode: Mode) => mode === "chat" ? "general" : "math";
const nodeMarker = '<node-evaluation>{"schemaVersion":1,"source":"ai","verdict":"stuck","stuckPoint":"Compare the heights"}</node-evaluation>';

function diagram(title: string, schemaVersion = 1): string {
  return `<diagram>${JSON.stringify({ schemaVersion, type: "plot", title, alt: "Compare the marked height.", x: [0, 3],
    fns: [{ expr: "x+1", label: "Given line", role: "given" }],
    points: [{ x: 1, y: 2, label: "Vertex (1, 2)", role: "highlight" }] })}</diagram>`;
}
const invalidAndFour = `Before${diagram("Invalid", 9)}${diagram("First")}${diagram("Second")}${diagram("Fourth")}After`;

function providerWire(text: string): string {
  const frames: string[] = [];
  // One character per delta exercises boundaries within both protocols.
  for (const character of text) frames.push(`data: ${JSON.stringify({ id: "offline-provider", choices: [{ delta: { content: character }, finish_reason: null }] })}\n\n`);
  frames.push(`data: ${JSON.stringify({ id: "offline-provider", choices: [{ delta: {}, finish_reason: "stop" }], usage })}\n\ndata: [DONE]\n\n`);
  return frames.join("");
}

function providerDouble(reply: string, requests: ProviderBody[]): typeof fetch {
  return async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as ProviderBody;
    requests.push(body);
    return body.stream
      ? new Response(providerWire(reply), { headers: { "Content-Type": "text/event-stream" } })
      : Response.json({ id: "offline-provider", choices: [{ message: { content: reply }, finish_reason: "stop" }], usage });
  };
}

function systemText(body: ProviderBody): string {
  const content = body.messages.find(message => message.role === "system")?.content;
  assert.equal(typeof content, "string");
  return content as string;
}

function hasDiagramInstructions(system: string): boolean {
  return system.includes("## Diagrams") || system.includes("## 示意图");
}

function requestBody(mode: Mode, withImage = false, extra: Record<string, unknown> = {}) {
  return { subject: subjectFor(mode), mode, modelKey: "default", messages: userMessages(withImage), thinking: false, memoryTools: false, ...extra };
}

// Independent scenarios use separate accounts; calls inside a fixture share one.
let apiAccountSequence = 0;
function apiFixture(runtime: Runtime, flag: string | undefined, reply = plainReply) {
  const requests: ProviderBody[] = [];
  const fetchImpl = providerDouble(reply, requests);
  const env = { DEEPSEEK_API_KEY: "on-demand-offline-provider-key", DIAGRAM_ENABLED: flag,
    UNLIMITED_MODE: "true", CONTEXT: "dev" } as unknown as CloudflareEnv;
  const fixtureUser = { ...offlineUser, id: `22222222-2222-4222-8222-${String(++apiAccountSequence).padStart(12, "0")}` };
  const requireUser = async () => fixtureUser;
  const native = createAskClaudeRequestHandler({ getClient: () => ({} as SupabaseClient), requireUser, fetchImpl });
  return {
    requests,
    async request(body: Record<string, unknown>, locale: Locale = "zh") {
      const request = new Request("https://offline.invalid/api/ask-claude", { method: "POST", headers: {
        "Content-Type": "application/json", [LOCALE_HEADER]: locale, Authorization: "Bearer offline-session",
      }, body: JSON.stringify(body) });
      return native(request, env);
    },
  };
}

async function streamData(response: Response): Promise<{ events: SseEvent[]; text: string }> {
  assert.match(response.headers.get("content-type") || "", /text\/event-stream/);
  const parser = new SseParser();
  const events = [...parser.push(await response.text()), ...parser.end()];
  assert.equal(events.at(-1)?.event, "done");
  return { events, text: events.filter(event => event.event === "delta").map(event => JSON.parse(event.data).text).join("") };
}

function assertValidated(text: string) {
  const fragments = extractDiagram(text).filter(fragment => fragment.kind === "diagram");
  assert.equal(fragments.length, 3, "the fourth diagram is dropped at the server");
  const specs = fragments.map(fragment => JSON.parse(fragment.json));
  assert.deepEqual(specs[0], { alt: "Compare the marked height.", rejected: true });
  for (const [index, title] of [[1, "First"], [2, "Second"]] as const) {
    assert.equal(specs[index].schemaVersion, 1);
    assert.equal(specs[index].type, "plot");
    assert.equal(specs[index].title, title);
    assert.deepEqual(specs[index].fns, [{ expr: "x+1", label: "Given line", role: "given" }]);
    assert.ok(projectDiagramMessage(text, { student: studentText }).diagrams?.[index]?.spec, "valid diagrams remain drawable");
  }
  assert.doesNotMatch(text, /"schemaVersion":9|Fourth/);
  assert.match(text, /Compare the marked height/);
  assert.equal(projectDiagramMessage(text, { student: studentText }).displayText, "BeforeAfter");
}

function assertForbidScrubbed(text: string) {
  const fragment = extractDiagram(text).find(fragment => fragment.kind === "diagram");
  assert.ok(fragment?.kind === "diagram");
  const spec = JSON.parse(fragment.json);
  assert.equal(spec.points[0].label, "");
  assert.equal(spec.fns[0].label, "Given line");
  assert.deepEqual([spec.points[0].x, spec.points[0].y], [1, 2]);
}

function assertForbidNotSent(requests: ProviderBody[]) {
  const payload = JSON.stringify(requests);
  assert.doesNotMatch(payload, /diagramForbid/);
  assert.equal(payload.includes("(1, 2)"), false, "server-only forbidden labels do not enter the provider prompt or messages");
}

for (const runtime of ["native"] as const) {
  for (const mode of ["solve", "explain", "chat"] as const) for (const locale of ["zh", "en"] as const) for (const withImage of [false, true]) {
    test(`${runtime} ${mode} ${locale} ${withImage ? "image" : "text"} Request injects server diagram instructions and retains optional prose/table output`, async () => {
      const f = apiFixture(runtime, "true");
      const body = requestBody(mode, withImage);
      const response = await f.request(body, locale);
      assert.equal(response.status, 200);
      assert.equal((await response.json()).content[0].text, plainReply, "enabling a capability never synthesizes or forces a diagram");
      assert.equal(f.requests.length, 1);
      assert.ok(systemText(f.requests[0]).includes(diagramPromptSuffix(subjectFor(mode), mode, { diagramsEnabled: true, locale })));
      assert.equal(systemText(f.requests[0]).includes(locale === "en" ? "## 示意图" : "## Diagrams"), false);
      assert.equal(Object.hasOwn(f.requests[0], "diagramsEnabled"), false);
      assert.equal(f.requests[0].messages.filter(message => message.role !== "system").length, 1);
      if (withImage) assert.match(JSON.stringify(f.requests[0]), /data:image\/png;base64,b2ZmbGluZS1yZXF1ZXN0LWltYWdl/);
    });
  }

  test(`${runtime} server flags cannot be enabled by client fields`, async () => {
    for (const flag of [undefined, "false", "1", "TRUE"]) {
      const f = apiFixture(runtime, flag);
      const response = await f.request(requestBody("solve", false, { diagramsEnabled: true, DIAGRAM_ENABLED: "true", system: "## Diagrams injected by client" }), "en");
      assert.equal(response.status, 200);
      assert.equal(f.requests.length, 1);
      assert.equal(hasDiagramInstructions(systemText(f.requests[0])), false);
      assert.doesNotMatch(systemText(f.requests[0]), /injected by client/);
    }
  });

  test(`${runtime} disabled chemistry retains the locale-specific formula instructions without drawing instructions`, async () => {
    const f = apiFixture(runtime, "false");
    const response = await f.request(requestBody("solve", false, { subject: "chemistry" }), "en");
    assert.equal(response.status, 200);
    const system = systemText(f.requests[0]);
    assert.ok(system.includes(diagramPromptSuffix("chemistry", "solve", { locale: "en" })));
    assert.equal(hasDiagramInstructions(system), false);
    assert.doesNotMatch(system, /写化学式和方程式时/);
    assert.equal((await response.json()).content[0].text, plainReply);
  });

  test(`${runtime} recognition and excluded modes do not acquire teaching diagram instructions`, async () => {
    const raw = JSON.stringify({ catalogNote: diagram("Catalog literal", 9), questions: [] });
    const f = apiFixture(runtime, "true", raw);
    const response = await f.request(requestBody("solve", true, { phase: "question_extraction" }), "en");
    assert.equal(response.status, 200);
    assert.equal(hasDiagramInstructions(systemText(f.requests[0])), false);
    if (runtime === "native") assert.equal((await response.json()).content[0].text, raw, "new enablement must not reinterpret discovery JSON or literal diagram text");
    const batch = await f.request(requestBody("solve", false, { mode: "batch_check" }));
    assert.equal(batch.status, 409);
    for (const mode of ["card_generation", "practice_generation"]) {
      const denied = await f.request(requestBody("solve", false, { mode }));
      assert.equal(denied.status, 400);
    }
    assert.equal(f.requests.length, 1, "excluded protocols must not create a provider request through the teaching endpoint");
    assert.equal(getStudySystemPrompt("math", "batch_check", null, { diagramsEnabled: true }), getStudySystemPrompt("math", "batch_check"));
  });
}

for (const stream of [false, true]) test(`Native disabled ${stream ? "SSE" : "JSON"} without forbid retains legacy diagram bytes while disabled with forbid still protects labels`, async () => {
  const off = apiFixture("native", "false", invalidAndFour);
  const offResponse = await off.request(requestBody("solve", false, { stream }));
  assert.equal(stream ? (await streamData(offResponse)).text : (await offResponse.json()).content[0].text, invalidAndFour);
  const protectedReply = diagram("Protected point");
  const protectedRequest = apiFixture("native", "false", protectedReply);
  const protectedResponse = await protectedRequest.request(requestBody("solve", false, { stream, diagramForbid: ["(1, 2)"] }));
  assertForbidScrubbed(stream ? (await streamData(protectedResponse)).text : (await protectedResponse.json()).content[0].text);
  assert.equal(hasDiagramInstructions(systemText(protectedRequest.requests[0])), false);
  assertForbidNotSent(protectedRequest.requests);
});

for (const stream of [false, true]) {
  test(`Native enabled ${stream ? "SSE" : "JSON"} validates malformed/fourth diagrams and preserves strictly bound node evidence`, async () => {
    const f = apiFixture("native", "true", nodeMarker + invalidAndFour);
    const response = await f.request(requestBody("solve", false, { stream }));
    assert.equal(response.status, 200);
    const text = stream ? (await streamData(response)).text : (await response.json()).content[0].text;
    const parsed = parseSolveReply(text, "msg-1-offline-student");
    assertValidated(parsed.text);
    assert.equal(parsed.evaluation?.targetMessageId, "msg-1-offline-student");
    const protectedRequest = apiFixture("native", "true", diagram("Protected point"));
    const protectedResponse = await protectedRequest.request(requestBody("solve", false, { stream, diagramForbid: ["(1, 2)"] }));
    const protectedText = stream ? (await streamData(protectedResponse)).text : (await protectedResponse.json()).content[0].text;
    assertForbidScrubbed(protectedText);
    assertForbidNotSent(protectedRequest.requests);
  });

  test(`Native enabled ${stream ? "SSE" : "JSON"} validates diagrams nested in explain feedback without changing its other fields`, async () => {
    const annotations = [{ comment: 'Keep the "quoted" observation.', anchorText: "x+1" }];
    const raw = JSON.stringify({ verdict: invalidAndFour, correct: ["Units"], missed: [], next: "Compare the heights.", annotations, score: [2, 4] });
    const f = apiFixture("native", "true", raw);
    const response = await f.request(requestBody("explain", false, { stream }), "en");
    assert.equal(response.status, 200);
    const text = stream ? (await streamData(response)).text : (await response.json()).content[0].text;
    const feedback = JSON.parse(text);
    assertValidated(feedback.verdict);
    assert.deepEqual(feedback.annotations, annotations);
    assert.deepEqual(feedback.correct, ["Units"]);
    assert.deepEqual(feedback.missed, []);
    assert.deepEqual(feedback.score, [2, 4]);
    assert.equal(feedback.next, "Compare the heights.");
  });

  test(`Native enabled ${stream ? "SSE" : "JSON"} retains a supported student curve and demotes invented student evidence`, async () => {
    const raw = `<diagram>${JSON.stringify({ schemaVersion: 1, type: "plot", title: "Compare", alt: "Compare two lines.", x: [0, 3],
      fns: [{ expr: "x+1", label: "Supported", role: "student" }, { expr: "x+3", label: "Unsupported", role: "student" }] })}</diagram>`;
    const f = apiFixture("native", "true", raw);
    const response = await f.request(requestBody("solve", false, { stream }));
    assert.equal(response.status, 200);
    const text = stream ? (await streamData(response)).text : (await response.json()).content[0].text;
    const fragment = extractDiagram(text).find(fragment => fragment.kind === "diagram");
    assert.ok(fragment?.kind === "diagram");
    assert.deepEqual(JSON.parse(fragment.json).fns.map((fn: { expr: string; role: string }) => [fn.expr, fn.role]), [["x+1", "student"], ["x+3", "given"]]);
  });
}

test("Native visibleDelta execution validates before publication and retains original provider usage and node evidence in the receipt", async () => {
  const requests: ProviderBody[] = [];
  const deltas: string[] = [];
  const receipts: Array<Record<string, any>> = [];
  const answer = createNativeAnswer({ env: { DEEPSEEK_API_KEY: "on-demand-offline-provider-key", DIAGRAM_ENABLED: "true" }, unlimitedMode: true,
    getClient: () => ({}), requireUser: async () => ({ id: owner }), loadPromptMemories: async () => null,
    fetchImpl: providerDouble(nodeMarker + invalidAndFour, requests), onVisibleDelta: (text: string) => { deltas.push(text); },
    onProviderResult: async ({ data }: { data: Record<string, any> }) => { receipts.push(data); },
  } as any);
  const response = await answer({ httpMethod: "POST", headers: { [LOCALE_HEADER.toLowerCase()]: "en" }, body: JSON.stringify(requestBody("solve", true)) });
  assert.equal(response.statusCode, 200);
  assertValidated(deltas.join(""));
  assert.doesNotMatch(deltas.join(""), /node-evaluation|verdict.*stuck/);
  assert.equal(requests.length, 2, "one answer plus one diagram repair");
  assert.equal(requests[0].stream, true);
  assert.equal(receipts.length, 1);
  assert.deepEqual(receipts[0].providerUsage, usageWithRepair);
  const finalContent = JSON.parse(response.body as string).content;
  assert.deepEqual(receipts[0].content, finalContent);
  assert.equal(receipts[0].finishReason, "stop");
  assert.equal(receipts[0].providerRequestId, "offline-provider");
  const parsed = parseSolveReply(finalContent[0].text, "msg-1-offline-student");
  assert.equal(parsed.evaluation?.targetMessageId, "msg-1-offline-student");
  assertValidated(parsed.text);
});

test("Native non-stream memory-tool collection validates diagrams, repairs once and retains all usage", async () => {
  const requests: ProviderBody[] = [];
  const receipts: Array<Record<string, any>> = [];
  const answer = createNativeAnswer({ env: { DEEPSEEK_API_KEY: "on-demand-offline-provider-key", DIAGRAM_ENABLED: "true" }, unlimitedMode: true,
    getClient: () => ({}), requireUser: async () => ({ id: owner }),
    loadPromptMemories: async () => ({ text: "Offline memory context", contextText: "Offline memory context", ids: {}, used: [],
      tools: { definitions: MEMORY_TOOLS, execute: async () => assert.fail("The fake response requests no memory write") } }),
    fetchImpl: providerDouble(invalidAndFour, requests), onProviderResult: async ({ data }: { data: Record<string, any> }) => { receipts.push(data); },
  } as any);
  const body = requestBody("solve");
  delete (body as Record<string, unknown>).memoryTools;
  const response = await answer({ httpMethod: "POST", headers: {}, body: JSON.stringify(body) });
  assert.equal(response.statusCode, 200);
  assertValidated(JSON.parse(response.body as string).content[0].text);
  assert.equal(requests.length, 2, "one answer plus one diagram repair");
  assert.equal(requests[0].stream, true);
  assert.deepEqual(requests[0].tools, MEMORY_TOOLS);
  assert.deepEqual(receipts[0].providerUsage, usageWithRepair);
  assert.deepEqual(receipts[0].content, JSON.parse(response.body as string).content);
  assert.equal(receipts[0].finishReason, "stop");
  assert.equal(receipts[0].providerRequestId, "offline-provider");
});

function queuedFixture(flag: "true" | "false", reply: string) {
  const db = studyJobDatabase();
  const requests: ProviderBody[] = [];
  const workerEnv = { DEEPSEEK_API_KEY: "on-demand-offline-provider-key", DIAGRAM_ENABLED: flag };
  const handlers = createStudyJobHandlers({ getClient: () => db.client, requireUser: async () => offlineUser,
    env: { URL: "https://offline-queue.invalid", STUDY_WORKER_SECRET: "offline-queue-fixture", STUDY_TIMING_RUNTIME: "cloudflare", STUDY_IMAGE_STREAM_ENABLED: "1" },
    getProductMode: async () => "subscriptions", assertModeFeature: async () => {}, assertActive: async () => {},
    fetchImpl: async () => new Response(null, { status: 202 }),
    // Production's Queue adapter captures the complete Worker env separately
    // from the legacy dispatch env. Keep that contract in this boundary double.
    makeAnswer: (options: Record<string, unknown>) => createNativeAnswer({ ...options, env: workerEnv,
      getProductMode: async () => "subscriptions", assertModeFeature: async () => {}, loadPromptMemories: async () => null,
      tokenPricingForModel: () => ({ provider: "deepseek", model: "deepseek-flash",
        rates: { inputPerToken: 1 / 24000, cachedInputPerToken: 1 / 24000, outputPerToken: 1 / 24000, reasoningPerToken: 1 / 24000, imagePerToken: 1 / 24000 },
        imageTokenReservePerImage: 4096, maxCompletionTokens: 384000 }),
      fetchImpl: providerDouble(reply, requests),
    } as any),
  } as any);
  return { db, requests, handlers,
    submit: (mode: Mode, locale: Locale, stream: boolean, extra: Record<string, unknown> = {}) => handlers.submit({ httpMethod: "POST",
      headers: { [LOCALE_HEADER.toLowerCase()]: locale }, body: JSON.stringify({ ...requestBody(mode, true), jobId, recoveryProtocol: 1, stream, ...extra }) }),
  };
}

for (const mode of ["solve", "explain", "chat"] as const) for (const locale of ["zh", "en"] as const) for (const stream of [false, true]) {
  test(`image queue ${mode} ${locale} ${stream ? "stream" : "worker JSON"} retains flag/locale, validates deltas and final receipt, and reconnects once`, async () => {
    const f = queuedFixture("true", invalidAndFour);
    const submit = await f.submit(mode, locale, stream);
    assert.equal(submit.statusCode, 202);
    assert.equal(f.db.rows.get(jobId).request_payload.replyLocale, locale);
    assert.equal(f.db.rows.get(jobId).request_payload.learningStage, "high");
    const duplicate = await f.submit(mode, locale, stream);
    assert.equal(duplicate.statusCode, 202);
    assert.equal(JSON.parse(duplicate.body).jobId, jobId);
    let delivered: Awaited<ReturnType<typeof streamData>> | null = null;
    if (stream) {
      const response = await f.handlers.stream({ httpMethod: "GET", headers: {}, queryStringParameters: { jobId } });
      assert.equal(response.statusCode, 200);
      delivered = await streamData(new Response(response.body, { headers: response.headers }));
      assertValidated(delivered.text);
      assertValidated(JSON.parse(delivered.events.at(-1)!.data).result.content[0].text);
    } else {
      const response = await f.handlers.worker({ httpMethod: "POST", headers: { "x-study-worker-secret": "offline-queue-fixture" }, body: JSON.stringify({ jobId }) });
      assert.equal(response.statusCode, 202);
    }
    const row = f.db.rows.get(jobId);
    assert.equal(row.status, "succeeded");
    assertValidated(row.parsed_result.content[0].text);
    assertValidated(JSON.parse(row.response.body).content[0].text);
    assert.deepEqual(row.provider_usage, usageWithRepair);
    assert.equal(f.requests.length, 2, "repair is included, reconnect does not call the provider again");
    assert.ok(systemText(f.requests[0]).includes(diagramPromptSuffix(subjectFor(mode), mode, { diagramsEnabled: true, locale })));
    assert.equal(f.db.calls.filter(call => call.name === "claim_study_reply_job").length, 1);
    assert.equal(f.db.calls.filter(call => call.name === "settle_study_reply_token_usage_if_owner").length, 1);
    const reconnect = await f.handlers.stream({ httpMethod: "GET", headers: {}, queryStringParameters: { jobId } });
    assert.equal(reconnect.statusCode, 409, "a completed channel redirects to its original receipt rather than executing again");
    const status = await f.handlers.status({ httpMethod: "GET", headers: {}, queryStringParameters: { jobId } });
    assert.equal(status.statusCode, 200);
    assert.deepEqual(JSON.parse(status.body).response, row.response);
    if (delivered) assert.deepEqual(JSON.parse(JSON.parse(status.body).response.body), JSON.parse(delivered.events.at(-1)!.data).result);
    await f.submit(mode, locale, stream);
    assert.equal(f.requests.length, 2, "repair is included, reconnect does not call the provider again");
    assert.equal(f.db.calls.filter(call => call.name === "settle_study_reply_token_usage_if_owner").length, 1);
  });
}

test("image queue disabled ignores client enablement and enabled forbid scrubbing remains outside provider payload", async () => {
  const off = queuedFixture("false", invalidAndFour);
  assert.equal((await off.submit("solve", "en", false, { diagramsEnabled: true, DIAGRAM_ENABLED: "true" })).statusCode, 202);
  await off.handlers.worker({ httpMethod: "POST", headers: { "x-study-worker-secret": "offline-queue-fixture" }, body: JSON.stringify({ jobId }) });
  assert.equal(hasDiagramInstructions(systemText(off.requests[0])), false);
  assert.equal(JSON.parse(off.db.rows.get(jobId).response.body).content[0].text, invalidAndFour);
  const enabled = queuedFixture("true", diagram("Protected point"));
  assert.equal((await enabled.submit("solve", "en", true, { diagramForbid: ["(1, 2)"] })).statusCode, 202);
  const response = await enabled.handlers.stream({ httpMethod: "GET", headers: {}, queryStringParameters: { jobId } });
  const delivered = await streamData(new Response(response.body, { headers: response.headers }));
  assertForbidScrubbed(delivered.text);
  assertForbidScrubbed(JSON.parse(delivered.events.at(-1)!.data).result.content[0].text);
  assertForbidNotSent(enabled.requests);
});
