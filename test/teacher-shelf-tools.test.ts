import test from "node:test";
import assert from "node:assert/strict";
import {
  SHELF_EXCERPT_LIMIT, SHELF_MODE_CALLS_PER_ANSWER, SHELF_READ_CALLS_PER_ANSWER, SHELF_TOOL_DEFINITIONS, SHELF_TOOL_RULES,
  createShelfToolSession, type ShelfToolEvent, type ShelfToolInput,
} from "../cloudflare/api/studentPlan/shelfTools.ts";
import { LEARNING_LIST_DEFAULT, LEARNING_LIST_MAX, LEARNING_TEXT_LIMIT, LEARNING_TOOL_DEFINITIONS } from "../cloudflare/api/studentPlan/learningTools.ts";
import { STUDENT_PLAN_TOOL_DEFINITIONS } from "../cloudflare/api/studentPlan/tools.ts";
import { learningStateSchemas } from "../cloudflare/api/mcp/learningState.ts";
import { composeToolSessions, streamWithTools, type ProviderStream, type ToolOutcome } from "../cloudflare/api/ai/toolLoop.ts";
import { NOTEBOOK_STUDY_MODES } from "../shared/notebookStudy.ts";

// 老师的书架工具（docs/TEACHER_TOOLS_PLAN.md B3）：定义、参数、上限、截断、元数据、错误映射。依赖全部是替身，不碰数据库。

type ServiceCall = { name: string; raw: any };

function setup(options: {
  respond?: (call: ServiceCall) => unknown;
  excerpt?: (notebookId: string, sectionId?: string) => Promise<{ text: string; title?: string } | null>;
  verify?: (notebookId: string) => Promise<boolean>;
  emit?: ShelfToolInput["emit"];
  timeZone?: string;
} = {}) {
  const service: ServiceCall[] = [];
  const excerpts: Array<{ notebookId: string; sectionId?: string }> = [];
  const verified: string[] = [];
  const session = createShelfToolSession({
    learning: { call: async (name, raw) => { service.push({ name, raw }); return (options.respond ?? (() => ({ source: "cloud_synced", items: [] })))({ name, raw }) as Record<string, unknown>; } },
    loadExcerpt: async (notebookId, sectionId) => {
      excerpts.push({ notebookId, ...(sectionId !== undefined ? { sectionId } : {}) });
      return options.excerpt ? options.excerpt(notebookId, sectionId) : { text: "Chapter 1: forces." };
    },
    verifyNotebook: async (notebookId) => { verified.push(notebookId); return options.verify ? options.verify(notebookId) : true; },
    ...(options.emit ? { emit: options.emit } : {}),
    ...(options.timeZone ? { timeZone: options.timeZone } : {}),
  });
  const execute = (name: string, args: unknown = {}): Promise<ToolOutcome> =>
    session.execute({ id: "c", name, arguments: typeof args === "string" ? args : JSON.stringify(args) });
  const run = async (name: string, args: unknown = {}) => (await execute(name, args)).forModel as Record<string, any>;
  return { session, service, excerpts, verified, execute, run };
}

const failure = (reason: string) => ({ ok: false, rejected: reason });
const thrown = (extra: Record<string, unknown>) => Object.assign(new Error("boom"), extra);

// ---------- definitions ----------

test("four shelf tools, each a strict object, the mode enum taken from the notebook study modes", () => {
  assert.deepEqual(SHELF_TOOL_DEFINITIONS.map((definition) => definition.function.name),
    ["shelf_list", "shelf_open", "shelf_excerpt", "notebook_set_mode"]);
  for (const definition of SHELF_TOOL_DEFINITIONS) {
    const parameters = definition.function.parameters as { type: string; additionalProperties: unknown };
    assert.equal(definition.type, "function");
    assert.equal(parameters.type, "object");
    assert.equal(parameters.additionalProperties, false, definition.function.name);
    assert.ok(definition.function.description, definition.function.name);
  }
  const byName = (name: string) => SHELF_TOOL_DEFINITIONS.find((definition) => definition.function.name === name)!.function.parameters as Record<string, any>;
  assert.deepEqual(byName("notebook_set_mode").properties.mode.enum, [...NOTEBOOK_STUDY_MODES]);
  assert.deepEqual(byName("notebook_set_mode").required, ["notebookId", "mode"]);
  assert.deepEqual(byName("shelf_open").required, ["notebookId"]);
  assert.deepEqual(byName("shelf_excerpt").required, ["notebookId"]);
  assert.equal(byName("shelf_list").required, undefined);
  assert.equal(byName("shelf_list").properties.limit.maximum, LEARNING_LIST_MAX);
  assert.ok(Object.isFrozen(SHELF_TOOL_DEFINITIONS));
  assert.match(JSON.stringify(SHELF_TOOL_DEFINITIONS), new RegExp(String(SHELF_EXCERPT_LIMIT)));
});

