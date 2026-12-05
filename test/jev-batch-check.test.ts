import test from "node:test";
import assert from "node:assert/strict";
import { parseBatchCheckResult } from "../shared/batchCheck.ts";
import {
  JEV_BATCH_CHECK_CORRECT_THRESHOLD,
  JEV_BATCH_CHECK_ENDPOINT,
  JEV_BATCH_CHECK_MODEL,
} from "../shared/batchCheckConfig.ts";
import { invokeBatchCheckFirstPass } from "../cloudflare/api/jobs/batchCheckModel.ts";
import {
  buildJevDirectQuestions,
  classifyJevCorrectness,
  jevBatchCheckEnabled,
  jevCorrectThreshold,
  mapJevAnswersToBatchCheck,
  noulProbability,
} from "../cloudflare/api/ai/jevBatchCheck.ts";

const KEY = "typesafe-test-key";
const DEEPSEEK_KEY = "deepseek-test-key";

function pageImage(data = "abc123", mediaType = "image/jpeg") {
  return [{
    role: "user",
    content: [{ type: "image", source: { type: "base64", media_type: mediaType, data } }],
  }];
}

function answers(partial: Record<string, number>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(partial).map(([key, probability]) => [key, { type: "noul", noul: probability }]));
}

test("Jev stays off unless the flag is true or 1 and the key is present", () => {
  assert.equal(jevBatchCheckEnabled({}), false);
  assert.equal(jevBatchCheckEnabled({ JEV_BATCH_CHECK_ENABLED: "true" }), false);
  assert.equal(jevBatchCheckEnabled({ TYPESAFE_API_KEY: KEY }), false);
  assert.equal(jevBatchCheckEnabled({ JEV_BATCH_CHECK_ENABLED: "false", TYPESAFE_API_KEY: KEY }), false);
  assert.equal(jevBatchCheckEnabled({ JEV_BATCH_CHECK_ENABLED: " TRUE ", TYPESAFE_API_KEY: ` ${KEY} ` }), true);
  assert.equal(jevBatchCheckEnabled({ JEV_BATCH_CHECK_ENABLED: "1", TYPESAFE_API_KEY: KEY }), true);
  assert.equal(jevCorrectThreshold({}), JEV_BATCH_CHECK_CORRECT_THRESHOLD);
  assert.equal(jevCorrectThreshold({ JEV_BATCH_CHECK_THRESHOLD: "0.9" }), 0.9);
  assert.equal(jevCorrectThreshold({ JEV_BATCH_CHECK_THRESHOLD: "0.5" }), JEV_BATCH_CHECK_CORRECT_THRESHOLD);
  assert.equal(jevCorrectThreshold({ JEV_BATCH_CHECK_THRESHOLD: "nope" }), JEV_BATCH_CHECK_CORRECT_THRESHOLD);
});

test("whole-page questions ask existence, correctness, and a box, with no reference answer", () => {
  const questions = buildJevDirectQuestions("page");
  assert.equal(Object.keys(questions).length, 36);
  assert.equal((questions.exists_1 as { type: string }).type, "noul");
  assert.equal((questions.correct_12 as { type: string }).type, "noul");
  assert.equal((questions.box_12 as { type: string }).type, "box");
  assert.equal(questions.exists_13, undefined);
  const serialized = JSON.stringify(questions);
  assert.equal(serialized.includes("reference"), false);
  assert.match(String((questions.correct_1 as { instructions: string }).instructions), /solve question 1 yourself/);
});

