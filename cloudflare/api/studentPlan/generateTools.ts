import type { ToolCall, ToolDefinition, ToolOutcome, ToolSession } from "../ai/toolLoop.ts";
import type { LearningReadSpec } from "../studyDomain/mcp.ts";
import { CARD_CREDIT_COST, CARD_SUBJECTS, MAX_CARD_SOURCES, MAX_GENERATED_CARDS } from "../../../shared/cardGeneration.ts";
import type { FeatureKey } from "../../../shared/billing.ts";
import { learningText, questionText, recordObject } from "../../../shared/learningStateSummary.ts";
import { MAX_PRACTICE_QUESTIONS, PRACTICE_CREDIT_COST, PRACTICE_DIFFICULTY_STRATEGIES, PRACTICE_SUBJECTS, type PracticeDifficultyStrategy } from "../../../shared/practiceGeneration.ts";
import type { TeacherFollowUp, TeacherOfferAction } from "../../../shared/teacherTools.ts";
import { deterministicUuid, offerOperationId, signOffer, type OfferPayload } from "./teacherOffer.ts";
import { learnerDay, type ChargeBudget } from "./insightTools.ts";

/**
 * The teacher's card and practice tools (docs/TEACHER_TOOLS_PLAN.md B2, D-1, D-2, D-6).
 *
 * generate_cards (3 points) queues a card job at once. generate_practice (5 points) only asks on the first call;
 * the job is queued when the learner presses Start (runConsented). Both read wrong questions from the cloud
 * study records, text only, and submit them through the existing card / practice job API. The points are charged
 * later, when that job finishes, not here. A silent job id is learner + action + arguments + the learner's local
 * day, so the same request the same day finds the same job. An agreed job id comes from the offer nonce.
 * At most one call that may charge per answer, shared with the insight tools and the explanation check.
 * Nothing here throws to the answer.
 */

export const GENERATE_TOOL_TIMEOUT_MS = 20_000;
export const CONFIRM_FIRST_GENERATE_TOOLS = Object.freeze(["generate_practice"] as const);
const DEFAULT_COUNT = 3;
const PROBLEM_LIMIT = 12_000;

export type GenerateRejection = "unknown_tool" | "invalid_arguments" | "limit_reached" | "not_found" | "not_enough_records" | "feature_locked" | "quota_exhausted" | "unavailable";
export type GenerateToolName = "generate_cards" | "generate_practice";

/** What one submit to the card or practice job API returned. `data` is the parsed JSON body. */
export type JobSubmitResult = { statusCode: number; data: Record<string, unknown> };
export type JobSubmit = (body: Record<string, unknown>) => Promise<JobSubmitResult>;

export type GenerateRunResult = {
  ok: boolean;
  forModel: Record<string, unknown>;
  rejected?: GenerateRejection;
  followUps: TeacherFollowUp[];
};

type Args = Record<string, unknown>;
type RecordReader = { readPage(userId: string, spec: LearningReadSpec, signal?: AbortSignal): Promise<Record<string, unknown>[]> };
type Canonical = { questionIds: string[]; count: number; difficulty: PracticeDifficultyStrategy | null };
type Source = { id: string; problem: string; chapter: string; category: string; subject: string };

const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[]): ToolDefinition =>
  ({ type: "function", function: { name, description, parameters: { type: "object", additionalProperties: false, required, properties } } });

const questionIdsProperty = {
  type: "array", minItems: 1, maxItems: MAX_CARD_SOURCES,
  items: { type: "string" },
  description: "Ids of 1 to 5 saved wrong questions to use. Text only; questions with no text are skipped.",
};

