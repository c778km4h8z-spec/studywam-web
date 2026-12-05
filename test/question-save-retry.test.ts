import test from "node:test";
import assert from "node:assert/strict";
import { requireQuestionSave, requireReplySave } from "../src/ai/replyLifecycle.ts";
import { aiErrorMessage, isRetryableAiError } from "../src/ai/studyApi.ts";

test("发问前本机保存失败：问题还没发出，给出重试，文案不说「只保存」", async () => {
  const error = await requireQuestionSave(() => requireReplySave(async () => false)).catch((caught) => caught);
  assert.equal(error.reason, "local_question_save_failed");
  assert.equal(isRetryableAiError(error), true);
  assert.doesNotMatch(aiErrorMessage(error), /只保存|only saves/);
  const other = Object.assign(new Error("x"), { reason: "network_error" });
  assert.equal(await requireQuestionSave(async () => { throw other; }).catch((caught) => caught), other, "Other failures pass through");
  assert.equal(await requireQuestionSave(async () => "ok"), "ok");
});

test("带图首次发送的计时按上传大小放宽：小请求 12 秒，大图最多 2 分钟", async () => {
  const { studyRequestTimeoutMs } = await import("../src/ai/studyApi.ts");
  assert.equal(studyRequestTimeoutMs(undefined), 12_000);
  assert.equal(studyRequestTimeoutMs("x".repeat(1_000)), 12_000);
  assert.equal(studyRequestTimeoutMs("x".repeat(3_200_000)), 62_000, "About 3 MB of photos: 50 s to upload plus 12 s");
  assert.equal(studyRequestTimeoutMs("x".repeat(50_000_000)), 120_000);
});
