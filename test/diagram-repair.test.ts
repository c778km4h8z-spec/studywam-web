import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { meaningfulDiagramAlt } from "../shared/diagramAlt.ts";
import { diagramProviderStream, projectDiagramMessage, sanitizeDiagramReply, sanitizeDiagramReplyAsync, type DiagramRepair, type DiagramRepairRequest } from "../shared/diagramMessage.ts";

const invalid = '{"schemaVersion":1,"type":"number_line","title":"x","alt":"x","range":[0,10]}';
const flow = { schemaVersion: 1, type: "flow", title: "Oxidation", alt: "Compare the two states", steps: [{ label: "Start" }, { label: "Finish", note: "x=1" }] };
const raw = `Before<diagram>${invalid}</diagram>After`;
const quiet = () => {};
async function stream(text: string, size: number, repair: DiagramRepair) {
  async function* source() { for (let i = 0; i < text.length; i += size) yield { text: text.slice(i, i + size), custom: true }; }
  let output = "";
  for await (const delta of diagramProviderStream(source(), {}, quiet, { repair })) output += delta.text || "";
  return output;
}

test("the exact empty number line is repaired once with validation errors and surrounding prose", async () => {
  const requests: DiagramRepairRequest[] = [];
  const output = await sanitizeDiagramReplyAsync(raw, {}, quiet, { repair: async request => { requests.push(request); return `<diagram>${JSON.stringify(flow)}</diagram>`; } });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].json, invalid);
  assert.deepEqual(requests[0].errors, ["number_line:empty"]);
  assert.equal(requests[0].before, "Before");
  assert.equal(requests[0].after, "After");
  assert.equal(requests[0].signal.aborted, false);
  const message = projectDiagramMessage(output);
  assert.equal(message.displayText, "BeforeAfter");
  assert.equal(message.diagrams?.[0].at, 6);
  assert.equal(message.diagrams?.[0].spec?.type, "flow");
});

test("repair accepts JSON and fences and revalidates the original forbid context", async () => {
  for (const repaired of [JSON.stringify(flow), `\`\`\`json\n${JSON.stringify(flow)}\n\`\`\``, `\`\`\`json\n<diagram>${JSON.stringify(flow)}</diagram>\n\`\`\``]) {
    const output = await sanitizeDiagramReplyAsync(raw, { forbid: ["x=1"] }, quiet, { repair: async () => repaired });
    const spec = projectDiagramMessage(output).diagrams?.[0].spec;
    assert.ok(spec?.type === "flow");
    assert.equal(spec.steps[1].note, "");
  }
});

test("repair failure, invalid replies, timeout and cancellation only emit an empty-alt sentinel", async () => {
  for (const repair of [async () => { throw new Error("provider unavailable"); }, async () => invalid, async () => `Bad<diagram>${JSON.stringify(flow)}</diagram>`]) {
    const output = await sanitizeDiagramReplyAsync(raw, {}, quiet, { repair });
    assert.deepEqual(projectDiagramMessage(output).diagrams, [{ at: 6, rejected: true, alt: "" }]);
    assert.equal(output.includes("number_line"), false);
  }
  let signal: AbortSignal | undefined;
  const pending: DiagramRepair = async request => { signal = request.signal; return new Promise(() => {}); };
  const output = await sanitizeDiagramReplyAsync(raw, {}, quiet, { repair: pending, repairTimeoutMs: 2 });
  assert.equal(signal?.aborted, true);
  assert.deepEqual(projectDiagramMessage(output).diagrams, [{ at: 6, rejected: true, alt: "" }]);
  const controller = new AbortController();
  const cancel = sanitizeDiagramReplyAsync(raw, {}, quiet, { repair: pending, signal: controller.signal });
  controller.abort();
  assert.deepEqual(projectDiagramMessage(await cancel).diagrams, [{ at: 6, rejected: true, alt: "" }]);
});

test("durable rejected sentinels never trigger another repair and no injection preserves synchronous output", async () => {
  const rejected = sanitizeDiagramReply(raw);
  let calls = 0;
  assert.equal(await sanitizeDiagramReplyAsync(rejected, {}, quiet, { repair: async () => { calls++; return JSON.stringify(flow); } }), rejected);
  assert.equal(calls, 0);
  assert.equal(await sanitizeDiagramReplyAsync(raw), rejected);
  assert.equal(await stream(raw, 1, async () => { calls++; return JSON.stringify(flow); }), await sanitizeDiagramReplyAsync(raw, {}, quiet, { repair: async () => JSON.stringify(flow) }));
  assert.equal(calls, 1);
});

