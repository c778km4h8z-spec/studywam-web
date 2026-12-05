import test from "node:test";
import assert from "node:assert/strict";
import { aiErrorMessage } from "../src/ai/studyApi.ts";
import { aiErrorsCopy } from "../src/copy/aiErrors.ts";

test("known reasons keep their wording; server round reasons now have their own", () => {
  assert.equal(aiErrorMessage({ reason: "empty_ai_response" }), aiErrorsCopy.byReason.empty_ai_response);
  assert.equal(aiErrorMessage({ reason: "study_job_invalid" }), aiErrorsCopy.byReason.study_job_invalid);
  assert.equal(aiErrorMessage({ reason: "round_state_invalid" }), aiErrorsCopy.byReason.round_state_invalid);
});

test("an unknown code without a message is shown with the fallback, so a screenshot names the cause", () => {
  assert.equal(aiErrorMessage(Object.assign(new Error(""), { reason: "some_new_reason" })), aiErrorsCopy.noResponseWithCode("some_new_reason"));
  assert.match(aiErrorMessage({ reason: "some_new_reason" }), /some_new_reason/);
});

test("a message still wins over the code; no or malformed codes keep the plain fallback", () => {
  assert.equal(aiErrorMessage({ reason: "some_new_reason", message: "服务端给的说明" }), "服务端给的说明");
  assert.equal(aiErrorMessage(new Error("")), aiErrorsCopy.noResponse);
  assert.equal(aiErrorMessage({ reason: "<script>alert(1)</script>" }), aiErrorsCopy.noResponse);
  assert.equal(aiErrorMessage({ reason: "x".repeat(200) }), aiErrorsCopy.noResponse);
});
