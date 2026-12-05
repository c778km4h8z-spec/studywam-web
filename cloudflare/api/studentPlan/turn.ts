import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudflareEnv } from "../types.ts";
import type { ToolSession } from "../ai/toolLoop.ts";
import type { TeacherConsentRun, TeacherExplainRun } from "../ai/studyTools.ts";
import { callDeepSeek } from "../ai/deepseek-billing.js";
import type { runMaxInsight } from "../insights/runInsight.ts";
import { readProductMode } from "../../../cloudflare/compat/_lib/product-mode.ts";
import type { FeatureKey } from "../../../shared/billing.ts";
import type { Locale } from "../../../shared/i18n.ts";
import { teacherToolsApplyToMode } from "../../../shared/teacherTools.ts";
import { isAllFreeProductMode, type ProductMode } from "../../../shared/productMode.ts";
import { notebookStudyEnabled } from "../../../shared/runtimeFlags.ts";
import { learnerTimeZone } from "../ai/timeContext.ts";
import { memoryInjectionApplies } from "../memory/injection.ts";
import { selectMemoryStore } from "../memory/storeSelection.ts";
import { LearningStateService } from "../mcp/learningState.ts";
import { selectMcpLearningStore, type McpLearningStore } from "../studyDomain/mcp.ts";
import { loadEffectiveEntitlement } from "../../../cloudflare/compat/_lib/effective-entitlement.ts";
import { loadNotebookStudyAccess } from "../notebookStudy/settings.ts";
import { labelsFor, renderClassContext, renderStudentContext } from "./context.ts";
import { createLearningStateToolSession, type LearningStateCaller } from "./learningTools.ts";
import { createStudentPlanStore, studentPlanEnabled, type StudentPlanStore } from "./store.ts";
import { STUDENT_PLAN_TOOL_RULES, createStudentPlanToolSession, type StudentPlanToolSession } from "./tools.ts";
import { buildHomeworkTools, buildTeacherTools } from "./teacherTools.ts";
import { createHomeworkJobs } from "./homeworkJobs.ts";
import type { HomeworkJobs } from "./homeworkTool.ts";
import { offerSecretFrom } from "./teacherOffer.ts";
import { createGenerationJobSubmitters } from "./generationJobs.ts";
import { createTeacherShelf } from "./shelfBindings.ts";

/**
 * Everything the study answer takes from the learner's plan for one turn (docs/STUDENT_ECOSYSTEM_PLAN.md S4):
 *  - the teacher gets the "About this learner" block, the plan tools, and (paid accounts only) the learning-state tools;
 *  - a classmate gets only the short "Class context" block, no tools;
 *  - everything else gets null and the prompt stays byte for byte what it was.
 * A solo teacher turn on the text stream (soloTeacher) also gets the teacher's analysis tools, gated by what the account may use
 * (docs/TEACHER_TOOLS_PLAN.md): see teacherTools.ts. The entitlement is read once, in parallel with the plan, under the same
 * timeout; a slow or failed read means "no paid tools" and the turn goes on.
 * It follows the memory switches ("use memories" must be on, memory modes only) and STUDENT_PLAN_ENABLED. Reading the plan is
 * best effort: a failure or a timeout is logged and the turn goes on without it.
 */

export const STUDENT_PLAN_READ_TIMEOUT_MS = 1_500;

export type StudentPlanTurn = {
  /** Appended after the memory text, teacher turns only. */
  teacherText?: string;
  /** Appended after the memory text, classmate turns only. */
  classText?: string;
  planTools?: StudentPlanToolSession;
  learningTools?: ToolSession;
  /** Fixed instructions for the plan tools, kept apart from the learner's data so the policy prefix stays cacheable. */
  toolRules?: string;
  /** The teacher's analysis tools (solo teacher turns only), and their fixed rules, or the locked rule for an account without them. */
  teacherTools?: ToolSession;
  teacherToolRules?: string;
  /** An action the learner agreed to by pressing Start; runs at the start of the stream. */
  teacherConsent?: TeacherConsentRun;
  /** The learner chose "I'll explain it" and the account has the explanation check: one check runs at the start of the stream. */
  teacherExplain?: TeacherExplainRun;
  /** The explanation check is offered on this turn: the answer's token reservation must leave room for one check. */
  explainReserve?: boolean;
  /** The homework check (H4), on a solo teacher turn whose last learner message carries photos: only this tool, never with the others. */
  homeworkTools?: ToolSession;
  homeworkRules?: string;
};

