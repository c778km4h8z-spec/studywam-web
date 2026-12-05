import test from "node:test";
import assert from "node:assert/strict";
import { isInvalidExplainFeedbackFormat, parseExplainFeedback, requireCompletedExplainFeedback } from "../src/explain/feedback.ts";
import { projectExplainStream } from "../src/explain/streamingFeedback.ts";
import { explainStreamCopy } from "../src/copy/explainStream.ts";
import { extractDiagram } from "../shared/diagramSpec.ts";

const prefix = 'Intro [0,1 "unpaired quote. ';
const diagram = '<diagram>{"schemaVersion":1,"type":"plot","alt":"Compare the curves","x":[0,2],"fns":[{"expr":"x+1","role":"given"}]}</diagram>';
const valid = JSON.stringify({ verdict: `Check the constant. ${diagram}`, correct: ["The expansion is correct."], missed: ["Compare the constants."], next: "Check the sign.", score: [2, 4], annotations: [{ start: 7, comment: "Internal annotation" }] });

test("prefixed feedback projects only readable values across every stream boundary", () => {
  for (let i = 1; i <= valid.length; i++) {
    const projected = projectExplainStream(prefix + valid.slice(0, i));
    const prose = extractDiagram(projected).filter(fragment => fragment.kind === "text").map(fragment => fragment.text).join("");
    assert.doesNotMatch(prose, /"(?:verdict|correct|missed|next|score|annotations)"\s*:|schemaVersion|<diagram>|[{}]|Internal annotation/);
    assert.ok(extractDiagram(projected).every(fragment => fragment.kind === "text" || fragment.json === ""), "pending diagrams carry no descriptor JSON");
  }
  const preview = projectExplainStream(prefix + valid);
  assert.match(preview, /Check the constant/);
  assert.match(preview, /Check the sign/);
  assert.doesNotThrow(() => requireCompletedExplainFeedback(prefix + valid));
  assert.deepEqual(parseExplainFeedback(prefix + valid).score, { earned: 2, total: 4 });
});

test("feedback envelopes ignore unrelated braces, nested keys, trailing prose, and diagram objects", () => {
  const response = 'First use {x, y} and {"sample":{"next":"not feedback"}}. ' + valid + ' End with {units}.';
  const parsed = parseExplainFeedback(response);
  assert.equal(parsed.structured, true);
  assert.equal(parsed.verdict, `Check the constant. ${diagram}`);
  assert.deepEqual(parsed.score, { earned: 2, total: 4 });
  assert.match(projectExplainStream(response), /Check the sign/);
  for (const legacy of ['{"sample":{"next":"nested example"}}', '{"x":2}', 'Use {"sample":{"next":"nested example"}}.', 'The set is {"correct", "wrong"}. Explain both.', '{"next", "back"}', 'Use {']) {
    assert.equal(isInvalidExplainFeedbackFormat(legacy), false);
    if (!legacy.endsWith("{")) assert.equal(projectExplainStream(legacy), legacy);
  }
  const reordered = JSON.stringify({ extra: { verdict: "private metadata" }, verdict: "Visible feedback", next: "Check units" });
  assert.equal(parseExplainFeedback(reordered).verdict, "Visible feedback");
  assert.doesNotMatch(projectExplainStream(reordered), /private metadata|extra|verdict/);
  assert.equal(projectExplainStream('{"verdict":"<diagram>{'), "");
  assert.equal(projectExplainStream('{"verdict":"<diagram>{', { pendingDiagrams: true }), "<diagram>");
  for (const emptyEnvelope of ["{", "```json\n{"]) assert.equal(isInvalidExplainFeedbackFormat(emptyEnvelope), true);
});

test("completed chunks accept empty finding arrays and annotation-only results, but reject truncation", () => {
  for (const chunk of ['{"correct":[],"missed":[],"annotations":[]}', '{"annotations":[{"quote":"x+1","comment":"Compare constants"}]}']) {
    assert.doesNotThrow(() => requireCompletedExplainFeedback(chunk, { chunk: true }));
    assert.throws(() => requireCompletedExplainFeedback(chunk.slice(0, -1), { chunk: true }), { message: "invalid_explain_feedback_format" });
  }
});

test("completed malformed protocol is rejected while its readable preview survives", () => {
  const malformed = prefix + '{"verdict":"Check the constant. <diagram>{"alt":"","rejected":true}</diagram>';
  assert.equal(isInvalidExplainFeedbackFormat(malformed), true);
  assert.throws(() => requireCompletedExplainFeedback(malformed), { message: "invalid_explain_feedback_format" });
  assert.equal(projectExplainStream(malformed), "Check the constant. ");
  assert.equal(isInvalidExplainFeedbackFormat('{"correct":["Good step"]'), true);
  for (const keyPrefix of ['{"ver', '{"verdict"', '{"verdict":']) assert.equal(isInvalidExplainFeedbackFormat(prefix + keyPrefix), true);
  assert.equal(projectExplainStream('{"correct":["Good step"]'), projectExplainStream('{"correct":["Good step"]}'));
});

test("legacy prose, mathematical braces, and optional feedback shapes stay supported", () => {
  for (const prose of ["Use {x, y} to label the two variables.", 'The set is {"red", "blue"}. Explain both colours.', 'Use {"x":2} as an example.', `Compare the curves. ${diagram}`, "This explanation is clear."]) {
    assert.equal(isInvalidExplainFeedbackFormat(prose), false);
    assert.doesNotThrow(() => requireCompletedExplainFeedback(prose));
    assert.equal(parseExplainFeedback(prose).verdict, prose);
    assert.equal(projectExplainStream(prose), prose.replace(diagram, ""));
  }
  assert.equal(projectExplainStream("Use {x, y} to label the two variables."), "Use {x, y} to label the two variables.");
  assert.equal(projectExplainStream(`Compare the curves. ${diagram}`), "Compare the curves. ");
  assert.doesNotThrow(() => requireCompletedExplainFeedback('{"next":"Try substitution."}'));
  assert.equal(projectExplainStream(prefix + '{"conclusion":"Keep the units.","nextStep":"Check the sign."}'), `Keep the units.\n\n${explainStreamCopy.next}\nCheck the sign.`);
});
