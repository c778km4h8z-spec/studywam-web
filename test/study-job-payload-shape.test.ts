// 图片任务存进数据库的 request_payload 形状（docs/HARNESS_PLAN.md 第 3 批、§3.2）。
//
// 第 3 批把提交处的校验换成 shared/studyTurn.ts；除后加的可选运输字段外，形状保持兼容：
// 发布时已在排队的任务要能继续执行，回退到旧版本时新写入的任务也要能读，
// 重试时「恢复同一任务还是等待前一个」的逐键比较也不能因为多出或少了键而改变结果。
import test from "node:test";
import assert from "node:assert/strict";
import { createAskClaudeHandler as createNativeAnswer } from "../cloudflare/api/ai/study-answer.js";
import { createStudyJobHandlers } from "../cloudflare/compat/_lib/study-jobs.ts";
import { DEEPSEEK_V41_FLASH_MODEL } from "../shared/deepseekModels.ts";
import { LOCALE_HEADER } from "../shared/i18n.ts";
import { studyJobDatabase } from "./support-study-job-db.ts";

const owner = "22222222-2222-4222-8222-222222222222";
const jobId = "11111111-1111-4111-8111-111111111111";
const otherJobId = "33333333-3333-4333-8333-333333333333";
const secret = "payload-shape-offline-secret";
const image = { type: "image", source: { type: "base64", media_type: "image/png", data: btoa("payload-shape-image") } };
const messages = [{ role: "user", content: [image, { type: "text", text: "Compare x+1 at x=1." }] }];
const usage = { prompt_tokens: 40, completion_tokens: 20 };

type ProviderBody = { messages: Array<{ role: string; content: unknown }>; thinking?: { type?: string } };

function fixture() {
  const db = studyJobDatabase();
  const requests: ProviderBody[] = [];
  const handlers = createStudyJobHandlers({
    getClient: () => db.client,
    requireUser: async () => ({ id: owner, user_metadata: { learning_stage: "high" } }),
    env: { URL: "https://payload-shape.invalid", STUDY_WORKER_SECRET: secret, STUDY_TIMING_RUNTIME: "cloudflare", STUDY_IMAGE_STREAM_ENABLED: "1" },
    getProductMode: async () => "subscriptions",
    assertModeFeature: async () => {},
    assertActive: async () => {},
    fetchImpl: async () => new Response(null, { status: 202 }),
    makeAnswer: (options: Record<string, unknown>) => createNativeAnswer({
      ...options,
      env: { DEEPSEEK_API_KEY: "payload-shape-offline-key", DIAGRAM_ENABLED: "false" },
      getProductMode: async () => "subscriptions",
      assertModeFeature: async () => {},
      loadPromptMemories: async () => null,
      tokenPricingForModel: () => ({
        provider: "deepseek", model: "deepseek-flash",
        rates: { inputPerToken: 1 / 24000, cachedInputPerToken: 1 / 24000, outputPerToken: 1 / 24000, reasoningPerToken: 1 / 24000, imagePerToken: 1 / 24000 },
        imageTokenReservePerImage: 4096, maxCompletionTokens: 384000,
      }),
      fetchImpl: async (_url: RequestInfo | URL, init?: RequestInit) => {
        requests.push(JSON.parse(String(init?.body)));
        return Response.json({ id: "payload-shape-provider", choices: [{ message: { content: "Inspect the point." }, finish_reason: "stop" }], usage });
      },
    } as any),
  } as any);
  const submit = (body: Record<string, unknown>, locale = "zh") => handlers.submit({
    httpMethod: "POST", headers: { [LOCALE_HEADER.toLowerCase()]: locale }, body: JSON.stringify({ jobId, messages, ...body }),
  });
  const run = (id = jobId) => handlers.worker({ httpMethod: "POST", headers: { "x-study-worker-secret": secret }, body: JSON.stringify({ jobId: id }) });
  return { db, requests, submit, run };
}

/** 旧版本（第 3 批之前）对同一回合会存下的 payload，逐键照抄，不经新代码生成。 */
function previousVersionPayload(fields: Record<string, unknown>) {
  return {
    subject: "math", mode: "solve", modelKey: "default", messages,
    learningStage: "high", replyLocale: "zh", provider: "deepseek", providerModel: DEEPSEEK_V41_FLASH_MODEL,
    ...fields,
  };
}

