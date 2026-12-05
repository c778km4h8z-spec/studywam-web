import test from "node:test";
import assert from "node:assert/strict";
import { parseGeneratedHistoryTitle } from "../src/history.ts";
import { parseSolveReply } from "../shared/solveReply.ts";
import { visibleStudyAnswer } from "../shared/studyAnswerText.ts";

test("an internal title-shaped line cannot leak node JSON through the history title", () => {
  for (const marker of ["<node-evaluation>", '<node-evaluation">', '< node-evaluation " >']) {
    const raw = `Guidance.${marker}{"schemaVersion":1\nTitle: {"source":"ai","verdict":"stuck"}`;
    const parsed = parseGeneratedHistoryTitle(raw);
    assert.equal(parsed.title, "");
    assert.equal(visibleStudyAnswer(parsed.text), "Guidance.");
    assert.equal(parseSolveReply(parsed.text, "current").evaluation, undefined);
  }
});

test("a valid external title preserves raw metadata for strict current-turn evaluation", () => {
  const metadata = '<node-evaluation>{"schemaVersion":1,"source":"ai","verdict":"stuck"}</node-evaluation>';
  const parsed = parseGeneratedHistoryTitle(`${metadata}\nGuidance $x<2$.\nTitle: Comparison`);
  assert.equal(parsed.title, "Comparison");
  assert.ok(parsed.text.includes(metadata));
  const reply = parseSolveReply(parsed.text, "current");
  assert.equal(reply.evaluation?.targetMessageId, "current");
  assert.equal(visibleStudyAnswer(reply.text), "Guidance $x<2$.");
});