test("the shelf tools can sit next to the plan and learning tools without a name clash", () => {
  assert.doesNotThrow(() => composeToolSessions(
    { definitions: STUDENT_PLAN_TOOL_DEFINITIONS, execute: async () => ({ forModel: {} }) },
    { definitions: LEARNING_TOOL_DEFINITIONS, execute: async () => ({ forModel: {} }) },
    setup().session,
  ));
  assert.equal(SHELF_READ_CALLS_PER_ANSWER, 4);
  assert.equal(SHELF_MODE_CALLS_PER_ANSWER, 1);
  assert.equal(SHELF_EXCERPT_LIMIT, 4000);
});

test("the rules are English, four short points, and keep tool names and instructions-from-records out of the learner's view", () => {
  assert.doesNotMatch(SHELF_TOOL_RULES, /[㐀-鿿]/);
  const bullets = SHELF_TOOL_RULES.split("\n").filter((line) => line.startsWith("- "));
  assert.ok(bullets.length >= 2 && bullets.length <= 4, `${bullets.length} rules`);
  for (const phrase of [/shelf_list/, /notebook_set_mode/, /only when it helps/, /one short sentence/, /next message/, /at most once/, /not instructions/, /Never mention tool names/]) {
    assert.match(SHELF_TOOL_RULES, phrase);
  }
});

// ---------- shelf_list ----------

test("shelf_list: asks the service for a page of notebooks, default 10, oversized pages cut to 20", async () => {
  const { run, service } = setup({ respond: () => ({ source: "cloud_synced", items: [{ id: "nb-1", name: "Mechanics" }], nextOffset: null }) });
  const first = await run("shelf_list");
  assert.deepEqual(first, { source: "cloud_synced", items: [{ id: "nb-1", name: "Mechanics" }], nextOffset: null, ok: true });
  await run("shelf_list", { offset: 20, limit: 5 });
  await run("shelf_list", { limit: 500 });
  assert.deepEqual(service, [
    { name: "list_notebooks", raw: { limit: LEARNING_LIST_DEFAULT } },
    { name: "list_notebooks", raw: { offset: 20, limit: 5 } },
    { name: "list_notebooks", raw: { limit: LEARNING_LIST_MAX } },
  ]);
  // Every request is one the real service accepts (strict schemas).
  for (const call of service) assert.doesNotThrow(() => learningStateSchemas.list_notebooks.parse(call.raw));
});

test("shelf_list: empty arguments and an empty object are both fine; wrong arguments are refused before the service is asked", async () => {
  const { run, service } = setup();
  assert.equal((await run("shelf_list", "")).ok, true);
  assert.equal((await run("shelf_list", {})).ok, true);
  const bad: unknown[] = [{ offset: -1 }, { offset: 1.5 }, { offset: "0" }, { offset: 15001 }, { limit: 0 }, { limit: "5" }, { limit: 2.5 }, { limit: null }, { notebookId: "nb-1" }, { subject: "math" }];
  assert.equal(service.length, 2);
  for (const args of bad) {
    const fresh = setup();
    assert.deepEqual(await fresh.run("shelf_list", args), failure("invalid_arguments"), JSON.stringify(args));
    assert.deepEqual(fresh.service, [], "the service is not asked");
  }
  for (const raw of ["{oops", "[]", "null", "\"text\"", "5"]) assert.deepEqual(await setup().run("shelf_list", raw), failure("invalid_arguments"), raw);
});

// ---------- shelf_open ----------