test("threshold bands mark wrong, uncertain, and correct without treating a missing question as wrong", () => {
  assert.equal(noulProbability({ noul: "0.2" }), 0.2);
  assert.equal(noulProbability({ probability: 1.4 }), null);
  assert.equal(classifyJevCorrectness(0.2, 0.1, 0.85), "absent");
  assert.equal(classifyJevCorrectness(0.9, 0.91, 0.85), "correct");
  assert.equal(classifyJevCorrectness(0.9, 0.85, 0.85), "correct");
  assert.equal(classifyJevCorrectness(0.9, 0.5, 0.85), "uncertain");
  assert.equal(classifyJevCorrectness(0.9, 0.49, 0.85), "wrong");
  assert.equal(classifyJevCorrectness(null, 0.1, 0.85), "absent");
  assert.equal(classifyJevCorrectness(0.9, null, 0.85), "uncertain");

  const mapped = mapJevAnswersToBatchCheck({
    locale: "zh",
    correctThreshold: 0.85,
    pages: [{
      imageIndex: 1,
      answers: {
        ...answers({ exists_1: 0.99, correct_1: 0.2, exists_2: 0.99, correct_2: 0.9, exists_3: 0.99, correct_3: 0.6, exists_4: 0.1, correct_4: 0.1 }),
        box_1: { type: "box" },
      },
    }],
  });
  assert.equal(mapped.wrongCount, 1);
  assert.equal(mapped.uncertainCount, 1);
  const parsed = parseBatchCheckResult(JSON.stringify(mapped.document), { imageCount: 1 });
  assert.equal(parsed.parseFailed, false);
  assert.equal(parsed.allClear, false);
  assert.deepEqual(parsed.issues.map((issue) => [issue.number, issue.confidence, issue.transcript]), [
    [1, "certain", "第 1 题（以原图为准）"],
    [3, "image_affected", "第 3 题（以原图为准）"],
  ]);
});

test("flag off or a Jev error keeps the deepseek policy and does not send the key", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const invoke = async (_messages: unknown[], _system: string, options: Record<string, unknown>) => {
    calls.push(options);
    return { provider: "deepseek" };
  };
  let fetched = 0;
  const fetchImpl = async () => {
    fetched += 1;
    throw new Error(`body contained ${KEY}`);
  };

  const off = await invokeBatchCheckFirstPass(invoke, pageImage(), "system", { model: "deepseek-flash", fetchImpl }, {
    JEV_BATCH_CHECK_ENABLED: "false",
    TYPESAFE_API_KEY: KEY,
    DEEPSEEK_API_KEY: DEEPSEEK_KEY,
  });
  assert.deepEqual(off, { provider: "deepseek" });
  assert.equal(fetched, 0);
  assert.equal(calls[0].apiKey, DEEPSEEK_KEY);
  assert.equal(calls[0].reasoningEffort, "medium");
  assert.equal(calls[0].retryOnEmpty, false);

  const textOnly = await invokeBatchCheckFirstPass(
    invoke,
    [{ role: "user", content: [{ type: "text", text: "1+1" }] }],
    "system",
    { model: "deepseek-flash", fetchImpl },
    { JEV_BATCH_CHECK_ENABLED: "true", TYPESAFE_API_KEY: KEY, DEEPSEEK_API_KEY: DEEPSEEK_KEY },
  );
  assert.deepEqual(textOnly, { provider: "deepseek" });
  assert.equal(fetched, 0);

  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (message?: unknown) => { warnings.push(String(message ?? "")); };
  try {
    const fallback = await invokeBatchCheckFirstPass(invoke, pageImage(), "system", {
      model: "deepseek-flash",
      fetchImpl: async () => ({ ok: false, status: 502, json: async () => ({ error: KEY }) }),
    }, { JEV_BATCH_CHECK_ENABLED: "true", TYPESAFE_API_KEY: KEY, DEEPSEEK_API_KEY: DEEPSEEK_KEY });
    assert.deepEqual(fallback, { provider: "deepseek" });
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].includes(KEY), false);
  assert.match(warnings[0], /jev_http/);
  assert.equal(calls.at(-1)?.reasoningEffort, "medium");
});

