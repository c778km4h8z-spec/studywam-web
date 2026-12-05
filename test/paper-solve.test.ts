import test from "node:test";
import assert from "node:assert/strict";
import { parseSolveReply } from "../shared/solveReply.ts";
import { turnsFromMessages } from "../src/ui/workingLineModel.ts";
import { canonicalSession } from "../shared/conversationCloud.ts";
import { paperSolveCopy } from "../src/copy/paperSolve.ts";

const id = "msg-1790200000000-answer";
const parse = (candidate: Record<string, unknown>, target = id) => parseSolveReply(`继续想想。<node-evaluation>${JSON.stringify({ schemaVersion: 1, source: "ai", verdict: "stuck", stuckPoint: "补上的数还要减回去", ...candidate })}</node-evaluation>`, target);

test("slipKind flows through cloud history to the evaluated turn, never the following prompt", () => {
  for (const kind of ["misconception", "trap", "careless", "almost", "omission"]) {
    const parsed = parse({ slipKind: kind });
    assert.equal(parsed.text, "继续想想。");
    const session = canonicalSession({ id: "paper-session", messages: [
      { id: "msg-1790200000000-problem", role: "user", displayText: "题目" },
      { id: "msg-1790200000000-prompt", role: "assistant", displayText: "怎么配方？" },
      { id, role: "user", displayText: "加上 1 就好了" },
      { id: "msg-1790200000000-feedback", role: "assistant", displayText: parsed.text, evaluation: parsed.evaluation },
    ] });
    const turns = turnsFromMessages(session.messages, "solve");
    assert.equal(turns[1].evaluation?.slipKind, kind);
    assert.equal(turns[1].state, "stuck");
    assert.equal(turns[2].state, "open");
    assert.equal(turns[2].evaluation, undefined);
  }
});

test("unknown/legacy categories fall back, got_it and wrong-target markers cannot carry a slip diagnosis", () => {
  assert.equal(parse({ slipKind: "invented" }).evaluation?.slipKind, undefined);
  assert.equal(parse({ slipKind: "careless", verdict: "got_it" }).evaluation?.slipKind, undefined);
  assert.equal(parse({ slipKind: "trap", targetMessageId: "msg-1790200000000-other" }).evaluation, undefined);
  assert.equal(parse({ slipKind: "trap" }, "").evaluation, undefined);
  assert.equal(paperSolveCopy.slip(undefined, "补上的数还要减回去"), "这里停一下：补上的数还要减回去");
});