export type StudentPlanLoaderInput = {
  client: SupabaseClient;
  user: { id: string; user_metadata?: Record<string, unknown> | null };
  /** The teacher is speaking: any non-teammate turn, or the teacher on the teammates page. */
  teacherTurn: boolean;
  /** An AI classmate is speaking. */
  classmateTurn: boolean;
  /**
   * The solo teacher on the text stream (no teammate in the request, no image, answer phase): the only turn that may get the
   * teacher's analysis tools, and only in the solve and chat modes (never explain). Absent or false, or any other mode: no such
   * tools, no rule, and the consent token is ignored.
   */
  soloTeacher?: boolean;
  /**
   * The solo teacher running inside a study reply task's worker (queue or live stream), with photos in the request
   * (docs/HOME_TEACHER_PLAN.md H4, H4b): the turn that may get the homework check, and only that tool. The worker saves the check's
   * last state with the task's result. Mutually exclusive with `soloTeacher` (which has no photos).
   */
  homeworkTurn?: boolean;
  /** The learner's toolConsent from the request. */
  consent?: { token: string };
  /** The learner chose "I'll explain it" (explainRequested in the request). Acts only where the explanation check is offered. */
  explainRequested?: boolean;
  /** Subject of the request, and the normalized messages: the explanation check reads the learner's last message and the problem from them. */
  subject?: string;
  messages?: readonly unknown[];
  /** F19 R1: review items due on the device, and whether a review item is open now. A start_review choice is allowed only when something is due and no review is running. */
  dueReviewCount?: number;
  reviewItemActive?: boolean;
  /** Reply language for the analyses the tools run. */
  locale?: Locale;
  /** The product mode when the caller already has it loading; otherwise the loader reads it (only for a solo teacher turn). */
  productMode?: PromiseLike<ProductMode> | null;
  /** The request did not opt out of memory tools (memoryTools !== false). */
  memoryToolsAllowed: boolean;
  /** Account setting "remember from conversations"; off means no write tools. */
  generate: boolean;
  /** Account setting "use memories"; off means nothing from the plan. */
  reference: boolean;
  mode: string;
  phase: string;
  timeZone?: unknown;
  /** A Date, or a function returning one (evaluated only after the cheap checks pass). */
  now: Date | (() => Date);
};

export type StudentPlanLoader = (input: StudentPlanLoaderInput) => Promise<StudentPlanTurn | null>;

type Dependencies = {
  env: Pick<CloudflareEnv, "STUDENT_PLAN_ENABLED" | "STUDY_DB" | "LEARNING_MEMORY_STORE" | "STUDY_RECORDS_STORE">
    & Partial<Pick<CloudflareEnv, "DEEPSEEK_API_KEY" | "SUPABASE_SECRET_KEY" | "SUPABASE_SERVICE_ROLE_KEY" | "STUDY_JOBS" | "NOTEBOOK_STUDY_ENABLED">>;
  store?: StudentPlanStore;
  /** The features of the account's effective plan (one read: cloud records for the learning tools, the rest for the teacher's analysis tools). */
  loadFeatures?: (client: SupabaseClient, userId: string, now: Date) => Promise<Partial<Record<FeatureKey, boolean>>>;
  learningService?: (client: SupabaseClient, userId: string) => LearningStateCaller;
  /** Where the analysis tools read the learner's cloud study records. */
  learningStore?: (client: SupabaseClient) => Pick<McpLearningStore, "readPage">;
  getMode?: typeof readProductMode;
  generate?: typeof callDeepSeek;
  runInsight?: typeof runMaxInsight;
  /** Longest one analysis may take inside an answer. */
  insightTimeoutMs?: number;
  /** Longest one explanation check may take inside an answer. */
  explainTimeoutMs?: number;
  /** The batch check's submit and status for one learner. Left out: built from the Worker bindings (needs STUDY_JOBS). */
  homeworkJobs?: (input: { client: SupabaseClient; userId: string; locale: Locale }) => HomeworkJobs | null;
  /** Longest the homework check waits for its job inside one answer. */
  homeworkWaitMs?: number;
  /** How often it looks at the job while waiting. */
  homeworkPollMs?: number;
  timeoutMs?: number;
  log?: (message: string, detail: Record<string, unknown>) => void;
};

