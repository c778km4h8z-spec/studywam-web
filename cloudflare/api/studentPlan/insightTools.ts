import type { SupabaseClient } from "@supabase/supabase-js";
import type { ToolCall, ToolDefinition, ToolOutcome, ToolSession } from "../ai/toolLoop.ts";
import type { callDeepSeek } from "../ai/deepseek-billing.js";
import type { LearningReadSpec } from "../studyDomain/mcp.ts";
import type { readProductMode } from "../../../cloudflare/compat/_lib/product-mode.ts";
import type { FeatureKey } from "../../../shared/billing.ts";
import type { Locale } from "../../../shared/i18n.ts";
import { learningText, questionText, recordObject } from "../../../shared/learningStateSummary.ts";
import { MAX_INSIGHT_RULES, maxInsightCost, type MaxInsightAction } from "../../../shared/maxLearningInsights.ts";
import type { TeacherFollowUp, TeacherOfferAction } from "../../../shared/teacherTools.ts";
import { runMaxInsight } from "../insights/runInsight.ts";
import { LEARNING_TEXT_LIMIT } from "./learningTools.ts";
import { deterministicUuid, offerOperationId, signOffer, type OfferParams, type OfferPayload } from "./teacherOffer.ts";

/**
 * The teacher's four learning-insight tools (docs/TEACHER_TOOLS_PLAN.md section 3.1, batch B1). Each runs the same insight the
 * report page runs (insights/runInsight.ts: entitlement, saved-result reuse, quota, model, charge), but reads the learner's
 * records itself from the cloud study records instead of taking them from the browser.
 *
 *  - insight_weak_knowledge / insight_review_plan (4 points): run at once.
 *  - insight_long_term_report (8) / insight_batch_wrong_book (6, 9, 12): the first call only asks. It returns needs_confirmation and
 *    an offer for the learner's browser; the work runs when the learner presses Start (runConsented) on the next turn.
 *  - At most one call that may charge per answer (the budget is shared with the other teacher tools).
 *  - A run the model starts is keyed by learner + action + arguments + the learner's local day, so the same request on the same
 *    day finds the saved result and is not charged again.
 *  - Nothing here throws to the answer: every failure comes back as a `rejected` result the teacher can put into words.
 */

/** Most wrong questions / flashcards read for one insight; the same caps the report page uses. */
export const INSIGHT_MISTAKE_LIMIT = 120;
export const INSIGHT_CARD_LIMIT = 80;
/** The longest one insight may take inside an answer; past it the tool reports `unavailable` and the answer goes on. */
export const INSIGHT_TOOL_TIMEOUT_MS = 75_000;
/** Offers one answer may make. */
export const OFFER_CALLS_PER_ANSWER = 1;
/** Calls per answer that may charge points (silent and confirmed together). */
export const CHARGE_CALLS_PER_ANSWER = 1;

export type ChargeBudget = {
  /** Takes one slot; false when they are already taken. */
  tryTake(): boolean;
  /** True when a slot is still free. Does not take it. */
  canTake(): boolean;
  taken(): number;
};
/** Shared by every teacher tool of one answer: insight, the explanation check, and card / practice generation. */
export function createChargeBudget(limit = CHARGE_CALLS_PER_ANSWER): ChargeBudget {
  let taken = 0;
  return {
    tryTake: () => (taken < limit ? (taken += 1, true) : false),
    canTake: () => taken < limit,
    taken: () => taken,
  };
}

type Args = Record<string, unknown>;
type Tool = "insight_weak_knowledge" | "insight_review_plan" | "insight_long_term_report" | "insight_batch_wrong_book";

