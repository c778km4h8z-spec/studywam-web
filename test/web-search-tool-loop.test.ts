import test from "node:test";
import assert from "node:assert/strict";
import {
  composeToolSessions,
  streamWithTools,
  type ProviderDelta,
  type ProviderStream,
  type ToolCall,
  type ToolLoopDelta,
  type ToolOutcome,
  type ToolSession,
} from "../cloudflare/api/ai/toolLoop.ts";
import { streamWithMemoryTools, MEMORY_TOOLS } from "../cloudflare/api/memory/tools.ts";

const LONG = "A complete student-facing explanation. ".repeat(5);
const MESSAGES = [{ role: "user", content: "Check the current syllabus." }];
const definition = (name: string) => ({ type: "function", function: { name, parameters: { type: "object" } } });
const call = (name: string, index = 0, args = "{}", id = `id_${index}`): ProviderDelta => ({
  toolCalls: [{ index, id, function: { name, arguments: args } }],
});
const finish = (finishReason: string, prompt_tokens = 10, completion_tokens = 2): ProviderDelta => ({
  finishReason, usage: { prompt_tokens, completion_tokens },
});

function scripted(passes: Array<Array<ProviderDelta | Error>>) {
  const requests: Array<{ messages: unknown[]; system: string; options: Record<string, unknown> }> = [];
  const stream: ProviderStream = async function* (messages, system, options) {
    requests.push({ messages, system, options });
    const response = passes[requests.length - 1];
    assert.ok(response, "unexpected provider pass");
    for (const delta of response) {
      if (delta instanceof Error) throw delta;
      yield delta;
    }
  };
  return { stream, requests };
}

function session(name = "web_search", outcome: ToolOutcome = { forModel: { results: ["summary"] }, requiresContinuation: true }) {
  const calls: ToolCall[] = [];
  const tools: ToolSession = {
    definitions: [definition(name)],
    execute: async toolCall => { calls.push(toolCall); return outcome; },
  };
  return { tools, calls };
}

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const deltas: T[] = [];
  for await (const delta of stream) deltas.push(delta);
  return deltas;
}

function run(stream: ProviderStream, tools: ToolSession, options: Record<string, unknown> = {}, extra: Partial<Parameters<typeof streamWithTools>[0]> = {}) {
  return streamWithTools({ stream, session: tools, messages: MESSAGES, system: "system", options, ...extra });
}

function text(deltas: ToolLoopDelta[]) { return deltas.map(delta => delta.text || "").join(""); }

test("tool loop: no calls preserve text, thinking, usage and provider request identity in one pass", async () => {
  const p = scripted([[{ reasoning: "private reasoning", providerRequestId: "req-1" }, { text: LONG }, finish("stop", 100, 20)]]);
  const s = session();
  const deltas = await collect(run(p.stream, s.tools, { timeoutMs: 500, marker: "unchanged" }));
  assert.equal(p.requests.length, 1);
  assert.equal(p.requests[0].messages, MESSAGES);
  assert.equal(p.requests[0].system, "system");
  assert.equal(p.requests[0].options.marker, "unchanged");
  assert.deepEqual(p.requests[0].options.extraMessages, []);
  assert.equal(text(deltas), LONG);
  assert.deepEqual(deltas[0], { thinking: true, providerRequestId: "req-1" });
  assert.deepEqual(deltas.at(-1), { usage: { prompt_tokens: 100, completion_tokens: 20 }, finishReason: "stop", providerRequestId: "req-1" });
  assert.deepEqual(s.calls, []);
  assert.doesNotMatch(JSON.stringify(deltas), /private reasoning/);
});

test("tool loop: a search after long text still resumes with result and summed usage", async () => {
  const p = scripted([[{ text: LONG }, call("web_search"), finish("tool_calls", 10, 3)], [{ text: "According to the official syllabus." }, finish("stop", 20, 4)]]);
  const s = session();
  const deltas = await collect(run(p.stream, s.tools, {}, { maxContinuations: 2, disableToolsOnFinalPass: true }));
  assert.equal(p.requests.length, 2);
  assert.equal(s.calls.length, 1);
  assert.equal(text(deltas), LONG + "According to the official syllabus.");
  assert.deepEqual(deltas.at(-1)?.usage, { prompt_tokens: 30, completion_tokens: 7 });
  const extra = p.requests[1].options.extraMessages as Array<Record<string, unknown>>;
  assert.equal(extra[0].content, LONG);
  assert.deepEqual(extra[1], { role: "tool", tool_call_id: "id_0", content: '{"results":["summary"]}' });
});

