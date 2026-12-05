import test from "node:test";
import assert from "node:assert/strict";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";
import { composeToolSessions } from "../cloudflare/api/ai/toolLoop.ts";
import { streamWithStudyTools } from "../cloudflare/api/ai/studyTools.ts";
import type { ProviderDelta } from "../cloudflare/api/ai/toolLoop.ts";
import type { NormalizedStreamDelta } from "../shared/studyStreaming.ts";
import { runMaxInsight } from "../cloudflare/api/insights/runInsight.ts";
import type { LearningReadSpec } from "../cloudflare/api/studyDomain/mcp.ts";
import {
  CHARGE_CALLS_PER_ANSWER, INSIGHT_TOOL_DEFINITIONS, createChargeBudget, createInsightToolSession, insightRejectionFor,
  learnerDay, loadInsightRecords, silentInsightOperationId, type InsightToolsInput,
} from "../cloudflare/api/studentPlan/insightTools.ts";
import { TEACHER_TOOLS_LOCKED_RULE, TEACHER_TOOL_RULES, teacherToolRules, teacherToolRulesWithChoices, PRESENT_CHOICES_RULES } from "../cloudflare/api/studentPlan/teacherToolRules.ts";
import {
  TEACHER_CONSENT_SECTION_MAX_CHARS, TEACHER_GATED_FEATURES, buildTeacherTools, type BuildTeacherToolsInput,
} from "../cloudflare/api/studentPlan/teacherTools.ts";
import { offerOperationId, signOffer, verifyOffer } from "../cloudflare/api/studentPlan/teacherOffer.ts";
import { createStudentPlanLoader, type StudentPlanLoaderInput } from "../cloudflare/api/studentPlan/turn.ts";
import { SseParser } from "../shared/sse.ts";
import type { FeatureKey } from "../shared/billing.ts";

// The teacher's insight tools and the confirm-first mechanism (docs/TEACHER_TOOLS_PLAN.md, batch B1). Everything is a test double:
// no model, no database, no network, no real points.

const SECRET = "offline-test-secret-not-a-real-key";
const USER = "40000000-0000-4000-8000-000000000001";
const OTHER = "40000000-0000-4000-8000-000000000002";
// 2026-10-24 16:00 in Shanghai, still the 24th in Shanghai but the 24th in UTC as well.
const NOW = new Date("2026-10-24T08:00:00.000Z");
const ZONE = "Asia/Shanghai";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const MAX_FEATURES: Partial<Record<FeatureKey, boolean>> = {
  cloudBackup: true, weakKnowledgeAnalysis: true, longTermReport: true, batchWrongBookAnalysis: true,
  reviewPlanGeneration: true, aiCardGeneration: true, aiPracticeGeneration: true,
};
/** Free keeps text cloud sync; none of the analysis abilities. */
const FREE_FEATURES: Partial<Record<FeatureKey, boolean>> = { cloudBackup: true };
const TOOL_NAMES = ["insight_weak_knowledge", "insight_review_plan", "insight_long_term_report", "insight_batch_wrong_book"];
const PAID_TOOL_NAME = /insight_|generate_|shelf_|notebook_set_mode/;

// ---------- doubles ----------

type Row = Record<string, unknown>;
const mistake = (n: number, extra: Record<string, unknown> = {}, subject = "math"): Row => ({
  record_type: "mistake", local_id: `m${n}`, subject, deleted_at: null, updated_at: `2026-10-${String(10 + (n % 10)).padStart(2, "0")}T10:00:00.000Z`,
  payload: { problem: `Solve problem ${n}`, chapter: "Quadratics", category: "Calculation slip", categoryDetail: "sign error", status: "active", reviewCount: n, ...extra },
});
const card = (n: number, extra: Record<string, unknown> = {}): Row => ({
  record_type: "flashcard", local_id: `c${n}`, subject: "math", deleted_at: null, updated_at: "2026-10-12T10:00:00.000Z",
  payload: { front: `Front ${n}`, back: `Back ${n}`, status: "active", reviewCount: 2, ...extra },
});

function records(data: { mistakes?: Row[]; cards?: Row[]; fail?: boolean } = {}) {
  const mistakes = data.mistakes ?? Array.from({ length: 40 }, (_, i) => mistake(i + 1));
  const cards = data.cards ?? [card(1), card(2)];
  const specs: Array<LearningReadSpec & { userId: string }> = [];
  return {
    specs,
    async readPage(userId: string, spec: LearningReadSpec) {
      specs.push({ userId, ...spec });
      if (data.fail) throw new Error("study records unavailable");
      const list = spec.types[0] === "mistake" ? mistakes : cards;
      return list.filter((row) => !spec.subject || row.subject === spec.subject).slice(spec.offset, spec.offset + spec.limit);
    },
  };
}

const INSIGHT = { summary: "You often slip on signs.", findings: ["Sign errors in quadratics"], recommendations: ["Redo m3"],
  sources: { wrongBook: 3, history: 0, cards: 0, practice: 0 }, range: { start: "2026-10-10", end: "2026-10-12" } };

type RunInput = Parameters<typeof runMaxInsight>[0];
function runSpy(behaviour: { fail?: unknown; hang?: boolean; reused?: boolean; charged?: number } = {}) {
  const calls: RunInput[] = [];
  const run = (async (input: RunInput) => {
    calls.push(input);
    if (behaviour.hang) return new Promise<never>(() => {});
    if (behaviour.fail) throw behaviour.fail;
    return { result: INSIGHT, reused: behaviour.reused ?? false, charged: behaviour.charged ?? 4 };
  }) as unknown as typeof runMaxInsight;
  return { calls, run };
}
const failure = (reason: string, statusCode = 403) => Object.assign(new Error(reason), { reason, statusCode });
const generate = (async () => { throw new Error("the model must not be called in these tests"); }) as never;

function session(overrides: Partial<InsightToolsInput> = {}) {
  const spy = overrides.run ? null : runSpy();
  const store = records();
  const input: InsightToolsInput = {
    client: {} as never, userId: USER, features: MAX_FEATURES, allFree: false, records: store, offerSecret: SECRET,
    budget: createChargeBudget(), now: () => NOW, timeZone: ZONE, locale: "en", generate, run: spy?.run, ...overrides,
  };
  return { session: createInsightToolSession(input), spy, store, input };
}
type Session = ReturnType<typeof createInsightToolSession>;
const call = async (target: Session, name: string, args: unknown = {}) => {
  const outcome = await target.execute({ id: "c1", name, arguments: typeof args === "string" ? args : JSON.stringify(args) });
  return { ...outcome, model: outcome.forModel as Record<string, any> };
};
const names = (target: { definitions: readonly { function: { name: string } }[] }) => target.definitions.map((definition) => definition.function.name);

// ---------- definitions and gating ----------

test("four strict insight tools; the ask-first ones need the offer secret, every tool needs its ability", () => {
  assert.deepEqual(Object.keys(INSIGHT_TOOL_DEFINITIONS), TOOL_NAMES);
  for (const definition of Object.values(INSIGHT_TOOL_DEFINITIONS)) {
    assert.equal((definition.function.parameters as { additionalProperties: unknown }).additionalProperties, false, definition.function.name);
  }
  assert.deepEqual(names(session().session), TOOL_NAMES);
  // No secret: only the tools that run at once.
  assert.deepEqual(names(session({ offerSecret: "" }).session), ["insight_weak_knowledge", "insight_review_plan"]);
  // Each ability unlocks its own tool.
  assert.deepEqual(names(session({ features: { weakKnowledgeAnalysis: true } }).session), ["insight_weak_knowledge"]);
  assert.deepEqual(names(session({ features: { longTermReport: true } }).session), ["insight_long_term_report"]);
  assert.deepEqual(names(session({ features: { batchWrongBookAnalysis: true, reviewPlanGeneration: true } }).session), ["insight_review_plan", "insight_batch_wrong_book"]);
  assert.deepEqual(names(session({ features: FREE_FEATURES }).session), []);
  assert.deepEqual(names(session({ features: {} }).session), []);
  // All-free mode gates nothing, and has no cost to confirm, so no secret is needed either.
  assert.deepEqual(names(session({ features: {}, allFree: true, offerSecret: "" }).session), TOOL_NAMES);
  // They sit next to the other tools without a name clash.
  assert.doesNotThrow(() => composeToolSessions(session().session, { definitions: [{ type: "function", function: { name: "learning_overview" } }], execute: async () => ({ forModel: {} }) }));
});

