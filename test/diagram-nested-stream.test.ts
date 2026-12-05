import test from "node:test";
import assert from "node:assert/strict";
import { createDiagramStreamFilter, sanitizeDiagramReply, projectDiagramMessage, diagramProviderStream } from "../shared/diagramMessage.ts";
import { parseExplainFeedback } from "../src/explain/feedback.ts";
const spec = { schemaVersion: 1, type: "plot", title: "Line", alt: "A line", x: [0, 2], fns: [{ expr: "x", label: "Line", role: "given" }] };
const descriptor = JSON.stringify(spec);
const wrap = (inner: string) => JSON.stringify({ verdict: `Before<diagram>${inner}</diagram>After`, correct: [], missed: [], next: "Next", annotations: [{ comment: "metadata" }] });
const stream = (raw: string, size: number) => {
  const filter = createDiagramStreamFilter(); let output = "";
  for (let i = 0; i < raw.length; i += size) output += filter.push(raw.slice(i, i + size));
  return output + filter.finish();
};

for (const [name, raw, accepted] of [
  ["Unicode quotes", wrap(descriptor).replaceAll('\\"', '\\u0022'), true],
  ["Unicode quotes and braces", wrap(descriptor).replaceAll('\\"', '\\u0022').replace("<diagram>{", "<diagram>\\u007b").replace("}</diagram>", "\\u007d</diagram>"), true],
  ["invalid schema with no escaped quotes", wrap("{}"), false],
  ["non-JSON descriptor", wrap("not-json"), false],
  ["overflow before any quoted key", wrap(" ".repeat(33_000)), false],
] as const) test(`nested ${name} preserves the outer response at every streaming size`, () => {
  const expected = JSON.parse(raw);
  for (const size of [...Array.from({ length: 40 }, (_, i) => i + 1), raw.length]) {
    const value = JSON.parse(stream(raw, size));
    assert.deepEqual(value.annotations, expected.annotations);
    assert.equal(value.next, "Next");
    assert.ok(value.verdict.startsWith("Before<diagram>"));
    assert.ok(value.verdict.endsWith("</diagram>After"));
    assert.equal(Boolean(projectDiagramMessage(value.verdict).diagrams?.[0]?.spec), accepted);
  }
  assert.deepEqual(JSON.parse(sanitizeDiagramReply(raw)), JSON.parse(stream(raw, 1)));
});

test("outer escaped quotes and backslashes remain intact across every split", () => {
  const raw = JSON.stringify({ verdict: `An escaped "quote" and \\ path. <diagram>${descriptor}</diagram>`, next: "Next" });
  const expected = JSON.parse(raw);
  for (let at = 0; at <= raw.length; at++) {
    const filter = createDiagramStreamFilter();
    const result = JSON.parse(filter.push(raw.slice(0, at)) + filter.push(raw.slice(at)) + filter.finish());
    assert.ok(result.verdict.startsWith('An escaped "quote" and \\ path. '));
    assert.equal(result.next, expected.next);
    assert.ok(projectDiagramMessage(result.verdict).diagrams?.[0].spec);
  }
});

test("JSON fences, root arrays and trailing history-title prose retain their own encoding", () => {
  const raw = wrap(descriptor);
  for (const size of [1, 2, 7, 29]) {
    const fenced = stream(`\n\n\`\`\`json\n${raw}\n\`\`\``, size);
    assert.ok(projectDiagramMessage(JSON.parse(fenced.replace(/^\s*```json\s*/, "").replace(/\s*```$/, "")).verdict).diagrams?.[0].spec);
    const array = JSON.parse(stream(`[${raw}]`, size));
    assert.ok(projectDiagramMessage(array[0].verdict).diagrams?.[0].spec);
    const following = stream(`${raw}\nTitle: "Unmatched prose quote\n<diagram>${descriptor}</diagram>`, size);
    const tail = following.slice(following.indexOf("\nTitle:"));
    assert.ok(projectDiagramMessage(tail).diagrams?.[0].spec, "a trailing prose diagram is not JSON escaped");
  }
});

test("initial feedback accepts leading prose and fences without losing diagrams or fields", () => {
  const object=JSON.stringify({verdict:`Before<diagram>${descriptor}</diagram>After`,next:"Next",score:[2,4],annotations:[{comment:"Metadata"}]});
  for(const raw of [`Here is the feedback:\n${object}`,`Feedback:\n\`\`\`json\n${object}\n\`\`\``, `Intro [0,1) and an unpaired "quote.\n${object}`]){
    for(let size=1;size<=raw.length;size++){
      const feedback=parseExplainFeedback(stream(raw,size));
      assert.equal(feedback.structured,true);
      assert.deepEqual(feedback.score,{earned:2,total:4});
      assert.equal(feedback.next,"Next");
      assert.deepEqual(feedback.annotationCandidates,[{comment:"Metadata"}]);
      const message=projectDiagramMessage(feedback.verdict);
      assert.equal(message.displayText,"BeforeAfter");
      assert.ok(message.diagrams?.[0].spec);
    }
  }
});