test("tool loop: two searches use three passes with final tools disabled and all continuation messages", async () => {
  const p = scripted([
    [{ reasoning: "first private reasoning" }, { text: LONG }, call("web_search", 0, '{"query":"first"}', "first"), finish("tool_calls", 10, 3)],
    [{ reasoning: "second private reasoning" }, { text: LONG }, call("web_search", 0, '{"query":"second"}', "second"), finish("tool_calls", 20, 4)],
    [{ text: "Final sourced explanation." }, finish("stop", 30, 5)],
  ]);
  const s = session();
  const deltas = await collect(run(p.stream, s.tools, {}, { maxContinuations: 2, disableToolsOnFinalPass: true }));
  assert.equal(s.calls.length, 2);
  assert.equal(p.requests.length, 3);
  assert.deepEqual(p.requests[2].options.tools, []);
  const extra = p.requests[2].options.extraMessages as Array<Record<string, unknown>>;
  assert.equal(extra.length, 4);
  assert.equal(extra[0].reasoning_content, "first private reasoning");
  assert.equal(extra[2].reasoning_content, "second private reasoning");
  assert.deepEqual(deltas.at(-1)?.usage, { prompt_tokens: 60, completion_tokens: 12 });
  assert.doesNotMatch(JSON.stringify(deltas), /private reasoning/);
});

test("tool loop: complete memory-only response executes without resuming", async () => {
  const p = scripted([[{ text: LONG }, call("memory_add"), finish("tool_calls")]]);
  const s = session("memory_add", { forModel: { ok: true } });
  const deltas = await collect(run(p.stream, s.tools));
  assert.equal(p.requests.length, 1);
  assert.equal(s.calls.length, 1);
  assert.equal(deltas.at(-1)?.finishReason, "stop");
});

test("tool loop: mixed memory/search routes separately; only forModel enters provider continuation", async () => {
  const memory = session("memory_add", { forModel: { ok: true }, metadata: { privateMemoryId: "secret-id" } });
  const search = session("web_search", { forModel: { results: [{ title: "Official syllabus" }] }, metadata: { privateQuery: "private query" }, requiresContinuation: true });
  const p = scripted([[{ text: LONG }, call("memory_add", 1), call("web_search", 0), finish("tool_calls")], [{ text: "Reference checked." }, finish("stop")]]);
  const deltas = await collect(run(p.stream, composeToolSessions(memory.tools, search.tools), {}, { maxContinuations: 2, disableToolsOnFinalPass: true }));
  assert.equal(memory.calls.length, 1);
  assert.equal(search.calls.length, 1);
  assert.equal(p.requests.length, 2);
  assert.doesNotMatch(JSON.stringify(p.requests[1].options.extraMessages), /secret-id|private query|privateMemoryId|privateQuery/);
  assert.equal(deltas.filter(delta => delta.toolPending).length, 2);
  assert.equal(deltas.filter(delta => delta.toolResult).length, 2);
  assert.doesNotMatch(text(deltas), /secret-id|private query/);
  assert.equal(deltas.at(-1)?.toolResult, undefined);
});

test("memory compatibility: short answer resumes once, final memory call executes, operations stay in adapter", async () => {
  const p = scripted([[{ reasoning: "private memory reason" }, { text: "Hello. " }, call("memory_add"), finish("tool_calls", 12, 1)],
    [{ text: LONG }, call("memory_forget"), finish("tool_calls", 18, 5)]]);
  const calls: ToolCall[] = [];
  const deltas = await collect(streamWithMemoryTools({ stream: p.stream, messages: MESSAGES, system: "system", options: {}, session: {
    definitions: MEMORY_TOOLS,
    execute: async toolCall => { calls.push(toolCall); return { forModel: { ok: true }, operation: toolCall.name === "memory_add"
      ? { op: "add", memoryId: "private-memory-id", content: "preference" }
      : { op: "forget", memoryId: "private-memory-id", content: "preference" } }; },
  } }));
  assert.equal(p.requests.length, 2);
  assert.equal(calls.length, 2);
  assert.equal(deltas.map(delta => delta.text || "").join(""), "Hello. " + LONG);
  assert.deepEqual(deltas.at(-1)?.usage, { prompt_tokens: 30, completion_tokens: 6 });
  assert.equal(deltas.at(-1)?.finishReason, "stop");
  assert.deepEqual(deltas.at(-1)?.memoryOps?.map(operation => operation.op), ["add", "forget"]);
  assert.doesNotMatch(JSON.stringify(deltas), /private memory reason|toolPending|toolResult/);
  assert.doesNotMatch(JSON.stringify(p.requests[1].options.extraMessages), /private-memory-id/);
});