test("enabled Jev judges each page once and skips deepseek", async () => {
  const requests: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    const headers = init?.headers as Record<string, string>;
    const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
    requests.push({ url, headers, body });
    const imageIndex = requests.length;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        id: `jev-${imageIndex}`,
        answers: answers(imageIndex === 1
          ? { exists_2: 0.95, correct_2: 0.1 }
          : { exists_1: 0.95, correct_1: 0.99 }),
        usage: { input_tokens: 10, output_tokens: 2 },
      }),
    };
  };
  let deepseekCalls = 0;
  const result = await invokeBatchCheckFirstPass(
    async () => { deepseekCalls += 1; return { provider: "deepseek" }; },
    [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", data: "page-one" } },
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "data:image/jpeg;base64,page-two" } },
        ],
      },
    ],
    "system",
    { model: "deepseek-flash", fetchImpl, replyLocale: "en", timeoutMs: 5_000 },
    { JEV_BATCH_CHECK_ENABLED: "true", TYPESAFE_API_KEY: KEY, DEEPSEEK_API_KEY: DEEPSEEK_KEY },
  ) as unknown as { content: Array<{ text: string }>; providerUsage: { prompt_tokens: number; completion_tokens: number }; providerRequestId: string | null };

  assert.equal(deepseekCalls, 0);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, JEV_BATCH_CHECK_ENDPOINT);
  assert.equal(requests[0].headers.Authorization, `Bearer ${KEY}`);
  assert.equal(requests[0].headers["TypeSafe-Danger-Zone-Images"], "true");
  assert.equal(requests[0].body.model, JEV_BATCH_CHECK_MODEL);
  assert.equal(JSON.stringify(requests[0].body).includes(KEY), false);
  const asset = Object.values(requests[1].body.assets as Record<string, { data_base64: string; format: string }>)[0];
  assert.equal(asset.data_base64, "page-two");
  assert.equal(asset.format, "jpg");
  assert.equal(Object.values(requests[0].body.assets as Record<string, { format: string }>)[0].format, "png");
  const parsed = parseBatchCheckResult(result.content[0].text, { imageCount: 2 });
  assert.equal(parsed.parseFailed, false);
  assert.deepEqual(parsed.issues.map((issue) => [issue.imageIndex, issue.number, issue.confidence, issue.transcript]), [
    [1, 2, "certain", "Question 2 (use the original photo)"],
  ]);
  assert.deepEqual(result.providerUsage, { prompt_tokens: 20, completion_tokens: 4 });
  assert.equal(result.providerRequestId, "jev-1");
});

test("an empty Jev answer set falls back instead of marking the page all clear", async () => {
  let deepseekCalls = 0;
  const result = await invokeBatchCheckFirstPass(
    async () => { deepseekCalls += 1; return { provider: "deepseek" }; },
    pageImage(),
    "system",
    {
      model: "deepseek-flash",
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ answers: {} }) }),
    },
    { JEV_BATCH_CHECK_ENABLED: "true", TYPESAFE_API_KEY: KEY, DEEPSEEK_API_KEY: DEEPSEEK_KEY },
  );
  assert.deepEqual(result, { provider: "deepseek" });
  assert.equal(deepseekCalls, 1);
});

test("qwen jobs and an unsupported image never call Jev", async () => {
  let fetched = 0;
  const fetchImpl = async () => { fetched += 1; throw new Error("should not fetch"); };
  const invoke = async () => ({ provider: "deepseek" });
  const env = { JEV_BATCH_CHECK_ENABLED: "true", TYPESAFE_API_KEY: KEY, DEEPSEEK_API_KEY: DEEPSEEK_KEY };
  const qwen = await invokeBatchCheckFirstPass(invoke, pageImage(), "system", { model: "qwen3.8-flash", fetchImpl }, env);
  const oddImage = await invokeBatchCheckFirstPass(invoke, pageImage("abc", "image/bmp"), "system", { model: "deepseek-flash", fetchImpl }, env);
  assert.deepEqual(qwen, { provider: "deepseek" });
  assert.deepEqual(oddImage, { provider: "deepseek" });
  assert.equal(fetched, 0);
});
