import test from "node:test";
import assert from "node:assert/strict";
import { createStudyJobHandlers } from "../cloudflare/compat/_lib/study-jobs.ts";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";
import { createStudyAnswerText, visibleStudyAnswer } from "../shared/studyAnswerText.ts";
import { collectStudyStream } from "../shared/collectStudyStream.ts";
import { createStudyStreamingBody } from "../shared/studyStreaming.ts";
import { SseParser } from "../shared/sse.ts";
import { studyJobDatabase } from "./support-study-job-db.ts";
import { QUESTION_DISCOVERY_MAX_TOKENS } from "../shared/questionDiscovery.ts";

const id = "11111111-1111-4111-8111-111111111111";
const owner = "22222222-2222-4222-8222-222222222222";
const image = { type: "image", source: { type: "base64", media_type: "image/jpeg", data: btoa("processed-photo") } };
const input = { jobId: id, subject: "math", mode: "solve", stream: true, messages: [{ role: "user", content: [image] }, { role: "user", content: "继续" }] };
const getEvent = () => ({ httpMethod: "GET", queryStringParameters: { jobId: id }, headers: {} });
const tick = () => new Promise(r => setTimeout(r, 0));
function fixture(jsonReply = "", loadPromptMemories?: (input: any) => Promise<any>) {
  const db = studyJobDatabase();
  const env = { URL: "https://worker.test", STUDY_WORKER_SECRET: "secret", STUDY_TIMING_RUNTIME: "cloudflare", STUDY_IMAGE_STREAM_ENABLED: "1" };
  let identity = owner, providerCalls = 0, queueCalls = 0;
  let upstream!: ReadableStreamDefaultController<Uint8Array>;
  let providerRequest: any;
  const handlers = createStudyJobHandlers({
    getClient: () => db.client, requireUser: async () => ({ id: identity }) as any,
    env, getProductMode: async () => "subscriptions", assertModeFeature: async () => {}, assertActive: async () => {},
    fetchImpl: async () => { queueCalls++; return new Response(null, { status: 202 }); },
    makeAnswer: (options: any) => createAskClaudeHandler({ ...options, ...(loadPromptMemories ? { loadPromptMemories } : {}),
      env: { DEEPSEEK_API_KEY: "test" }, getProductMode: async () => "subscriptions", assertModeFeature: async () => {},
      tokenPricingForModel: () => ({ provider: "deepseek", model: "deepseek-flash",
        rates: { inputPerToken: 1 / 24000, cachedInputPerToken: 1 / 24000, outputPerToken: 1 / 24000, reasoningPerToken: 1 / 24000, imagePerToken: 1 / 24000 },
        imageTokenReservePerImage: 4096, maxCompletionTokens: 384000 }),
      fetchImpl: async (_url: unknown, init: RequestInit) => {
        providerCalls++; providerRequest = JSON.parse(String(init.body));
        if (providerRequest.stream !== true) {
          return Response.json({ id: "provider-json", choices: [{ message: { content: jsonReply }, finish_reason: "stop" }],
            usage: { prompt_tokens: 400, completion_tokens: 60 } });
        }
        return new Response(new ReadableStream<Uint8Array>({ start(c) { upstream = c; } }), { headers: { "Content-Type": "text/event-stream" } });
      },
    } as any),
  } as any);
  const send = (text: string, finish = false) => {
    const data = { id: "provider-request", choices: [{ delta: { content: text }, finish_reason: finish ? "stop" : null }],
      ...(finish ? { usage: { prompt_tokens: 400, completion_tokens: 80 } } : {}) };
    upstream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n${finish ? "data: [DONE]\n\n" : ""}`));
    if (finish) upstream.close();
  };
  const raw = (wire: string) => { upstream.enqueue(new TextEncoder().encode(wire)); };
  return { db, env, handlers, send, raw, close: () => upstream.close(), asUser: (value: string) => { identity = value; },
    counts: () => ({ providerCalls, queueCalls }), provider: () => providerRequest,
    submit: (body: any = input) => handlers.submit({ httpMethod: "POST", body: JSON.stringify(body) }),
    ready: async () => { for (let n = 0; n < 100 && !upstream; n++) await tick(); assert.ok(upstream); },
  };
}

test("P5 display projection hides split internal metadata without losing math or clarification", () => {
  const raw = '先看 $x<2$。\n<node-evaluation>{"verdict":"stuck"}</node-evaluation>\n继续想。\n标题：测试';
  for (let size = 1; size < 25; size++) {
    const filter = createStudyAnswerText(); let visible = "";
    for (let start = 0; start < raw.length; start += size) visible += filter.push(raw.slice(start, start + size));
    visible += filter.finish();
    assert.equal(visible, "先看 $x<2$。\n\n继续想。");
    assert.doesNotMatch(visible, /evaluation|verdict|标题/);
  }
  assert.equal(visibleStudyAnswer("<已正确待确认/>\n标题：题目"), "这道题你看起来做对了，是还有哪里想知道/不确定的吗？");
});

test("P5 image stream executes once, emits answer before completion, keeps every image, saves and settles once", async () => {
  const f = fixture();
  const receipt = await f.submit(); assert.equal(JSON.parse(receipt.body).transport, "stream");
  assert.equal(f.counts().queueCalls, 0);
  const response = await f.handlers.stream(getEvent()); assert.equal(response.statusCode, 200);
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const parser = new SseParser(); const decoder = new TextDecoder();
  const read = async () => { const chunk = await reader.read(); return chunk.done ? [] : parser.push(decoder.decode(chunk.value)); };
  assert.equal((await read())[0].event, "start");
  await f.ready();
  assert.equal(f.provider().stream, true); assert.equal(f.provider().reasoning_effort, "high");
  assert.ok(JSON.stringify(f.provider()).includes(`data:image/jpeg;base64,${image.source.data}`));
  f.send("先看这里。");
  const first = await read(); assert.equal(first[0].event, "delta"); assert.equal(JSON.parse(first[0].data).text, "先看这里。");
  assert.equal(f.db.rows.get(id).status, "running");
  assert.equal(f.db.calls.filter(c => c.name.includes("settle_")).length, 0);
  const duplicate = await f.handlers.stream(getEvent()); assert.equal(duplicate.statusCode, 409);
  await f.submit(); await f.handlers.status(getEvent());
  assert.deepEqual(f.counts(), { providerCalls: 1, queueCalls: 0 });
  f.send('\n<node-evaluation>{"schemaVersion":1,"source":"ai","verdict":"got_it"}</node-evaluation>\n标题：题目', true);
  const rest = [];
  while (true) { const chunk = await reader.read(); if (chunk.done) break; rest.push(...parser.push(decoder.decode(chunk.value))); }
  assert.equal(rest.at(-1)?.event, "done");
  const final = JSON.parse(rest.at(-1)!.data).result;
  assert.deepEqual(final, JSON.parse(f.db.rows.get(id).response.body));
  assert.match(final.content[0].text, /node-evaluation/);
  assert.equal(f.db.rows.get(id).status, "succeeded");
  for (const name of ["reserve_provider_token_usage", "mark_deepseek_provider_started", "record_study_reply_provider_usage_if_owner", "settle_study_reply_token_usage_if_owner", "persist_study_reply_provider_result"]) {
    assert.equal(f.db.calls.filter(c => c.name === name).length, 1, name);
  }
  await f.submit(); assert.equal((await f.handlers.stream(getEvent())).statusCode, 409);
  assert.deepEqual(f.counts(), { providerCalls: 1, queueCalls: 0 });
});

test("P5 stream admission is switchable, accepted jobs are not stranded on disable", async () => {
  const off = fixture(); off.env.STUDY_IMAGE_STREAM_ENABLED = "0";
  assert.equal(JSON.parse((await off.submit()).body).transport, "queue"); assert.equal(off.counts().queueCalls, 1);
  const structuredOff = fixture(); structuredOff.env.STUDY_IMAGE_STREAM_ENABLED = "0";
  assert.equal(JSON.parse((await structuredOff.submit({ ...input, phase: "question_extraction" })).body).transport, "queue");
  const accepted = fixture(); await accepted.submit(); accepted.env.STUDY_IMAGE_STREAM_ENABLED = "0";
  const response = await accepted.handlers.stream(getEvent()); assert.equal(response.statusCode, 200);
  await accepted.ready(); accepted.send("原任务完成。", true);
  await new Response(response.body).text(); assert.equal(accepted.counts().providerCalls, 1);
});

test("P5 different owners cannot connect; accidental Queue delivery cannot execute a direct job", async () => {
  const f = fixture(); await f.submit(); f.asUser("foreign-user");
  assert.equal((await f.handlers.stream(getEvent())).statusCode, 404);
  await f.handlers.worker({ httpMethod: "POST", headers: { "x-study-worker-secret": "secret" }, body: JSON.stringify({ jobId: id }) });
  assert.equal(f.db.rows.get(id).status, "queued");
  assert.deepEqual(f.counts(), { providerCalls: 0, queueCalls: 0 });
});

test("P5 incomplete EOF preserves delivered text, emits error not done, retry never regenerates the completed failed job", async () => {
  const f = fixture(); await f.submit(); const response = await f.handlers.stream(getEvent());
  const consuming = new Response(response.body).text(); await f.ready();
  f.send("部分正文"); f.close();
  const wire = await consuming;
  assert.match(wire, /部分正文/); assert.match(wire, /event: error/); assert.doesNotMatch(wire, /event: done/);
  await f.submit(); assert.equal((await f.handlers.stream(getEvent())).statusCode, 409);
  assert.equal(f.counts().providerCalls, 1);
});

test("P5 cancellation closes provider reader without done or a second execution", async () => {
  const f = fixture(); await f.submit(); const abort = new AbortController();
  const response = await f.handlers.stream({ ...getEvent(), signal: abort.signal });
  const consuming = new Response(response.body).text(); await f.ready(); f.send("保留这段"); await tick();
  abort.abort(); const wire = await consuming;
  assert.match(wire, /保留这段/); assert.doesNotMatch(wire, /event: done/);
  await f.submit(); assert.equal(f.counts().providerCalls, 1);
});

test("P5 normal iterator EOF without finish reason is not success in either shared stream path", async () => {
  await assert.rejects(collectStudyStream((async function* () { yield { text: "partial" }; })(), () => {}), { reason: "stream_incomplete" });
  let settled = 0;
  const wire = await new Response(createStudyStreamingBody({ providerStream: async function* () { yield { text: "partial" }; },
    onComplete: async () => { settled++; }, })).text();
  assert.equal(settled, 0); assert.match(wire, /stream_incomplete/); assert.doesNotMatch(wire, /event: done/);
});

test("P5 final response write outage emits no done; status retries storage, not generation or settlement", async () => {
  const f = fixture();
  await f.submit();
  f.db.failFinalization(true);
  const response = await f.handlers.stream(getEvent());
  const consuming = new Response(response.body).text();
  await f.ready();
  f.send("已经生成的完整回答。", true);
  const wire = await consuming;
  assert.match(wire, /已经生成的完整回答/);
  assert.match(wire, /event: error/);
  assert.doesNotMatch(wire, /event: done/);
  assert.equal(f.db.rows.get(id).status, "running");
  assert.ok(f.db.rows.get(id).parsed_result, "provider receipt must survive failed final response write");
  assert.equal(f.db.rows.get(id).billing_status, "settled");
  const pending = JSON.parse((await f.handlers.status(getEvent())).body);
  assert.equal(pending.status, "running");
  assert.equal(pending.response, null);
  f.db.failFinalization(false);
  const recovered = JSON.parse((await f.handlers.status(getEvent())).body);
  assert.equal(recovered.jobId, id);
  assert.equal(recovered.status, "succeeded");
  assert.equal(JSON.parse(recovered.response.body).content[0].text, "已经生成的完整回答。");
  await f.submit();
  await f.handlers.status(getEvent());
  assert.deepEqual(f.counts(), { providerCalls: 1, queueCalls: 0 });
  assert.equal(f.db.calls.filter(c => c.name === "reserve_provider_token_usage").length, 1);
  assert.equal(f.db.calls.filter(c => c.name === "settle_study_reply_token_usage_if_owner").length, 1);
});

test("P5 simultaneous stream connections compete for the same atomic claim, never a second provider call", async () => {
  const f = fixture(); await f.submit();
  const responses = await Promise.all([f.handlers.stream(getEvent()), f.handlers.stream(getEvent())]);
  const consuming = responses.map(response => new Response(response.body).text());
  await f.ready(); f.send("唯一的原回答。", true);
  const wires = await Promise.all(consuming);
  assert.equal(wires.filter(wire => wire.includes("event: done")).length, 1);
  assert.deepEqual(f.counts(), { providerCalls: 1, queueCalls: 0 });
  assert.equal(f.db.rows.get(id).attempt_count, 1);
  assert.equal(f.db.calls.filter(c => c.name === "reserve_provider_token_usage").length, 1);
  assert.equal(f.db.calls.filter(c => c.name === "settle_study_reply_token_usage_if_owner").length, 1);
});

test("读题提速：识题阶段也走实时连接，不排队；只发送最终目录，不推送中间文字，不开思考、使用收紧后的上限", async () => {
  const catalog = '<题目列表>{"questions":[{"imageIndexes":[1],"number":1,"label":"1","transcript":"矩阵幂","transcriptComplete":false,"hasFigure":false}]}</题目列表>';
  const f = fixture(catalog);
  const receipt = JSON.parse((await f.submit({ ...input, phase: "question_extraction" })).body);
  assert.equal(receipt.transport, "stream");
  assert.equal(f.counts().queueCalls, 0);
  const response = await f.handlers.stream(getEvent()); assert.equal(response.statusCode, 200);
  const parser = new SseParser();
  const events = parser.push(await new Response(response.body).text()).concat(parser.end());
  assert.deepEqual(events.map(event => event.event), ["start", "usage", "done"]);
  const final = JSON.parse(events.at(-1)!.data).result;
  assert.equal(final.content[0].text, catalog);
  assert.deepEqual(f.provider().thinking, { type: "disabled" });
  assert.equal(f.provider().reasoning_effort, undefined);
  assert.equal(f.provider().max_tokens <= QUESTION_DISCOVERY_MAX_TOKENS, true);
  assert.equal(f.db.rows.get(id).status, "succeeded");
  assert.deepEqual(f.counts(), { providerCalls: 1, queueCalls: 0 });
});

test("学习记忆：图片实时流任务里 AI 调用记忆工具，操作随任务结果保存，恢复读取时仍在", async () => {
  const added: string[] = [];
  const tools = {
    definitions: [{ type: "function", function: { name: "memory_add", parameters: { type: "object" } } }],
    execute: async (call: any) => {
      added.push(JSON.parse(call.arguments).content);
      return { forModel: { ok: true }, operation: { op: "add", memoryId: "mem-1", content: "月考冲 90 分" } };
    },
  };
  const f = fixture("", async () => ({ text: "## 学习记忆工具", ids: {}, used: [], tools }));
  await f.submit();
  const response = await f.handlers.stream(getEvent());
  const consuming = new Response(response.body).text();
  await f.ready();
  assert.ok(f.provider().tools, "图片任务同样带工具");
  const answer = "先看图中的受力情况，".repeat(8);
  const chunk = (delta: object, finish: string | null = null, usage?: object) =>
    `data: ${JSON.stringify({ id: "p", choices: [{ delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;
  f.raw(chunk({ content: answer }) + chunk({ tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "memory_add", arguments: "{\"kind\":\"goal\",\"content\":\"月考冲 90 分\"}" } }] }, "tool_calls", { prompt_tokens: 400, completion_tokens: 80 }) + "data: [DONE]\n\n");
  f.close();
  const wire = await consuming;
  const parser = new SseParser();
  const events = parser.push(wire).concat(parser.end());
  const final = JSON.parse(events.at(-1)!.data).result;
  assert.deepEqual(final.memory, [{ op: "add", memoryId: "mem-1", content: "月考冲 90 分" }]);
  assert.deepEqual(added, ["月考冲 90 分"]);
  assert.deepEqual(f.db.rows.get(id).parsed_result.memory, final.memory);
  const status = JSON.parse((await f.handlers.status(getEvent())).body);
  assert.deepEqual(JSON.parse(status.response.body).memory, final.memory);
});
