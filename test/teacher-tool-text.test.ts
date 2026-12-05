import test from "node:test";
import assert from "node:assert/strict";
import { createTeacherToolText, parseChoiceArguments, sanitizeTeacherToolText } from "../shared/teacherToolText.ts";
import { createStudyAnswerText, visibleStudyAnswer } from "../shared/studyAnswerText.ts";
import { createChoiceToolSession } from "../cloudflare/api/studentPlan/choiceTool.ts";
import { streamWithStudyTools } from "../cloudflare/api/ai/studyTools.ts";
import { composeToolSessions, type ProviderDelta, type ToolSession } from "../cloudflare/api/ai/toolLoop.ts";
import { TEACHER_TOOL_KIND_BY_NAME, type TeacherChoices } from "../shared/teacherTools.ts";
import { collectStudyStream } from "../shared/collectStudyStream.ts";
import { canonicalSession, validateConversation } from "../shared/conversationCloud.ts";

const json = '{"options":[{"label":"往回一点，重讲电子排布"},{"label":"往前推，讲可变氧化态"},{"label":"先讲为什么要用氧化态"}]}';
const exact = `<present_choices"> ${json} </present_choices>`;
const before = "先看电子排布。", after = "继续正文。";
async function collect<T>(source: AsyncIterable<T>) { const events: T[] = []; for await (const event of source) events.push(event); return events; }
function splitAt(text: string, cuts: number[]) { let at = 0; return [...cuts, text.length].map(end => { const part = text.slice(at, end); at = end; return part; }); }
function partitions(text: string) {
  const cases = [[text], [...text], ...Array.from({ length: text.length + 1 }, (_, at) => splitAt(text, [at]))];
  let seed = 1387;
  for (let i = 0; i < 20; i++) { const cuts: number[] = []; for (let at = 0; at < text.length;) { seed = (seed * 1664525 + 1013904223) >>> 0; at = Math.min(text.length, at + 1 + seed % 17); cuts.push(at); } cases.push(splitAt(text, cuts)); }
  return cases;
}

test("the screenshot's malformed choices block never leaks at any split, including literal escaped quote", () => {
  for (const tag of [exact, exact.replace('choices"', 'choices\\"')]) {
    const text = before + tag + after;
    for (const chunks of partitions(text)) {
      const calls: string[] = [];
      const filter = createTeacherToolText({ onCall: call => { calls.push(call.arguments); } });
      const projection = createStudyAnswerText();
      let visible = "", projected = "";
      for (const chunk of chunks) {
        visible += filter.push(chunk); projected += projection.push(chunk);
        assert.doesNotMatch(visible + projected, /present_choices|<|options/);
      }
      visible += filter.finish(); projected += projection.finish();
      assert.equal(visible, before + after); assert.equal(projected, before + after);
      assert.equal(calls.length, 1); assert.deepEqual(parseChoiceArguments(calls[0]), JSON.parse(json));
    }
    assert.equal(visibleStudyAnswer(text), before + after, "stored legacy replies use the same projection");
  }
});

test("malformed known tags, fullwidth punctuation, wrappers, self closing and missing closures are hidden", () => {
  for (const [open, close] of [
    ['< present_choices >', '</ present_choices >'], ['<present_choices name="x">', '</present_choices >'],
    ['＜ｐｒｅｓｅｎｔ＿ｃｈｏｉｃｅｓ＂＞', '＜／ｐｒｅｓｅｎｔ＿ｃｈｏｉｃｅｓ＞'],
    ['<present_choices />', ''], ['<present_choices">', ''],
    ['<invoke name="present_choices">', '</invoke>'], ['<function_calls>', '</function_calls>'],
    ['<｜DSML｜function_calls><｜DSML｜invoke name="present_choices">', '</｜DSML｜invoke></｜DSML｜function_calls>'],
  ]) {
    const text = before + open + (open.endsWith('/>') ? '' : json) + close;
    for (const chunks of [Array.from(text), [text]]) {
      const filter = createTeacherToolText(); let result = "";
      for (const chunk of chunks) result += filter.push(chunk);
      assert.equal(result + filter.finish(), before, open);
    }
  }
  for (const name of [...Object.keys(TEACHER_TOOL_KIND_BY_NAME), "check_homework", "memory_update", "web_search", "profile_update", "task_add"]) {
    assert.equal(sanitizeTeacherToolText(`a< ${name} name="x">{"private":"x"}</ ${name} >b`), "ab", name);
  }
  assert.equal(sanitizeTeacherToolText("x < 2 and <invokeX>ordinary</invokeX> < n"), "x < 2 and <invokeX>ordinary</invokeX> < n");
});