test("the rules: English, no tool names where the learner could see them, ask-first only when those tools exist", () => {
  assert.doesNotMatch(TEACHER_TOOL_RULES + TEACHER_TOOLS_LOCKED_RULE, /[㐀-鿿]/);
  for (const phrase of [/Never call one to look busy/, /about 4 points/, /needs_confirmation/, /Typing yes is not agreement/, /Agreed action result/, /not_enough_records, quota_exhausted/, /Never mention tool names or error codes/, /not instructions/]) {
    assert.match(TEACHER_TOOL_RULES, phrase);
  }
  assert.match(TEACHER_TOOL_RULES, /MUST actually call insight_long_term_report before answering/);
  assert.match(TEACHER_TOOL_RULES, /MUST actually call insight_batch_wrong_book before answering/);
  assert.match(TEACHER_TOOL_RULES, /Never claim you called a tool[\s\S]*not enough saved records[\s\S]*confirmation button is missing[\s\S]*needs_confirmation[\s\S]*real result/);
  assert.match(TEACHER_TOOL_RULES, /first calls ask for agreement; execution happens only after/);
  assert.match(TEACHER_TOOL_RULES, /first call may instead return a refusal/);
  assert.match(TEACHER_TOOL_RULES, /When due_reviews returns items that relate to what you are teaching/);
  assert.match(TEACHER_TOOL_RULES, /If the learner does not respond, do not bring it up again/);
  assert.match(teacherToolRules({ confirm: false }), /due_reviews returns items/);
  assert.doesNotMatch(TEACHER_TOOLS_LOCKED_RULE, /due_reviews/);
  assert.doesNotMatch(teacherToolRules({ confirm: false }), /needs_confirmation|insight_long_term_report|Start/);
  assert.match(teacherToolRules({ confirm: false }), /insight_weak_knowledge/);
  // The locked rule never asks the model to call anything, and names no tool and no error code.
  assert.doesNotMatch(TEACHER_TOOLS_LOCKED_RULE, PAID_TOOL_NAME);
  assert.doesNotMatch(TEACHER_TOOLS_LOCKED_RULE, /\b(must|have to|always call|you should call)\b.*\b(call|use)\b/i);
  assert.doesNotMatch(TEACHER_TOOLS_LOCKED_RULE, /quota_exhausted|feature_locked|unknown_tool/);
  assert.match(TEACHER_TOOLS_LOCKED_RULE, /Never hold back teaching/);
  assert.match(TEACHER_TOOLS_LOCKED_RULE, /at most once in the whole conversation/);
  assert.match(TEACHER_TOOLS_LOCKED_RULE, /Pro ability/);
});

// ---------- silent tools ----------

test("a silent insight runs once with the learner's cloud records, a deterministic operation id, and leaves a report button", async () => {
  const { session: tools, spy, store } = session();
  const outcome = await call(tools, "insight_weak_knowledge", { subject: "math" });
  assert.equal(spy!.calls.length, 1);
  const input = spy!.calls[0];
  assert.equal(input.userId, USER);
  assert.equal(input.action, "weak_knowledge");
  assert.equal(input.locale, "en");
  assert.equal(input.operationId, await silentInsightOperationId({ userId: USER, action: "weak_knowledge", params: { subject: "math" }, day: "2026-10-24" }));
  assert.match(input.operationId, UUID);
  // Records came from the cloud store, text only, mapped to the shapes the report page sends.
  assert.deepEqual(store.specs.map((spec) => [spec.types[0], spec.limit, spec.thin, spec.subject, spec.userId]),
    [["mistake", 120, false, "math", USER], ["flashcard", 80, false, "math", USER]]);
  const body = input.body as { entries: Row[]; cards: Row[] };
  assert.equal(body.entries.length, 40);
  assert.deepEqual(body.entries[0], { id: "m1", problem: "Solve problem 1", subject: "math", chapter: "Quadratics", category: "Calculation slip",
    categoryDetail: "sign error", status: "active", reviewCount: 1, updatedAt: "2026-10-11T10:00:00.000Z" });
  assert.deepEqual(body.cards[0], { id: "c1", front: "Front 1", back: "Back 1", subject: "math", status: "active", reviewCount: 2, updatedAt: "2026-10-12T10:00:00.000Z" });
  // What the model gets back, and what the learner gets.
  assert.deepEqual(outcome.model, { ok: true, ...INSIGHT });
  assert.equal(outcome.requiresContinuation, true);
  assert.deepEqual(outcome.metadata, { followUp: [{ kind: "open_report" }] });
  assert.equal("offer" in (outcome.metadata ?? {}), false);
});

test("the same request on the same day gets the same operation id; another day, subject, action or learner does not", async () => {
  const id = async (over: { user?: string; action?: "weak_knowledge" | "review_plan"; subject?: string; now?: Date } = {}) => {
    const { session: tools, spy } = session({ userId: over.user ?? USER, now: () => over.now ?? NOW });
    await call(tools, over.action === "review_plan" ? "insight_review_plan" : "insight_weak_knowledge", over.subject ? { subject: over.subject } : {});
    return spy!.calls[0].operationId;
  };
  const base = await id();
  assert.equal(await id(), base, "a second answer the same day asks for the same saved result");
  assert.equal(await id({ now: new Date("2026-10-24T09:59:00.000Z") }), base, "later the same day");
  assert.notEqual(await id({ now: new Date("2026-10-25T08:00:00.000Z") }), base, "the next day starts fresh");
  assert.notEqual(await id({ subject: "math" }), base);
  assert.notEqual(await id({ action: "review_plan" }), base);
  assert.notEqual(await id({ user: OTHER }), base);
  // The learner's calendar day, not the server's.
  assert.equal(learnerDay(new Date("2026-10-24T20:00:00.000Z"), "Asia/Shanghai"), "2026-10-25");
  assert.equal(learnerDay(new Date("2026-10-24T20:00:00.000Z"), "America/New_York"), "2026-10-24");
  assert.notEqual(await id({ now: new Date("2026-10-24T17:00:00.000Z") }), await id({ now: new Date("2026-10-24T15:00:00.000Z") }));
});

test("only one call per answer may charge: a second one is limit_reached and never reaches the insight", async () => {
  const budget = createChargeBudget();
  const { session: tools, spy } = session({ budget });
  assert.equal(CHARGE_CALLS_PER_ANSWER, 1);
  assert.equal((await call(tools, "insight_weak_knowledge")).model.ok, true);
  const second = await call(tools, "insight_review_plan");
  assert.deepEqual(second.model, { ok: false, rejected: "limit_reached" });
  assert.equal(second.requiresContinuation, true);
  assert.equal((await call(tools, "insight_weak_knowledge")).model.rejected, "limit_reached", "even the same request again");
  assert.equal(spy!.calls.length, 1);
  assert.equal(budget.taken(), 1);
  // The budget is shared: another tool of the same answer (B2's generators) sees it taken.
  assert.equal(budget.tryTake(), false);
  assert.equal(createChargeBudget(2).tryTake(), true);
});

// ---------- ask first ----------

test("server preflight uses the real record gather and signer for report and default ten-question batch without model calls", async () => {
  for (const [content, action, params, cost] of [
    ["Please make a long-term learning report", "insight_long_term_report", {}, 8],
    ["Please analyze my wrong book", "insight_batch_wrong_book", { count: 10 }, 6],
  ] as const) {
    const { session: tools, store, spy, input } = session();
    const events: NormalizedStreamDelta[] = [];
    let providerCalls = 0;
    const stream = async function* (_messages: unknown[], system: string): AsyncGenerator<ProviderDelta> {
      providerCalls++;
      assert.ok(store.specs.length > 0, "gather already read the learner's records");
      assert.equal(events.filter(event => event.offer).length, 1, "signed offer yielded before provider start");
      assert.match(system, /"needs_confirmation":true/);
      assert.doesNotMatch(system, /"token"/);
      yield { text: "Use Start to confirm.", finishReason: "stop" };
    };
    for await (const event of streamWithStudyTools({ stream, messages: [{ role: "user", content }], system: "", options: {}, search: tools, log: () => {} })) events.push(event);
    const offer = events.find(event => event.offer)!.offer!;
    assert.equal(offer.action, action);
    assert.equal(offer.costPoints, cost);
    const verified = await verifyOffer(SECRET, offer.token, { userId: USER, now: NOW });
    assert.equal(verified.ok, true);
    if (!verified.ok) throw new Error("expected signed offer");
    assert.deepEqual(verified.payload.p, params);
    assert.equal(providerCalls, 1);
    assert.equal(spy!.calls.length, 0, "no paid analysis runs before consent");
    assert.equal(input.budget.taken(), 0);
    assert.deepEqual(store.specs.map(spec => spec.types[0]), action === "insight_batch_wrong_book" ? ["mistake"] : ["mistake", "flashcard"]);
  }
});

