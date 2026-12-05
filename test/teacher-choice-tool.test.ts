import test from "node:test";
import assert from "node:assert/strict";
import { createChoiceToolSession, parseChoiceArguments, CHOICE_TOOL_DEFINITIONS } from "../cloudflare/api/studentPlan/choiceTool.ts";
import { buildTeacherTools, type BuildTeacherToolsInput } from "../cloudflare/api/studentPlan/teacherTools.ts";
import { PRESENT_CHOICES_RULES, teacherToolRulesWithChoices } from "../cloudflare/api/studentPlan/teacherToolRules.ts";
import { streamWithStudyTools } from "../cloudflare/api/ai/studyTools.ts";
import type { ProviderDelta } from "../cloudflare/api/ai/toolLoop.ts";
import { PRESENT_CHOICES_TOOL, teacherChoicesFrom, teacherToolKindOf } from "../shared/teacherTools.ts";

const argumentsJson = JSON.stringify({ question: "Which step next?", options: [{ id: "a", label: "Expand first" }, { id: "b", label: "Factor first" }] });
const call = { id: "choice-1", name: PRESENT_CHOICES_TOOL, arguments: argumentsJson };

test("choice arguments strictly reject malformed, oversized and leaking content", () => {
  assert.deepEqual(parseChoiceArguments(argumentsJson), { question: "Which step next?", options: [{ id: "a", label: "Expand first" }, { id: "b", label: "Factor first" }] });
  const maxBoundary = { question: "界".repeat(80), options: Array.from({ length: 4 }, (_, index) => ({ label: `${index}${"界".repeat(29)}` })) };
  assert.deepEqual(parseChoiceArguments(JSON.stringify(maxBoundary)), maxBoundary, "four options and exact character caps are accepted");
  assert.equal(teacherChoicesFrom({ options: [{ label: "Only one" }] }), null);
  assert.equal(teacherChoicesFrom({ question: "q".repeat(81), options: [{ label: "A" }, { label: "B" }] }), null);
  for (const raw of [
    "not json", "[]", JSON.stringify({ options: [{ label: "Only one" }] }),
    JSON.stringify({ options: Array.from({ length: 5 }, (_, i) => ({ label: `Choice ${i}` })) }),
    JSON.stringify({ options: [{ label: "A" }, { label: "B" }], internal: true }),
    JSON.stringify({ options: [{ label: "A", internal: true }, { label: "B" }] }),
    JSON.stringify({ options: [{ label: "A" }, { label: "A" }], question: "q".repeat(81) }),
    JSON.stringify({ options: [{ label: "A" }, { label: "b".repeat(31) }] }),
    JSON.stringify({ options: [{ label: "A", id: "invalid id" }, { label: "B" }] }),
    JSON.stringify({ options: [{ label: "A", id: "x" }, { label: "B", id: "x" }] }),
    JSON.stringify({ options: [{ label: "A" }, { label: "<invoke name=\"x\">" }] }),
    JSON.stringify({ options: [{ label: "A" }, { label: "DSML" }] }),
    JSON.stringify({ options: [{ label: "A" }, { label: "present_choices" }] }),
    JSON.stringify({ options: [{ label: "A" }, { label: "invalid_arguments" }] }),
    JSON.stringify({ options: [{ label: "A" }, { label: "already_presented" }] }),
    JSON.stringify({ options: [{ label: "A" }, { label: "generate_cards" }] }),
    JSON.stringify({ question: "Use insight_weak_knowledge?", options: [{ label: "A" }, { label: "B" }] }),
    JSON.stringify({ question: "unknown_tool", options: [{ label: "A" }, { label: "B" }] }),
  ]) assert.equal(parseChoiceArguments(raw), null, raw);
  assert.equal(teacherChoicesFrom({ options: [{ label: "A" }, { label: "DSML" }, { label: "B" }] })?.options.length, 2, "the stream decoder may skip a bad option");
  assert.equal(teacherToolKindOf(PRESENT_CHOICES_TOOL), null, "choice cards never create a tool status");
});

test("a choice session emits one card, then ends without charging or repeating it", async () => {
  const session = createChoiceToolSession();
  assert.equal(session.definitions, CHOICE_TOOL_DEFINITIONS);
  const first = await session.execute(call);
  assert.equal(first.endsAnswer, true);
  assert.deepEqual(first.metadata?.choices, parseChoiceArguments(argumentsJson));
  assert.equal(first.providerUsage, undefined);
  assert.equal(first.forModel.presented, true);
  const second = await session.execute(call);
  assert.deepEqual(second.forModel, { ok: false, rejected: "already_presented" });
  assert.equal(second.metadata, undefined);
  assert.equal(second.endsAnswer, true);
  assert.deepEqual((await createChoiceToolSession().execute({ ...call, arguments: "{}" })).forModel, { ok: false, rejected: "invalid_arguments" });
});

