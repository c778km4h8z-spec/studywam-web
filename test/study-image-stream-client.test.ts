import test from "node:test";
import assert from "node:assert/strict";
import { imageReplyJob } from "../src/ai/imageReplyJob.ts";
import { askClaude, readStudyApiStream } from "../src/ai/studyApi.ts";
import { encodeSseEvent } from "../shared/sse.ts";
import { contentHash } from "../shared/conversationCloud.ts";
import { rememberConfirmedAttachments, setAttachmentReferenceCapability } from "../src/ai/attachmentReferences.ts";

const id = "917b9526-a721-42c7-9dd2-d373ddbe4221";
const raw = "先看图中的角。\n标题：三角形\n<node-evaluation>{\"state\":\"red\"}</node-evaluation>";
const final = { content: [{ type: "text", text: raw }], usage: { remaining: 9 } };
const finalResponse = { statusCode: 200, body: JSON.stringify(final) };
const images = [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } }] },
  { role: "user", content: "继续解释" }];
function storage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) || null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 1));

test("P5 browser: stop interrupts the real polling sleep, without another request", async () => {
  const controller = new AbortController(); let jobId = ""; let requests = 0;
  let running!: () => void;
  const entered = new Promise<void>(resolve => { running = resolve; });
  const pending = imageReplyJob({ messages: images }, "a", async (_path, init) => {
    requests++;
    if (init.method === "POST") { jobId = JSON.parse(String(init.body)).jobId; return { jobId, transport: "stream", status: "running" }; }
    return { jobId, transport: "stream", status: "running" };
  }, { storage: storage(), signal: controller.signal, onProgress: state => { if (state === "running") running(); } });
  await entered;
  // No fake pause: ensure the production 1500ms timer is already pending.
  await Promise.resolve();
  controller.abort();
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      assert.rejects(pending, { name: "AbortError" }),
      new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error("stop waited for poll timer")), 500); }),
    ]);
    assert.equal(requests, 2);
  } finally { clearTimeout(deadline); }
});

test("P5 browser: historical image follow-up receives visible buffered text before final durable result", async () => {
  let channel!: ReadableStreamDefaultController<Uint8Array>;
  let jobId = "";
  let posts = 0;
  let settled = false;
  const snapshots: string[] = [];
  const promise = askClaude(images, "math", "solve", "token", "default", {
    onReply: (reply, kind) => { if (kind === "delta") snapshots.push(reply.displayText); },
    onTiming: () => {},
    fetchImpl: async (path, init) => {
      if (init?.method === "POST") {
        const payload = JSON.parse(String(init.body));
        assert.equal(payload.stream, true); assert.deepEqual(payload.messages, images);
        jobId = payload.jobId; posts++;
        return Response.json({ jobId, transport: "stream", status: "queued" });
      }
      if (String(path).includes("study-reply-status")) return Response.json({ jobId, status: "queued", transport: "stream" });
      assert.equal(String(path), `/api/study-reply-stream?jobId=${jobId}`);
      assert.equal(new Headers(init?.headers).get("x-study-request-id"), jobId, "stream must use the adopted durable request ID, not its initial timing UUID");
      return new Response(new ReadableStream({ start(c) { channel = c; } }), { headers: { "Content-Type": "text/event-stream" } });
    },
  }).then(result => { settled = true; return result; });
  for (let n = 0; n < 100 && !channel; n++) await tick();
  assert.ok(channel);
  channel.enqueue(new TextEncoder().encode(encodeSseEvent("start", { requestId: jobId }) + encodeSseEvent("delta", { text: "先看图中的角。" })));
  for (let n = 0; n < 200 && !snapshots.length; n++) await tick();
  assert.equal(snapshots.at(-1), "先看图中的角。"); assert.equal(settled, false);
  channel.enqueue(new TextEncoder().encode(encodeSseEvent("done", { finishReason: "stop", result: final }))); channel.close();
  const result = await promise;
  assert.equal(result.text, "先看图中的角。"); assert.deepEqual(result.usage, final.usage);
  assert.equal(result.reply?.displayText, result.text);
  assert.equal(posts, 1); assert.equal(snapshots.at(-1), "先看图中的角。");
});

test("P5 browser: interrupted live channel recovers original completed result, never resubmits to Queue", async () => {
  const calls: string[] = [];
  let jobId = "";
  let polls = 0;
  let connects = 0;
  const result = await imageReplyJob({ messages: images }, "a", async (path, init) => {
    calls.push(path);
    if (init.method === "POST") { jobId = JSON.parse(String(init.body)).jobId; return { jobId, status: "queued", transport: "stream" }; }
    polls++;
    return { jobId, transport: "stream", status: polls === 1 ? "queued" : polls === 2 ? "running" : "succeeded", response: finalResponse };
  }, { storage: storage(), pause: async () => {}, openStream: async (received) => {
    assert.equal(received, jobId); connects++;
    throw Object.assign(new Error("lost"), { reason: "network_error" });
  } });
  assert.deepEqual(result, final); assert.equal(connects, 1);
  assert.equal(calls.filter(path => path.includes("submit")).length, 1);
  assert.ok(calls.filter(path => path.includes("status")).every(path => path.endsWith(jobId)));
});

