import test from "node:test";
import assert from "node:assert/strict";
import { QuestionWorkspace } from "../src/solve/questionWorkspace.ts";
import { unansweredResume } from "../src/solve/unansweredResume.ts";

test("题目现场按账号与上传批次隔离，重置释放旧对话", () => {
  const store = new QuestionWorkspace<string>();
  const firstList = ["q1", "q2"];
  store.bind("a", firstList);
  store.activeId = "q1";
  store.save("q1", "first session");
  store.bind("a", firstList);
  assert.equal(store.get("q1"), "first session");
  store.bind("a", ["q1", "q2"]);
  assert.equal(store.get("q1"), undefined, "同题号的新上传不能拿到旧对话");
  assert.equal(store.activeId, null);
  store.save("q1", "account a");
  store.bind("b", firstList);
  assert.equal(store.get("q1"), undefined);
  store.save("q1", "account b");
  store.bind("b", null);
  assert.equal(store.get("q1"), undefined);
});

test("只有未回答的用户消息才提供继续生成，不伪造老师回复", () => {
  assert.equal(unansweredResume([], "math", [], "", true), null);
  assert.equal(unansweredResume([{ role: "assistant", apiContent: "已有回复" }], "math", [], "", true), null);
  const messages = [{ role: "user", apiContent: "原始问题" }];
  const recovery = unansweredResume(messages, "physics", [], "问题", true)!;
  assert.equal(recovery.turnSubject, "physics");
  assert.equal(recovery.requestOptions.allowQuestionExtraction, false);
  assert.deepEqual(recovery.base, messages);
  assert.equal(recovery.resume, true);
});

test("unanswered discovery recovery preserves only an explicit tutor choice from its last user message", () => {
  for (const choice of [true, false]) {
    const recovery = unansweredResume([
      { role: "user", displayText: "题目", socraticTutor: choice },
      { role: "assistant", generationStatus: "incomplete" },
    ], "math", [{ id: "image" }], "题目", true)!;
    assert.equal(recovery.requestOptions.allowQuestionExtraction, true);
    assert.equal(recovery.requestOptions.questionQueueSource.socraticTutor, choice);
  }
  const missing = unansweredResume([{ role: "user", displayText: "旧题" }], "math", [{ id: "image" }], "旧题", true)!;
  assert.equal(missing.requestOptions.allowQuestionExtraction, true);
  assert.equal(Object.hasOwn(missing.requestOptions.questionQueueSource, "socraticTutor"), false);
});
