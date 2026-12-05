import test from "node:test";
import assert from "node:assert/strict";
import { resolveExplainContext, createExplainLaunchState } from "../src/explain/explainContext.ts";

for (const answer of ["This time I balanced both sides", ""]) {
  test(`review attempt overrides stored answers even when the new answer is ${answer ? "nonempty" : "empty"}`, async () => {
    const target = { kind: "wrong" as const, id: "w" };
    const context = await resolveExplainContext({
      target, currentOwnerId: "a",
      launchState: createExplainLaunchState(target, { ownerId: "a", origin: "review", reviewAttemptId: "round-1", studentExplanation: answer, problemText: "Current question", historyReference: "Current reference" }),
      wrongEntries: [{ id: "w", ownerId: "a", problem: "Old problem", explanation: "Old answer", historySessionId: "old" }],
      historySessions: [{ id: "old", ownerId: "a", explanation: "OLD ANSWER", messages: [{ role: "user", content: "OLD QUESTION" }] }],
    });
    assert.equal(context.studentExplanation, answer);
    assert.equal(context.problemText, "Current question");
    assert.equal(context.historyReference, "Current reference");
    assert.equal(context.reviewAttemptId, "round-1");
  });
}

test("review handoff keeps question and working images without silently dropping them; foreign launch state is ignored", async () => {
  const target = { kind: "wrong" as const, id: "w" };
  const images = Array.from({ length: 5 }, (_, i) => ({ blob: new Blob(["test"], { type: "image/png" }), base64: `a${i}`, mediaType: "image/png", dataUrl: `data:image/png;base64,a${i}` }));
  const launchState = createExplainLaunchState(target, { ownerId: "a", origin: "review", reviewAttemptId: "round", studentExplanation: "Current", images });
  const context = await resolveExplainContext({ target, currentOwnerId: "a", launchState, wrongEntries: [{ id: "w", ownerId: "a", problem: "Question" }] });
  assert.equal(context.images.length, 5);
  const foreign = await resolveExplainContext({ target, currentOwnerId: "b", launchState, wrongEntries: [{ id: "w", ownerId: "b", problem: "Other owner question" }] });
  assert.equal(foreign.reviewAttemptId, undefined);
  assert.equal(foreign.images.length, 0);
  assert.equal(foreign.studentExplanation, "");
});