export const GENERATE_TOOL_DEFINITIONS: Readonly<Record<GenerateToolName, ToolDefinition>> = Object.freeze({
  generate_cards: tool("generate_cards",
    `Queue review cards from the learner's saved wrong questions. About ${CARD_CREDIT_COST} points; runs at once. The cards are not ready in this answer: they show up in review cards when the job finishes.`,
    { questionIds: questionIdsProperty, count: { type: "integer", minimum: 1, maximum: MAX_GENERATED_CARDS, description: `How many cards to ask for, 1 to ${MAX_GENERATED_CARDS}. Defaults to ${DEFAULT_COUNT}.` } },
    ["questionIds"]),
  generate_practice: tool("generate_practice",
    `Queue new practice from the learner's saved wrong questions. About ${PRACTICE_CREDIT_COST} points, so the learner must agree first: the first call only asks and does not run.`,
    {
      questionIds: questionIdsProperty,
      count: { type: "integer", minimum: 1, maximum: MAX_PRACTICE_QUESTIONS, description: `How many questions to ask for, 1 to ${MAX_PRACTICE_QUESTIONS}. Defaults to ${DEFAULT_COUNT}.` },
      difficulty: { type: "string", enum: [...PRACTICE_DIFFICULTY_STRATEGIES], description: "similar, harder, or progressive. Defaults to similar." },
    },
    ["questionIds"]),
});

/** Stored subject keys to the labels the card and practice jobs accept. Indexes follow CARD_SUBJECTS. */
const SUBJECT_INDEX: Readonly<Record<string, number>> = Object.freeze({
  math: 0, physics: 1, chemistry: 2, biology: 3, general: 4, other: 4,
});

function asJobSubject(value: string): string | null {
  const text = value.trim();
  if ((CARD_SUBJECTS as readonly string[]).includes(text) || (PRACTICE_SUBJECTS as readonly string[]).includes(text)) return text;
  const index = SUBJECT_INDEX[text];
  const label = index === undefined ? undefined : CARD_SUBJECTS[index];
  return label ?? null;
}

const isObject = (value: unknown): value is Args => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const rejectedResult = (reason: GenerateRejection): ToolOutcome =>
  ({ forModel: { ok: false, rejected: reason }, requiresContinuation: true });
const failure = (reason: GenerateRejection): GenerateRunResult =>
  ({ ok: false, rejected: reason, forModel: { ok: false, rejected: reason }, followUps: [] });

function parseQuestionIds(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_CARD_SOURCES) return null;
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") return null;
    const id = item.trim();
    if (!id || id.length > 200 || seen.has(id)) return null;
    seen.add(id);
    ids.push(id);
  }
  ids.sort();
  return ids;
}

/** Arguments the model may send. null when they are not the shape in section 3.1. */
export function parseGenerateArgs(name: GenerateToolName, raw: Args): Canonical | null {
  const allowed = name === "generate_practice" ? ["questionIds", "count", "difficulty"] : ["questionIds", "count"];
  if (Object.keys(raw).some((key) => !allowed.includes(key))) return null;
  const questionIds = parseQuestionIds(raw.questionIds);
  if (!questionIds) return null;
  const max = name === "generate_practice" ? MAX_PRACTICE_QUESTIONS : MAX_GENERATED_CARDS;
  let count = DEFAULT_COUNT;
  if (raw.count !== undefined) {
    if (typeof raw.count !== "number" || !Number.isInteger(raw.count) || raw.count < 1 || raw.count > max) return null;
    count = raw.count;
  }
  let difficulty: PracticeDifficultyStrategy | null = null;
  if (name === "generate_practice") {
    difficulty = "similar";
    if (raw.difficulty !== undefined) {
      if (typeof raw.difficulty !== "string" || !(PRACTICE_DIFFICULTY_STRATEGIES as readonly string[]).includes(raw.difficulty)) return null;
      difficulty = raw.difficulty as PracticeDifficultyStrategy;
    }
  }
  return { questionIds, count, difficulty };
}

const canonicalParts = (params: Canonical) => [params.questionIds, params.count, params.difficulty];

/** The job id of a run the model started: learner + action + arguments + the learner's local day. */
export function silentGenerateJobId(input: { userId: string; action: GenerateToolName; params: Canonical; day: string }): Promise<string> {
  return deterministicUuid(["teacher-generate:v1", input.userId, input.action, canonicalParts(input.params), input.day]);
}

function sourceFromRow(row: Record<string, unknown>): Source | null {
  if (typeof row.local_id !== "string" || !row.local_id || row.local_id.length > 200) return null;
  const payload = recordObject(row.payload);
  const problem = questionText(payload.problem).slice(0, PROBLEM_LIMIT);
  if (!problem.trim()) return null;
  const subjectRaw = typeof row.subject === "string" && row.subject.trim()
    ? row.subject
    : typeof payload.subject === "string" ? payload.subject : "";
  return {
    id: row.local_id,
    problem,
    chapter: learningText(payload.chapter, 100),
    category: learningText(payload.category, 100),
    subject: subjectRaw,
  };
}