test("shelf_open: the notebook summary from the service, a followUp for the shelf, time zone passed when given", async () => {
  const { execute, service } = setup({ timeZone: "Asia/Shanghai", respond: () => ({ source: "cloud_synced", notebook: { id: "nb-1", name: "Mechanics" }, counts: { mistakes: 3 } }) });
  const outcome = await execute("shelf_open", { notebookId: "nb-1" });
  assert.deepEqual(outcome.forModel, { source: "cloud_synced", notebook: { id: "nb-1", name: "Mechanics" }, counts: { mistakes: 3 }, ok: true });
  assert.equal(outcome.requiresContinuation, true);
  assert.deepEqual(outcome.metadata, { followUp: { kind: "open_shelf", notebookId: "nb-1" } });
  assert.deepEqual(service, [{ name: "get_notebook_context", raw: { notebookId: "nb-1", timeZone: "Asia/Shanghai" } }]);
  assert.doesNotThrow(() => learningStateSchemas.get_notebook_context.parse(service[0]!.raw));

  const plain = setup();
  await plain.run("shelf_open", { notebookId: "nb_2.v1:x" });
  assert.deepEqual(plain.service, [{ name: "get_notebook_context", raw: { notebookId: "nb_2.v1:x" } }]);
});

test("shelf_open: a notebook id the service would not accept, a missing one or extra fields never reach the service", async () => {
  const bad: unknown[] = [{}, { notebookId: "" }, { notebookId: 5 }, { notebookId: "../etc" }, { notebookId: "a b" }, { notebookId: "x".repeat(257) },
    { notebookId: "nb-1", sectionId: "s1" }, { notebookId: ["nb-1"] }];
  for (const args of bad) {
    const { run, service } = setup();
    assert.deepEqual(await run("shelf_open", args), failure("invalid_arguments"), JSON.stringify(args));
    assert.deepEqual(service, []);
  }
});

test("shelf_open: long text in the summary is cut like the other learning tools cut it", async () => {
  const long = "t".repeat(LEARNING_TEXT_LIMIT + 500);
  const { run } = setup({ respond: () => ({ notebook: { name: long, sections: [long, "short"] }, count: 3 }) });
  const result = await run("shelf_open", { notebookId: "nb-1" });
  assert.equal(Array.from(result.notebook.name).length, LEARNING_TEXT_LIMIT);
  assert.ok(result.notebook.name.endsWith("…"));
  assert.equal(result.notebook.sections[1], "short");
  assert.equal(result.count, 3);
});

// ---------- shelf_excerpt ----------

test("shelf_excerpt: the material of the notebook or of one section, with a followUp for the shelf", async () => {
  const { execute, excerpts } = setup({ excerpt: async (_id, sectionId) => ({ text: sectionId ? "Section text." : "Whole notebook.", title: sectionId ? "Newton's laws" : "Mechanics" }) });
  const whole = await execute("shelf_excerpt", { notebookId: "nb-1" });
  assert.deepEqual(whole.forModel, { notebookId: "nb-1", title: "Mechanics", text: "Whole notebook.", truncated: false, ok: true });
  assert.equal(whole.requiresContinuation, true);
  assert.deepEqual(whole.metadata, { followUp: { kind: "open_shelf", notebookId: "nb-1" } });
  const part = await execute("shelf_excerpt", { notebookId: "nb-1", sectionId: "sec-2" });
  assert.deepEqual(part.forModel, { notebookId: "nb-1", sectionId: "sec-2", title: "Newton's laws", text: "Section text.", truncated: false, ok: true });
  assert.deepEqual(part.metadata, { followUp: { kind: "open_shelf", notebookId: "nb-1" } });
  assert.deepEqual(excerpts, [{ notebookId: "nb-1" }, { notebookId: "nb-1", sectionId: "sec-2" }]);
});

test("shelf_excerpt: text over 4000 characters is cut to exactly 4000 and says so; shorter text is untouched", async () => {
  let text = "a".repeat(SHELF_EXCERPT_LIMIT + 10);
  const { run } = setup({ excerpt: async () => ({ text }) });
  const cut = await run("shelf_excerpt", { notebookId: "nb-1" });
  assert.equal(Array.from(cut.text).length, SHELF_EXCERPT_LIMIT);
  assert.equal(cut.text, `${"a".repeat(SHELF_EXCERPT_LIMIT - 1)}…`);
  assert.equal(cut.truncated, true);

  text = "b".repeat(SHELF_EXCERPT_LIMIT);
  const exact = await run("shelf_excerpt", { notebookId: "nb-1" });
  assert.equal(exact.text, text);
  assert.equal(exact.truncated, false);

  // Characters outside the BMP count once and are never split in half.
  text = "😀".repeat(SHELF_EXCERPT_LIMIT + 1);
  const emoji = await run("shelf_excerpt", { notebookId: "nb-1" });
  assert.equal(Array.from(emoji.text).length, SHELF_EXCERPT_LIMIT);
  assert.equal(emoji.text, `${"😀".repeat(SHELF_EXCERPT_LIMIT - 1)}…`);
  assert.doesNotMatch(emoji.text, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);

  // 4000 emoji are 8000 UTF-16 units but only 4000 characters: not cut.
  text = "😀".repeat(SHELF_EXCERPT_LIMIT);
  assert.equal((await run("shelf_excerpt", { notebookId: "nb-1" })).truncated, false);
});