test("registry: advertised definitions route only registered names and reject unknown tools", async () => {
  const first = session("memory_add");
  const second = session("web_search");
  const combined = composeToolSessions(first.tools, second.tools);
  assert.deepEqual(combined.definitions.map(item => item.function.name), ["memory_add", "web_search"]);
  assert.deepEqual(await combined.execute({ id: "unknown", name: "erase_all", arguments: "{}" }), { forModel: { ok: false, rejected: "unknown_tool" } });
  assert.equal(first.calls.length, 0);
  assert.equal(second.calls.length, 0);
});

test("registry: duplicate definitions within a session and across sessions are rejected", () => {
  const s = session();
  assert.throws(() => composeToolSessions(s.tools, s.tools), /duplicate_tool_definition/);
  assert.throws(() => composeToolSessions({ ...s.tools, definitions: [definition("web_search"), definition("web_search")] }), /duplicate_tool_definition/);
});

test("tool loop: unknown advertised-provider call cannot invoke a registered executor", async () => {
  const p = scripted([[{ text: LONG }, call("erase_all"), finish("tool_calls")]]);
  const s = session();
  const deltas = await collect(run(p.stream, composeToolSessions(s.tools)));
  assert.equal(s.calls.length, 0);
  assert.deepEqual(deltas.find(delta => delta.toolResult)?.toolResult?.outcome.forModel, { ok: false, rejected: "unknown_tool" });
  assert.equal(deltas.at(-1)?.finishReason, "stop");
});

test("tool loop: interleaved split tool names/arguments assemble by index with fallback IDs", async () => {
  const p = scripted([[{ text: LONG }, { toolCalls: [
    { index: 1, function: { name: "memory_", arguments: '{"id":' } },
    { index: 0, id: "search_id", function: { name: "web_", arguments: '{"query":"' } },
  ] }, { toolCalls: [
    { index: 0, function: { name: "search", arguments: 'physics"}' } },
    { index: 1, function: { name: "forget", arguments: '"m1"}' } },
  ] }, finish("tool_calls")]]);
  const calls: ToolCall[] = [];
  const tools = composeToolSessions({ definitions: [definition("web_search"), definition("memory_forget")], execute: async toolCall => {
    calls.push(toolCall); return { forModel: { ok: true } };
  } });
  await collect(run(p.stream, tools));
  assert.deepEqual(calls, [{ id: "search_id", name: "web_search", arguments: '{"query":"physics"}' }, { id: "call_1", name: "memory_forget", arguments: '{"id":"m1"}' }]);
});

test("tool loop: omitted index on separate complete calls assigns consecutive indices", async () => {
  const p = scripted([[{ text: LONG }, { toolCalls: [
    { id: "a", function: { name: "memory_add", arguments: "{}" } },
    { id: "b", function: { name: "memory_add", arguments: "{}" } },
  ] }, finish("tool_calls")]]);
  const s = session("memory_add", { forModel: { ok: true } });
  await collect(run(p.stream, s.tools));
  assert.deepEqual(s.calls.map(item => item.id), ["a", "b"]);
});

for (const index of [-1, 32]) test(`tool loop: rejects out-of-range index ${index} before side effects`, async () => {
  const p = scripted([[finish("tool_calls", 7, 1), call("memory_add", index)]]);
  const s = session("memory_add");
  await assert.rejects(() => collect(run(p.stream, s.tools)), error => {
    assert.match((error as Error).message, /tool_call_limit/);
    assert.deepEqual((error as Error & { providerUsage: unknown }).providerUsage, { prompt_tokens: 7, completion_tokens: 1 });
    return true;
  });
  assert.equal(s.calls.length, 0);
});

for (const [label, name, args] of [["argument", "web_search", "x".repeat(32_769)], ["name", "x".repeat(129), "{}"]]) {
  test(`tool loop: oversized ${label} is rejected before executing a tool`, async () => {
    const p = scripted([[call(name, 0, args), finish("tool_calls")]]);
    const s = session();
    await assert.rejects(() => collect(run(p.stream, s.tools)), /tool_arguments_limit/);
    assert.equal(s.calls.length, 0);
  });
}