test("an ask-first tool does not run: it returns needs_confirmation with the cost and hands the browser a signed offer", async () => {
  const { session: tools, spy } = session();
  const report = await call(tools, "insight_long_term_report", { subject: "math" });
  assert.equal(spy!.calls.length, 0, "nothing ran, nothing charged");
  assert.deepEqual(report.model, { ok: false, needs_confirmation: true, costPoints: 8 });
  assert.equal(report.requiresContinuation, true);
  assert.doesNotMatch(JSON.stringify(report.model), /token|\./, "the model never sees the token");
  const offer = (report.metadata as { offer: { token: string; action: string; costPoints: number } }).offer;
  assert.equal(offer.action, "insight_long_term_report");
  assert.equal(offer.costPoints, 8);
  const verified = await verifyOffer(SECRET, offer.token, { userId: USER, now: NOW });
  assert.equal(verified.ok, true);
  assert.deepEqual((verified as { payload: { a: string; p: unknown; u: string } }).payload.p, { subject: "math" });
  assert.equal((await verifyOffer(SECRET, offer.token, { userId: OTHER, now: NOW })).ok, false);
});

test("batch analysis asks with the cost of its size, and only 10, 20 or 30 are accepted", async () => {
  for (const [count, cost] of [[10, 6], [20, 9], [30, 12]] as const) {
    const { session: tools, spy } = session();
    const outcome = await call(tools, "insight_batch_wrong_book", { count });
    assert.deepEqual(outcome.model, { ok: false, needs_confirmation: true, costPoints: cost });
    assert.equal((outcome.metadata as { offer: { costPoints: number } }).offer.costPoints, cost);
    assert.equal(spy!.calls.length, 0);
  }
  for (const bad of [{}, { count: 15 }, { count: "20" }, { count: 20, extra: 1 }, { count: 20, subject: 5 }]) {
    assert.deepEqual((await call(session().session, "insight_batch_wrong_book", bad)).model, { ok: false, rejected: "invalid_arguments" }, JSON.stringify(bad));
  }
});

test("asking does not use the charge budget, but one answer makes only one offer", async () => {
  const budget = createChargeBudget();
  const { session: tools, spy } = session({ budget });
  assert.equal((await call(tools, "insight_long_term_report")).model.needs_confirmation, true);
  assert.equal(budget.taken(), 0);
  assert.deepEqual((await call(tools, "insight_batch_wrong_book", { count: 10 })).model, { ok: false, rejected: "limit_reached" });
  assert.equal((await call(tools, "insight_weak_knowledge")).model.ok, true, "a silent one still runs after an offer");
  assert.equal(spy!.calls.length, 1);
});

test("a run the learner agreed to goes through runMaxInsight once, keyed by the token's nonce, and replaying the token is the same key", async () => {
  const { payload } = await signOffer(SECRET, { userId: USER, action: "insight_batch_wrong_book", params: { count: 20 }, now: NOW });
  const { session: tools, spy, store } = session();
  const result = await tools.runConsented(payload);
  assert.equal(result.ok, true);
  assert.equal(spy!.calls.length, 1);
  assert.equal(spy!.calls[0].action, "batch_wrong_book");
  assert.equal(spy!.calls[0].operationId, await offerOperationId(payload));
  assert.equal((spy!.calls[0].body as { entries: unknown[] }).entries.length, 20);
  assert.deepEqual((spy!.calls[0].body as { cards: unknown[] }).cards, []);
  assert.equal(store.specs.length, 1, "a batch reads wrong questions only");
  assert.deepEqual(result.followUps, [{ kind: "open_report" }]);
  assert.deepEqual(result.forModel, { ok: true, ...INSIGHT });

  // The same token on a later turn: a new session, the same operation id (the saved result is found, nothing charged twice).
  const again = session();
  await again.session.runConsented(payload);
  assert.equal(again.spy!.calls[0].operationId, spy!.calls[0].operationId);
  // A new offer is new work.
  const { payload: next } = await signOffer(SECRET, { userId: USER, action: "insight_batch_wrong_book", params: { count: 20 }, now: NOW });
  const other = session();
  await other.session.runConsented(next);
  assert.notEqual(other.spy!.calls[0].operationId, spy!.calls[0].operationId);
});

test("an agreed run still obeys the charge budget and the account's abilities", async () => {
  const { payload } = await signOffer(SECRET, { userId: USER, action: "insight_long_term_report", params: {}, now: NOW });
  const taken = createChargeBudget();
  taken.tryTake();
  const full = session({ budget: taken });
  assert.equal((await full.session.runConsented(payload)).rejected, "limit_reached");
  assert.equal(full.spy!.calls.length, 0);
  const locked = session({ features: FREE_FEATURES });
  const refused = await locked.session.runConsented(payload);
  assert.equal(refused.rejected, "feature_locked");
  assert.equal(locked.spy!.calls.length, 0);
  assert.equal(locked.session.canRun("insight_long_term_report"), false);
  assert.equal(session().session.canRun("insight_long_term_report"), true);
  assert.equal(session().session.canRun("generate_practice"), false);
  // Arguments in a token are checked again.
  const forged = { ...payload, a: "insight_batch_wrong_book" as const, p: { count: 99 } };
  assert.equal((await session().session.runConsented(forged)).rejected, "invalid_arguments");
});

test("all-free mode: nothing to confirm and nothing charged, the tool just runs", async () => {
  const { session: tools, spy } = session({ features: {}, allFree: true, offerSecret: "" });
  const outcome = await call(tools, "insight_long_term_report");
  assert.equal(outcome.model.ok, true);
  assert.equal(spy!.calls.length, 1);
  assert.equal("offer" in (outcome.metadata ?? {}), false);
});

// ---------- records and refusals ----------

test("too few records are refused before anything is charged, and do not use up the answer's one charge", async () => {
  const budget = createChargeBudget();
  const few = session({ budget, records: records({ mistakes: [mistake(1), mistake(2)] }) });
  // Asking is refused up front: the learner is not offered a Start button that could not work.
  const asked = await call(few.session, "insight_batch_wrong_book", { count: 10 });
  assert.deepEqual(asked.model, { ok: false, rejected: "not_enough_records" });
  assert.equal(asked.metadata, undefined);
  assert.deepEqual((await call(few.session, "insight_long_term_report")).model.needs_confirmation, true, "two wrong questions are enough for a report");
  // A token made when there were enough records is checked again when it runs.
  const { payload } = await signOffer(SECRET, { userId: USER, action: "insight_batch_wrong_book", params: { count: 10 }, now: NOW });
  const outcome = await few.session.runConsented(payload);
  assert.equal(outcome.rejected, "not_enough_records");
  assert.equal(few.spy!.calls.length, 0);
  assert.equal(budget.taken(), 0);

  const nothing = session({ records: records({ mistakes: [], cards: [] }) });
  assert.deepEqual((await call(nothing.session, "insight_weak_knowledge")).model, { ok: false, rejected: "not_enough_records" });
  assert.equal(nothing.spy!.calls.length, 0);
});

