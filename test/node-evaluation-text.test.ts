import test from "node:test";
import assert from "node:assert/strict";
import { createNodeEvaluationText, stripNodeEvaluationText } from "../shared/nodeEvaluationText.ts";
import { createStudyAnswerText, visibleStudyAnswer } from "../shared/studyAnswerText.ts";
import { parseSolveReply } from "../shared/solveReply.ts";

const json = '{"schemaVersion":1,"source":"ai","verdict":"stuck"}';
const standard = `<node-evaluation>${json}</node-evaluation>`;
const screenshot = `<node-evaluation">${json}</node-evaluation>`;

const fixtures: Array<{ name: string; raw: string; visible: string }> = [
  { name: "screenshot extra quote", raw: `Before.${screenshot}After.`, visible: "Before.After." },
  { name: "standard", raw: `Before.${standard}After.`, visible: "Before.After." },
  { name: "quotes and spaces", raw: `Before.< node-evaluation \"' >${json}< / node-evaluation '\" >After.`, visible: "Before.After." },
  { name: "upper case", raw: `Before.<NODE-EVALUATION>${json}</NODE-EVALUATION>After.`, visible: "Before.After." },
  { name: "missing open angle end", raw: `Before.<node-evaluation${json}</node-evaluation>After.`, visible: "Before.After." },
  { name: "missing close", raw: `Before.<node-evaluation">${json}`, visible: "Before." },
  { name: "truncated close", raw: `Before.<node-evaluation>${json}</node-evaluation"`, visible: "Before." },
  { name: "truncated opening", raw: "Before.<node-evaluation \"", visible: "Before." },
  { name: "distinctive reserved prefix", raw: "Before.<node-eval", visible: "Before." },
  { name: "stopped short reserved prefix", raw: "Before.<node-", visible: "Before." },
  { name: "bad JSON", raw: "Before.<node-evaluation>{not-json}</node-evaluation>After.", visible: "Before.After." },
  { name: "truncated JSON", raw: 'Before.<node-evaluation>{"schemaVersion":1,"verdict":"stu', visible: "Before." },
  { name: "unterminated JSON string", raw: 'Before.<node-evaluation>{"verdict":"stuck}</node-evaluation>tail', visible: "Before." },
  { name: "duplicates", raw: `Before.${screenshot}${standard}After.`, visible: "Before.After." },
  { name: "nested", raw: `Before.<node-evaluation>${standard}</node-evaluation>After.`, visible: "Before.After." },
  { name: "close tag inside JSON string", raw: `Before.<node-evaluation>${JSON.stringify({ schemaVersion: 1, source: "ai", verdict: "stuck", stuckPoint: 'mention </node-evaluation> or <node-evaluation"> inside "quotes"' })}</node-evaluation>After.`, visible: "Before.After." },
  { name: "ordinary math and table", raw: "For $x<2$, $a < b$ and $x \\leq y$.\n| n | condition |\n| 1 | x < 3 |\nLess <", visible: "For $x<2$, $a < b$ and $x \\leq y$.\n| n | condition |\n| 1 | x < 3 |\nLess <" },
  { name: "similar names and JSON", raw: '<node-evaluation-example>{"schemaVersion":1}</node-evaluation-example> <node-evaluation2> <new> < n', visible: '<node-evaluation-example>{"schemaVersion":1}</node-evaluation-example> <node-evaluation2> <new> < n' },
];

for (const fixture of fixtures) {
  test(`node metadata ${fixture.name}: every split and prefix stays hidden`, () => {
    assert.equal(stripNodeEvaluationText(fixture.raw), fixture.visible);
    assert.equal(visibleStudyAnswer(fixture.raw), fixture.visible);
    for (let prefix = 0; prefix <= fixture.raw.length; prefix++) {
      const text = fixture.raw.slice(0, prefix);
      assert.ok(fixture.visible.startsWith(visibleStudyAnswer(text, true)), `snapshot projection at ${prefix}`);
      assert.ok(fixture.visible.startsWith(stripNodeEvaluationText(text, true)), `node snapshot at ${prefix}`);
    }
    for (const factory of [createNodeEvaluationText, createStudyAnswerText]) {
      for (let split = 0; split <= fixture.raw.length; split++) {
        const filter = factory();
        let emitted = filter.push(fixture.raw.slice(0, split));
        assert.ok(fixture.visible.startsWith(emitted), `premature text at split ${split}: ${emitted}`);
        emitted += filter.push(fixture.raw.slice(split)) + filter.finish();
        assert.equal(emitted, fixture.visible, `split ${split}`);
      }
      const filter = factory();
      let emitted = "";
      for (const character of fixture.raw) {
        emitted += filter.push(character);
        assert.ok(fixture.visible.startsWith(emitted), `character prefix leaked: ${emitted}`);
      }
      assert.equal(emitted + filter.finish(), fixture.visible);
    }
  });
}

test("tolerant hiding cannot authorize malformed, ambiguous, or unbound evaluations", () => {
  const denied = [screenshot, `<node-evaluation >${json}</node-evaluation>`, `<node-evaluation>${json}`, `${standard}${standard}`,
    `${screenshot}${standard}`, `<node-evaluation>${standard}</node-evaluation>`, `${standard}</node-evaluation>`,
    '<node-evaluation>{"schemaVersion":2,"source":"ai","verdict":"stuck"}</node-evaluation>',
    '<node-evaluation>{"schemaVersion":1,"source":"student","verdict":"stuck"}</node-evaluation>',
    '<node-evaluation>{"schemaVersion":1,"source":"ai","targetMessageId":"old","verdict":"stuck"}</node-evaluation>',
    '<node-evaluation>{not-json}</node-evaluation>'];
  for (const raw of denied) assert.equal(parseSolveReply(`Before.${raw}After.`, "current").evaluation, undefined, raw);
  assert.equal(parseSolveReply(standard).evaluation, undefined);
  assert.deepEqual(parseSolveReply(`Before.${standard}After.`, "current").evaluation,
    { schemaVersion: 1, targetMessageId: "current", source: "ai", verdict: "stuck" });
});

test("internal clarification and titles inside a hidden node never change reply semantics", () => {
  const raw = 'Before.<node-evaluation">{"note":"<已正确待确认/> Title: internal"}</node-evaluation>After.';
  assert.deepEqual(parseSolveReply(raw, "current"), { text: "Before.After.", replyKind: "guidance" });
  assert.equal(visibleStudyAnswer(raw), "Before.After.");
});
