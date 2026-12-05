import test from "node:test";
import assert from "node:assert/strict";
import { CompatibleProvider, configFor, type DeepSeekBody } from "../scripts/prompt-eval/learningProvider.ts";
import { acceptResponse } from "../scripts/prompt-eval/learningEngine.ts";
import { createDeepSeekRequest } from "../cloudflare/api/ai/deepseek-billing.js";
import type { ModelRequest, ModelRole } from "../scripts/prompt-eval/learningTypes.ts";

const env = {
  DEEPSEEK_API_KEY: "offline-teacher-key",
  TEACHER_BASE_URL: "https://ignored-teacher.invalid/v1", TEACHER_MODEL: "ignored-model", TEACHER_API_KEY: "ignored-key",
  STUDENT_BASE_URL: "https://student.invalid/v1/", STUDENT_MODEL: "offline-student-model", STUDENT_API_KEY: "offline-student-key",
  GRADER_BASE_URL: "https://grader.invalid/v1", GRADER_MODEL: "offline-grader-model", GRADER_API_KEY: "offline-grader-key",
};

function request(role: ModelRole): ModelRequest {
  return { role, messages: [{ role: "system", content: `${role} fixture system` }, { role: "user", content: "Fixture question" }], json: role !== "teacher", maxTokens: role === "teacher" ? 8_000 : 1_200 };
}

function success() {
  return Response.json({
    model: "reported-provider-model", choices: [{ message: { content: "Visible answer only", reasoning_content: "Do not expose hidden reasoning" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 23, completion_tokens: 11 },
  });
}

test("teacher stays on online DeepSeek while student and grader use their own endpoint, model and key", async () => {
  const calls: Array<{ url: string; init: RequestInit; body: Record<string, unknown> }> = [];
  const fetcher = (async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.ok(init);
    calls.push({ url: String(url), init, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    return success();
  }) as typeof fetch;
  const provider = new CompatibleProvider(env, 3, createDeepSeekRequest as DeepSeekBody, fetcher);
  for (const role of ["teacher", "student", "grader"] as const) {
    const result = await provider.complete(request(role));
    assert.equal(result.content, "Visible answer only");
    assert.equal(result.model, "reported-provider-model");
    assert.equal(result.finishReason, "stop");
    assert.deepEqual(result.usage, { input: 23, output: 11 });
    assert.ok(result.ms >= 0);
    assert.ok(!JSON.stringify(result).includes("hidden reasoning"));
  }
  assert.deepEqual(calls.map(call => call.url), ["https://api.deepseek.com/chat/completions", "https://student.invalid/v1/chat/completions", "https://grader.invalid/v1/chat/completions"]);
  assert.deepEqual(calls.map(call => call.body.model), ["deepseek-flash", "offline-student-model", "offline-grader-model"]);
  assert.deepEqual(calls.map(call => new Headers(call.init.headers).get("Authorization")), ["Bearer offline-teacher-key", "Bearer offline-student-key", "Bearer offline-grader-key"]);
  assert.deepEqual(calls[0].body, createDeepSeekRequest(request("teacher").messages.slice(1), request("teacher").messages[0].content, { thinkingEnabled: false, maxTokens: 8_000, responseFormat: null }));
  assert.deepEqual(calls[0].body.thinking, { type: "disabled" });
  assert.ok(!("response_format" in calls[0].body));
  for (const call of calls.slice(1)) {
    assert.deepEqual(call.body.response_format, { type: "json_object" });
    assert.equal(call.body.temperature, 0);
    assert.ok(!("thinking" in call.body), "generic compatible endpoints must not receive DeepSeek-only fields");
  }
  for (const call of calls) {
    assert.equal(call.init.method, "POST");
    assert.equal(new Headers(call.init.headers).get("Content-Type"), "application/json");
    assert.ok(call.init.signal instanceof AbortSignal, "every paid request has a bounded timeout");
  }
});

test("teacher forwards the real native request factory output without replacing its body", async () => {
  let factoryCalls = 0;
  const nativeFactory: DeepSeekBody = (messages, system, options) => {
    factoryCalls++;
    return { ...createDeepSeekRequest(messages, system, options), nativeFactorySentinel: { preserve: true } };
  };
  let actual: unknown;
  const fetcher = (async (_url: RequestInfo | URL, init?: RequestInit) => { actual = JSON.parse(String(init?.body)); return success(); }) as typeof fetch;
  const provider = new CompatibleProvider({ DEEPSEEK_API_KEY: "offline-key" }, 1, nativeFactory, fetcher);
  await provider.complete(request("teacher"));
  assert.equal(factoryCalls, 1);
  assert.deepEqual(actual, { ...createDeepSeekRequest(request("teacher").messages.slice(1), request("teacher").messages[0].content, { thinkingEnabled: false, maxTokens: 8_000, responseFormat: null }), nativeFactorySentinel: { preserve: true } });
});

test("default student and grader share DeepSeek defaults and disable thinking with strict JSON output", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const fetcher = (async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(url), "https://api.deepseek.com/chat/completions");
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return success();
  }) as typeof fetch;
  const provider = new CompatibleProvider({ DEEPSEEK_API_KEY: "offline-key" }, 2, createDeepSeekRequest as DeepSeekBody, fetcher);
  for (const role of ["student", "grader"] as const) await provider.complete(request(role));
  for (const body of bodies) {
    assert.equal(body.model, "deepseek-flash");
    assert.deepEqual(body.thinking, { type: "disabled" });
    assert.deepEqual(body.response_format, { type: "json_object" });
    assert.equal(body.max_tokens, 1_200);
  }
});

