import test from "node:test";
import assert from "node:assert/strict";
import { teacherInsightIntent } from "../cloudflare/api/studentPlan/teacherToolIntent.ts";
import { streamWithStudyTools } from "../cloudflare/api/ai/studyTools.ts";
import type { ProviderDelta, ToolCall, ToolOutcome, ToolSession } from "../cloudflare/api/ai/toolLoop.ts";
import type { NormalizedStreamDelta } from "../shared/studyStreaming.ts";

const report = { intent: "long_term_report", expectedTool: "insight_long_term_report" };
const batch = { intent: "batch_wrong_book", expectedTool: "insight_batch_wrong_book" };
const user = (content: unknown) => ({ role: "user", content });

test("recognizes explicit long-term and batch analysis requests in both languages and text blocks", () => {
  for (const content of ["Please make a long-term report", "long term learning analysis", "insight_long_term_report", "\u957f\u671f\u5b66\u4e60\u62a5\u544a", "\u957f\u671f\u5206\u6790"]) {
    assert.deepEqual(teacherInsightIntent([user(content)]), report, content);
  }
  for (const content of ["batch wrong questions", "bulk analyze my mistakes", "wrong book analysis", "analyze my wrong-question book", "batch wrong-question analysis", "insight_batch_wrong_book", "\u6279\u91cf\u5206\u6790\u9519\u9898", "\u9519\u9898\u672c\u5206\u6790", "\u5206\u6790\u4e00\u4e0b\u6211\u7684\u9519\u9898\u672c"]) {
    assert.deepEqual(teacherInsightIntent([user([{ type: "image_url", image_url: "ignored" }, { type: "text", text: content }])]), batch, content);
  }
});

test("ignores ordinary teaching, prior user requests, assistant text, and non-text blocks", () => {
  for (const content of ["Explain this question", "\u8bb2\u8bb2\u8fd9\u9053\u9898", "What did I do wrong here?", "review today's answer"]) {
    assert.equal(teacherInsightIntent([user(content)]), null, content);
  }
  assert.equal(teacherInsightIntent([user("batch wrong questions"), { role: "assistant", content: "Okay" }, user("Explain this one")]), null);
  assert.equal(teacherInsightIntent([{ role: "assistant", content: "long-term report" }]), null);
  assert.equal(teacherInsightIntent([user([{ type: "image_url", text: "batch wrong questions" }])]), null);
});

const offer = { token: "offline-offer-token", action: "insight_long_term_report", costPoints: 8 };
const confirmation: ToolOutcome = { forModel: { ok: false, needs_confirmation: true, costPoints: 8 }, metadata: { offer } };
type RunState = {
  logs: Array<[string, Record<string, unknown>]>;
  executions: ToolCall[];
  events: NormalizedStreamDelta[];
  systems: string[];
};

async function run(options: {
  names?: string[]; content?: unknown; call?: string; consent?: "section" | "run"; fail?: boolean;
  outcome?: ToolOutcome; executionFails?: boolean;
  beforeModel?: (state: RunState, providerOptions: Record<string, unknown>) => void;
} = {}) {
  const state: RunState = { logs: [], executions: [], events: [], systems: [] };
  const session: ToolSession = {
    definitions: (options.names ?? ["insight_long_term_report"]).map(name => ({ type: "function", function: { name } })),
    execute: async call => {
      state.executions.push(call);
      if (options.executionFails) throw new Error("private diagnostic must not reach model or logs");
      return options.outcome ?? confirmation;
    },
  };
  let passes = 0;
  const stream = async function* (_messages: unknown[], system: string, providerOptions: Record<string, unknown>): AsyncGenerator<ProviderDelta> {
    state.systems.push(system);
    options.beforeModel?.(state, providerOptions);
    if (options.fail) throw new Error("provider failed");
    if (options.call && passes++ === 0) {
      yield { toolCalls: [{ index: 0, id: "call1", function: { name: options.call, arguments: "{}" } }], finishReason: "tool_calls" };
    } else yield { text: "answer", finishReason: "stop" };
  };
  const deltas = streamWithStudyTools({ stream, messages: [user(options.content ?? "Please make a long-term report")], system: "base", options: {},
    search: session, log: (event, detail) => state.logs.push([event, detail]),
    ...(options.consent ? { teacherConsent: { kind: "insight" as const, section: "Agreed action result",
      ...(options.consent === "run" ? { run: async () => ({ ok: true, section: "Agreed action result", followUps: [] }) } : {}) } } : {}),
  });
  const consume = async () => { for await (const delta of deltas) state.events.push(delta); };
  if (options.fail) await assert.rejects(consume, /provider failed/);
  else await consume();
  return state;
}

for (const [intent, content, args] of [
  [report, "Please make a long-term report", {}],
  [batch, "batch wrong-question analysis", { count: 10 }],
] as const) {
  test(`${intent.intent}: real offer is yielded before a model that never calls tools starts`, async () => {
    const actualOffer = { ...offer, action: intent.expectedTool };
    const state = await run({ names: [intent.expectedTool], content,
      outcome: { ...confirmation, metadata: { offer: actualOffer } },
      beforeModel(state, providerOptions) {
        assert.equal(state.executions.length, 1, "execute must precede the first provider call");
        assert.deepEqual(JSON.parse(state.executions[0].arguments), args);
        assert.deepEqual(state.events, [
          { teacherTool: { status: "running", kind: "insight" } },
          { teacherTool: { status: "done", kind: "insight" } }, { offer: actualOffer },
        ], "the offer must already have crossed the generator boundary");
        assert.deepEqual(providerOptions.tools, [], "do not advertise the preflight target again");
      },
    });
    assert.equal(state.systems.length, 1, "no additional paid provider pass");
    assert.match(state.systems[0], /"needs_confirmation":true/);
    assert.match(state.systems[0], /Never invent not_enough_records/);
    assert.match(state.systems[0], /Do not call this tool again/);
    assert.doesNotMatch(state.systems[0], /offline-offer-token/);
    assert.deepEqual(state.logs, [["teacher_tool_server_preflight", { ...intent, hasOffer: true, rejected: null }]]);
  });
}