test("P5 browser: uncertain status stops, explicit retry keeps original job and cannot regenerate terminal success", async () => {
  const saved = storage();
  let originalId = "";
  let statusReads = 0;
  await assert.rejects(imageReplyJob({ messages: images }, "a", async (_path, init) => {
    if (init.method === "POST") { originalId = JSON.parse(String(init.body)).jobId; return { jobId: originalId, transport: "stream", status: "queued" }; }
    if (++statusReads === 1) return { jobId: originalId, transport: "stream", status: "queued" };
    throw Object.assign(new Error("offline"), { reason: "network_error" });
  }, { storage: saved, pause: async () => assert.fail("unknown execution must stop"), openStream: async () => { throw new Error("lost"); } }), { reason: "study_generation_uncertain" });
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await imageReplyJob({ messages: images }, "a", async (_path, init) => {
      if (init.method === "POST") {
        assert.equal(JSON.parse(String(init.body)).jobId, originalId);
        return { jobId: originalId, transport: "stream", status: "succeeded" };
      }
      return { jobId: originalId, status: "succeeded", response: finalResponse };
    }, { storage: saved, openStream: async () => assert.fail("must take saved result") });
    assert.deepEqual(result, final);
  }
});

test("P5 browser: accepted Queue/disabled image stream stays Queue even with a delta subscriber", async () => {
  let jobId = "";
  const result = await imageReplyJob({ messages: images }, "a", async (_path, init) => {
    if (init.method === "POST") { jobId = JSON.parse(String(init.body)).jobId; return { jobId, transport: "queue", status: "queued" }; }
    return { jobId, status: "succeeded", response: finalResponse };
  }, { storage: storage(), openStream: async () => assert.fail("flag off must not connect") });
  assert.deepEqual(result, final);
});

test("P5 browser: abort preserves job identity and no reconnect/POST is made until explicit retry", async () => {
  const saved = storage(); const controller = new AbortController(); let jobId = ""; let posts = 0;
  await assert.rejects(imageReplyJob({ messages: images }, "a", async (_path, init) => {
    if (init.method === "POST") { posts++; jobId = JSON.parse(String(init.body)).jobId; return { jobId, transport: "stream", status: "queued" }; }
    return { jobId, transport: "stream", status: "queued" };
  }, { storage: saved, signal: controller.signal, openStream: async () => { controller.abort(); throw new Error("lost"); } }), { name: "AbortError" });
  assert.equal(posts, 1);
  await imageReplyJob({ messages: images }, "a", async (_path, init) => {
    if (init.method === "POST") { assert.equal(JSON.parse(String(init.body)).jobId, jobId); return { jobId, transport: "stream", status: "succeeded" }; }
    return { jobId, status: "succeeded", response: finalResponse };
  }, { storage: saved, openStream: async () => assert.fail("no second generation") });
});

test("P5 browser: wrong job, missing result, mismatched final text and non-stop completion cannot be done", async () => {
  for (const [start, done] of [
    [{ requestId: "other" }, { result: final }],
    [{ requestId: id }, {}],
    [{ requestId: id }, { result: { text: "different" } }],
    [{ requestId: id }, { result: final, finishReason: "length" }],
  ]) {
    const wire = encodeSseEvent("start", start) + encodeSseEvent("delta", { text: "先看图中的角。" }) + encodeSseEvent("done", done);
    await assert.rejects(readStudyApiStream("/test", "token", {
      expectedJobId: id, onDelta: () => {}, fetchImpl: async () => new Response(wire, { headers: { "Content-Type": "text/event-stream" } }),
    }, { method: "GET" }), { reason: "stream_malformed" });
  }
});

test("P5 explicit reference recovery retains exact bytes and stable generation after storage loss; no automatic fallback call", async () => {
  const owner = "reference-recovery-owner";
  const token = `header.${btoa(JSON.stringify({ sub: owner }))}.signature`;
  const hash = await contentHash(new Uint8Array([1, 2, 3]));
  setAttachmentReferenceCapability(owner, true);
  rememberConfirmedAttachments(owner, [{ hash, size: 3, type: "image/png" }]);
  const bodies: any[] = [];
  const fetchImpl = async (_path: any, init: any) => {
    if (init.method === "POST") {
      const body = JSON.parse(String(init.body)); bodies.push(body);
      if (bodies.length === 1) return Response.json({ reason: "image_reference_missing" }, { status: 404 });
      return Response.json({ jobId: body.jobId, status: "succeeded", transport: "queue" });
    }
    return Response.json({ jobId: bodies.at(-1).jobId, status: "succeeded", response: finalResponse });
  };
  await assert.rejects(askClaude(images, "math", "solve", token, "default", { generationKey: "session:user-message", fetchImpl }), { reason: "image_reference_missing" });
  assert.equal(bodies.length, 1); assert.equal(bodies[0].messages[0].content[0].source.type, "study_attachment");
  await askClaude(images, "math", "solve", token, "default", { generationKey: "session:user-message", fetchImpl });
  assert.equal(bodies.length, 2); assert.equal(bodies[1].jobId, bodies[0].jobId);
  assert.deepEqual(bodies[1].messages, images);
});