test("provider performs no automatic retry and every failed HTTP attempt consumes the budget", async () => {
  let attempts = 0;
  const fetcher = (async () => { attempts++; return new Response("provider rejected", { status: 429 }); }) as typeof fetch;
  const provider = new CompatibleProvider({ DEEPSEEK_API_KEY: "offline-key" }, 1, createDeepSeekRequest as DeepSeekBody, fetcher);
  await assert.rejects(provider.complete(request("teacher")), /Provider attempt failed: http_429/);
  assert.equal(attempts, 1);
  await assert.rejects(provider.complete(request("teacher")), /Call budget exhausted; no retry/);
  assert.equal(attempts, 1, "the over-budget attempt never reaches the network substitute");
});

test("network rejection consumes one attempt and does not retry", async () => {
  let attempts = 0;
  const fetcher = (async () => { attempts++; throw new Error("offline network failure"); }) as typeof fetch;
  const provider = new CompatibleProvider({ DEEPSEEK_API_KEY: "offline-key" }, 2, createDeepSeekRequest as DeepSeekBody, fetcher);
  await assert.rejects(provider.complete(request("student")), /Provider attempt failed: network_error/);
  assert.equal(attempts, 1);
  await assert.rejects(provider.complete(request("grader")), /Provider attempt failed: network_error/);
  await assert.rejects(provider.complete(request("teacher")), /Call budget exhausted/);
  assert.equal(attempts, 2);
});

test("explicit positive integer budget and all role credentials are required before any request", () => {
  let attempts = 0;
  const fetcher = (async () => { attempts++; return success(); }) as typeof fetch;
  for (const budget of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) assert.throws(() => new CompatibleProvider(env, budget, createDeepSeekRequest as DeepSeekBody, fetcher), /positive explicit call budget/);
  for (const config of [
    {},
    { DEEPSEEK_API_KEY: "offline-key", STUDENT_BASE_URL: "https://student.invalid/v1", STUDENT_MODEL: "model" },
    { DEEPSEEK_API_KEY: "offline-key", STUDENT_BASE_URL: "https://student.invalid/v1", STUDENT_API_KEY: "offline-key" },
    { DEEPSEEK_API_KEY: "offline-key", GRADER_BASE_URL: "https://grader.invalid/v1", GRADER_MODEL: "model" },
  ]) assert.throws(() => new CompatibleProvider(config, 1, createDeepSeekRequest as DeepSeekBody, fetcher), /Missing model or API key/);
  assert.equal(attempts, 0);
});

test("provider rejects insecure or credential-bearing compatible URLs", () => {
  for (const base of ["http://student.invalid", "file:///tmp/provider", "https://name:password@student.invalid", "https://student.invalid?token=key", "https://student.invalid#fragment", "not-a-url"]) {
    assert.throws(() => configFor("student", { STUDENT_BASE_URL: base }));
    assert.throws(() => configFor("grader", { GRADER_BASE_URL: base }));
  }
  assert.deepEqual(configFor("teacher", env), { endpoint: "https://api.deepseek.com/chat/completions", model: "deepseek-flash", apiKey: "offline-teacher-key", deepseek: true });
  assert.equal(configFor("student", env).endpoint, "https://student.invalid/v1/chat/completions");
});