test("ordinary teaching, absent target, and consent sections or runs never preflight", async () => {
  for (const options of [{ content: "Explain this question" }, { names: [] }, { names: ["insight_review_plan"] },
    { consent: "section" as const }, { consent: "run" as const }]) {
    const state = await run(options);
    assert.deepEqual(state.executions, []);
    assert.deepEqual(state.logs, []);
    assert.equal(state.events.some(event => event.offer), false);
    assert.doesNotMatch(state.systems[0], /Server learning analysis result/);
    if ("consent" in options) assert.match(state.systems[0], /Agreed action result/);
  }
});

test("a provider repeating the preflight target receives the cached real result without new execution or offer", async () => {
  const state = await run({ call: "insight_long_term_report", beforeModel(state, options) {
    assert.deepEqual(options.tools, []);
    if (state.systems.length === 2) {
      const extra = options.extraMessages as Array<{ role: string; content: string }>;
      assert.deepEqual(JSON.parse(extra.find(message => message.role === "tool")!.content), confirmation.forModel);
    }
  } });
  assert.equal(state.executions.length, 1);
  assert.equal(state.events.filter(event => event.offer).length, 1);
  assert.deepEqual(state.events.filter(event => event.teacherTool).map(event => event.teacherTool?.status), ["running", "done"]);
  assert.equal(state.systems.length, 2);
  assert.equal(state.logs.some(([event]) => event === "teacher_tool_skipped_by_model"), false);
});

test("other model-requested insight tools still execute after a preflight", async () => {
  const state = await run({ names: ["insight_long_term_report", "insight_weak_knowledge"], call: "insight_weak_knowledge" });
  assert.deepEqual(state.executions.map(call => call.name), ["insight_long_term_report", "insight_weak_knowledge"]);
  assert.equal(state.logs.some(([event]) => event === "teacher_tool_skipped_by_model"), false);
});

test("real not_enough_records and thrown execution failures inject truthful results, never an invented refusal", async () => {
  for (const rejected of ["not_enough_records", "unavailable"]) {
    const state = await run(rejected === "unavailable" ? { executionFails: true } : { outcome: { forModel: { ok: false, rejected } } });
    assert.match(state.systems[0], new RegExp(`"rejected":"${rejected}"`));
    assert.deepEqual(state.events.filter(event => event.teacherTool).map(event => event.teacherTool?.status), ["running", "failed"]);
    assert.equal(state.events.some(event => event.offer), false);
    assert.deepEqual(state.logs, [["teacher_tool_server_preflight", { ...report, hasOffer: false, rejected }]]);
    assert.doesNotMatch(JSON.stringify({ logs: state.logs, systems: state.systems }), /private diagnostic/);
  }
});

test("preflight follow-ups merge with model tool follow-ups once after the answer", async () => {
  const state = await run({ names: ["insight_long_term_report", "insight_weak_knowledge"], call: "insight_weak_knowledge",
    outcome: { forModel: { ok: true, summary: "Saved report" }, metadata: { followUp: [{ kind: "open_report" }] } } });
  assert.deepEqual(state.events.filter(event => event.followUp), [{ followUp: { items: [{ kind: "open_report" }] } }]);
  assert.deepEqual(state.events.at(-1), { followUp: { items: [{ kind: "open_report" }] } });
});

test("provider failure retains the preflight offer and never logs a model skip", async () => {
  const state = await run({ fail: true });
  assert.equal(state.events.filter(event => event.offer).length, 1);
  assert.equal(state.logs.some(([event]) => event === "teacher_tool_skipped_by_model"), false);
});

test("after consent a provider re-calling confirm-first never yields a second offer", async () => {
  let runs = 0;
  const state = await run({
    content: "OK, go ahead",
    call: "insight_long_term_report",
    consent: "run",
    beforeModel(state, providerOptions) {
      assert.deepEqual(providerOptions.tools, [], "confirm-first must not stay advertised after Start");
    },
  });
  // Consent run itself is not counted in executions (it is teacherConsent.run); model re-call must hit the cache.
  assert.equal(state.executions.length, 0, "insight execute must not run again after consent");
  assert.equal(state.events.filter(event => event.offer).length, 0, "no second Start/Not now");
  assert.deepEqual(state.events.filter(event => event.teacherTool).map(event => event.teacherTool?.status), ["running", "done"]);
  assert.match(state.systems[0], /Agreed action result/);
  assert.equal(state.logs.length, 0);
  // Sanity: consent run path was taken (systems include agreed section); follow-ups may be empty in this stub.
  assert.ok(state.systems.length >= 1);
  runs = state.events.filter(event => event.teacherTool?.status === "running").length;
  assert.equal(runs, 1);
});