test("stream repairs at the original position at every split size without releasing invalid JSON", async () => {
  for (let size = 1; size <= raw.length; size++) {
    let calls = 0;
    const output = await stream(raw, size, async () => { calls++; return JSON.stringify(flow); });
    assert.equal(calls, 1);
    assert.equal(projectDiagramMessage(output).displayText, "BeforeAfter");
    assert.equal(projectDiagramMessage(output).diagrams?.[0].at, 6);
    assert.equal(projectDiagramMessage(output).diagrams?.[0].spec?.type, "flow");
    assert.equal(output.includes("number_line"), false);
  }
});

test("async repair retains nested outer encoding, Unicode delimiters and following metadata", async () => {
  const nested = JSON.stringify({ verdict: raw, next: "Next", annotations: [{ comment: "Metadata" }] });
  const unicode = (marker: string) => [...marker].map(char => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
  for (const text of [nested, nested.replaceAll('\\"', '\\u0022'), nested.replace("<diagram>", unicode("<diagram>")).replace("</diagram>", unicode("</diagram>"))]) {
    for (const size of [1, 2, 7, 29, text.length]) {
      let calls = 0;
      const output = JSON.parse(await stream(text, size, async request => { calls++; assert.equal(request.json, invalid); return JSON.stringify(flow); }));
      assert.equal(calls, 1);
      assert.equal(output.next, "Next");
      assert.deepEqual(output.annotations, [{ comment: "Metadata" }]);
      const projected = projectDiagramMessage(output.verdict);
      assert.equal(projected.displayText, "BeforeAfter");
      assert.equal(projected.diagrams?.[0].spec?.type, "flow");
    }
    assert.equal(JSON.parse(await sanitizeDiagramReplyAsync(text, {}, quiet, { repair: async () => JSON.stringify(flow) })).next, "Next");
  }
});

test("pending streaming repair prevents following prose from overtaking the diagram", async () => {
  let complete: ((value: string) => void) | undefined;
  async function* source() { yield { text: "Before<diagram>" }; yield { text: `${invalid}</diagram>After` }; }
  const iterator = diagramProviderStream(source(), {}, quiet, { repair: () => new Promise(resolve => { complete = resolve; }) });
  assert.equal((await iterator.next()).value?.text, "Before<diagram>");
  let settled = false;
  const second = iterator.next().then(value => { settled = true; return value; });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(settled, false);
  complete!(JSON.stringify(flow));
  const next = await second;
  assert.ok(next.value?.text?.endsWith("</diagram>After"));
  assert.ok(next.value?.text?.includes('"type":"flow"'));
  await iterator.next();
});

test("meaningless alts are suppressed in projection, stream fallback and the failed frontend card", () => {
  for (const value of ["x", "alt", "图", "示意图", "a b c", "xxxx", "-----", "  x  ", "短描述"]) {
    assert.equal(meaningfulDiagramAlt(value), "", value);
    const reply = `<diagram>${JSON.stringify({ ...flow, schemaVersion: 9, alt: value })}</diagram>`;
    assert.equal(projectDiagramMessage(reply).diagrams?.[0].alt, "");
    assert.equal(projectDiagramMessage(sanitizeDiagramReply(reply)).diagrams?.[0].alt, "");
  }
  for (const value of ["A straight line", "A line", "  电子沿着能级依次填入  "]) assert.equal(meaningfulDiagramAlt(value), value);
  const source = readFileSync(new URL("../src/ui/DiagramCard.tsx", import.meta.url), "utf8");
  assert.match(source, /const failedAlt = meaningfulDiagramAlt\(result\?\.alt\)/);
  assert.match(source, /failedAlt \? copy\.failedWithAlt : copy\.failed/);
  assert.match(source, /failedAlt && <p>\{failedAlt\}<\/p>/);
  assert.doesNotMatch(source, /result\?\.alt \? copy\.failedWithAlt/);
});