test("524 恢复：提交或查询遇到 Cloudflare 网关超时，用同一任务继续确认，不重新生成", async () => {
  const gateway = () => Object.assign(new Error("AI 服务暂时不可用"), { status: 524, reason: "ai_provider_timeout" });
  const submitted: string[] = [];
  let polls = 0;
  const result = await imageReplyJob({ messages: images }, "a", async (_path, init) => {
    if (init.method === "POST") {
      const jobId = JSON.parse(String(init.body)).jobId;
      submitted.push(jobId);
      if (submitted.length === 1) throw gateway();
      return { jobId, transport: "queue", status: "running", resumed: true };
    }
    if (++polls === 1) throw gateway();
    return { jobId: submitted[0], status: "succeeded", response: finalResponse };
  }, { storage: storage(), pause: async () => {} });
  assert.deepEqual(result, final);
  assert.equal(submitted.length, 2);
  assert.equal(submitted[0], submitted[1], "重试提交必须沿用原任务编号");
  assert.equal(polls, 2);
});

test("524 恢复：实时连接遇到网关超时，改为查询原任务结果", async () => {
  let jobId = "";
  let posts = 0;
  let polls = 0;
  const result = await imageReplyJob({ messages: images }, "a", async (_path, init) => {
    if (init.method === "POST") { posts++; jobId = JSON.parse(String(init.body)).jobId; return { jobId, transport: "stream", status: "queued" }; }
    return ++polls === 1 ? { jobId, transport: "stream", status: "queued" } : { jobId, transport: "stream", status: "succeeded", response: finalResponse };
  }, { storage: storage(), pause: async () => {}, openStream: async () => {
    throw Object.assign(new Error("AI 服务暂时不可用"), { status: 524, reason: "ai_provider_timeout" });
  } });
  assert.deepEqual(result, final);
  assert.equal(posts, 1);
});

test("524 非 JSON 页面映射为模型超时，可重试", async () => {
  const html = () => new Response("<html>524</html>", { status: 524, headers: { "Content-Type": "text/html" } });
  await assert.rejects(readStudyApiStream("/api/ask-claude", "token", { fetchImpl: async () => html() } as any, { method: "POST", body: "{}" } as any),
    (error: any) => error.status === 524 && error.reason === "ai_provider_timeout");
});

test("读题提速：识题阶段直接连实时通道拿目录，不显示中间文字；服务端仍排队时照旧轮询", async () => {
  const catalog = '<题目列表>{"questions":[]}</题目列表>';
  const result = { content: [{ type: "text", text: catalog }], usage: { remaining: 8 } };
  let jobId = "";
  const snapshots: string[] = [];
  const paths: string[] = [];
  const streamed = await askClaude(images, "math", "solve", "token", "default", {
    phase: "question_extraction",
    onReply: reply => snapshots.push(reply.displayText),
    fetchImpl: async (path, init) => {
      paths.push(String(path));
      if (init?.method === "POST") {
        const payload = JSON.parse(String(init.body));
        assert.equal(payload.stream, true); assert.equal(payload.phase, "question_extraction");
        jobId = payload.jobId;
        return Response.json({ jobId, transport: "stream", status: "queued" });
      }
      if (String(path).includes("study-reply-status")) return Response.json({ jobId, status: "queued", transport: "stream" });
      return new Response(encodeSseEvent("start", { requestId: jobId }) + encodeSseEvent("delta", { text: "{\"questions\"" })
        + encodeSseEvent("done", { finishReason: "stop", result }), { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  assert.equal(streamed.text, catalog);
  assert.deepEqual(snapshots, []);
  assert.equal(paths.filter(path => path.includes("study-reply-stream")).length, 1);

  let polls = 0;
  const queued = await askClaude(images, "math", "solve", "token", "default", {
    phase: "question_extraction",
    fetchImpl: async (path, init) => {
      if (init?.method === "POST") { jobId = JSON.parse(String(init.body)).jobId; return Response.json({ jobId, transport: "queue", status: "queued" }); }
      assert.ok(String(path).includes("study-reply-status"), "排队任务不能打开实时通道");
      polls++;
      return Response.json({ jobId, status: "succeeded", response: { statusCode: 200, body: JSON.stringify(result) } });
    },
  });
  assert.equal(queued.text, catalog);
  assert.equal(polls, 1);
});