test("tool loop: provider tool calls in final disabled pass never execute", async () => {
  const p = scripted([[call("web_search"), finish("tool_calls")], [call("web_search"), finish("tool_calls")],
    [{ text: "Final explanation." }, call("web_search"), finish("tool_calls")]]);
  const s = session();
  const deltas = await collect(run(p.stream, s.tools, {}, { maxContinuations: 2, disableToolsOnFinalPass: true }));
  assert.equal(p.requests.length, 3);
  assert.equal(s.calls.length, 2);
  assert.deepEqual(p.requests[2].options.tools, []);
  assert.equal(deltas.filter(delta => delta.toolPending).length, 2);
});

test("tool loop: subsequent provider failure retains all pass usage and completed private metadata", async () => {
  const failure = Object.assign(new Error("provider failed"), { providerUsage: { prompt_tokens: 11, completion_tokens: 4 }, providerRequestId: "failed-req" });
  const p = scripted([[{ providerRequestId: "first-req" }, call("web_search"), finish("tool_calls", 7, 2)], [failure]]);
  const s = session("web_search", { forModel: { ok: true }, metadata: { privateQuery: "query" }, requiresContinuation: true });
  await assert.rejects(() => collect(run(p.stream, s.tools)), error => {
    const detail = error as Error & { providerUsage: unknown; toolMetadata: unknown; providerRequestId: unknown };
    assert.equal(detail.message, "provider failed");
    assert.deepEqual(detail.providerUsage, { prompt_tokens: 18, completion_tokens: 6 });
    assert.deepEqual(detail.toolMetadata, [{ privateQuery: "query" }]);
    assert.equal(detail.providerRequestId, "failed-req");
    return true;
  });
});

test("tool loop: thrown executor failure preserves provider usage and prior tool metadata", async () => {
  const p = scripted([[call("first", 0), call("second", 1), finish("tool_calls", 13, 4)]]);
  const tools: ToolSession = {
    definitions: [definition("first"), definition("second")],
    execute: async toolCall => {
      if (toolCall.name === "second") throw new Error("tool failed");
      return { forModel: { ok: true }, metadata: { privateResult: "kept" } };
    },
  };
  await assert.rejects(() => collect(run(p.stream, tools)), error => {
    const detail = error as Error & { providerUsage: unknown; toolMetadata: unknown };
    assert.equal(detail.message, "tool failed");
    assert.deepEqual(detail.providerUsage, { prompt_tokens: 13, completion_tokens: 4 });
    assert.deepEqual(detail.toolMetadata, [{ privateResult: "kept" }]);
    return true;
  });
});

test("tool loop: same deadline reduces later provider timeout by tool elapsed time", async () => {
  let now = 0;
  const p = scripted([[call("web_search"), finish("tool_calls")], [{ text: "Done." }, finish("stop")]]);
  const s = session();
  const tools: ToolSession = { ...s.tools, execute: async toolCall => { now = 75; return s.tools.execute(toolCall); } };
  await collect(run(p.stream, tools, { timeoutMs: 100 }, { now: () => now }));
  assert.equal(p.requests[0].options.timeoutMs, 100);
  assert.equal(p.requests[1].options.timeoutMs, 25);
});

test("tool loop: pre-aborted request performs neither provider nor tool work", async () => {
  const controller = new AbortController();
  controller.abort(new Error("cancelled"));
  const p = scripted([[call("web_search"), finish("tool_calls")]]);
  const s = session();
  await assert.rejects(() => collect(run(p.stream, s.tools, { signal: controller.signal })), /cancelled/);
  assert.equal(p.requests.length, 0);
  assert.equal(s.calls.length, 0);
});

test("registry: execution context reaches the tool and cancellation aborts its signal", async () => {
  const controller = new AbortController();
  let signal: AbortSignal | undefined;
  let timeoutMs: number | undefined;
  let began: (() => void) | undefined;
  let release: (() => void) | undefined;
  const started = new Promise<void>(resolve => { began = resolve; });
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const tools = composeToolSessions({ definitions: [definition("web_search")], execute: async (_call, context) => {
    signal = context?.signal; timeoutMs = context?.timeoutMs; began?.();
    await waiting; return { forModel: { ok: true } };
  } });
  const p = scripted([[call("web_search"), finish("tool_calls")]]);
  const result = collect(run(p.stream, tools, { timeoutMs: 500, signal: controller.signal })).catch(error => error as Error);
  await started;
  assert.ok(signal);
  assert.ok(timeoutMs && timeoutMs <= 500);
  controller.abort(new Error("context cancelled"));
  const outcome = await result;
  release?.();
  assert.ok(outcome instanceof Error);
  assert.equal(outcome.message, "context cancelled");
  assert.equal(signal.aborted, true);
});