const buildInput = (features: BuildTeacherToolsInput["features"], userId = "learner-a"): BuildTeacherToolsInput => ({
  client: {} as never, userId, features, allFree: false,
  records: { readPage: async () => [] } as never,
  offerSecret: "", now: new Date("2026-10-25T00:00:00Z"), timeZone: "UTC", locale: "en",
  generate: (async () => { throw new Error("unexpected paid model call"); }) as never,
});

test("all learners get choices last; fixed definitions and rules stay stable", async () => {
  const paid = await buildTeacherTools(buildInput({ weakKnowledgeAnalysis: true }));
  const paidAgain = await buildTeacherTools(buildInput({ weakKnowledgeAnalysis: true }, "learner-b"));
  const free = await buildTeacherTools(buildInput({}));
  const unknown = await buildTeacherTools(buildInput(null));
  for (const turn of [paid, paidAgain, free, unknown]) {
    assert.equal(turn.session?.definitions.at(-1)?.function.name, PRESENT_CHOICES_TOOL);
    assert.ok(turn.rules.endsWith(PRESENT_CHOICES_RULES));
    assert.equal(turn.consent, undefined);
  }
  assert.deepEqual(paid.session?.definitions, paidAgain.session?.definitions);
  assert.equal(JSON.stringify(paid.session?.definitions), JSON.stringify(paidAgain.session?.definitions), "serialized schema and order are cache-stable");
  assert.equal(paid.session?.definitions[0]?.function.name, "insight_weak_knowledge");
  assert.equal(paid.rules, paidAgain.rules);
  assert.deepEqual(free.session?.definitions.map(definition => definition.function.name), [PRESENT_CHOICES_TOOL]);
  assert.deepEqual(unknown.session?.definitions.map(definition => definition.function.name), [PRESENT_CHOICES_TOOL]);
  assert.equal(unknown.rules, PRESENT_CHOICES_RULES);
  assert.equal(teacherToolRulesWithChoices("first"), `first\n\n${PRESENT_CHOICES_RULES}`);
});

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const output: T[] = [];
  for await (const item of source) output.push(item);
  return output;
}

test("study adapter emits a card with no status, and ends after visible text", async () => {
  let passes = 0;
  const stream = async function* (): AsyncGenerator<ProviderDelta> {
    passes += 1;
    yield { text: "Which step should we try?" };
    yield { toolCalls: [{ index: 0, id: call.id, function: { name: call.name, arguments: call.arguments } }] };
    yield { finishReason: "tool_calls" };
  };
  const events = await collect(streamWithStudyTools({ stream, messages: [{ role: "user", content: "help" }], system: "fixed", options: {}, search: createChoiceToolSession(), log: () => {} }));
  assert.equal(passes, 1);
  assert.deepEqual(events.filter(event => event.choices).map(event => event.choices), [parseChoiceArguments(argumentsJson)]);
  assert.equal(events.some(event => event.teacherTool), false);
  assert.equal(events.at(-1)?.finishReason, "stop");
  assert.doesNotMatch(events.map(event => event.text ?? "").join(""), /present_choices|DSML/);
});

test("without visible text the model gets exactly one tool-free fallback pass", async () => {
  const toolsSeen: unknown[] = [];
  const stream = async function* (_messages: unknown[], _system: string, options: Record<string, unknown>): AsyncGenerator<ProviderDelta> {
    toolsSeen.push(options.tools);
    if (toolsSeen.length === 1) {
      yield { toolCalls: [{ index: 0, id: call.id, function: { name: call.name, arguments: call.arguments } }] };
      yield { finishReason: "tool_calls" };
    } else {
      yield { text: "Choose a step below." };
      yield { finishReason: "stop" };
    }
  };
  const events = await collect(streamWithStudyTools({ stream, messages: [{ role: "user", content: "help" }], system: "fixed", options: {}, search: createChoiceToolSession(), log: () => {} }));
  assert.equal(toolsSeen.length, 2);
  assert.deepEqual(toolsSeen[1], []);
  assert.equal(events.filter(event => event.choices).length, 1);
  assert.equal(events.map(event => event.text ?? "").join(""), "Choose a step below.");
  assert.equal(events.at(-1)?.finishReason, "stop");
});