/** getMode is typed on the Supabase-bound reader; the loader only has the request's client. */
const readModeOf = (getMode: typeof readProductMode, client: SupabaseClient) => getMode(client as Parameters<typeof readProductMode>[0]);

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("student_plan_timeout")), ms); });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export function createStudentPlanLoader({
  env,
  store: injectedStore,
  loadFeatures = async (client, userId, now) => (await loadEffectiveEntitlement(client, userId, { now, timeoutMs: STUDENT_PLAN_READ_TIMEOUT_MS })).features,
  learningService = (client, userId) => new LearningStateService(client, userId, () => new Date(), selectMemoryStore(env, client), selectMcpLearningStore(env, client)),
  learningStore = (client) => selectMcpLearningStore(env, client),
  getMode = readProductMode,
  generate = (messages, system, config) => callDeepSeek(messages, system, { ...config, apiKey: env.DEEPSEEK_API_KEY }),
  runInsight,
  insightTimeoutMs,
  explainTimeoutMs,
  homeworkJobs = ({ client, userId, locale }) => (env.STUDY_JOBS
    ? createHomeworkJobs({ env: env as CloudflareEnv, client, user: { id: userId }, locale }) : null),
  homeworkWaitMs,
  homeworkPollMs,
  timeoutMs = STUDENT_PLAN_READ_TIMEOUT_MS,
  log = (message, detail) => console.warn(message, detail),
}: Dependencies): StudentPlanLoader {
  return async (input) => {
    if (!studentPlanEnabled(env) || !input.reference || !memoryInjectionApplies({ mode: input.mode, phase: input.phase })) return null;
    if (!input.teacherTurn && !input.classmateTurn) return null;
    const { client, user } = input;
    const now = typeof input.now === "function" ? input.now() : input.now;
    const store = injectedStore ?? createStudentPlanStore(env.STUDY_DB!);
    // Both reads start together. An entitlement lookup that fails or times out (null) means no paid tools this turn.
    const toolsPossible = input.teacherTurn && input.memoryToolsAllowed;
    const teacherPossible = toolsPossible && input.soloTeacher === true && teacherToolsApplyToMode(input.mode);
    const featuresLoad: Promise<Partial<Record<FeatureKey, boolean>> | null> = toolsPossible
      ? withTimeout(Promise.resolve().then(() => loadFeatures(client, user.id, now)), timeoutMs).then((features) => features ?? {}, () => null)
      : Promise.resolve(null);
    const homeworkPossible = toolsPossible && input.homeworkTurn === true && teacherToolsApplyToMode(input.mode) && Boolean(input.messages);
    const modeLoad: Promise<ProductMode> = teacherPossible || homeworkPossible
      ? withTimeout(Promise.resolve(input.productMode ?? readModeOf(getMode, client)), timeoutMs).catch(() => "subscriptions" as ProductMode)
      : Promise.resolve("subscriptions" as ProductMode);
    let plan;
    try {
      plan = await withTimeout(store.getPlan(user.id, now), timeoutMs);
    } catch (error) {
      log("student_plan_unavailable", { reason: (error as Error)?.message || "unknown" });
      return null;
    }
    const stage = user.user_metadata?.learning_stage;
    const timeZone = learnerTimeZone(input.timeZone);
    const turn: StudentPlanTurn = {};

    if (input.classmateTurn) {
      const classText = renderClassContext({ plan, stage, timeZone, now });
      if (classText) turn.classText = classText;
      return Object.keys(turn).length ? turn : null;
    }

    const writable = input.memoryToolsAllowed && input.generate;
    const view = { plan, stage, timeZone, now, toolHint: writable, onboardingEnabled: writable };
    const teacherText = renderStudentContext(view);
    if (teacherText) turn.teacherText = teacherText;
    if (writable) {
      turn.planTools = createStudentPlanToolSession({
        store, userId: user.id, plan, labels: labelsFor(view), log: (event, detail) => console.info(event, detail),
      });
      turn.toolRules = STUDENT_PLAN_TOOL_RULES;
    }
    const features = await featuresLoad;
    if (input.memoryToolsAllowed && features?.cloudBackup === true) {
      try {
        turn.learningTools = createLearningStateToolSession(learningService(client, user.id), timeZone);
      } catch (error) {
        log("student_plan_learning_tools_unavailable", { reason: (error as Error)?.message || "unknown" });
      }
    }
    if (homeworkPossible) {
      // The photos' turn gets the homework check and nothing else from the teacher's tools. A lookup that failed means no tool.
      try {
        const allFree = isAllFreeProductMode(await modeLoad);
        const locale = input.locale ?? "zh";
        const jobs = homeworkJobs({ client, userId: user.id, locale });
        const homework = buildHomeworkTools({
          userId: user.id, features, allFree, messages: input.messages ?? [], subject: input.subject ?? "general", jobs,
          now, timeZone, ...(homeworkWaitMs ? { waitMs: homeworkWaitMs } : {}), ...(homeworkPollMs ? { pollMs: homeworkPollMs } : {}),
          log: (event, detail) => console.info(event, detail),
        });
        if (homework.session) {
          turn.homeworkTools = homework.session;
          turn.homeworkRules = homework.rules;
        }
      } catch (error) {
        log("student_plan_homework_tool_unavailable", { reason: (error as Error)?.message || "unknown" });
      }
    }
    if (teacherPossible) {
      try {
        const allFree = isAllFreeProductMode(await modeLoad);
        const locale = input.locale ?? "zh";
        const records = learningStore(client);
        let jobs: ReturnType<typeof createGenerationJobSubmitters> | null = null;
        if (env.STUDY_JOBS) {
          try {
            jobs = createGenerationJobSubmitters({ env: env as CloudflareEnv, client, user: { id: user.id }, locale });
          } catch (error) {
            log("teacher_generate_unavailable", { reason: (error as Error)?.message || "unknown" });
          }
        }
        let shelf: { learning: LearningStateCaller; loadExcerpt: ReturnType<typeof createTeacherShelf>["loadExcerpt"]; verifyNotebook: ReturnType<typeof createTeacherShelf>["verifyNotebook"] } | null = null;
        if (notebookStudyEnabled(env) && (allFree || features?.cloudBackup === true)) {
          try {
            const writable = allFree || (await withTimeout(loadNotebookStudyAccess(client, user.id), timeoutMs)).writable;
            if (writable) {
              const bindings = createTeacherShelf({ env, client, userId: user.id, records, locale, timeZone, now, allFree });
              shelf = { learning: learningService(client, user.id), ...bindings };
            }
          } catch (error) {
            log("teacher_shelf_unavailable", { reason: (error as Error)?.message || "unknown" });
          }
        }
        const teacher = await buildTeacherTools({
          client, userId: user.id, features, allFree, records, offerSecret: offerSecretFrom(env),
          ...(input.consent?.token ? { consentToken: input.consent.token } : {}), now, timeZone, locale,
          generate, getMode, ...(runInsight ? { run: runInsight } : {}), ...(insightTimeoutMs ? { timeoutMs: insightTimeoutMs } : {}),
          ...(jobs ? { jobs } : {}), ...(shelf ? { shelf } : {}),
          startReview: (input.dueReviewCount ?? 0) > 0 && input.reviewItemActive !== true,
          ...(input.messages ? { explain: {
            mode: input.mode, subject: input.subject ?? "general", learningStage: user.user_metadata?.learning_stage,
            messages: input.messages, requested: input.explainRequested === true,
            ...(explainTimeoutMs ? { timeoutMs: explainTimeoutMs } : {}),
          } } : {}),
          log: (event, detail) => console.info(event, detail),
        });
        if (teacher.session) turn.teacherTools = teacher.session;
        if (teacher.rules) turn.teacherToolRules = teacher.rules;
        if (teacher.consent) turn.teacherConsent = teacher.consent;
        if (teacher.explainRun) turn.teacherExplain = teacher.explainRun;
        if (teacher.explainReserve) turn.explainReserve = true;
      } catch (error) {
        // The analysis tools are an extra: whatever goes wrong, the turn goes on without them.
        log("student_plan_teacher_tools_unavailable", { reason: (error as Error)?.message || "unknown" });
      }
    }
    return Object.keys(turn).length ? turn : null;
  };
}
