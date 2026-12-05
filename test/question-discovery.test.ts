import test from "node:test";
import assert from "node:assert/strict";
import { parseQuestionExtraction, modelImagesForQuestion } from "../src/solve/questionQueue.ts";
import { QUESTION_DISCOVERY_PROMPT } from "../shared/questionDiscovery.ts";
import { PROBLEM_TRANSCRIPT_INSTRUCTION } from "../src/solve/prompts.ts";
import { callDeepSeek as workerCall } from "../cloudflare/api/ai/deepseek-billing.js";
import { getStudySystemPrompt } from "../cloudflare/compat/_lib/study-prompts.js";

const catalog = (questions: unknown[]) => `<题目列表>${JSON.stringify({ questions })}</题目列表>`;
const item = { imageIndexes: [1], number: 1, transcript: "求函数的值域", hasFigure: false, transcriptComplete: false };

test("原图优先与符号歧义澄清只附加到引导，不改变批量查错题协议", () => {
  for (const subject of ["math", "general"]) {
    assert.match(getStudySystemPrompt(subject, "solve"), /直接根据用户原图/);
    assert.match(getStudySystemPrompt(subject, "solve"), /不能自行改成X的幂/);
    assert.doesNotMatch(getStudySystemPrompt(subject, "batch_check"), /图片题规则：直接根据用户原图/);
  }
  assert.match(QUESTION_DISCOVERY_PROMPT, /无论单题还是多题/);
  assert.match(QUESTION_DISCOVERY_PROMPT, /不转录完整题干/);
});

test("目录摘要不是完整题干：无图形也保留选中题跨页原图", () => {
  const result = parseQuestionExtraction(catalog([
    { ...item, imageIndexes: [1, 3] },
    { ...item, number: 2, imageIndexes: [2] },
  ]), 3);
  const images = [{ dataUrl: "page1" }, { dataUrl: "page2" }, { dataUrl: "page3" }];
  assert.equal(result.parseFailed, false);
  assert.deepEqual(modelImagesForQuestion(result.questions[0], images), [images[0], images[2]]);
  assert.equal(PROBLEM_TRANSCRIPT_INSTRUCTION, QUESTION_DISCOVERY_PROMPT);
});

test("旧批改转录工具仍兼容完整文字；引导是否保留图片由真实会话测试验证", () => {
  for (const complete of [true, false]) {
    const result = parseQuestionExtraction(catalog([{ ...item, transcriptComplete: complete }]));
    const images = [{ dataUrl: "original" }];
    assert.deepEqual(modelImagesForQuestion(result.questions[0], images), complete ? [] : images);
  }
});

test("大量题目目录不做固定题数截断，重复题号仍有不同标识", () => {
  const questions = Array.from({ length: 40 }, (_, i) => ({ ...item, imageIndexes: [i % 4 + 1] }));
  const result = parseQuestionExtraction(catalog(questions), 4);
  assert.equal(result.questions.length, 40);
  assert.equal(new Set(result.questions.map((question) => question.id)).size, 40);
});

test("错误的完整性标记或截断目录必须整次失败", () => {
  assert.equal(parseQuestionExtraction(catalog([item, { ...item, transcriptComplete: "false" }])).parseFailed, true);
  assert.equal(parseQuestionExtraction(catalog([item]).slice(0, -4)).found, false);
  assert.equal(parseQuestionExtraction(catalog([{ ...item, imageIndexes: [1, 4] }]), 3).parseFailed, true);
});

for (const [runtime, call] of [["Cloudflare", workerCall]] as const) {
  test(`${runtime}: 识别的空输出重试仍禁用思考，累计真实用量`, async () => {
    const requests: Array<Record<string, any>> = [];
    const result = await call([{ role: "user", content: "目录" }], QUESTION_DISCOVERY_PROMPT, {
      apiKey: "test-key",
      thinkingEnabled: false,
      maxTokens: 16_384,
      fetchImpl: async (_url: unknown, options: RequestInit = {}) => {
        requests.push(JSON.parse(String(options.body)));
        return Response.json({
          choices: [{ message: { content: requests.length === 1 ? "" : catalog([item]) }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        });
      },
    });
    assert.equal(requests.length, 2);
    for (const request of requests) {
      assert.deepEqual(request.thinking, { type: "disabled" });
      assert.equal(request.reasoning_effort, undefined);
      assert.equal(request.max_tokens, 16_384);
    }
    assert.equal(result.providerUsage?.prompt_tokens, 20);
  });
}