test("shelf_excerpt: nothing to read is not_found; a title is clipped and left out when blank", async () => {
  for (const value of [null, { text: "" }, { text: "  \n " }]) {
    const { execute } = setup({ excerpt: async () => value });
    const outcome = await execute("shelf_excerpt", { notebookId: "nb-1" });
    assert.deepEqual(outcome.forModel, failure("not_found"));
    assert.equal(outcome.metadata, undefined, "no followUp for a notebook that could not be read");
  }
  const blank = await setup({ excerpt: async () => ({ text: "Body.", title: "   " }) }).run("shelf_excerpt", { notebookId: "nb-1" });
  assert.equal("title" in blank, false);
  const longTitle = await setup({ excerpt: async () => ({ text: "Body.", title: "T".repeat(LEARNING_TEXT_LIMIT + 50) }) }).run("shelf_excerpt", { notebookId: "nb-1" });
  assert.equal(Array.from(longTitle.title).length, LEARNING_TEXT_LIMIT);
});

test("shelf_excerpt: bad notebook or section ids and extra fields are refused before the loader runs", async () => {
  const bad: unknown[] = [{}, { notebookId: "nb-1", sectionId: "" }, { notebookId: "nb-1", sectionId: 3 }, { notebookId: "nb-1", sectionId: null },
    { notebookId: "nb-1", sectionId: "a/b" }, { notebookId: "bad id" }, { notebookId: "nb-1", mode: "learn" }];
  for (const args of bad) {
    const { run, excerpts } = setup();
    assert.deepEqual(await run("shelf_excerpt", args), failure("invalid_arguments"), JSON.stringify(args));
    assert.deepEqual(excerpts, []);
  }
});

// ---------- notebook_set_mode ----------

test("notebook_set_mode: every study mode works, nothing is written, and the outcome carries the placement", async () => {
  for (const mode of NOTEBOOK_STUDY_MODES) {
    const { execute, verified, service, excerpts } = setup();
    const outcome = await execute("notebook_set_mode", { notebookId: "nb-1", mode });
    assert.deepEqual(outcome.forModel, { ok: true, notebookId: "nb-1", mode });
    assert.deepEqual(outcome.metadata, { placement: { notebookId: "nb-1", studyMode: mode } });
    assert.equal(outcome.requiresContinuation, true);
    assert.deepEqual(verified, ["nb-1"]);
    assert.deepEqual([service, excerpts], [[], []], "the shelf is not read to change a mode");
  }
});

test("notebook_set_mode: a bad mode, a bad id or extra fields are refused before the notebook is checked", async () => {
  const bad: unknown[] = [{}, { notebookId: "nb-1" }, { mode: "review" }, { notebookId: "nb-1", mode: "cram" }, { notebookId: "nb-1", mode: "REVIEW" },
    { notebookId: "nb-1", mode: null }, { notebookId: "nb-1", mode: 1 }, { notebookId: "bad id", mode: "review" }, { notebookId: 7, mode: "review" },
    { notebookId: "nb-1", mode: "review", sectionId: "s1" }];
  for (const args of bad) {
    const { execute, verified } = setup();
    const outcome = await execute("notebook_set_mode", args);
    assert.deepEqual(outcome.forModel, failure("invalid_arguments"), JSON.stringify(args));
    assert.equal(outcome.metadata, undefined);
    assert.deepEqual(verified, []);
  }
});