export const INSIGHT_ACTIONS: Readonly<Record<Tool, MaxInsightAction>> = Object.freeze({
  insight_weak_knowledge: "weak_knowledge",
  insight_review_plan: "review_plan",
  insight_long_term_report: "long_term_report",
  insight_batch_wrong_book: "batch_wrong_book",
});
export const CONFIRM_FIRST_INSIGHT_TOOLS: ReadonlySet<Tool> = new Set<Tool>(["insight_long_term_report", "insight_batch_wrong_book"]);
const CONFIRM_FIRST = CONFIRM_FIRST_INSIGHT_TOOLS;
export const INSIGHT_TOOL_FEATURES: Readonly<Record<Tool, FeatureKey>> = Object.freeze({
  insight_weak_knowledge: MAX_INSIGHT_RULES.weak_knowledge.feature,
  insight_review_plan: MAX_INSIGHT_RULES.review_plan.feature,
  insight_long_term_report: MAX_INSIGHT_RULES.long_term_report.feature,
  insight_batch_wrong_book: MAX_INSIGHT_RULES.batch_wrong_book.feature,
});

const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []): ToolDefinition =>
  ({ type: "function", function: { name, description, parameters: { type: "object", additionalProperties: false, ...(required.length ? { required } : {}), properties } } });
const subjectProperty = { subject: { type: "string", description: "Only this subject, as the learner's records name it. Leave out for all subjects." } };

export const INSIGHT_TOOL_DEFINITIONS: Readonly<Record<Tool, ToolDefinition>> = Object.freeze({
  insight_weak_knowledge: tool("insight_weak_knowledge",
    "Analyze the learner's weak knowledge points from their saved wrong questions and flashcards. About 4 points of their allowance; runs at once.", subjectProperty),
  insight_review_plan: tool("insight_review_plan",
    "Make a review schedule from the learner's saved wrong questions and flashcards. About 4 points of their allowance; runs at once.", subjectProperty),
  insight_long_term_report: tool("insight_long_term_report",
    "A long-term learning report over all the learner's saved records. About 8 points, so the learner must agree first: the first call only asks them and does not run.", subjectProperty),
  insight_batch_wrong_book: tool("insight_batch_wrong_book",
    "Analyze a batch of the learner's saved wrong questions together: count 10, 20 or 30 questions for 6, 9 or 12 points. The learner must agree first: the first call only asks them and does not run.",
    { count: { type: "integer", enum: [10, 20, 30] }, ...subjectProperty }, ["count"]),
});

// ---------- the learner's records ----------

type InsightRecord = Record<string, unknown>;
export type InsightRecords = { entries: InsightRecord[]; cards: InsightRecord[] };
type RecordReader = { readPage(userId: string, spec: LearningReadSpec, signal?: AbortSignal): Promise<Record<string, unknown>[]> };

/**
 * Reads the learner's wrong questions (up to `mistakes`) and flashcards (up to `cards`) from the cloud study records and maps them
 * to the shapes the insight takes from the browser. Text only: image markup and links are stripped, and a wrong question
 * without any question text is left out. Throws when the store is unavailable (the tool turns that into `unavailable`).
 */
export async function loadInsightRecords(store: RecordReader, userId: string, subject?: string, options: { mistakes?: number; cards?: number } = {}): Promise<InsightRecords> {
  const mistakes = options.mistakes ?? INSIGHT_MISTAKE_LIMIT;
  const cards = options.cards ?? INSIGHT_CARD_LIMIT;
  const read = (type: string, limit: number) => limit > 0
    ? store.readPage(userId, { types: [type], thin: false, offset: 0, limit, ...(subject ? { subject } : {}) })
    : Promise.resolve([]);
  const [mistakeRows, cardRows] = await Promise.all([read("mistake", mistakes), read("flashcard", cards)]);
  const stamp = (row: Record<string, unknown>) => (typeof row.updated_at === "string" ? row.updated_at : "");
  const subjectOf = (row: Record<string, unknown>, payload: Record<string, unknown>) =>
    learningText(typeof row.subject === "string" && row.subject ? row.subject : payload.subject, 80);
  const entries = mistakeRows.flatMap((row): InsightRecord[] => {
    const payload = recordObject(row.payload);
    const problem = questionText(payload.problem);
    if (!problem || typeof row.local_id !== "string") return [];
    return [{
      id: row.local_id, problem, subject: subjectOf(row, payload), chapter: learningText(payload.chapter, 100),
      category: learningText(payload.category, 100), categoryDetail: learningText(payload.categoryDetail, 200),
      status: payload.status === "mastered" ? "mastered" : "active", reviewCount: payload.reviewCount, updatedAt: stamp(row),
    }];
  });
  const flashcards = cardRows.flatMap((row): InsightRecord[] => {
    const payload = recordObject(row.payload);
    const front = learningText(payload.front, 800);
    if (!front || typeof row.local_id !== "string") return [];
    return [{
      id: row.local_id, front, back: learningText(payload.back, 500), subject: subjectOf(row, payload),
      status: payload.status === "mastered" ? "mastered" : "active", reviewCount: payload.reviewCount, updatedAt: stamp(row),
    }];
  });
  return { entries, cards: flashcards };
}

