import test from "node:test";
import assert from "node:assert/strict";
import { buildFollowUpContextMessages, type FollowUpTurn } from "../src/explain/contextPlanner.ts";
import { projectExplainStream as oldEntry } from "../src/explain/streamingFeedback.ts";
import { projectExplainStream as boundaryEntry } from "../src/ai/explainFeedbackProjection.ts";
import { restoreDiagramMarkers } from "../shared/diagramMessage.ts";
import { stripNodeEvaluationText } from "../shared/nodeEvaluationText.ts";
import { DEEPSEEK_FLASH_CONTEXT_WINDOW_TOKENS, DEEPSEEK_IMAGE_CONTEXT_TOKENS } from "../shared/deepseekModels.ts";

// Frozen pre-5D selection/order, independent of requestContentFor.
function oldTurnText(turn: FollowUpTurn): string {
  if (typeof turn.displayText === "string") return turn.role === "assistant"
    ? stripNodeEvaluationText(restoreDiagramMarkers(turn.displayText, turn.diagrams)) : turn.displayText;
  if (typeof turn.apiContent === "string") return turn.role === "assistant"
    ? stripNodeEvaluationText(restoreDiagramMarkers(turn.apiContent, turn.diagrams)) : turn.apiContent;
  return "";
}

const malformed = '<node-evaluation">{"schemaVersion":1,"source":"ai","verdict":"stuck"}</node-evaluation>';
const strict = '<node-evaluation>{"schemaVersion":1,"source":"ai","verdict":"got_it"}</node-evaluation>';
const spec = { schemaVersion: 1, type: "plot", title: "Student line", alt: "A straight line", x: [0, 2], fns: [{ expr: "x+1", role: "student" }] };
const diagrams = [{ at: 0, spec }];
const context = { problem: "x+1", explanation: "My explanation", feedbackForHistory: "Check the sign.", imageCount: 0 };

test("follow-up request cleaning preserves old string priority, roles, diagrams and canonical input", () => {
  const contents = [undefined, null, 42, false, {}, [{ type: "text", text: "array text" }], "", "plain $x < 2$", `${malformed}visible`, `${strict}visible`, "before<node-evaluation>unfinished"];
  for (const role of ["user", "assistant", "system"]) for (const displayText of contents) for (const apiContent of contents) {
    const turn = { role, displayText, apiContent, diagrams, evaluation: { schemaVersion: 1, source: "ai", verdict: "got_it", targetMessageId: "student" } };
    const canonical = structuredClone(turn);
    const result = buildFollowUpContextMessages({ ...context, priorMessages: [turn] });
    assert.equal(result.digestedTurnCount, 0);
    assert.equal(result.apiMessages.at(-1)?.content, oldTurnText(turn), `${role}: display=${String(displayText)}; api=${String(apiContent)}`);
    assert.deepEqual(turn, canonical);
    if (role === "assistant") assert.doesNotMatch(result.apiMessages.at(-1)!.content, /node-evaluation|targetMessageId/);
  }
});

test("compressed follow-up references match the old cleaning order without inserting node evaluations", () => {
  const priorMessages: FollowUpTurn[] = [
    { role: "assistant", displayText: `${malformed}Visible recap: $x < 2$`, diagrams: [{ at: malformed.length, spec }] },
    { role: "user", apiContent: `My literal quote ${strict} and $a < b$` },
    { role: "assistant", displayText: `${strict}Recap ${"word ".repeat(1_000)}` },
    { role: "user", displayText: "Keep this entire current question." },
  ];
  const canonical = structuredClone(priorMessages);
  // Pure-planner budget stress: no request is sent and no images are uploaded.
  const input = { ...context, imageCount: Math.ceil(DEEPSEEK_FLASH_CONTEXT_WINDOW_TOKENS / DEEPSEEK_IMAGE_CONTEXT_TOKENS), priorMessages };
  const expected = buildFollowUpContextMessages({ ...input,
    priorMessages: priorMessages.map(turn => ({ role: turn.role, displayText: oldTurnText(turn) })) });
  const result = buildFollowUpContextMessages(input);
  assert.ok(result.digestedTurnCount > 0);
  assert.deepEqual(result, expected);
  assert.deepEqual(priorMessages, canonical);
  assert.equal(result.apiMessages.at(-1)?.content, priorMessages.at(-1)?.displayText);
});

test("the explain JSON preview compatibility entry reexports the same boundary function", () => {
  assert.equal(oldEntry, boundaryEntry);
  const raw = '{"verdict":"Keep $x < 2$.","correct":["One step"],"missed":[],"next":"Check signs.","score":{"earned":1,"total":2}}';
  for (let length = 0; length <= raw.length; length++) {
    for (const streaming of [false, true]) assert.equal(oldEntry(raw.slice(0, length), { streaming, pendingDiagrams: true }),
      boundaryEntry(raw.slice(0, length), { streaming, pendingDiagrams: true }));
  }
});