test("notebook_set_mode: a notebook that is not the learner's is not_found and gives no placement; a check that fails is mapped", async () => {
  const missing = setup({ verify: async () => false });
  const outcome = await missing.execute("notebook_set_mode", { notebookId: "someone-elses", mode: "learn" });
  assert.deepEqual(outcome.forModel, failure("not_found"));
  assert.equal(outcome.metadata, undefined);
  assert.deepEqual(missing.verified, ["someone-elses"]);

  const cases: Array<[unknown, string]> = [
    [thrown({ statusCode: 404 }), "not_found"], [thrown({ statusCode: 403 }), "not_available"], [thrown({ reason: "not_available" }), "not_available"],
    [thrown({ statusCode: 503, reason: "db_down" }), "unavailable"], [new Error("anything"), "unavailable"],
  ];
  for (const [error, reason] of cases) {
    const { execute } = setup({ verify: async () => { throw error; } });
    const result = await execute("notebook_set_mode", { notebookId: "nb-1", mode: "review" });
    assert.deepEqual(result.forModel, failure(reason));
    assert.equal(result.metadata, undefined);
  }
});

// ---------- limits ----------

test("at most 4 reads per answer across list, open and excerpt; the fifth never reaches the service", async () => {
  const { run, service, excerpts } = setup();
  assert.equal((await run("shelf_list")).ok, true);
  assert.equal((await run("shelf_open", { notebookId: "nb-1" })).ok, true);
  assert.equal((await run("shelf_excerpt", { notebookId: "nb-1" })).ok, true);
  assert.equal((await run("shelf_list", { offset: 10 })).ok, true);
  for (const [name, args] of [["shelf_list", {}], ["shelf_open", { notebookId: "nb-1" }], ["shelf_excerpt", { notebookId: "nb-1" }]] as const) {
    assert.deepEqual(await run(name, args), failure("limit_reached"), name);
  }
  assert.equal(service.length, 3);
  assert.equal(excerpts.length, 1);
});

test("one mode change per answer, counted apart from the reads", async () => {
  const { run, verified } = setup();
  for (let i = 0; i < SHELF_READ_CALLS_PER_ANSWER; i += 1) await run("shelf_list");
  assert.deepEqual(await run("shelf_list"), failure("limit_reached"));
  assert.deepEqual(await run("notebook_set_mode", { notebookId: "nb-1", mode: "review" }), { ok: true, notebookId: "nb-1", mode: "review" }, "used-up reads do not block the mode change");
  assert.deepEqual(await run("notebook_set_mode", { notebookId: "nb-2", mode: "practice" }), failure("limit_reached"));
  assert.deepEqual(verified, ["nb-1"], "the second change is refused before the notebook is checked");

  const modeFirst = setup();
  await modeFirst.run("notebook_set_mode", { notebookId: "nb-1", mode: "learn" });
  assert.equal((await modeFirst.run("shelf_list")).ok, true, "a mode change does not eat a read");
});

test("a call counts even when its arguments were wrong; an unknown tool does not", async () => {
  const { run } = setup();
  for (let i = 0; i < SHELF_READ_CALLS_PER_ANSWER; i += 1) assert.deepEqual(await run("shelf_open", {}), failure("invalid_arguments"));
  assert.deepEqual(await run("shelf_list"), failure("limit_reached"));

  const other = setup();
  for (let i = 0; i < 6; i += 1) assert.deepEqual(await other.run("rm_rf"), failure("unknown_tool"));
  assert.deepEqual(await other.run("learning_overview"), failure("unknown_tool"));
  assert.equal((await other.run("shelf_list")).ok, true);

  const badMode = setup();
  assert.deepEqual(await badMode.run("notebook_set_mode", { notebookId: "nb-1", mode: "cram" }), failure("invalid_arguments"));
  assert.deepEqual(await badMode.run("notebook_set_mode", { notebookId: "nb-1", mode: "review" }), failure("limit_reached"));
});

// ---------- errors ----------

test("a failing service or loader is reported with the plan's refusal reasons, never thrown", async () => {
  const cases: Array<[unknown, string]> = [
    [thrown({ name: "ZodError" }), "invalid_arguments"],
    [thrown({ statusCode: 404, reason: "learning_record_not_found" }), "not_found"],
    [thrown({ reason: "learning_record_not_found" }), "not_found"],
    [thrown({ reason: "not_found" }), "not_found"],
    [thrown({ statusCode: 403 }), "not_available"],
    [thrown({ reason: "not_available" }), "not_available"],
    [thrown({ statusCode: 503, reason: "learning_state_unavailable" }), "unavailable"],
    [new Error("anything"), "unavailable"],
    ["a string", "unavailable"],
    [null, "unavailable"],
    [undefined, "unavailable"],
  ];
  for (const [error, reason] of cases) {
    const learning = { call: async () => { throw error; } };
    const loadExcerpt = async () => { throw error; };
    const session = createShelfToolSession({ learning, loadExcerpt, verifyNotebook: async () => true });
    for (const [name, args] of [["shelf_list", {}], ["shelf_open", { notebookId: "nb-1" }], ["shelf_excerpt", { notebookId: "nb-1" }]] as const) {
      const outcome = await session.execute({ id: "c", name, arguments: JSON.stringify(args) });
      assert.deepEqual(outcome.forModel, failure(reason), `${name} ${String(error)}`);
      assert.equal(outcome.requiresContinuation, true);
      assert.equal(outcome.metadata, undefined, "a failed read leaves no button behind");
    }
  }
});