// ---------- ids ----------

/** The learner's calendar day (YYYY-MM-DD) in their time zone. */
export function learnerDay(now: Date, timeZone: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(now).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** The saved-result key of a run the model started: learner + action + arguments + the learner's local day. */
export function silentInsightOperationId(input: { userId: string; action: MaxInsightAction; params: OfferParams; day: string }): Promise<string> {
  return deterministicUuid(["teacher-insight:v1", input.userId, input.action, canonicalParams(input.params), input.day]);
}
const canonicalParams = (params: OfferParams) => [params.subject ?? null, params.count ?? null];

// ---------- the session ----------

export type InsightRejection = "unknown_tool" | "invalid_arguments" | "limit_reached" | "not_found" | "not_enough_records" | "feature_locked" | "quota_exhausted" | "unavailable";

export type InsightRunResult = {
  ok: boolean;
  forModel: Record<string, unknown>;
  rejected?: InsightRejection;
  followUps: TeacherFollowUp[];
  /** Points actually charged (0 for a saved result or a failure). */
  charged: number;
};

export type InsightToolsInput = {
  client: SupabaseClient;
  userId: string;
  features: Partial<Record<FeatureKey, boolean>>;
  /** All-free product mode: nothing is gated and nothing is charged, so nothing needs asking first either. */
  allFree: boolean;
  records: RecordReader;
  /** The secret offers are signed with. Empty: the ask-first tools are not offered. */
  offerSecret: string;
  budget: ChargeBudget;
  /** Offers left in this answer. Insight and practice share one, so a turn asks the learner only once. */
  offers?: ChargeBudget;
  now: () => Date;
  timeZone: string;
  locale: Locale;
  generate: typeof callDeepSeek;
  getMode?: typeof readProductMode;
  /** Replaceable in tests. */
  run?: typeof runMaxInsight;
  timeoutMs?: number;
  log?: (event: string, detail: Record<string, unknown>) => void;
};

export type InsightToolSession = ToolSession & {
  /** Runs what a verified offer authorizes. Never throws. */
  runConsented(payload: OfferPayload): Promise<InsightRunResult>;
  /** Whether this account can run the action now (the feature, and for ask-first tools the offer secret in normal mode). */
  canRun(action: TeacherOfferAction | string): boolean;
};

const isObject = (value: unknown): value is Args => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const rejectedResult = (reason: InsightRejection, extra: Args = {}): ToolOutcome =>
  ({ forModel: { ok: false, rejected: reason, ...extra }, requiresContinuation: true });

/** The refusal reason for an error thrown by runMaxInsight (or its RPC), in the words of docs/TEACHER_TOOLS_PLAN.md 3.1. */
export function insightRejectionFor(error: unknown): InsightRejection {
  const reason = (error as { reason?: unknown } | null)?.reason;
  if (reason === "feature_locked") return "feature_locked";
  if (reason === "quota_exhausted" || reason === "advance_pending_exhausted") return "quota_exhausted";
  if (reason === "learning_data_required" || reason === "invalid_batch_size") return "not_enough_records";
  return "unavailable";
}

function clip(value: unknown): unknown {
  if (typeof value === "string") return value.length > LEARNING_TEXT_LIMIT ? `${value.slice(0, LEARNING_TEXT_LIMIT - 1)}…` : value;
  if (Array.isArray(value)) return value.map(clip);
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clip(item)]));
  return value;
}

