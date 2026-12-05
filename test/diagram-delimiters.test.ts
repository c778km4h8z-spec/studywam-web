import test from "node:test";
import assert from "node:assert/strict";
import { extractDiagram, validateSpec } from "../shared/diagramSpec.ts";
import { createDiagramStreamFilter, projectDiagramMessage, restoreDiagramMarkers, sanitizeDiagramReply } from "../shared/diagramMessage.ts";
const spec = { schemaVersion: 1, type: "plot", title: "Literal </diagram>", alt: "Both <diagram> and </diagram> are literal text.", x: [0, 2], fns: [{ expr: "x", label: 'a "\\ </diagram>', role: "given" }] };
const source = `Before<diagram>${JSON.stringify(spec)}</diagram>After`;
const filtered = (raw: string, size: number) => {
  const filter = createDiagramStreamFilter(); let output = "";
  for(let i=0;i<raw.length;i+=size)output+=filter.push(raw.slice(i,i+size));
  return output+filter.finish();
};

test("raw tags in title, alt and escaped labels stay descriptor text at every prefix", () => {
  const fragments=extractDiagram(source);
  assert.equal(fragments.filter(fragment=>fragment.kind==="diagram").length,1);
  const diagram=fragments.find(fragment=>fragment.kind==="diagram")!;
  assert.ok(diagram.kind==="diagram"&&diagram.closed&&validateSpec(diagram.json).ok);
  assert.equal(projectDiagramMessage(source).displayText,"BeforeAfter");
  for(let at=0;at<=source.length;at++){
    const preview=extractDiagram(source.slice(0,at)).filter(fragment=>fragment.kind==="text").map(fragment=>fragment.text).join("");
    assert.ok(!preview.includes("schemaVersion")&&!preview.includes('"role"'));
  }
});

test("streaming tags are recognized outside descriptor strings for every chunk size", () => {
  for(let size=1;size<=source.length;size++){
    const output=filtered(source,size),message=projectDiagramMessage(output);
    assert.equal(message.displayText,"BeforeAfter");
    assert.equal(message.diagrams?.[0].spec?.title,spec.title);
    assert.equal(message.diagrams?.[0].spec?.alt,spec.alt);
    assert.ok(output.includes("\\u003c/diagram>"));
    assert.equal((output.match(/<diagram>/g)||[]).length,1);
    assert.equal((output.match(/<\/diagram>/g)||[]).length,1);
  }
});

test("nested escaped and Unicode tags preserve valid structured JSON and descriptor text", () => {
  const ordinary=JSON.stringify({verdict:source,next:"Next"});
  for(const raw of [ordinary,ordinary.replaceAll('\\"','\\u0022')]){
    for(let size=1;size<=raw.length;size++){
      const value=JSON.parse(filtered(raw,size));
      assert.equal(value.next,"Next");
      const message=projectDiagramMessage(value.verdict);
      assert.equal(message.displayText,"BeforeAfter");
      assert.equal(message.diagrams?.[0].spec?.alt,spec.alt);
    }
  }
});

test("persisted accepted and rejected markers cannot reintroduce tag delimiters in text fields", () => {
  const accepted=projectDiagramMessage(source);
  const rejected=projectDiagramMessage(`Before<diagram>${JSON.stringify({...spec,schemaVersion:9})}</diagram>After`);
  for(const message of [accepted,rejected]){
    const restored=restoreDiagramMarkers(message.displayText,message.diagrams);
    assert.equal((restored.match(/<diagram>/g)||[]).length,1);
    assert.equal((restored.match(/<\/diagram>/g)||[]).length,1);
    assert.deepEqual(projectDiagramMessage(restored),message);
  }
});

test("unclosed descriptor strings never release a raw JSON suffix", () => {
  for(const raw of [
    'Before<diagram>{"alt":"unfinished </diagram>After',
    'Before<diagram>{"alt":"unfinished \\" </diagram>After',
    'Before<diagram>{"alt":"unfinished <diagram>After',
  ]){
    assert.equal(projectDiagramMessage(raw).displayText,"Before");
    for(let size=1;size<=raw.length;size++)assert.equal(projectDiagramMessage(filtered(raw,size)).displayText,"Before");
  }
});

test("overflow inside a quoted label still consumes inner tags until the real boundary", () => {
  const raw=`Before<diagram>${JSON.stringify({...spec,alt:"x".repeat(33_000)+"</diagram>"})}</diagram>After`;
  for(const size of [1,2,7,29,raw.length])assert.equal(projectDiagramMessage(filtered(raw,size)).displayText,"BeforeAfter");
  assert.equal(projectDiagramMessage(sanitizeDiagramReply(raw)).displayText,"BeforeAfter");
});

test("malformed nested descriptors stop at the outer string boundary and retain metadata", () => {
  for(const text of [
    'Before<diagram>{"alt":"unfinished </diagram>After',
    'Before<diagram>{"alt":"Failure alternative","schemaVersion":9}',
    'Before<diagram>not-json',
    'Before<diagram>'+" ".repeat(33_000),
  ]){
    const ordinary=JSON.stringify({verdict:text,next:"Next",annotations:[{comment:"Metadata"}]});
    for(const raw of [ordinary,ordinary.replaceAll('\\"','\\u0022')]){
      for(const size of [1,2,7,29,raw.length]){
        const value=JSON.parse(filtered(raw,size));
        assert.equal(value.next,"Next");
        assert.deepEqual(value.annotations,[{comment:"Metadata"}]);
        assert.equal(projectDiagramMessage(value.verdict).displayText,"Before");
        assert.ok(!projectDiagramMessage(value.verdict).displayText.includes("schemaVersion"));
      }
    }
  }
});

test("scalar and prefixed malformed descriptor strings hide quoted delimiters at every size", () => {
  for(const descriptor of [
    JSON.stringify('literal </diagram> suffix {"schemaVersion":1}'),
    'not-json "literal </diagram> suffix {\\"schemaVersion\\":1}"',
    JSON.stringify(['literal </diagram> suffix {"schemaVersion":1}']),
  ]){
    const raw=`Before<diagram>${descriptor}</diagram>After`;
    assert.equal(projectDiagramMessage(raw).displayText,"BeforeAfter");
    for(let size=1;size<=raw.length;size++){
      assert.equal(projectDiagramMessage(filtered(raw,size)).displayText,"BeforeAfter");
      const nested=JSON.stringify({verdict:raw,next:"Next"});
      const value=JSON.parse(filtered(nested,size));
      assert.equal(value.next,"Next");
      assert.equal(projectDiagramMessage(value.verdict).displayText,"BeforeAfter");
    }
  }
});

test("malformed quoted prefixes stay conservative when their strings never close", () => {
  for(const descriptor of ['"literal </diagram> suffix {"schemaVersion":1}', 'not-json "literal </diagram> suffix']){
    const raw=`Before<diagram>${descriptor}`;
    for(let size=1;size<=raw.length;size++){
      assert.equal(projectDiagramMessage(filtered(raw,size)).displayText,"Before");
      const value=JSON.parse(filtered(JSON.stringify({verdict:raw,next:"Next"}),size));
      assert.equal(value.next,"Next");
      assert.equal(projectDiagramMessage(value.verdict).displayText,"Before");
    }
  }
});

test("ordinary prose quotes, escapes and incomplete non-marker words remain unchanged", () => {
  for(const raw of ['A "quoted" sentence.', 'An unmatched "quote and a \\ path.', 'Text <diagrammatic> follows.', String.raw`Text \\u003cdiagram> follows.`]){
    for(let size=1;size<=raw.length;size++)assert.equal(filtered(raw,size),raw);
  }
});