test("a full turn preserves its transport capability alongside the legacy payload shape", async () => {
  const f = fixture();
  const response = await f.submit({
    subject: " MATH ", mode: "Solve", modelKey: "default", phase: "question_extraction",
    thinking: false, memoryTools: false, diagramForbid: [" (1, 2) "], stream: true, recoveryProtocol: 1,
  }, "en");
  assert.equal(response.statusCode, 202, String(response.body));
  assert.deepEqual(f.db.rows.get(jobId).request_payload, {
    subject: "math", mode: "solve", modelKey: "default", messages,
    learningStage: "high", replyLocale: "en", phase: "question_extraction",
    thinking: false, memoryTools: false, diagramForbid: ["(1, 2)"], stream: true,
    provider: "deepseek", providerModel: DEEPSEEK_V41_FLASH_MODEL, deliveryMode: "stream",
  });
});

test("a minimal turn persists no optional keys", async () => {
  const f = fixture();
  assert.equal((await f.submit({ subject: "general", mode: "chat" })).statusCode, 202);
  assert.deepEqual(f.db.rows.get(jobId).request_payload, {
    subject: "general", mode: "chat", modelKey: "default", messages,
    learningStage: "high", replyLocale: "zh", provider: "deepseek", providerModel: DEEPSEEK_V41_FLASH_MODEL,
  });
});

test("the image-job payload keeps only an enabled tutor choice", async () => {
  const enabled = fixture();
  assert.equal((await enabled.submit({ subject: "math", mode: "solve", socraticTutor: true })).statusCode, 202);
  assert.equal(enabled.db.rows.get(jobId).request_payload.socraticTutor, true);
  const disabled = fixture();
  assert.equal((await disabled.submit({ subject: "math", mode: "solve", socraticTutor: false })).statusCode, 202);
  assert.equal(Object.hasOwn(disabled.db.rows.get(jobId).request_payload, "socraticTutor"), false);
});

test("a consent token is stored for worker replay only when supplied", async () => {
  const f = fixture();
  assert.equal((await f.submit({ subject: "general", mode: "chat", toolConsent: { token: "offline-consent-token" } })).statusCode, 202);
  assert.deepEqual(f.db.rows.get(jobId).request_payload.toolConsent, { token: "offline-consent-token" });
});

test("a payload written by the previous version replays exactly like a new one", async () => {
  const baseline = fixture();
  await baseline.submit({ subject: "math", mode: "solve", thinking: false }, "en");
  assert.equal((await baseline.run()).statusCode, 202);
  // 旧版本在客户端显式传 phase: "default" 时会原样存下；新版本只在非默认阶段才存。
  const previous = fixture();
  await previous.submit({ subject: "math", mode: "solve", thinking: false }, "en");
  previous.db.rows.get(jobId).request_payload = previousVersionPayload({ replyLocale: "en", phase: "default", thinking: false });
  assert.equal((await previous.run()).statusCode, 202);
  assert.equal(previous.db.rows.get(jobId).status, "succeeded");
  assert.equal(previous.requests.length, 1);
  assert.deepEqual(previous.requests[0].messages, baseline.requests[0].messages);
  assert.deepEqual(previous.requests[0].thinking, baseline.requests[0].thinking);
});

test("a retry still resumes a job queued by the previous version, and a changed turn still waits", async () => {
  for (const [incoming, resumes] of [
    [{ subject: "math", mode: "solve", thinking: false }, true],
    [{ subject: "math", mode: "solve", thinking: false, phase: "default" }, true],
    [{ subject: "math", mode: "solve", thinking: true }, false],
  ] as const) {
    const f = fixture();
    assert.equal((await f.submit({ subject: "math", mode: "solve", thinking: false })).statusCode, 202);
    f.db.rows.get(jobId).request_payload = previousVersionPayload({ phase: "default", thinking: false });
    const retry = await f.submit({ ...incoming, jobId: otherJobId, recoveryProtocol: 1 });
    assert.equal(retry.statusCode, 202, String(retry.body));
    const receipt = JSON.parse(String(retry.body));
    assert.equal(receipt.resumed === true, resumes, JSON.stringify(incoming));
    if (resumes) assert.equal(receipt.jobId, jobId);
    else assert.equal(receipt.status, "waiting_for_previous");
    assert.equal(f.requests.length, 0, "recovery never calls the provider");
  }
});

test("an enabled tutor job is not reused for a disabled retry", async () => {
  const f = fixture();
  assert.equal((await f.submit({ subject: "math", mode: "solve", socraticTutor: true, durable: true })).statusCode, 202);
  assert.equal(f.db.rows.get(jobId).request_payload.socraticTutor, true);
  const retry = await f.submit({ subject: "math", mode: "solve", socraticTutor: false, durable: true,
    recoveryProtocol: 1, jobId: otherJobId });
  assert.equal(retry.statusCode, 202, String(retry.body));
  const receipt = JSON.parse(String(retry.body));
  assert.equal(receipt.status, "waiting_for_previous");
  assert.equal(receipt.jobId, otherJobId);
  assert.equal(receipt.activeJobId, jobId);
  assert.equal(receipt.resumed, undefined);
});