/** What the model gets back from a finished insight. */
export function insightResultForModel(result: Record<string, unknown>, reused: boolean): Record<string, unknown> {
  const pick = (key: string) => (result[key] === undefined ? {} : { [key]: clip(result[key]) });
  return { ok: true, ...pick("summary"), ...pick("findings"), ...pick("recommendations"), ...pick("trainingGroup"), ...pick("schedule"),
    ...pick("sources"), ...pick("range"), ...(reused ? { reused: true } : {}) };
}

async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, fail) => { timer = setTimeout(() => fail(Object.assign(new Error("insight_tool_timeout"), { reason: "insight_tool_timeout" })), ms); });
  try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
}

/** Reads the arguments of one tool; null when the model sent something else. */
function parseArgs(name: Tool, raw: Args): OfferParams | null {
  const allowed = name === "insight_batch_wrong_book" ? ["count", "subject"] : ["subject"];
  if (Object.keys(raw).some((key) => !allowed.includes(key))) return null;
  const params: OfferParams = {};
  if (raw.subject !== undefined) {
    if (typeof raw.subject !== "string") return null;
    const subject = raw.subject.trim();
    if (subject.length > 80) return null;
    if (subject) params.subject = subject;
  }
  if (name === "insight_batch_wrong_book") {
    if (raw.count !== 10 && raw.count !== 20 && raw.count !== 30) return null;
    params.count = raw.count;
  }
  return params;
}

const costOf = (name: Tool, params: OfferParams) =>
  maxInsightCost(INSIGHT_ACTIONS[name], name === "insight_batch_wrong_book" ? Number(params.count) : 0);