test("tool loop: collected calls without tool_calls completion do not execute", async () => {
  for (const finishReason of ["stop", "length"]) {
    const p = scripted([[{ text: LONG }, call("web_search"), finish(finishReason)]]);
    const s = session();
    const deltas = await collect(run(p.stream, s.tools));
    assert.equal(s.calls.length, 0);
    assert.equal(deltas.at(-1)?.finishReason, finishReason);
  }
});

test("tool loop: abort while consumer receives pending signal prevents subsequent tool side effect", async () => {
  const controller = new AbortController();
  const p = scripted([[call("web_search"), finish("tool_calls", 9, 3)]]);
  const s = session();
  const iterator = run(p.stream, s.tools, { signal: controller.signal });
  assert.equal((await iterator.next()).value?.toolPending?.name, "web_search");
  controller.abort(new Error("cancelled after pending"));
  await assert.rejects(() => iterator.next(), /cancelled after pending/);
  assert.equal(s.calls.length, 0, "no executor may start after the consumer aborts");
});

test("tool loop: deadline while consumer receives pending signal prevents subsequent tool side effect", async () => {
  let now = 0;
  const p = scripted([[call("web_search"), finish("tool_calls", 9, 3)]]);
  const s = session();
  const iterator = run(p.stream, s.tools, { timeoutMs: 10 }, { now: () => now });
  assert.equal((await iterator.next()).value?.toolPending?.name, "web_search");
  now = 11;
  await assert.rejects(() => iterator.next(), /tool_loop_timeout/);
  assert.equal(s.calls.length, 0, "no executor may start after the deadline");
});

test("tool loop: terminal usage received at deadline remains available for billing", async () => {
  let now = 0;
  const stream: ProviderStream = async function* () {
    yield { text: "Partial answer" };
    now = 11;
    yield { ...finish("stop", 100, 25), providerRequestId: "terminal-req" };
  };
  await assert.rejects(() => collect(run(stream, session().tools, { timeoutMs: 10 }, { now: () => now })), error => {
    const detail = error as Error & { providerUsage: unknown; providerRequestId: unknown };
    assert.match(detail.message, /tool_loop_timeout/);
    assert.deepEqual(detail.providerUsage, { prompt_tokens: 100, completion_tokens: 25 });
    assert.equal(detail.providerRequestId, "terminal-req");
    return true;
  });
});

test("tool loop: abort during executor wait promptly rejects instead of waiting for completion", async () => {
  const controller = new AbortController();
  let release: (() => void) | undefined;
  let started: (() => void) | undefined;
  const began = new Promise<void>(resolve => { started = resolve; });
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const tools: ToolSession = { definitions: [definition("web_search")], execute: async () => {
    started?.(); await waiting; return { forModel: { ok: true }, requiresContinuation: true };
  } };
  const p = scripted([[call("web_search"), finish("tool_calls", 8, 2)]]);
  const result = collect(run(p.stream, tools, { signal: controller.signal })).then(() => "completed", error => (error as Error).message);
  await began;
  controller.abort(new Error("cancelled during tool"));
  const outcome = await Promise.race([result, new Promise<string>(resolve => setTimeout(() => resolve("still waiting"), 50))]);
  release?.();
  await result;
  assert.equal(outcome, "cancelled during tool");
  assert.equal(p.requests.length, 1);
});

test("tool loop: deadline during executor wait promptly rejects with cumulative usage", async () => {
  let release: (() => void) | undefined;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const tools: ToolSession = { definitions: [definition("web_search")], execute: async () => {
    await waiting; return { forModel: { ok: true }, requiresContinuation: true };
  } };
  const p = scripted([[call("web_search"), finish("tool_calls", 8, 2)]]);
  const result = collect(run(p.stream, tools, { timeoutMs: 10 })).then(() => null, error => error as Error & { providerUsage: unknown });
  const outcome = await Promise.race([result, new Promise<"still waiting">(resolve => setTimeout(() => resolve("still waiting"), 60))]);
  release?.();
  await result;
  assert.notEqual(outcome, "still waiting");
  assert.ok(outcome && typeof outcome !== "string");
  assert.match(outcome.message, /tool_loop_timeout/);
  assert.deepEqual(outcome.providerUsage, { prompt_tokens: 8, completion_tokens: 2 });
  assert.equal(p.requests.length, 1);
});