function rejectionFromJob(status: number, data: Record<string, unknown>): GenerateRejection {
  const reason = typeof data.reason === "string" ? data.reason : "";
  if (reason === "feature_locked") return "feature_locked";
  if (reason === "quota_exhausted" || reason === "advance_pending_exhausted") return "quota_exhausted";
  if (status === 400) return "invalid_arguments";
  return "unavailable";
}

async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, fail) => {
    timer = setTimeout(() => fail(Object.assign(new Error("generate_tool_timeout"), { reason: "generate_tool_timeout" })), ms);
  });
  try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
}

export type GenerateToolsInput = {
  userId: string;
  features: Partial<Record<FeatureKey, boolean>>;
  allFree: boolean;
  /** Empty: generate_practice is not offered (it has nothing to sign an offer with). */
  offerSecret: string;
  budget: ChargeBudget;
  /** Shared with the insight tools. One offer per answer across both. */
  offers: ChargeBudget;
  records: RecordReader;
  submitCard: JobSubmit;
  submitPractice: JobSubmit;
  now: () => Date;
  timeZone: string;
  timeoutMs?: number;
  log?: (event: string, detail: Record<string, unknown>) => void;
};

export type GenerateToolSession = ToolSession & {
  runConsented(payload: OfferPayload): Promise<GenerateRunResult>;
  canRun(action: string): boolean;
};

