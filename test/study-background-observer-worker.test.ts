import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { studyJobDatabase } from "./support-study-job-db.ts";

// Execute the actual Worker entry/router/native handlers in workerd. All
// outbound traffic terminates in this boundary double: never a real account,
// database, R2 service or paid provider. SQL fencing has separate PGlite tests.
test("native Worker Queue runs independently of cancelled foreground observers and replays one billed receipt", { timeout: 30000 }, async () => {
  const bundle = await build({ entryPoints: ["cloudflare/worker.ts"], bundle: true, write: false,
    format: "esm", platform: "node", mainFields: ["module", "main"], external: ["node:*"], logLevel: "silent",
    banner: { js: 'import { createRequire } from "node:module"; const require = createRequire("/studywam-test.js");' } });
  const db = studyJobDatabase();
  const owner = "22222222-2222-4222-8222-222222222222";
  const jobId = "11111111-1111-4111-8111-111111111111";
  const imageData = btoa("processed-image-version");
  let providerCalls = 0, providerCancelled = 0;
  const observerSelections: string[] = [];
  let upstream: ReadableStreamDefaultController<Uint8Array> | undefined;
  let providerBody: any;
  const unexpected: string[] = [];
  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: bundle.outputFiles[0].text,
    compatibilityDate: "2026-09-11", compatibilityFlags: ["nodejs_compat"], cf: false,
    bindings: { SUPABASE_URL: "https://database.invalid", SUPABASE_SERVICE_ROLE_KEY: "test-only",
      DEEPSEEK_API_KEY: "test-only", STUDY_IMAGE_STREAM_ENABLED: "1" },
    queueProducers: { STUDY_JOBS: "test-study-jobs" },
    queueConsumers: { "test-study-jobs": { maxBatchSize: 1, maxBatchTimeout: 0 } },
    outboundService: async (request: Request) => {
      const url = new URL(request.url);
      if (url.hostname === "api.deepseek.com" && url.pathname === "/chat/completions") {
        providerCalls++;
        providerBody = await request.json();
        return new Response(new ReadableStream<Uint8Array>({ start(controller) { upstream = controller; }, cancel() { providerCancelled++; } }),
          { headers: { "Content-Type": "text/event-stream" } });
      }
      if (url.hostname !== "database.invalid") {
        unexpected.push(url.hostname + url.pathname);
        return json({ error: "unexpected outbound request" }, 500);
      }
      if (url.pathname === "/auth/v1/user") return json({ id: request.headers.get("authorization") === "Bearer foreign" ? "foreign" : owner, aud: "authenticated", role: "authenticated" });
      if (url.pathname.startsWith("/rest/v1/rpc/")) {
        const result = await db.client.rpc(url.pathname.split("/").at(-1), await request.json());
        return json(result.error ? { message: result.error.message } : result.data, result.error ? 503 : 200);
      }
      const table = url.pathname.split("/").at(-1);
      const wantsObject = request.headers.get("accept")?.includes("vnd.pgrst.object");
      let rows: any[];
      if (table === "account_restrictions" || table === "payment_orders") rows = [];
      else if (table === "app_settings") rows = [{ setting_value: { mode: "subscriptions" } }];
      else if (table === "usage_entitlements") rows = [{ user_id: owner, unlocked: true, plan_key: "pro", quota_limit: 300,
        quota_used: 10, topup_balance: 0, model_usage: {}, period_ends_at: "2099-01-01T00:00:00Z" }];
      else if (table === "study_reply_jobs") {
        const projection = url.searchParams.get("select") || "";
        if (request.method === "GET" && projection.includes("progress_text") && !projection.includes("provider")) observerSelections.push(projection);
        let query = db.client.from(table);
        if (request.method === "POST") query = query.insert(await request.json());
        if (request.method === "PATCH") query = query.update(await request.json());
        for (const [key, value] of url.searchParams) {
          if (value.startsWith("eq.")) query = query.eq(key, key === "attempt_count" ? Number(value.slice(3)) : value.slice(3));
          else if (value === "is.null") query = query.is(key, null);
          else if (value.startsWith("in.(")) query = query.in(key, value.slice(4, -1).split(","));
        }
        const result = await query.maybeSingle();
        if (result.error) return json(result.error, 409);
        rows = result.data ? [result.data] : [];
      } else { unexpected.push(url.pathname); return json({ message: "unmocked table" }, 500); }
      return json(wantsObject ? rows[0] || null : rows);
    },
  } as any));
  try {
    const headers = { Authorization: "Bearer owner", "Content-Type": "application/json" };
    const payload = { jobId, durable: true, stream: true, subject: "math", mode: "solve", messages: [
      { role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: imageData } }] },
      { role: "assistant", content: "先观察图形。" }, { role: "user", content: "继续" },
    ] };
    const denied = await mf.dispatchFetch(`https://worker.invalid/api/study-reply-stream?jobId=${jobId}`);
    assert.equal(denied.status, 401);
    const submit = await mf.dispatchFetch("https://worker.invalid/api/study-reply-submit", { method: "POST", headers, body: JSON.stringify(payload) });
    const receipt: any = await submit.json();
    assert.equal(submit.status, 202, JSON.stringify(receipt));
    assert.equal(receipt.transport, "observer");
    const foreign = await mf.dispatchFetch(`https://worker.invalid/api/study-reply-stream?jobId=${jobId}`, { headers: { Authorization: "Bearer foreign" } });
    assert.equal(foreign.status, 404);
    const stream = await mf.dispatchFetch(`https://worker.invalid/api/study-reply-stream?jobId=${jobId}`, { headers });
    assert.equal(stream.status, 200);
    assert.match(stream.headers.get("content-type") || "", /text\/event-stream/);
    const reader = stream.body!.getReader(); const decoder = new TextDecoder();
    let wire = "";
    const until = async (needle: string) => {
      while (!wire.includes(needle)) { const chunk = await reader.read(); assert.equal(chunk.done, false, wire); wire += decoder.decode(chunk.value); }
    };
    await until("event: start");
    for (let n = 0; n < 200 && !upstream; n++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(upstream, JSON.stringify(unexpected));
    assert.equal(providerBody.stream, true);
    assert.equal(providerBody.reasoning_effort, "high");
    assert.ok(JSON.stringify(providerBody).includes(`data:image/jpeg;base64,${imageData}`));
    upstream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "真实首段正文。" }, finish_reason: null }] })}\n\n`));
    await until("真实首段正文。");
    assert.equal(db.rows.get(jobId).status, "running");
    assert.doesNotMatch(wire, /event: done/);
    await reader.cancel();
    assert.equal(providerCancelled, 0);
    upstream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "继续推导。" }, finish_reason: "stop" }], usage: { prompt_tokens: 400, completion_tokens: 80 } })}\n\ndata: [DONE]\n\n`));
    upstream.close();
    for (let n = 0; n < 200 && db.rows.get(jobId).status !== "succeeded"; n++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(db.rows.get(jobId).status, "succeeded");
    const reconnected = await mf.dispatchFetch(`https://worker.invalid/api/study-reply-stream?jobId=${jobId}&after=${"真实首段正文。".length}`, { headers });
    const resumed = await reconnected.text();
    assert.match(resumed, /event: done/);
    assert.match(resumed, /继续推导/);
    assert.ok(observerSelections.length > 0);
    assert.ok(observerSelections.every(selection => !selection.includes("request_payload") && !selection.includes("parsed_result") && !selection.includes("provider_usage") && selection !== "*"));
    const status = await mf.dispatchFetch(`https://worker.invalid/api/study-reply-status?jobId=${jobId}`, { headers });
    const recovered: any = await status.json();
    assert.equal(recovered.jobId, jobId);
    assert.equal(JSON.parse(recovered.response.body).content[0].text, "真实首段正文。继续推导。");
    assert.equal(providerCalls, 1);
    assert.equal(providerCancelled, 0);
    assert.equal(db.calls.filter(call => call.name === "settle_study_reply_token_usage_if_owner").length, 1);
    assert.deepEqual(unexpected, []);
    const cancel = await mf.dispatchFetch("https://worker.invalid/api/study-reply-cancel", { method: "POST", headers, body: JSON.stringify({ jobId, mode: "solve" }) });
    assert.equal(cancel.status, 200);
    const suppressed = await mf.dispatchFetch(`https://worker.invalid/api/study-reply-stream?jobId=${jobId}`, { headers });
    assert.match(await suppressed.text(), /study_job_cancelled/);
  } finally { await mf.dispose(); }
});
