import test from "node:test";
import assert from "node:assert/strict";
import { createStudyJobHandlers } from "../cloudflare/compat/_lib/study-jobs.ts";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";
import { createStudentPlanLoader, type StudentPlanLoaderInput } from "../cloudflare/api/studentPlan/turn.ts";
import { verifyOffer } from "../cloudflare/api/studentPlan/teacherOffer.ts";
import { queueRuntimeEnv, queueFetch } from "../cloudflare/api/jobs/legacy-runtime.ts";
import { collectStudyStream } from "../shared/collectStudyStream.ts";
import { createStudyJobStream } from "../shared/studyJobStream.ts";
import { decodeStudyStreamEvent } from "../shared/studyStreamEvents.ts";
import { SseParser } from "../shared/sse.ts";
import { createStudyAnswerText, visibleStudyAnswer } from "../shared/studyAnswerText.ts";
import type { NormalizedStreamDelta } from "../shared/studyStreaming.ts";
import { studyJobDatabase } from "./support-study-job-db.ts";

const id = "11111111-1111-4111-8111-111111111111";
const owner = "22222222-2222-4222-8222-222222222222";
const secret = "offline-teacher-offer-secret";
const now = new Date("2026-10-24T08:00:00Z");
const usage = { prompt_tokens: 400, completion_tokens: 80 };
const sse = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: "offline-teacher", choices: [{ delta, finish_reason: finish }], ...(finish ? { usage } : {}) })}\n\n`;
const done = "data: [DONE]\n\n";
const dsml = (bar: string) => `<${bar}DSML${bar}function_calls><${bar}DSML${bar}invoke name="history_search"><${bar}DSML${bar}parameter name="query">private-token</${bar}DSML${bar}parameter></${bar}DSML${bar}invoke></${bar}DSML${bar}function_calls>`;
const decode = (wire: string) => new SseParser().push(wire).map(decodeStudyStreamEvent);

function fixture(mode: "solve" | "chat", tool: boolean | "choices" | "text-choices" = false, durableStreamEnabled = true) {
  const db = studyJobDatabase();
  const inputs: StudentPlanLoaderInput[] = [];
  const requests: any[] = [];
  const tracked: Promise<void>[] = [];
  let runs = 0;
  const env = { DEEPSEEK_API_KEY: "offline", STUDENT_PLAN_ENABLED: "true", STUDY_DB: {} as never, SUPABASE_SECRET_KEY: secret };
  const loader = createStudentPlanLoader({ env,
    store: { getPlan: async () => ({ profile: null, exams: [], tasks: [] }) } as never,
    loadFeatures: async () => ({ longTermReport: true }),
    getMode: (async () => "subscriptions") as never,
    learningStore: () => ({ readPage: async () => [1, 2].map(n => ({ record_type: "mistake", local_id: `m${n}`, subject: "math",
      payload: { problem: `Find x in question ${n}`, status: "active" }, deleted_at: null })) }),
    runInsight: (async () => { runs++; return { result: { summary: "Review signs." }, reused: false, charged: 8 }; }) as never,
  });
  const runtime = queueRuntimeEnv({ ASSETS: { fetch: async () => new Response() }, STUDY_DURABLE_STREAM_ENABLED: durableStreamEnabled ? "1" : "0" });
  const handlers = createStudyJobHandlers({
    getClient: () => db.client, requireUser: async () => ({ id: owner }),
    env: runtime,
    getProductMode: async () => "subscriptions", assertModeFeature: async () => {}, assertActive: async () => {},
    fetchImpl: queueFetch({ ASSETS: { fetch: async () => new Response() }, STUDY_JOBS: { send: async () => {} } }),
    makeAnswer: (options: any) => createAskClaudeHandler({ ...options, env, now: () => now.getTime(),
      getProductMode: async () => "subscriptions", assertModeFeature: async () => {},
      loadPromptMemories: async () => null, loadSearchTools: async () => null, loadHistoryTools: () => null,
      loadStudentPlan: async (input: StudentPlanLoaderInput) => { inputs.push(input); return loader(input); },
      tokenPricingForModel: () => ({ provider: "deepseek", model: "deepseek-flash",
        rates: { inputPerToken: 1 / 24000, cachedInputPerToken: 1 / 24000, outputPerToken: 1 / 24000, reasoningPerToken: 1 / 24000, imagePerToken: 1 / 24000 },
        imageTokenReservePerImage: 4096, maxCompletionTokens: 384000 }),
      fetchImpl: async (_url: unknown, init: RequestInit) => {
        const request = JSON.parse(String(init.body)); requests.push(request);
        assert.equal(request.stream, true);
        const first = requests.length === 1;
        const wire = tool === "text-choices" && first
          ? [...'Which step next? <present_choices"> {"options":[{"label":"往回一点，重讲电子排布"},{"label":"往前推，讲可变氧化态"},{"label":"先讲为什么要用氧化态"}]} </present_choices>'].map(c => sse({ content: c })).join("") + sse({}, "stop") + done
          : tool === "choices" && first
          ? sse({ content: "Which step next? ", tool_calls: [{ index: 0, id: "choice-call", type: "function", function: { name: "present_choices", arguments: JSON.stringify({ options: [{ label: "Expand first" }, { label: "Factor first" }] }) } }] }, "tool_calls") + done
          : tool && first
          ? sse({ tool_calls: [{ index: 0, id: "offer-call", type: "function", function: { name: "insight_long_term_report", arguments: "{}" } }] }, "tool_calls") + done
          : sse({ content: "Before. " }) + [...dsml("|") + dsml("｜")].map(c => sse({ content: c })).join("") + sse({ content: "After." }) + sse({}, "stop") + done;
        return new Response(wire, { headers: { "Content-Type": "text/event-stream" } });
      },
    } as any),
  } as any);
  const submit = (extra: Record<string, unknown> = {}) => handlers.submit({ httpMethod: "POST", body: JSON.stringify({ jobId: id, subject: mode === "chat" ? "general" : "math", mode,
    durable: true, stream: true, messages: [{ role: "user", content: (tool === "choices" || tool === "text-choices") ? "Which step should I try?" : "Make a long-term learning report." }], ...extra }) });
  const connect = () => handlers.stream({ httpMethod: "GET", queryStringParameters: { jobId: id }, trackExecution: p => { tracked.push(p); } });
  return { db, inputs, requests, tracked, handlers, submit, connect, runs: () => runs,
    run: () => handlers.worker({ httpMethod: "POST", headers: { "x-study-worker-secret": runtime.STUDY_WORKER_SECRET }, body: JSON.stringify({ jobId: id }) }),
  };
}

for (const mode of ["solve", "chat"] as const) {
  test(`durable ${mode}: real worker replays stream, registers tools, delivers a signed offer and filters DSML`, async () => {
    const f = fixture(mode);
    assert.equal((await f.submit()).statusCode, 202);
    const stored = f.db.rows.get(id).request_payload;
    assert.equal(stored.stream, true); assert.equal(stored.deliveryMode, "durable_stream");
    const response = await f.connect();
    assert.equal(response.statusCode, 200);
    const events = decode(await new Response(response.body).text());
    await Promise.all(f.tracked);
    assert.equal(f.inputs[0].soloTeacher, true);
    assert.ok(!(f.requests[0].tools ?? []).some((tool: any) => tool.function.name === "insight_long_term_report"), "preflight target is no longer advertised");
    assert.match(f.requests[0].messages[0].content, /## Learning analysis tools/);
    assert.match(f.requests[0].messages[0].content, /## Server learning analysis result[\s\S]*"needs_confirmation":true/);
    assert.equal(f.requests.length, 1, "server confirmation works even when the provider never calls a tool");
    assert.equal(f.runs(), 0, "no analysis runs before consent");
    const statuses = events.filter(event => event?.event === "teacherTool").map(event => event.data);
    assert.deepEqual(statuses, [{ status: "running", kind: "insight" }, { status: "done", kind: "insight" }]);
    const offer = events.find(event => event?.event === "offer");
    assert.ok(offer && offer.event === "offer");
    assert.equal(offer.data.action, "insight_long_term_report");
    assert.equal((await verifyOffer(secret, offer.data.token, { userId: owner, now })).ok, true);
    assert.equal(events.at(-1)?.event, "done");
    const visible = events.filter(event => event?.event === "delta").map(event => event.data.text).join("");
    assert.equal(visible, "Before. After.");
    const row = f.db.rows.get(id);
    assert.equal(row.status, "succeeded"); assert.equal(row.progress_text, visible);
    assert.doesNotMatch(JSON.stringify({ progress: row.progress_text, response: row.response, result: row.parsed_result }), new RegExp(offer.data.token));
    assert.doesNotMatch(row.progress_text, /DSML|invoke|history_search|private-token/);
    assert.doesNotMatch(JSON.stringify(row.parsed_result), /DSML|private-token/, "tool invocations are removed before the receipt is stored");
    const replay = decode(await new Response((await f.connect()).body).text());
    assert.ok(!replay.some(event => event?.event === "offer" || event?.event === "teacherTool"), "decorations are never persisted or replayed by observer");
  });
}

test("durable worker sends a live choice card from a real tool call and stores only visible answer text", async () => {
  const f = fixture("chat", "choices");
  assert.equal((await f.submit()).statusCode, 202);
  const events = decode(await new Response((await f.connect()).body).text());
  await Promise.all(f.tracked);
  assert.equal(f.requests.length, 1, "a visible question lets the tool end the answer");
  assert.equal(f.requests[0].tools.at(-1).function.name, "present_choices");
  assert.deepEqual(events.filter(event => event?.event === "choices").map(event => event?.data), [{ options: [{ label: "Expand first" }, { label: "Factor first" }] }]);
  assert.equal(events.some(event => event?.event === "teacherTool"), false);
  const row = f.db.rows.get(id);
  assert.equal(row.progress_text, "Which step next?");
  assert.doesNotMatch(JSON.stringify({ progress: row.progress_text, response: row.response, result: row.parsed_result }), /present_choices|Expand first|Factor first/);
  const replay = decode(await new Response((await f.connect()).body).text());
  assert.equal(replay.some(event => event?.event === "choices"), false);
});


test("durable teacher recovers the screenshot's malformed text choices over character deltas", async () => {
  const f = fixture("chat", "text-choices");
  assert.equal((await f.submit()).statusCode, 202);
  const events = decode(await new Response((await f.connect()).body).text());
  await Promise.all(f.tracked);
  assert.equal(f.requests.length, 1);
  assert.deepEqual(events.filter(event => event?.event === "choices").map(event => event?.data), [{ options: [
    { label: "往回一点，重讲电子排布" }, { label: "往前推，讲可变氧化态" }, { label: "先讲为什么要用氧化态" },
  ] }]);
  assert.equal(events.at(-1)?.event, "done");
  const row = f.db.rows.get(id);
  assert.equal(row.status, "succeeded"); assert.equal(row.progress_text, "Which step next?");
  assert.doesNotMatch(JSON.stringify({ progress: row.progress_text, response: row.response, result: row.parsed_result }), /present_choices|options/);
  assert.deepEqual(row.provider_usage, usage);
});

test("old deliveryMode-only jobs replay as stream teachers and consent survives submit to real worker", async () => {
  for (const deliveryMode of ["durable_stream", "stream"]) {
    const f = fixture("chat", false);
    await f.submit({ toolConsent: { token: "offline-consent-token" } });
    const row = f.db.rows.get(id);
    assert.deepEqual(row.request_payload.toolConsent, { token: "offline-consent-token" });
    delete row.request_payload.stream;
    row.request_payload.deliveryMode = deliveryMode;
    if (deliveryMode === "stream") row.request_hash = null;
    const events = decode(await new Response((await f.connect()).body).text());
    await Promise.all(f.tracked);
    assert.equal(events.at(-1)?.event, "done");
    assert.equal(f.inputs[0].soloTeacher, true);
    assert.deepEqual(f.inputs[0].consent, { token: "offline-consent-token" });
  }
});

test("queued fallback with stream:true collects provider output inside the worker", async () => {
  const f = fixture("chat", false, false);
  assert.equal((await f.submit()).statusCode, 202);
  assert.equal(f.db.rows.get(id).request_payload.stream, true);
  assert.equal(f.db.rows.get(id).request_payload.deliveryMode, undefined);
  assert.equal((await f.run()).statusCode, 202);
  assert.equal(f.db.rows.get(id).status, "succeeded");
  assert.equal(f.inputs[0].soloTeacher, true);
  assert.equal(f.requests.length, 1);
});

test("stream and consent are saved for replay but excluded from the durable request hash", async () => {
  const f = fixture("chat", false);
  await f.submit({ stream: false });
  const hash = f.db.rows.get(id).request_hash;
  assert.ok(hash);
  assert.equal((await f.submit({ toolConsent: { token: "a-different-token" } })).statusCode, 202);
  assert.equal(f.db.rows.get(id).request_hash, hash);
});

test("collect forwards teacher events including choices through job SSE only, keeping its receipt free of decorations", async () => {
  const decorations: NormalizedStreamDelta[] = [
    { teacherTool: { status: "running", kind: "insight" } },
    { choices: { options: [{ label: "A" }, { label: "B" }] } },
    { offer: { token: "live-token", action: "insight_long_term_report", costPoints: 8 } },
    { placement: { notebookId: id, studyMode: "review" } },
    { followUp: { items: [{ kind: "open_report" }] } },
  ];
  let result: unknown;
  const body = createStudyJobStream({ jobId: id, run: async (emit, signal, thinking, search, teacher) => {
    result = await collectStudyStream((async function* () {
      yield { text: "A visible answer." }; yield* decorations; yield { finishReason: "stop" };
    })(), emit, signal, thinking, search, teacher);
    return result as Record<string, unknown>;
  } });
  const events = decode(await new Response(body).text());
  for (const decoration of decorations) {
    const [name, data] = Object.entries(decoration)[0];
    assert.deepEqual(events.find(event => event?.event === name), { event: name, data });
  }
  assert.deepEqual((result as any).content, [{ type: "text", text: "A visible answer." }]);
  assert.doesNotMatch(JSON.stringify(result), /teacherTool|choices|offer|followUp|placement|live-token/);
});

test("DSML and pseudo invocations stay hidden at every split point, including unfinished tails", () => {
  for (const block of [dsml("|"), dsml("｜"), '<invoke name="history_search">private-token</invoke>']) {
    const raw = `Before. ${block}After. x < 2 and y > 1.`;
    for (let split = 0; split <= raw.length; split++) {
      const projection = createStudyAnswerText();
      const first = projection.push(raw.slice(0, split));
      assert.doesNotMatch(first, /DSML|invoke|history_search|private-token|[｜|]/);
      assert.equal(first + projection.push(raw.slice(split)) + projection.finish(), "Before. After. x < 2 and y > 1.");
    }
    let visible = ""; const oneChar = createStudyAnswerText();
    for (const c of raw) { visible += oneChar.push(c); assert.doesNotMatch(visible, /DSML|invoke|history_search|private-token|[｜|]/); }
    assert.equal(visible + oneChar.finish(), "Before. After. x < 2 and y > 1.");
    assert.equal(visibleStudyAnswer(`Before. ${block.slice(0, -5)}`), "Before.");
  }
  for (const partial of ["<|DS", "<｜DSM", '<|DSML|invoke name="history_search">private-token']) {
    assert.equal(visibleStudyAnswer(`Visible.${partial}`), "Visible.");
  }
  for (const malformed of ['<|DSML| invoke name="history_search">private-token', '<|DSML|>private-token', '<｜DSML｜tool name="history_search"/ >private-token', '<invoke name="history_search"/ >private-token']) {
    for (let split = 0; split <= malformed.length; split++) {
      const projection = createStudyAnswerText();
      assert.equal(projection.push(`Visible.${malformed.slice(0, split)}`) + projection.push(malformed.slice(split)) + projection.finish(), "Visible.");
    }
  }
  const nested = `${dsml("|").replace("<|DSML|function_calls>", "<|DSML|function_calls><|DSML|function_calls>").replace("</|DSML|function_calls>", "</|DSML|function_calls></|DSML|function_calls>")}`;
  assert.equal(visibleStudyAnswer(`Before. ${nested}After.`), "Before. After.");
  assert.equal(visibleStudyAnswer("Before. <invoke><invokeX>private-token</invokeX></invoke>After."), "Before. After.");
  assert.equal(visibleStudyAnswer('Before. <invoke><invoke name="nested"/>private-token</invoke>After.'), "Before. After.");
  assert.equal(visibleStudyAnswer("Before. <题目原文>private-token</题目原文>After."), "Before. After.");
  assert.equal(visibleStudyAnswer("x < 2; y > 1; <invokeX>ordinary</invokeX>; x <"), "x < 2; y > 1; <invokeX>ordinary</invokeX>; x <");
});