test("invalid raw controls recover prefix context while escaped feedback newlines stay JSON", () => {
  const verdict=`First line\nA \"quoted\" line with a \\ path.\r\tBefore<diagram>${descriptor}</diagram>After`;
  const object=JSON.stringify({verdict,next:"Next",score:[2,4],annotations:[{comment:"First\nSecond"}]});
  for(const raw of [object,object.replaceAll("\\n","\\u000a"),...['\n','\r','\t'].map(control=>`Intro [0,1 \"unpaired quote.${control}${object}`)]){
    for(let size=1;size<=raw.length;size++){
      const feedback=parseExplainFeedback(stream(raw,size));
      assert.equal(feedback.structured,true);
      assert.deepEqual(feedback.score,{earned:2,total:4});
      assert.equal(feedback.next,"Next");
      assert.deepEqual(feedback.annotationCandidates,[{comment:"First\nSecond"}]);
      const message=projectDiagramMessage(feedback.verdict);
      assert.equal(message.displayText,'First line\nA "quoted" line with a \\ path.\r\tBeforeAfter');
      assert.ok(message.diagrams?.[0].spec);
    }
  }
});

test("raw quoted prose remains raw and nested fourth diagrams are removed safely", () => {
  const quoted = `"Unmatched quotation <diagram>${descriptor}</diagram>After`;
  assert.ok(projectDiagramMessage(stream(quoted, 1)).diagrams?.[0].spec);
  const nested = JSON.stringify({ verdict: `<diagram>${descriptor}</diagram>`.repeat(4), next: "Next" });
  for (const size of [1, 7, 29, nested.length]) {
    const output = JSON.parse(stream(nested, size));
    assert.equal(projectDiagramMessage(output.verdict).diagrams?.length, 3);
    assert.equal(output.next, "Next");
  }
});

test("provider wrapper uses the same nested encoding as complete replies", async () => {
  const raw = wrap(descriptor).replaceAll('\\"', '\\u0022');
  async function* provider() { for (const text of raw) yield { text }; }
  let output = "";
  for await (const delta of diagramProviderStream(provider(), {}, () => {})) output += delta.text || "";
  assert.deepEqual(JSON.parse(output), JSON.parse(sanitizeDiagramReply(raw)));
});

const unicodeMarker=(marker:string)=>[...marker].map(character=>`\\u${character.charCodeAt(0).toString(16).padStart(4,"0")}`).join("");
test("legal outer marker escapes preserve diagrams and following metadata at every size", () => {
  const ordinary=wrap(descriptor);
  for(const raw of [
    ordinary.replaceAll("/",String.raw`\/`),
    ordinary.replace("<diagram>",String.raw`\u003cdiagram>`),
    ordinary.replace("</diagram>",String.raw`\u003c/diagram>`),
    ordinary.replace("<diagram>",unicodeMarker("<diagram>")).replace("</diagram>",unicodeMarker("</diagram>")),
    ordinary.replace("<diagram>",String.raw`<\u0064i\u0061gram>`).replace("</diagram>",String.raw`<\/di\u0061gram>`),
  ]){
    assert.doesNotThrow(()=>JSON.parse(raw));
    for(let size=1;size<=raw.length;size++){
      const value=JSON.parse(stream(raw,size));
      const message=projectDiagramMessage(value.verdict);
      assert.equal(message.displayText,"BeforeAfter");
      assert.ok(message.diagrams?.[0].spec);
      assert.equal(value.next,"Next");
      assert.deepEqual(value.annotations,[{comment:"metadata"}]);
    }
  }
});

test("encoded markers share the diagram cap and auditing even after overflow", () => {
  const nested=JSON.stringify({verdict:`<diagram>${descriptor}</diagram>`.repeat(4)+"After",next:"Next"})
    .replaceAll("<diagram>",unicodeMarker("<diagram>")).replaceAll("</diagram>",unicodeMarker("</diagram>"));
  for(const size of [1,2,7,29,nested.length]){
    const audits:string[]=[];const filter=createDiagramStreamFilter({},code=>audits.push(code));let output="";
    for(let i=0;i<nested.length;i+=size)output+=filter.push(nested.slice(i,i+size));
    const value=JSON.parse(output+filter.finish());
    assert.equal(projectDiagramMessage(value.verdict).diagrams?.length,3);
    assert.equal(projectDiagramMessage(value.verdict).displayText,"After");
    assert.equal(value.next,"Next");
    assert.equal(audits.filter(code=>code==="diagram_drawn").length,3);
    assert.equal(audits.filter(code=>code==="diagram_dropped").length,1);
  }
  const overflow=wrap('"'+"x".repeat(33_000)+'</diagram>"')
    .replaceAll("<diagram>",unicodeMarker("<diagram>")).replaceAll("</diagram>",unicodeMarker("</diagram>"));
  for(const size of [1,2,7,29,overflow.length]){
    const value=JSON.parse(stream(overflow,size));
    assert.equal(projectDiagramMessage(value.verdict).displayText,"BeforeAfter");
    assert.equal(value.next,"Next");
  }
});

test("escaped literal Unicode marker text stays ordinary outer-string text", () => {
  const verdict=String.raw`Text \u003cdiagram>quoted words\u003c/diagram> follows.`;
  const raw=JSON.stringify({verdict,next:"Next"});
  for(let size=1;size<=raw.length;size++)assert.deepEqual(JSON.parse(stream(raw,size)),{verdict,next:"Next"});
});