export function createInsightToolSession(input: InsightToolsInput): InsightToolSession {
  const { client, userId, features, allFree, records, offerSecret, budget, now, timeZone, locale, generate, getMode } = input;
  const run = input.run ?? runMaxInsight;
  const timeoutMs = input.timeoutMs ?? INSIGHT_TOOL_TIMEOUT_MS;
  const log = input.log ?? (() => {});
  const enabled = (name: Tool) => (allFree || features[INSIGHT_TOOL_FEATURES[name]] === true)
    && (allFree || !CONFIRM_FIRST.has(name) || Boolean(offerSecret));
  const names = (Object.keys(INSIGHT_ACTIONS) as Tool[]).filter(enabled);
  const definitions = names.map((name) => INSIGHT_TOOL_DEFINITIONS[name]);
  const offers = input.offers ?? createChargeBudget(OFFER_CALLS_PER_ANSWER);

  const failure = (reason: InsightRejection): InsightRunResult =>
    ({ ok: false, rejected: reason, forModel: { ok: false, rejected: reason }, followUps: [], charged: 0 });

  /** The learner's records for one insight (a batch takes exactly `count` wrong questions), or why there are not enough. */
  async function gather(name: Tool, params: OfferParams): Promise<{ ok: true; entries: InsightRecord[]; cards: InsightRecord[] } | { ok: false; reason: InsightRejection }> {
    const subject = typeof params.subject === "string" ? params.subject : undefined;
    const count = name === "insight_batch_wrong_book" ? Number(params.count) : 0;
    // A batch reads a little more than it needs, since wrong questions without any question text are left out.
    const loaded = await loadInsightRecords(records, userId, subject, count ? { mistakes: 60, cards: 0 } : {});
    const entries = count ? loaded.entries.slice(0, count) : loaded.entries;
    if (count ? entries.length < count : !entries.length && !loaded.cards.length) return { ok: false, reason: "not_enough_records" };
    return { ok: true, entries, cards: count ? [] : loaded.cards };
  }

  /** The whole run of one insight; every failure becomes a result. */
  async function execute(name: Tool, params: OfferParams, operationId: string): Promise<InsightRunResult> {
    const action = INSIGHT_ACTIONS[name];
    try {
      const found = await gather(name, params);
      if (!found.ok) return failure(found.reason);
      if (!budget.tryTake()) return failure("limit_reached");
      const output = await withDeadline(run({
        client, userId, action, operationId, locale, generate, ...(getMode ? { getMode } : {}), now,
        body: { entries: found.entries, cards: found.cards },
      }), timeoutMs);
      return {
        ok: true, forModel: insightResultForModel(output.result, output.reused),
        followUps: [{ kind: "open_report" }], charged: output.charged,
      };
    } catch (error) {
      const reason = (error as { reason?: unknown } | null)?.reason === "insight_tool_timeout" ? "unavailable" : insightRejectionFor(error);
      log("teacher_insight_failed", { action, reason, code: String((error as { reason?: unknown } | null)?.reason ?? "") });
      return failure(reason);
    }
  }

  return {
    definitions,
    canRun: (action) => Object.hasOwn(INSIGHT_ACTIONS, action) && enabled(action as Tool),
    async runConsented(payload) {
      const name = payload.a as string;
      if (!Object.hasOwn(INSIGHT_ACTIONS, name)) {
        return { ok: false, rejected: "unknown_tool", forModel: { ok: false, rejected: "unknown_tool" }, followUps: [], charged: 0 };
      }
      const toolName = name as Tool;
      const params = parseArgs(toolName, payload.p);
      if (!params) return { ok: false, rejected: "invalid_arguments", forModel: { ok: false, rejected: "invalid_arguments" }, followUps: [], charged: 0 };
      if (!enabled(toolName)) return { ok: false, rejected: "feature_locked", forModel: { ok: false, rejected: "feature_locked" }, followUps: [], charged: 0 };
      return execute(toolName, params, await offerOperationId(payload));
    },
    async execute(call: ToolCall): Promise<ToolOutcome> {
      if (!Object.hasOwn(INSIGHT_ACTIONS, call.name)) return rejectedResult("unknown_tool");
      const name = call.name as Tool;
      if (!names.includes(name)) return rejectedResult("feature_locked");
      let raw: unknown;
      try { raw = JSON.parse(call.arguments || "{}"); } catch { return rejectedResult("invalid_arguments"); }
      const params = isObject(raw) ? parseArgs(name, raw) : null;
      if (!params) return rejectedResult("invalid_arguments");

      if (CONFIRM_FIRST.has(name) && !allFree) {
        // Ask first: nothing runs and nothing is charged until the learner presses Start.
        // A refusal for too few records does not use the offer, so another action can still ask.
        if (!offers.canTake()) return rejectedResult("limit_reached");
        try {
          // Do not offer what could not be done: with too few saved records the learner would press Start for nothing.
          const found = await gather(name, params);
          if (!found.ok) return rejectedResult(found.reason);
          const { token } = await signOffer(offerSecret, { userId, action: name as TeacherOfferAction, params, now: now() });
          if (!offers.tryTake()) return rejectedResult("limit_reached");
          const costPoints = costOf(name, params);
          return {
            forModel: { ok: false, needs_confirmation: true, costPoints },
            metadata: { offer: { token, action: name, costPoints } },
            requiresContinuation: true,
          };
        } catch (error) {
          log("teacher_offer_failed", { action: name, reason: (error as Error)?.message || "unknown" });
          return rejectedResult("unavailable");
        }
      }

      const operationId = await silentInsightOperationId({ userId, action: INSIGHT_ACTIONS[name], params, day: learnerDay(now(), timeZone) });
      const result = await execute(name, params, operationId);
      return {
        forModel: result.forModel,
        ...(result.followUps.length ? { metadata: { followUp: result.followUps } } : {}),
        requiresContinuation: true,
      };
    },
  };
}