test("provider never silently accepts truncated, missing or empty visible model output", async () => {
  const cases = [
    { choices: [{ message: { content: "incomplete" }, finish_reason: "length" }] },
    { choices: [{ message: { reasoning_content: "private reasoning without an answer" }, finish_reason: "stop" }] },
    { choices: [{ message: { content: " " }, finish_reason: "stop" }] },
    { choices: [] },
  ];
  for (const data of cases) {
    const provider = new CompatibleProvider({ DEEPSEEK_API_KEY: "offline-key" }, 1, createDeepSeekRequest as DeepSeekBody, (async () => Response.json(data)) as typeof fetch);
    const result = await provider.complete(request("teacher"));
    assert.throws(() => acceptResponse(result), /Unusable model response/);
    assert.deepEqual(result.usage, { input: 0, output: 0 });
  }
});

test("untrusted usage values cannot poison totals and model fallback is the configured model", async () => {
  const provider = new CompatibleProvider(env, 1, createDeepSeekRequest as DeepSeekBody, (async () => Response.json({ choices: [{ message: { content: "visible" }, finish_reason: "stop" }], usage: { prompt_tokens: -3, completion_tokens: "9" } })) as typeof fetch);
  const result = await provider.complete(request("student"));
  assert.deepEqual(result.usage, { input: 0, output: 0 });
  assert.equal(result.model, "offline-student-model");
});

test("successful model output and metadata redact every configured role credential", async () => {
  const everyCredential = `${env.DEEPSEEK_API_KEY}|${env.STUDENT_API_KEY}|${env.GRADER_API_KEY}`;
  const provider = new CompatibleProvider(env, 1, createDeepSeekRequest as DeepSeekBody, (async () => Response.json({
    model: `reported-model-${everyCredential}`,
    choices: [{ message: { content: `visible provider echoes ${everyCredential}` }, finish_reason: `untrusted-${everyCredential}` }],
    usage: { prompt_tokens: 2, completion_tokens: 1 },
  })) as typeof fetch);
  const result = await provider.complete(request("teacher"));
  for (const credential of [env.DEEPSEEK_API_KEY, env.STUDENT_API_KEY, env.GRADER_API_KEY]) assert.ok(!JSON.stringify(result).includes(credential));
  assert.equal(result.content, "visible provider echoes [redacted]|[redacted]|[redacted]");
  assert.equal(result.model, "reported-model-[redacted]|[redacted]|[redacted]");
  assert.equal(result.finishReason, "untrusted-[redacted]|[redacted]|[redacted]");
  assert.throws(() => acceptResponse(result), /Unusable/);
});

test("HTTP error evidence redacts keys belonging to other roles before recording", async () => {
  const everyCredential = `${env.DEEPSEEK_API_KEY}|${env.STUDENT_API_KEY}|${env.GRADER_API_KEY}`;
  const provider = new CompatibleProvider(env, 1, createDeepSeekRequest as DeepSeekBody, (async () => new Response(`error echo ${everyCredential}`, { status: 503 })) as typeof fetch);
  await assert.rejects(provider.complete(request("student")), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /http_503/);
    assert.ok("recordedResponse" in error);
    const recorded = error.recordedResponse as { content: string };
    assert.equal(recorded.content, "error echo [redacted]|[redacted]|[redacted]");
    for (const credential of [env.DEEPSEEK_API_KEY, env.STUDENT_API_KEY, env.GRADER_API_KEY]) assert.ok(!JSON.stringify(recorded).includes(credential));
    return true;
  });
});
test("empty model metadata falls back to the configured model so the recording remains readable", async () => {
  for (const model of ["", "  ", null]) {
    const provider = new CompatibleProvider({ DEEPSEEK_API_KEY: "offline-key" }, 1, createDeepSeekRequest as DeepSeekBody, (async () => Response.json({ model, choices: [{ message: { content: "visible" }, finish_reason: "stop" }] })) as typeof fetch);
    const result = await provider.complete(request("student"));
    assert.equal(result.model, "deepseek-flash");
  }
});