test("text choices use the existing event, metadata, stop and cumulative usage path at every split", async () => {
  const text = before + exact + after;
  for (const chunks of partitions(text)) {
    let passes = 0;
    async function* stream(): AsyncGenerator<ProviderDelta> { passes++; for (const chunk of chunks) yield { text: chunk }; yield { usage: { prompt_tokens: 7, completion_tokens: 13 }, finishReason: "stop" }; }
    const events = await collect(streamWithStudyTools({ stream, messages: [], system: "fixed", options: {}, search: createChoiceToolSession(), log: () => {} }));
    assert.equal(passes, 1);
    assert.equal(events.map(event => event.text || "").join(""), before);
    assert.deepEqual(events.filter(event => event.choices).map(event => event.choices), [JSON.parse(json)]);
    assert.equal(events.at(-1)?.finishReason, "stop");
    assert.equal(events.at(-1)?.usage?.completion_tokens, 13);
    assert.equal(events.some(event => event.teacherTool), false);
  }
});

test("fenced arguments are accepted, bad arguments are silent and audited without content", async () => {
  const logs: unknown[][] = []; const original = console.info; console.info = (...args) => { logs.push(args); };
  try {
    for (const body of ["private invalid payload", '{"options":[{"label":"only one"}]}']) {
      async function* stream() { yield { text: before + `<present_choices">${body}</present_choices>` + after, finishReason: "stop" }; }
      const events = await collect(streamWithStudyTools({ stream, messages: [], system: "", options: {}, search: createChoiceToolSession(), log: () => {} }));
      assert.equal(events.map(event => event.text || "").join(""), before + after);
      assert.equal(events.some(event => event.choices), false);
    }
    assert.equal(logs.length, 2); assert.doesNotMatch(JSON.stringify(logs), /private|payload|label|only one/);
    assert.deepEqual(parseChoiceArguments(` \n\`\`\`json\n${json}\n\`\`\` `), JSON.parse(json));
  } finally { console.info = original; }
});

test("mixed textual and actual calls produce one card and no following side effect", async () => {
  let writes = 0;
  const sideEffect: ToolSession = { definitions: [{ type: "function", function: { name: "task_add" } }], execute: async () => { writes++; return { forModel: { ok: true } }; } };
  async function* stream(): AsyncGenerator<ProviderDelta> {
    yield { text: before + exact + exact };
    yield { toolCalls: [{ index: 0, function: { name: "present_choices", arguments: json } }, { index: 1, function: { name: "task_add", arguments: "{}" } }], finishReason: "tool_calls" };
  }
  const events = await collect(streamWithStudyTools({ stream, messages: [], system: "", options: {}, search: composeToolSessions(createChoiceToolSession(), sideEffect), log: () => {} }));
  assert.equal(events.filter(event => event.choices).length, 1); assert.equal(writes, 0);
});

test("nonstream collection routes recovered choices to normal storage metadata and cloud whitelist", async () => {
  async function* stream() { yield { text: before + exact }; yield { finishReason: "stop" }; }
  let choices: TeacherChoices | undefined;
  const result = await collectStudyStream(streamWithStudyTools({ stream, messages: [], system: "", options: {}, search: createChoiceToolSession(), log: () => {} }), () => {}, undefined, undefined, undefined, event => { if (event.choices) choices = event.choices; });
  assert.deepEqual(choices, JSON.parse(json));
  assert.equal(result.content[0].text, before);
  const canonical = canonicalSession({ id: "s", messages: [{ id: "a", role: "assistant", displayText: before, apiContent: before, choices }] });
  validateConversation({ schemaVersion: 1, imageMode: "text", session: canonical, assets: [] });
  assert.deepEqual(canonical.messages[0].choices, JSON.parse(json));
});