export function createGenerateToolSession(input: GenerateToolsInput): GenerateToolSession {
  const { userId, features, allFree, offerSecret, budget, offers, records, submitCard, submitPractice, now, timeZone } = input;
  const timeoutMs = input.timeoutMs ?? GENERATE_TOOL_TIMEOUT_MS;
  const log = input.log ?? (() => {});
  const practiceEnabled = (allFree || features.aiPracticeGeneration === true) && (allFree || Boolean(offerSecret));
  const enabled = (name: GenerateToolName) => name === "generate_cards"
    ? allFree || features.aiCardGeneration === true
    : practiceEnabled;
  const names = (["generate_cards", "generate_practice"] as const).filter(enabled);
  const definitions = names.map((name) => GENERATE_TOOL_DEFINITIONS[name]);

  async function loadSources(questionIds: string[]): Promise<{ sources: Source[]; sawRow: boolean } | { error: GenerateRejection }> {
    let sawRow = false;
    const sources: Source[] = [];
    for (const id of questionIds) {
      let rows: Record<string, unknown>[];
      try {
        rows = await records.readPage(userId, { types: ["mistake"], thin: false, offset: 0, limit: 1, localId: id });
      } catch (error) {
        log("teacher_generate_records_failed", { reason: (error as Error)?.message || "unknown" });
        return { error: "unavailable" };
      }
      const row = rows.find((item) => item.local_id === id) ?? rows[0];
      if (!row) continue;
      sawRow = true;
      const source = sourceFromRow(row);
      if (source && source.id === id) sources.push(source);
    }
    return { sources, sawRow };
  }

  function jobBody(name: GenerateToolName, params: Canonical, sources: Source[], jobId: string): Record<string, unknown> | null {
    const subject = sources.map((source) => asJobSubject(source.subject)).find((item): item is string => Boolean(item));
    if (!subject) return null;
    const chapter = sources.find((source) => source.chapter)?.chapter ?? "";
    if (name === "generate_cards") {
      return {
        action: "submit", id: jobId, subject, chapter, count: params.count,
        sources: sources.map((source) => ({ id: source.id, problem: source.problem, chapter: source.chapter, images: [] })),
      };
    }
    return {
      action: "submit", id: jobId, subject, count: params.count, difficultyStrategy: params.difficulty ?? "similar",
      sources: sources.map((source) => ({
        id: source.id, problem: source.problem, chapter: source.chapter, category: source.category, images: [],
      })),
    };
  }

  async function submit(name: GenerateToolName, params: Canonical, jobId: string): Promise<GenerateRunResult> {
    const loaded = await loadSources(params.questionIds);
    if ("error" in loaded) return failure(loaded.error);
    if (!loaded.sources.length) return failure(loaded.sawRow ? "not_enough_records" : "not_found");
    const body = jobBody(name, params, loaded.sources, jobId);
    if (!body) return failure("invalid_arguments");
    if (!budget.tryTake()) return failure("limit_reached");
    let result: JobSubmitResult;
    try {
      result = await withDeadline((name === "generate_cards" ? submitCard : submitPractice)(body), timeoutMs);
    } catch (error) {
      log("teacher_generate_failed", { action: name, reason: (error as Error)?.message || "unknown" });
      return failure("unavailable");
    }
    const job = isObject(result.data.job) ? result.data.job : null;
    const jobIdBack = job && typeof job.id === "string" ? job.id : "";
    if ((result.statusCode === 200 || result.statusCode === 202) && jobIdBack) {
      const followUps: TeacherFollowUp[] = [{ kind: name === "generate_cards" ? "open_cards" : "open_practice" }];
      return { ok: true, forModel: { ok: true, queued: true, jobId: jobIdBack }, followUps };
    }
    const reason = rejectionFromJob(result.statusCode, result.data);
    log("teacher_generate_rejected", { action: name, status: result.statusCode, reason: typeof result.data.reason === "string" ? result.data.reason : reason });
    return failure(reason);
  }

  async function offerPractice(params: Canonical): Promise<ToolOutcome> {
    // Do not ask the learner to start a job this answer can no longer queue.
    if (!budget.canTake() || !offers.canTake()) return rejectedResult("limit_reached");
    const loaded = await loadSources(params.questionIds);
    if ("error" in loaded) return rejectedResult(loaded.error);
    if (!loaded.sources.length) return rejectedResult(loaded.sawRow ? "not_enough_records" : "not_found");
    if (!loaded.sources.some((source) => asJobSubject(source.subject))) return rejectedResult("invalid_arguments");
    try {
      const { token } = await signOffer(offerSecret, {
        userId, action: "generate_practice" as TeacherOfferAction,
        params: { questionIds: params.questionIds, count: params.count, difficulty: params.difficulty },
        now: now(),
      });
      if (!offers.tryTake()) return rejectedResult("limit_reached");
      return {
        forModel: { ok: false, needs_confirmation: true, costPoints: PRACTICE_CREDIT_COST },
        metadata: { offer: { token, action: "generate_practice", costPoints: PRACTICE_CREDIT_COST } },
        requiresContinuation: true,
      };
    } catch (error) {
      log("teacher_offer_failed", { action: "generate_practice", reason: (error as Error)?.message || "unknown" });
      return rejectedResult("unavailable");
    }
  }

  async function run(name: GenerateToolName, params: Canonical, jobId: string | null): Promise<GenerateRunResult> {
    const id = jobId ?? await silentGenerateJobId({ userId, action: name, params, day: learnerDay(now(), timeZone) });
    return submit(name, params, id);
  }

  return {
    definitions,
    canRun: (action) => action === "generate_practice" && names.includes("generate_practice"),
    async runConsented(payload) {
      if (payload.a !== "generate_practice") return failure("unknown_tool");
      const params = isObject(payload.p) ? parseGenerateArgs("generate_practice", payload.p) : null;
      if (!params) return failure("invalid_arguments");
      if (!enabled("generate_practice")) return failure("feature_locked");
      try {
        return await run("generate_practice", params, await offerOperationId(payload));
      } catch (error) {
        log("teacher_generate_failed", { action: "generate_practice", reason: (error as Error)?.message || "unknown" });
        return failure("unavailable");
      }
    },
    async execute(call: ToolCall): Promise<ToolOutcome> {
      if (call.name !== "generate_cards" && call.name !== "generate_practice") return rejectedResult("unknown_tool");
      const name = call.name;
      if (!names.includes(name)) return rejectedResult("feature_locked");
      let raw: unknown;
      try { raw = JSON.parse(call.arguments || "{}"); } catch { return rejectedResult("invalid_arguments"); }
      const params = isObject(raw) ? parseGenerateArgs(name, raw) : null;
      if (!params) return rejectedResult("invalid_arguments");
      if (name === "generate_practice" && !allFree) return offerPractice(params);
      const result = await run(name, params, null);
      return {
        forModel: result.forModel,
        ...(result.followUps.length ? { metadata: { followUp: result.followUps } } : {}),
        requiresContinuation: true,
      };
    },
  };
}