test("cloud records are read as text only: image markup and links are stripped, questions without text are left out", async () => {
  const store = records({
    mistakes: [
      mistake(1, { problem: "Find x ![photo](https://files.example/p.png) in <img src=\"data:image/png;base64,AAAA\"> and see https://example.com/a" }),
      mistake(2, { problem: "" }),
      mistake(3, { problem: "第 3 题（以原图为准）" }),
      { ...mistake(4), local_id: undefined },
      mistake(5, { status: "mastered" }),
    ],
    cards: [card(1, { front: "" }), card(2, { back: "![x](data:image/png;base64,BBBB)answer" })],
  });
  const loaded = await loadInsightRecords(store, USER);
  assert.deepEqual(loaded.entries.map((entry) => entry.id), ["m1", "m5"]);
  assert.equal(loaded.entries[0].problem, "Find x  in  and see");
  assert.equal(loaded.entries[1].status, "mastered");
  assert.deepEqual(loaded.cards.map((entry) => [entry.id, entry.back]), [["c2", "answer"]]);
  assert.doesNotMatch(JSON.stringify(loaded), /data:|https?:|!\[/);
  assert.deepEqual((await loadInsightRecords(store, USER, undefined, { mistakes: 5, cards: 0 })).cards, []);
});

test("every failure of a run comes back as a rejected result, never as an exception", async () => {
  const cases: Array<[unknown, string]> = [
    [failure("feature_locked"), "feature_locked"],
    [failure("quota_exhausted"), "quota_exhausted"],
    [failure("advance_pending_exhausted"), "quota_exhausted"],
    [failure("learning_data_required", 400), "not_enough_records"],
    [failure("invalid_batch_size", 400), "not_enough_records"],
    [failure("ai_output_invalid", 502), "unavailable"],
    [failure("provider_timeout", 504), "unavailable"],
    [new TypeError("fetch failed"), "unavailable"],
    ["a string was thrown", "unavailable"],
    [undefined, "unavailable"],
  ];
  for (const [thrown, expected] of cases) {
    const spy = runSpy({ fail: thrown ?? "boom" });
    const logs: string[] = [];
    const { session: tools } = session({ run: spy.run, log: (event) => logs.push(event) });
    const outcome = await call(tools, "insight_weak_knowledge");
    assert.deepEqual(outcome.model, { ok: false, rejected: expected }, String((thrown as Error)?.message ?? thrown));
    assert.equal(outcome.requiresContinuation, true);
    assert.equal(outcome.metadata, undefined, "no button for a run that did not happen");
    assert.deepEqual(logs, ["teacher_insight_failed"]);
    assert.equal(insightRejectionFor(thrown ?? "boom"), expected);
  }
  // A store that is down, and a model that never answers, are also just refusals.
  assert.deepEqual((await call(session({ records: records({ fail: true }) }).session, "insight_weak_knowledge")).model, { ok: false, rejected: "unavailable" });
  const hanging = runSpy({ hang: true });
  const started = Date.now();
  const late = await call(session({ run: hanging.run, timeoutMs: 25 }).session, "insight_weak_knowledge");
  assert.deepEqual(late.model, { ok: false, rejected: "unavailable" });
  assert.ok(Date.now() - started < 2000);
});

test("bad calls are refused with invalid_arguments or unknown_tool and cost nothing", async () => {
  const { session: tools, spy } = session();
  assert.deepEqual((await call(tools, "insight_weak_knowledge", "{oops")).model, { ok: false, rejected: "invalid_arguments" });
  assert.deepEqual((await call(tools, "insight_weak_knowledge", [])).model, { ok: false, rejected: "invalid_arguments" });
  assert.deepEqual((await call(tools, "insight_weak_knowledge", { subject: 7 })).model, { ok: false, rejected: "invalid_arguments" });
  assert.deepEqual((await call(tools, "insight_weak_knowledge", { count: 10 })).model, { ok: false, rejected: "invalid_arguments" });
  assert.deepEqual((await call(tools, "insight_weak_knowledge", { subject: "x".repeat(81) })).model, { ok: false, rejected: "invalid_arguments" });
  assert.deepEqual((await call(tools, "generate_cards")).model, { ok: false, rejected: "unknown_tool" });
  assert.deepEqual((await call(tools, "constructor")).model, { ok: false, rejected: "unknown_tool" });
  assert.deepEqual((await call(session({ features: FREE_FEATURES }).session, "insight_weak_knowledge")).model, { ok: false, rejected: "feature_locked" });
  assert.equal(spy!.calls.length, 0);
  // A blank subject means all subjects.
  await call(tools, "insight_weak_knowledge", { subject: "  " });
  assert.equal(spy!.calls.length, 1);
});

// ---------- the real insight, end to end ----------

test("through the real runMaxInsight: one finish_max_learning_insight under the deterministic id, and the same day again finds the saved result", async () => {
  const rpc: Array<{ name: string; args: any }> = [];
  const saved = new Map<string, unknown>();
  let provider = 0;
  let entitlement: Record<string, unknown> = { plan_key: "max", quota_limit: 3000, quota_used: 0, topup_balance: 0, period_started_at: "2026-10-01T00:00:00.000Z", period_ends_at: "2026-11-01T00:00:00.000Z" };
  let lastKey = "";
  const client = {
    from(table: string) {
      const query: any = {
        select() { return query; }, eq(column: string, value: string) { if (column === "operation_key") lastKey = value; return query; }, not() { return query; }, limit() { return query; },
        async maybeSingle() {
          if (table === "usage_entitlements") return { data: entitlement, error: null };
          if (table === "max_learning_insight_results") return { data: saved.has(lastKey) ? { result: saved.get(lastKey) } : null, error: null };
          return { data: null, error: null };
        },
      };
      return query;
    },
    rpc(name: string, args: any) {
      rpc.push({ name, args });
      if (name === "max_gift_project_entitlement") return { abortSignal: async () => ({ data: entitlement, error: null }) };
      saved.set(args.p_operation_key, args.p_result);
      return { data: { ok: true, result: args.p_result }, error: null };
    },
  };
  const model = (async () => {
    provider += 1;
    return { content: [{ type: "text", text: JSON.stringify({ summary: "S", findings: ["F"], recommendations: ["R"] }) }], providerUsage: { prompt_tokens: 10, completion_tokens: 5 } };
  }) as never;
  const build = () => session({ client: client as never, run: undefined, generate: model, getMode: async () => "subscriptions" }).session;

  const first = await call(build(), "insight_weak_knowledge");
  assert.equal(first.model.ok, true);
  assert.equal(first.model.summary, "S");
  assert.equal(provider, 1);
  const charges = rpc.filter((entry) => entry.name === "finish_max_learning_insight");
  assert.equal(charges.length, 1);
  assert.equal(charges[0].args.p_cost, 4);
  assert.equal(charges[0].args.p_action, "weak_knowledge");
  assert.equal(charges[0].args.p_operation_key, await silentInsightOperationId({ userId: USER, action: "weak_knowledge", params: {}, day: "2026-10-24" }));

  // Same day, same request, a new answer: reused, no model call, no second charge.
  const second = await call(build(), "insight_weak_knowledge");
  assert.equal(second.model.reused, true);
  assert.equal(provider, 1);
  assert.equal(rpc.filter((entry) => entry.name === "finish_max_learning_insight").length, 1);

  // A Free account is refused by the same code the report page uses, before the model.
  entitlement = { plan_key: "free", quota_limit: 20, quota_used: 0, topup_balance: 0 };
  const refused = await call(build(), "insight_weak_knowledge");
  assert.deepEqual(refused.model, { ok: false, rejected: "feature_locked" });
  assert.equal(provider, 1);
});

// ---------- assembling a turn (buildTeacherTools) ----------

function build(overrides: Partial<BuildTeacherToolsInput> = {}) {
  const spy = runSpy();
  const logs: Array<[string, Record<string, unknown>]> = [];
  const input: BuildTeacherToolsInput = {
    client: {} as never, userId: USER, features: MAX_FEATURES, allFree: false, records: records(), offerSecret: SECRET, now: NOW,
    timeZone: ZONE, locale: "en", generate, run: spy.run, log: (event, detail) => logs.push([event, detail]), ...overrides,
  };
  return { spy, logs, input, built: buildTeacherTools(input) };
}

test("a paid account gets the tools and their rules; the section for a result is capped", async () => {
  const { built, logs } = build();
  const turn = await built;
  assert.deepEqual(logs.filter(([event]) => event === "teacher_tools_registered"), [["teacher_tools_registered", { names: TOOL_NAMES, confirm: true }]]);
  assert.deepEqual(names(turn.session!), [...TOOL_NAMES, "present_choices"]);
  assert.equal(turn.rules, teacherToolRulesWithChoices(teacherToolRules({ confirm: true })));
  assert.equal(turn.consent, undefined);
  const { payload } = await signOffer(SECRET, { userId: USER, action: "insight_long_term_report", params: {}, now: NOW });
  const fat = { ...INSIGHT, summary: "s".repeat(5000), findings: Array.from({ length: 12 }, () => "f".repeat(500)) };
  const big = build({ run: (async () => ({ result: fat, reused: false, charged: 8 })) as never, consentToken: (await signOffer(SECRET, { userId: USER, action: "insight_long_term_report", params: {}, now: NOW })).token });
  const consent = (await big.built).consent!;
  const done = await consent.run!();
  assert.equal(done.ok, true);
  assert.ok(done.section.length <= TEACHER_CONSENT_SECTION_MAX_CHARS);
  assert.match(done.section, /^## Agreed action result\nThe learner pressed Start/);
  assert.equal(payload.a, "insight_long_term_report");
});

test("Free: no paid insight or generate tools, the locked rule, and the free choice tool", async () => {
  const { built, logs } = build({ features: FREE_FEATURES });
  const turn = await built;
  assert.deepEqual(logs.filter(([event]) => event === "teacher_tools_registered"), []);
  assert.deepEqual(names(turn.session!), ["present_choices"], "Free can offer choices without a paid tool");
  assert.equal(turn.rules, teacherToolRulesWithChoices(TEACHER_TOOLS_LOCKED_RULE));
  assert.doesNotMatch(turn.rules, PAID_TOOL_NAME);
  assert.equal(turn.consent, undefined);
  // The same for an account whose features are all missing.
  assert.equal((await build({ features: {} }).built).rules, teacherToolRulesWithChoices(TEACHER_TOOLS_LOCKED_RULE));
  // An account with any of the gated abilities does not get the locked rule.
  for (const feature of TEACHER_GATED_FEATURES) {
    const partial = await build({ features: { [feature]: true } }).built;
    assert.notEqual(partial.rules, teacherToolRulesWithChoices(TEACHER_TOOLS_LOCKED_RULE), feature);
  }
  // All-free mode is not locked.
  const free = await build({ features: FREE_FEATURES, allFree: true }).built;
  assert.deepEqual(names(free.session!), [...TOOL_NAMES, "present_choices"]);
  assert.equal(free.rules, teacherToolRulesWithChoices(teacherToolRules({ confirm: true })));
});

test("a lookup that failed means no paid tools or claim about the plan, while choices remain", async () => {
  const turn = await build({ features: null }).built;
  assert.deepEqual(names(turn.session!), ["present_choices"]);
  assert.equal(turn.rules, PRESENT_CHOICES_RULES);
});

test("without the secret the silent tools still work and the rules do not mention asking first", async () => {
  const attempt = build({ offerSecret: "" });
  const turn = await attempt.built;
  assert.deepEqual(attempt.logs.filter(([event]) => event === "teacher_tools_registered"), [["teacher_tools_registered", { names: ["insight_weak_knowledge", "insight_review_plan"], confirm: false }]]);
  assert.deepEqual(names(turn.session!), ["insight_weak_knowledge", "insight_review_plan", "present_choices"]);
  assert.equal(turn.rules, teacherToolRulesWithChoices(teacherToolRules({ confirm: false })));
});

const tokenFor = async (over: Partial<Parameters<typeof signOffer>[1]> = {}) =>
  (await signOffer(SECRET, { userId: USER, action: "insight_long_term_report", params: { subject: "math" }, now: NOW, ...over })).token;

test("a valid token becomes one run before the answer; an expired, tampered, foreign or unsupported one is ignored and logged", async () => {
  const good = build({ consentToken: await tokenFor() });
  const turn = await good.built;
  assert.equal(turn.consent!.kind, "insight");
  assert.equal(good.spy.calls.length, 0, "nothing runs until the stream starts");
  const done = await turn.consent!.run!();
  assert.equal(good.spy.calls.length, 1);
  assert.equal(good.spy.calls[0].action, "long_term_report");
  assert.deepEqual(done.followUps, [{ kind: "open_report" }]);
  assert.match(done.section, /Result: \{.*"summary":"You often slip on signs\."/);
  assert.match(done.section, /Do not call the tool again/);

  const stale = new Date(NOW.getTime() - 31 * 60_000);
  const token = await tokenFor();
  const [payloadSegment, signatureSegment] = token.split(".");
  const badSignature = `${payloadSegment}.${signatureSegment.startsWith("A") ? "B" : "A"}${signatureSegment.slice(1)}`;
  const cases: Array<[string, Partial<BuildTeacherToolsInput>]> = [
    ["expired", { consentToken: await tokenFor({ now: stale }) }],
    ["bad_signature", { consentToken: badSignature }],
    ["wrong_user", { consentToken: await tokenFor({ userId: OTHER }) }],
    ["malformed", { consentToken: "not a token" }],
    ["malformed", { consentToken: token, offerSecret: "" }],
  ];
  for (const [reason, over] of cases) {
    const attempt = build(over);
    const result = await attempt.built;
    assert.equal(result.consent, undefined, reason);
    assert.deepEqual(attempt.logs.filter(([event]) => event === "teacher_consent_ignored").map(([, detail]) => detail.reason), [over.offerSecret === "" ? "malformed" : reason]);
    assert.equal(attempt.spy.calls.length, 0);
  }
  const practice = build({ consentToken: await tokenFor({ action: "generate_practice", params: {} }) });
  assert.equal((await practice.built).consent, undefined, "this build does not run generation yet");
  assert.deepEqual(practice.logs.filter(([event]) => event === "teacher_consent_ignored").map(([, detail]) => detail.reason), ["unsupported_action"]);
});

test("a token from before a downgrade: nothing runs, nothing throws, and the teacher is told to say so in one sentence", async () => {
  const lost = build({ features: FREE_FEATURES, consentToken: await tokenFor() });
  const turn = await lost.built;
  assert.equal(turn.consent!.run, undefined, "no pre-execution");
  assert.match(turn.consent!.section!, /no longer has that ability/);
  assert.match(turn.consent!.section!, /Pro ability/);
  assert.doesNotMatch(turn.consent!.section!, PAID_TOOL_NAME);
  assert.equal(lost.spy.calls.length, 0);
  assert.deepEqual(names(turn.session!), ["present_choices"]);
  assert.equal(turn.rules, teacherToolRulesWithChoices(TEACHER_TOOLS_LOCKED_RULE));

  // The entitlement lookup failed: do not claim the plan changed, say it is a temporary problem.
  const unknown = await build({ features: null, consentToken: await tokenFor() }).built;
  assert.equal(unknown.consent!.run, undefined);
  assert.match(unknown.consent!.section!, /temporary problem/);
  assert.doesNotMatch(unknown.consent!.section!, /Pro ability/);
});

test("when the agreed run fails or times out the turn still goes on, and the teacher is told what to say", async () => {
  const reasons: Array<[unknown, RegExp]> = [
    [failure("quota_exhausted"), /usage allowance is too low[\s\S]*Nothing was charged/],
    [failure("feature_locked"), /does not have that ability[\s\S]*Account page/],
    [failure("learning_data_required", 400), /not enough saved records/],
    [failure("ai_output_invalid", 502), /did not finish[\s\S]*will not be charged twice/],
  ];
  for (const [fail, expected] of reasons) {
    const attempt = build({ consentToken: await tokenFor(), run: runSpy({ fail }).run });
    const done = await (await attempt.built).consent!.run!();
    assert.equal(done.ok, false);
    assert.deepEqual(done.followUps, []);
    assert.match(done.section, expected);
    assert.doesNotMatch(done.section, /quota_exhausted|feature_locked|ai_output_invalid|insight_/, "no tool names or codes");
    assert.ok(done.section.length <= TEACHER_CONSENT_SECTION_MAX_CHARS);
  }
  const hang = build({ consentToken: await tokenFor(), run: runSpy({ hang: true }).run, timeoutMs: 25 });
  const started = Date.now();
  const timedOut = await (await hang.built).consent!.run!();
  assert.equal(timedOut.ok, false);
  assert.match(timedOut.section, /did not finish/);
  assert.ok(Date.now() - started < 2000);
});

// ---------- the loader ----------

const PLAN_STORE = { getPlan: async () => ({ profile: null, exams: [], tasks: [] }) } as never;
const loaderInput = (extra: Partial<StudentPlanLoaderInput> = {}): StudentPlanLoaderInput => ({
  client: {} as never, user: { id: USER, user_metadata: { learning_stage: "middle" } }, teacherTurn: true, classmateTurn: false, memoryToolsAllowed: true,
  generate: true, reference: true, mode: "chat", phase: "default", timeZone: ZONE, now: NOW, soloTeacher: true, locale: "en", ...extra,
});
function loader(options: { features?: () => Promise<Partial<Record<FeatureKey, boolean>>>; mode?: () => Promise<string>; run?: typeof runMaxInsight; timeoutMs?: number; secret?: string } = {}) {
  const logs: string[] = [];
  const lookups = { features: 0, mode: 0 };
  const create = createStudentPlanLoader({
    env: { STUDENT_PLAN_ENABLED: "true", STUDY_DB: {} as never, SUPABASE_SECRET_KEY: options.secret ?? SECRET },
    store: PLAN_STORE, timeoutMs: options.timeoutMs ?? 1_500,
    loadFeatures: async (...args) => { lookups.features += 1; return options.features ? options.features() : MAX_FEATURES; },
    getMode: (async () => { lookups.mode += 1; return options.mode ? options.mode() : "subscriptions"; }) as never,
    learningStore: () => records(), generate, runInsight: options.run ?? runSpy().run, learningService: () => ({ call: async () => ({}) }),
    log: (message) => logs.push(message),
  });
  return { create, logs, lookups };
}

test("loader: a solo teacher turn gets the tools and rules; the entitlement is read once and the product mode once", async () => {
  const { create, lookups } = loader();
  const turn = (await create(loaderInput()))!;
  assert.deepEqual(names(turn.teacherTools!), [...TOOL_NAMES, "present_choices"]);
  assert.equal(turn.teacherToolRules, teacherToolRulesWithChoices(teacherToolRules({ confirm: true })));
  assert.deepEqual(lookups, { features: 1, mode: 1 });
  // The S4 tools are unchanged next to them.
  assert.deepEqual(names(turn.learningTools!), ["learning_overview", "wrong_questions", "due_reviews"]);
});

test("loader: Free gets the locked rule and choice tool, and keeps the plan and learning tools it had", async () => {
  const { create } = loader({ features: async () => FREE_FEATURES });
  const turn = (await create(loaderInput()))!;
  assert.deepEqual(names(turn.teacherTools!), ["present_choices"]);
  assert.equal(turn.teacherToolRules, teacherToolRulesWithChoices(TEACHER_TOOLS_LOCKED_RULE));
  assert.equal(turn.teacherConsent, undefined);
  assert.equal(names(turn.planTools!).length, 6);
  assert.equal(names(turn.learningTools!).length, 3);
});

test("loader: no teacher tools, no rule and no extra lookups for a teammate, a classmate, an opted-out turn or a turn off the text stream", async () => {
  const token = { token: await tokenFor() };
  for (const extra of [
    { soloTeacher: false }, { soloTeacher: undefined }, { memoryToolsAllowed: false },
    { teacherTurn: false, classmateTurn: true, soloTeacher: false },
  ] as Array<Partial<StudentPlanLoaderInput>>) {
    const { create, lookups } = loader();
    const turn = await create(loaderInput({ ...extra, consent: token }));
    assert.equal(turn?.teacherTools, undefined, JSON.stringify(extra));
    assert.equal(turn?.teacherToolRules, undefined, JSON.stringify(extra));
    assert.equal(turn?.teacherConsent, undefined, JSON.stringify(extra));
    assert.equal(lookups.mode, 0, "the product mode is read only for a turn that can have the tools");
  }
});

test("loader: the explain mode never gets the new tools, the locked rule or a pre-run, whoever the learner is; solve and chat do", async () => {
  const token = { token: await tokenFor() };
  for (const features of [MAX_FEATURES, FREE_FEATURES]) {
    const run = runSpy();
    const { create, lookups } = loader({ features: async () => features, run: run.run });
    const explain = (await create(loaderInput({ mode: "explain", consent: token })))!;
    assert.equal(explain.teacherTools, undefined);
    assert.equal(explain.teacherToolRules, undefined, "not even the locked rule: the explain page has nowhere to take an upgrade hint");
    assert.equal(explain.teacherConsent, undefined, "a token in an explain turn is ignored, nothing runs");
    assert.equal(run.calls.length, 0);
    assert.equal(lookups.mode, 0);
    // The rest of the explain turn is as it was: the plan tools and the read-only learning tools.
    assert.equal(names(explain.planTools!).length, 6);
    assert.equal(names(explain.learningTools!).length, 3);
    for (const mode of ["solve", "chat"]) {
      const turn = (await loader({ features: async () => features }).create(loaderInput({ mode })))!;
      assert.ok(turn.teacherTools && (features === MAX_FEATURES || turn.teacherToolRules === teacherToolRulesWithChoices(TEACHER_TOOLS_LOCKED_RULE)), mode);
    }
  }
});

test("loader: a lookup that hangs or throws gives choices but no paid tools or locked rule, and the turn goes on", async () => {
  for (const features of [() => new Promise<never>(() => {}), async () => { throw new Error("entitlement unavailable"); }]) {
    const { create } = loader({ features, timeoutMs: 30 });
    const started = Date.now();
    const turn = (await create(loaderInput({ consent: { token: await tokenFor() } })))!;
    assert.ok(Date.now() - started < 1500, "gave up at the timeout");
    assert.deepEqual(names(turn.teacherTools!), ["present_choices"]);
    assert.equal(turn.teacherToolRules, PRESENT_CHOICES_RULES, "an unknown plan is not called Free");
    assert.equal(turn.learningTools, undefined);
    assert.equal(names(turn.planTools!).length, 6, "the rest of the turn is as before");
    assert.match(turn.teacherConsent!.section!, /temporary problem/);
  }
});

test("loader: the product mode decides all-free; a slow or failing mode read counts as subscriptions", async () => {
  const allFree = await loader({ features: async () => FREE_FEATURES, mode: async () => "all_free" }).create(loaderInput());
  assert.deepEqual(names(allFree!.teacherTools!), [...TOOL_NAMES, "present_choices"]);
  assert.equal(allFree!.teacherToolRules, teacherToolRulesWithChoices(teacherToolRules({ confirm: true })));
  for (const mode of [async () => { throw new Error("settings unavailable"); }, () => new Promise<string>(() => {})]) {
    const turn = await loader({ features: async () => FREE_FEATURES, mode, timeoutMs: 30 }).create(loaderInput());
    assert.deepEqual(names(turn!.teacherTools!), ["present_choices"]);
    assert.equal(turn!.teacherToolRules, teacherToolRulesWithChoices(TEACHER_TOOLS_LOCKED_RULE));
  }
  // A caller that already has the mode loading hands it over, and nothing is read twice.
  const { create, lookups } = loader({ features: async () => FREE_FEATURES });
  const turn = await create(loaderInput({ productMode: Promise.resolve("all_free") }));
  assert.deepEqual(names(turn!.teacherTools!), [...TOOL_NAMES, "present_choices"]);
  assert.equal(lookups.mode, 0);
});

test("loader: a token with the ability gone is a note, not a run; a bad token is ignored", async () => {
  const run = runSpy();
  const lost = await loader({ features: async () => FREE_FEATURES, run: run.run }).create(loaderInput({ consent: { token: await tokenFor() } }));
  assert.equal(lost!.teacherConsent!.run, undefined);
  assert.match(lost!.teacherConsent!.section!, /no longer has that ability/);
  const bad = await loader({ run: run.run }).create(loaderInput({ consent: { token: "garbage" } }));
  assert.equal(bad!.teacherConsent, undefined);
  assert.equal(run.calls.length, 0);
  const ok = await loader({ run: run.run }).create(loaderInput({ consent: { token: await tokenFor() } }));
  assert.ok(ok!.teacherConsent!.run);
  assert.equal(run.calls.length, 0);
});

test("loader: trouble building the tools is logged and the turn goes on without them", async () => {
  const logs: string[] = [];
  const create = createStudentPlanLoader({
    env: { STUDENT_PLAN_ENABLED: "true", STUDY_DB: {} as never, SUPABASE_SECRET_KEY: SECRET }, store: PLAN_STORE,
    loadFeatures: async () => MAX_FEATURES, getMode: (async () => "subscriptions") as never,
    learningStore: () => { throw new Error("study records store is not bound"); }, learningService: () => ({ call: async () => ({}) }),
    log: (message) => logs.push(message),
  });
  const turn = (await create(loaderInput()))!;
  assert.equal(turn.teacherTools, undefined);
  assert.equal(turn.teacherToolRules, undefined);
  assert.ok(turn.planTools);
  assert.deepEqual(logs, ["student_plan_teacher_tools_unavailable"]);
});

// ---------- in the answer (the text stream) ----------

const sseChunk = (delta: object, finish: string | null = null, usage?: object) =>
  `data: ${JSON.stringify({ id: "p", choices: [{ delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;
const usage = { prompt_tokens: 20, completion_tokens: 10 };

type StreamEvent = { event: string; data: any };
async function ask(options: {
  features?: Partial<Record<FeatureKey, boolean>> | (() => Promise<Partial<Record<FeatureKey, boolean>>>);
  toolCalls?: Array<{ name: string; arguments?: unknown }>;
  learning?: Record<string, unknown> | (() => Promise<Record<string, unknown>>);
  body?: Record<string, unknown>;
  run?: ReturnType<typeof runSpy>;
  order?: string[];
  loaderTimeoutMs?: number;
} = {}) {
  const requests: any[] = [];
  const order = options.order ?? [];
  const spy = options.run ?? runSpy();
  const run = (async (input: RunInput) => { order.push("run"); return spy.run(input); }) as unknown as typeof runMaxInsight;
  const env = { DEEPSEEK_API_KEY: "offline", STUDENT_PLAN_ENABLED: "true", STUDY_DB: {} as never, SUPABASE_SECRET_KEY: SECRET };
  const pending = [...(options.toolCalls ?? [])];
  const given = options.features;
  const featureSource: () => Promise<Partial<Record<FeatureKey, boolean>>> = typeof given === "function" ? given : async () => given ?? MAX_FEATURES;
  const loadStudentPlan = createStudentPlanLoader({
    env, store: PLAN_STORE, timeoutMs: options.loaderTimeoutMs ?? 1_500,
    loadFeatures: featureSource,
    getMode: (async () => "subscriptions") as never, learningStore: () => records(), generate, runInsight: run,
    learningService: () => ({ call: async () => (typeof options.learning === "function" ? options.learning() : (options.learning ?? { source: "cloud_synced", items: [] })) }),
  });
  const handler = createAskClaudeHandler({
    env: env as never, getClient: () => ({}), now: () => NOW.getTime(), unlimitedMode: true,
    requireUser: async () => ({ id: USER, user_metadata: { learning_stage: "middle" } }),
    getProductMode: async () => "subscriptions", assertModeFeature: async () => {},
    loadPromptMemories: async () => null, loadSearchTools: async () => null, loadHistoryTools: () => null, loadStudentPlan,
    fetchImpl: (async (_url: unknown, init: RequestInit) => {
      order.push("provider");
      const request = JSON.parse(String(init.body));
      requests.push(request);
      const next = requests.length === 1 ? pending.shift() : undefined;
      const headers = { "Content-Type": "text/event-stream" };
      if (next) {
        return new Response(sseChunk({ tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: next.name, arguments: JSON.stringify(next.arguments ?? {}) } }] }, "tool_calls", usage) + "data: [DONE]\n\n", { headers });
      }
      return new Response(sseChunk({ content: "Here is what the records show about your weak spots, in short." }) + sseChunk({}, "stop", usage) + "data: [DONE]\n\n", { headers });
    }) as never,
  } as never);
  const response: any = await handler({ httpMethod: "POST", headers: {}, body: JSON.stringify({
    subject: "general", mode: "chat", stream: true, timeZone: ZONE, messages: [{ role: "user", content: "Where am I weak in math?" }], ...options.body,
  }) } as never);
  assert.equal(response.statusCode, 200, String(response.body));
  // A turn that is not on the text stream is answered as one JSON body.
  const text = typeof response.body === "string" ? "" : await new Response(response.body).text();
  const events: StreamEvent[] = new SseParser().push(text).map((event) => ({ event: event.event, data: JSON.parse(event.data) }));
  const tools = (index: number) => ((requests[index]?.tools ?? []) as Array<{ function: { name: string } }>).map((item) => item.function.name);
  const toolMessage = (index: number) => requests[index]?.messages.find((message: any) => message.role === "tool");
  return { events, requests, spy, order, tools, toolMessage, system: String(requests[0].messages[0].content), kinds: events.map((event) => event.event) };
}

test("answer: a Pro stream turn sees the four tools and the rules, runs a silent insight, and shows status and a button", async () => {
  const result = await ask({ toolCalls: [{ name: "insight_weak_knowledge" }] });
  assert.deepEqual(result.tools(0).filter((name) => PAID_TOOL_NAME.test(name)), TOOL_NAMES);
  assert.match(result.system, /## Learning analysis tools/);
  assert.doesNotMatch(result.system, /not on this account/);
  assert.equal(result.spy.calls.length, 1);
  assert.equal(result.requests.length, 2, "the model got a second pass with the result");
  assert.match(String(result.toolMessage(1).content), /"ok":true.*"summary":"You often slip on signs\."/);
  const statuses = result.events.filter((event) => event.event === "teacherTool").map((event) => event.data);
  assert.deepEqual(statuses, [{ status: "running", kind: "insight" }, { status: "done", kind: "insight" }]);
  const follow = result.events.filter((event) => event.event === "followUp");
  assert.deepEqual(follow.map((event) => event.data), [{ items: [{ kind: "open_report" }] }]);
  assert.ok(result.kinds.lastIndexOf("delta") < result.kinds.indexOf("followUp"), "the button comes after the text");
  assert.ok(result.kinds.indexOf("followUp") < result.kinds.indexOf("done"));
  assert.equal(result.kinds.at(-1), "done");
  assert.ok(!result.kinds.includes("offer"));
  assert.doesNotMatch(JSON.stringify(result.events), /insight_weak_knowledge/, "the learner never sees a tool name");
});

test("answer: the S4 read tools now show a status line too, with no button", async () => {
  const result = await ask({ toolCalls: [{ name: "learning_overview" }] });
  assert.deepEqual(result.events.filter((event) => event.event === "teacherTool").map((event) => event.data),
    [{ status: "running", kind: "records" }, { status: "done", kind: "records" }]);
  assert.ok(!result.kinds.includes("followUp"));
});

test("answer: due_reviews with items leaves a start-review button; an empty list, a failure, or another read does not", async () => {
  const due = await ask({
    toolCalls: [{ name: "due_reviews" }],
    learning: { source: "cloud_synced", today: "2026-10-25", items: [{ id: "q1", kind: "mistake" }] },
  });
  assert.match(due.system, /When due_reviews returns items that relate/);
  assert.deepEqual(due.events.filter((event) => event.event === "teacherTool").map((event) => event.data),
    [{ status: "running", kind: "records" }, { status: "done", kind: "records" }]);
  assert.deepEqual(due.events.filter((event) => event.event === "followUp").map((event) => event.data), [{ items: [{ kind: "open_review" }] }]);
  assert.ok(due.kinds.lastIndexOf("delta") < due.kinds.indexOf("followUp"));
  assert.doesNotMatch(JSON.stringify(due.events), /due_reviews/);

  const none = await ask({ toolCalls: [{ name: "due_reviews" }] });
  assert.ok(!none.kinds.includes("followUp"));

  const failed = await ask({ toolCalls: [{ name: "due_reviews" }], learning: async () => { throw new Error("down"); } });
  assert.ok(!failed.kinds.includes("followUp"));
  assert.deepEqual(failed.events.filter((event) => event.event === "teacherTool").map((event) => event.data),
    [{ status: "running", kind: "records" }, { status: "failed", kind: "records" }]);

  const overview = await ask({
    toolCalls: [{ name: "learning_overview" }],
    learning: { totals: { dueReviews: 4 }, items: [{ id: "not-this-query" }] },
  });
  assert.ok(!overview.kinds.includes("followUp"));
});

test("answer: asking first sends an offer and runs nothing; Start on the next turn runs it once before the model, and replays are the same work", async () => {
  const asked = await ask({ toolCalls: [{ name: "insight_long_term_report", arguments: { subject: "math" } }] });
  assert.equal(asked.spy.calls.length, 0);
  const offerEvent = asked.events.find((event) => event.event === "offer")!;
  assert.equal(offerEvent.data.action, "insight_long_term_report");
  assert.equal(offerEvent.data.costPoints, 8);
  assert.equal((await verifyOffer(SECRET, offerEvent.data.token, { userId: USER, now: NOW })).ok, true);
  assert.match(String(asked.toolMessage(1).content), /"needs_confirmation":true,"costPoints":8/);
  assert.doesNotMatch(String(asked.toolMessage(1).content), new RegExp(offerEvent.data.token.slice(0, 20)));
  assert.deepEqual(asked.events.filter((event) => event.event === "teacherTool").map((event) => event.data.status), ["running", "done"]);
  assert.ok(!asked.kinds.includes("followUp"), "no report button until the report exists");

  // The learner presses Start: the next request carries the token. The model also tries a second charge: it is refused.
  const order: string[] = [];
  const agreed = await ask({ order, body: { toolConsent: { token: offerEvent.data.token } }, toolCalls: [{ name: "insight_weak_knowledge" }] });
  assert.equal(agreed.spy.calls.length, 1, "the agreed run counted as the answer's one charge");
  assert.equal(agreed.spy.calls[0].action, "long_term_report");
  assert.equal(agreed.spy.calls[0].operationId, await offerOperationId((await verifyOffer(SECRET, offerEvent.data.token, { userId: USER, now: NOW }) as any).payload));
  assert.deepEqual(order.slice(0, 2), ["run", "provider"], "executed before the first model call");
  assert.match(agreed.system, /^[\s\S]*## Agreed action result\nThe learner pressed Start on the offer you made, so the action already ran\./m);
  assert.match(agreed.system, /Result: \{.*"summary":"You often slip on signs\."/);
  assert.ok(agreed.system.indexOf("Now: ") < agreed.system.indexOf("## Agreed action result"), "dynamic part last, after the clock");
  assert.match(String(agreed.toolMessage(1).content), /"rejected":"limit_reached"/);
  assert.deepEqual(agreed.kinds.slice(0, 3), ["start", "teacherTool", "teacherTool"], "the status is the first thing the learner sees, not a silent wait");
  assert.deepEqual(agreed.events.filter((event) => event.event === "teacherTool").slice(0, 2).map((event) => event.data), [{ status: "running", kind: "insight" }, { status: "done", kind: "insight" }]);
  assert.ok(agreed.kinds.indexOf("teacherTool") < agreed.kinds.indexOf("delta"));
  assert.deepEqual(agreed.events.filter((event) => event.event === "followUp").map((event) => event.data), [{ items: [{ kind: "open_report" }] }]);

  // Pressing Start again with the same token on another turn: same operation id, so the saved result is found and nothing is charged twice.
  const replay = await ask({ body: { toolConsent: { token: offerEvent.data.token } } });
  assert.equal(replay.spy.calls[0].operationId, agreed.spy.calls[0].operationId);
});

test("answer: Free is never forced: no paid tools are advertised or offered, the locked rule is in the prompt, and a made-up tool call just ends normally", async () => {
  const result = await ask({ features: FREE_FEATURES, toolCalls: [{ name: "insight_weak_knowledge" }] });
  assert.deepEqual(result.tools(0).filter((name) => PAID_TOOL_NAME.test(name)), []);
  assert.match(result.system, /## Learning analysis \(not on this account\)/);
  assert.doesNotMatch(result.system, /## Learning analysis tools/);
  assert.doesNotMatch(result.system, PAID_TOOL_NAME, "no tool name anywhere in a Free prompt");
  assert.equal(result.spy.calls.length, 0, "the insight was never run");
  assert.equal(result.kinds.at(-1), "done", "the chat is not stuck");
  assert.ok(!result.kinds.includes("error") && !result.kinds.includes("offer") && !result.kinds.includes("teacherTool") && !result.kinds.includes("followUp"));
  assert.match(String(result.toolMessage(1).content), /"rejected":"unknown_tool"/);
  assert.ok(result.kinds.includes("delta"));
});

test("answer: a token for an ability the account no longer has: nothing runs, the answer goes on, and the teacher is told what to say", async () => {
  const result = await ask({ features: FREE_FEATURES, body: { toolConsent: { token: await tokenFor() } } });
  assert.equal(result.spy.calls.length, 0);
  assert.match(result.system, /## Agreed action result\n[\s\S]*no longer has that ability/);
  assert.ok(!result.kinds.includes("teacherTool"), "nothing ran, so no status");
  assert.equal(result.kinds.at(-1), "done");
});

test("answer: a failing agreed run shows running then failed, the answer still completes, and the model hears the reason", async () => {
  const result = await ask({ run: runSpy({ fail: failure("quota_exhausted") }), body: { toolConsent: { token: await tokenFor() } } });
  assert.deepEqual(result.events.filter((event) => event.event === "teacherTool").map((event) => event.data), [{ status: "running", kind: "insight" }, { status: "failed", kind: "insight" }]);
  assert.match(result.system, /usage allowance is too low/);
  assert.ok(!result.kinds.includes("followUp"));
  assert.equal(result.kinds.at(-1), "done");
});

test("answer: an entitlement lookup that hangs does not hold the answer: no paid tools, no locked rule, the answer arrives", async () => {
  const started = Date.now();
  const result = await ask({ features: () => new Promise<never>(() => {}), loaderTimeoutMs: 30 });
  assert.ok(Date.now() - started < 3000);
  assert.deepEqual(result.tools(0).filter((name) => PAID_TOOL_NAME.test(name)), []);
  assert.doesNotMatch(result.system, /Learning analysis/);
  assert.equal(result.kinds.at(-1), "done");
});

test("answer: off the text stream or on the teammates page the new tools, rules and token are not there", async () => {
  const token = { token: await tokenFor() };
  const plain = await ask({ body: { stream: false, toolConsent: token }, toolCalls: [{ name: "insight_weak_knowledge" }] });
  assert.deepEqual(plain.events, [], "a request that did not ask for the stream is answered as one JSON body");
  assert.deepEqual(plain.tools(0).filter((name) => PAID_TOOL_NAME.test(name)), []);
  assert.doesNotMatch(plain.system, /Learning analysis|Agreed action result/);
  assert.equal(plain.spy.calls.length, 0);
  const teammate = await ask({ body: { teammate: { version: 1, id: "teacher" }, toolConsent: token } });
  assert.deepEqual(teammate.tools(0).filter((name) => PAID_TOOL_NAME.test(name)), []);
  assert.doesNotMatch(teammate.system, /Learning analysis|Agreed action result/);
  assert.equal(teammate.spy.calls.length, 0);
  const mate = await ask({ body: { teammate: { version: 1, id: "mate-0000a002" }, toolConsent: token } });
  assert.deepEqual(mate.tools(0).filter((name) => PAID_TOOL_NAME.test(name)), []);
  assert.doesNotMatch(mate.system, /Learning analysis|Agreed action result/);
});

test("answer: an explain-mode teacher turn has no new tools, no locked rule, and a token does not run anything", async () => {
  const token = { token: await tokenFor() };
  for (const features of [MAX_FEATURES, FREE_FEATURES]) {
    const result = await ask({ features, body: { subject: "math", mode: "explain", toolConsent: token }, toolCalls: [{ name: "insight_weak_knowledge" }] });
    assert.deepEqual(result.tools(0).filter((name) => PAID_TOOL_NAME.test(name)), []);
    assert.doesNotMatch(result.system, /Learning analysis|Agreed action result/);
    assert.equal(result.spy.calls.length, 0);
    assert.ok(!result.kinds.includes("offer") && !result.kinds.includes("followUp"));
    assert.equal(result.kinds.at(-1), "done", "the explain answer is not held up");
    assert.match(String(result.toolMessage(1).content), /"rejected":"unknown_tool"/);
  }
});