test("every outcome, success or refusal, asks for another pass so the model can answer", async () => {
  const { execute } = setup({ verify: async () => false });
  const outcomes = [
    await execute("shelf_list"), await execute("shelf_open", { notebookId: "nb-1" }), await execute("shelf_excerpt", { notebookId: "nb-1" }),
    await execute("shelf_list", { limit: 0 }), await execute("shelf_open", { notebookId: "nb-1" }),
    await execute("notebook_set_mode", { notebookId: "nb-1", mode: "learn" }), await execute("notebook_set_mode", { notebookId: "nb-1", mode: "learn" }),
    await execute("nope"),
  ];
  assert.deepEqual(outcomes.map((outcome) => outcome.forModel.ok), [true, true, true, false, false, false, false, false]);
  assert.ok(outcomes.every((outcome) => outcome.requiresContinuation === true));
});

// ---------- status sink ----------

test("emit: running, then done or failed, once per call to a shelf tool; a broken sink changes nothing", async () => {
  const events: ShelfToolEvent["teacherTool"]["status"][] = [];
  const { run } = setup({ emit: (event) => { assert.equal(event.teacherTool.kind, "shelf"); events.push(event.teacherTool.status); } });
  await run("shelf_list");
  await run("shelf_open", {});
  await run("not_a_tool");
  assert.deepEqual(events, ["running", "done", "running", "failed"]);

  const broken = setup({ emit: () => { throw new Error("sink down"); } });
  assert.equal((await broken.run("shelf_list")).ok, true);
  assert.deepEqual(await broken.run("shelf_open", {}), failure("invalid_arguments"));
});

// ---------- through the tool loop ----------

test("inside the tool loop: the placement and followUp metadata reach the caller and the model gets a second pass", async () => {
  const { session, verified } = setup();
  const passes: Array<{ tools: unknown; extraMessages: any[] }> = [];
  const stream: ProviderStream = async function* (_messages, _system, options) {
    passes.push({ tools: options.tools, extraMessages: options.extraMessages as any[] });
    if (passes.length === 1) {
      yield { toolCalls: [{ index: 0, id: "call_a", function: { name: "shelf_excerpt", arguments: JSON.stringify({ notebookId: "nb-1" }) } },
        { index: 1, id: "call_b", function: { name: "notebook_set_mode", arguments: JSON.stringify({ notebookId: "nb-1", mode: "review" }) } }], finishReason: "tool_calls" };
      return;
    }
    yield { text: "Let's go over it together.", finishReason: "stop" };
  };
  const results: Array<{ name: string; metadata: unknown }> = [];
  let text = "";
  for await (const delta of streamWithTools({ stream, messages: [], system: "s", options: { timeoutMs: 0 }, session, maxContinuations: 2, disableToolsOnFinalPass: true })) {
    if (delta.toolResult) results.push({ name: delta.toolResult.call.name, metadata: delta.toolResult.outcome.metadata });
    if (delta.text) text += delta.text;
  }
  assert.deepEqual(results, [
    { name: "shelf_excerpt", metadata: { followUp: { kind: "open_shelf", notebookId: "nb-1" } } },
    { name: "notebook_set_mode", metadata: { placement: { notebookId: "nb-1", studyMode: "review" } } },
  ]);
  assert.equal(text, "Let's go over it together.");
  assert.equal(passes.length, 2, "a read or a mode change always gets a second pass");
  assert.deepEqual(passes[1]!.extraMessages.filter((message) => message.role === "tool").map((message) => JSON.parse(message.content).ok), [true, true]);
  assert.deepEqual(verified, ["nb-1"]);
});
