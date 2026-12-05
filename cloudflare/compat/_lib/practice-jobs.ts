import { timingSafeEqual } from "node:crypto";
import {
  getSupabaseAdminClient,
  requireAuthenticatedUser,
} from "./supabase.js";
import { assertAccountActive } from "./account-access.ts";
import { readProductMode } from "./product-mode.ts";
import { isAllFreeProductMode } from "../../../shared/productMode.ts";
import { quotaAllowsWeight } from "../../../shared/effectiveEntitlement.ts";
import {
  MAX_PRACTICE_IMAGES,
  MAX_PRACTICE_QUESTIONS,
  MAX_SOURCE_WRONG_BOOK_ENTRIES,
  PRACTICE_DIFFICULTY_STRATEGIES,
  PRACTICE_DIFFICULTY_STRATEGY_LABELS,
  PRACTICE_GENERATED_QUESTION_LIMIT,
  PRACTICE_MAX_PROVIDER_CALLS,
  PRACTICE_PROVIDER_TIMEOUT_MS,
  PRACTICE_REPAIR_MAX_CALLS,
  PRACTICE_REPAIR_WALL_CLOCK_MS,
  PRACTICE_REPLACE_CREDIT_COST,
  PRACTICE_REPLACE_INTENTS,
  PRACTICE_SUBJECTS,
  PRACTICE_CREDIT_COST,
  generatedQuestionKey,
  PRACTICE_SYSTEM_PROMPT,
  PRACTICE_REPLACE_SYSTEM_PROMPT,
  parseGeneratedQuestionsPartial,
  type GeneratedQuestion,
} from "../../../shared/practiceGeneration.ts";
import { normalizeStudyMessages } from "./study-request.js";
import { callDeepSeek } from "./deepseek-billing.js";
import { resolveBatchCheckWorkerOrigin } from "../batch-check-submit.js";
import { loadEffectiveEntitlement } from "./effective-entitlement.ts";
import {
  checked,
  guarded,
  parseBody,
  reject,
  reply,
  validUuid,
  type FeatureEvent,
} from "./feature-http.ts";

import { jobsServerCopy } from "../../../shared/copy/serverJobs.ts";
import { usageServerCopy } from "../../../shared/copy/serverUsage.ts";
import { localeFromHeaders } from "../../../shared/i18n.ts";
import { replyLanguageRule } from "../../../shared/replyLanguage.ts";
const TABLE = "practice_generation_jobs";
const REPLACEMENT_TABLE = "practice_generation_replacements";
const publicColumns =
  "id,status,requested_count,subject,source_ids,questions,note,charged_credits,created_at,last_dispatched_at";
const replacementColumns =
  "id,status,job_id,question_key,intent,question,note,charged_credits,created_at,last_dispatched_at";
const IMAGE_PATTERN =
  /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;

type PracticeSource = {
  id: string;
  problem: string;
  chapter: string;
  category: string;
  images: unknown[];
};

type PracticeSourceContext = Pick<PracticeSource, "id" | "problem" | "chapter" | "category">;

type ProviderAnswer = {
  content: Array<{ text?: string }>;
  providerUsage?: Record<string, unknown>;
};

type QualityGenerationResult = {
  questions: GeneratedQuestion[];
  note: string;
  failed: boolean;
  usageMetadata: Record<string, number>;
  providerCalls: number;
};

const textOfQuestion = (question: Partial<GeneratedQuestion>) =>
  String(question.stem || (question as { question?: string }).question || "").trim();

function sourceContextsForJob(job: any): PracticeSourceContext[] {
  const raw = job?.source_context;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((source) => source && typeof source.id === "string")
    .map((source) => ({
      id: String(source.id).trim(),
      problem: typeof source.problem === "string" ? source.problem : "",
      chapter: typeof source.chapter === "string" ? source.chapter : "",
      category: typeof source.category === "string" ? source.category : "",
    }))
    .filter((source) => source.id);
}

function questionKeyForJob(jobId: string, index: number, question: Partial<GeneratedQuestion>) {
  return generatedQuestionKey(jobId, index, question);
}

function decoratedQuestions(jobId: string, questions: unknown): GeneratedQuestion[] {
  if (!Array.isArray(questions)) return [];
  return questions.map((question, index) => ({
    ...(question as GeneratedQuestion),
    generatedId: questionKeyForJob(jobId, index, (question || {}) as GeneratedQuestion),
  }));
}

function decorateJob(job: any) {
  if (!job) return job;
  return { ...job, questions: decoratedQuestions(job.id, job.questions) };
}

function usageFromAnswer(answer: ProviderAnswer | any): Record<string, number> {
  const usage = (answer?.providerUsage || {}) as {
    prompt_tokens?: number;
    completion_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
  };
  return {
    input_tokens: Number(usage.prompt_tokens) || 0,
    output_tokens: Number(usage.completion_tokens) || 0,
    reasoning_tokens: Number(usage.completion_tokens_details?.reasoning_tokens) || 0,
  };
}

function mergeUsage(target: Record<string, number>, incoming: Record<string, number>) {
  Object.entries(incoming).forEach(([key, value]) => {
    target[key] = (target[key] || 0) + (Number(value) || 0);
  });
  return target;
}

function noteWithQualityStatus(
  note: string,
  questions: GeneratedQuestion[],
  requestedCount: number,
  repaired: boolean,
) {
  const parts = [note.trim()].filter(Boolean);
  if (repaired && questions.length === requestedCount) parts.push(jobsServerCopy.autoRepaired);
  if (questions.length > 0 && questions.length < requestedCount) {
    parts.push(jobsServerCopy.partialQuestions(questions.length, requestedCount - questions.length));
  }
  return parts.join(" ").slice(0, 1000);
}

function repairMessage(
  requestedCount: number,
  missingCount: number,
  strategy: string,
  sourceContexts: PracticeSourceContext[],
  accepted: GeneratedQuestion[],
  issues: Array<{ index: number; reason: string }>,
) {
  return JSON.stringify({
    任务: "只补齐同一次生成任务中缺失的题目，不要重新生成已合格题目",
    总输出数量: requestedCount,
    还需补充: missingCount,
    难度策略: strategy,
    难度策略说明: PRACTICE_DIFFICULTY_STRATEGY_LABELS[strategy as keyof typeof PRACTICE_DIFFICULTY_STRATEGY_LABELS],
    源错题: sourceContexts,
    已保留题目: accepted,
    上一轮不合格原因: issues.map((issue) => issue.reason),
    补题约束: [
      "只返回还需补充的题目，数量不超过还需补充数",
      "不能复制源错题、已保留题目或同批其他题",
      "如果上一轮整批只是换数字，本轮必须改用条件、表达、设问或解题路径的变式",
    ],
  });
}

async function generateWithQualityRepair({
  generate,
  messages,
  systemPrompt,
  sourceIds,
  sourceContexts,
  requestedCount,
  difficultyStrategy = "similar",
  existingQuestions = [],
  now,
}: {
  generate: (messages: unknown[], systemPrompt: string, options: Record<string, unknown>) => Promise<ProviderAnswer>;
  messages: unknown[];
  systemPrompt: string;
  sourceIds: string[];
  sourceContexts: PracticeSourceContext[];
  requestedCount: number;
  difficultyStrategy?: string;
  existingQuestions?: Array<Partial<GeneratedQuestion>>;
  now: () => number;
}): Promise<QualityGenerationResult> {
  const startedAt = now();
  let providerCalls = 0;
  let repaired = false;
  const usageMetadata: Record<string, number> = {};
  let accepted: GeneratedQuestion[] = [];
  let note = "";
  let issues: Array<{ index: number; reason: string }> = [];

  const callProvider = async (nextMessages: unknown[], nextPrompt: string) => {
    if (providerCalls >= PRACTICE_MAX_PROVIDER_CALLS) {
      throw Object.assign(new Error("quality_repair_limit"), { reason: "quality_repair_limit" });
    }
    const elapsed = Math.max(0, now() - startedAt);
    const remaining = PRACTICE_REPAIR_WALL_CLOCK_MS - elapsed;
    if (remaining <= 0) {
      throw Object.assign(new Error("quality_repair_timeout"), { reason: "quality_repair_timeout" });
    }
    providerCalls += 1;
    const answer = await generate(nextMessages, nextPrompt, {
      reasoningEffort: "high",
      maxTokens: 16000,
      responseFormat: "json_object",
      retryOnEmpty: false,
      timeoutMs: Math.min(PRACTICE_PROVIDER_TIMEOUT_MS, remaining),
    });
    mergeUsage(usageMetadata, usageFromAnswer(answer));
    return answer;
  };

  // A malformed/truncated first response is an ordinary provider failure. Do
  // not spend more calls trying to infer a result from an unparseable batch.
  let firstAnswer: ProviderAnswer;
  try {
    firstAnswer = await callProvider(messages, systemPrompt);
  } catch (error) {
    throw error;
  }
  const firstText = firstAnswer.content.map((value) => value.text || "").join("");
  const first = parseGeneratedQuestionsPartial(firstText, requestedCount, sourceIds, {
    sourceQuestions: sourceContexts,
    existingQuestions,
    enforceBatchVariation: existingQuestions.length === 0,
  });
  accepted = first.questions;
  note = first.note;
  issues = first.issues;
  const initialWasEmpty = first.receivedCount === 0;

  for (let repairCall = 0; accepted.length < requestedCount && repairCall < PRACTICE_REPAIR_MAX_CALLS; repairCall += 1) {
    if (initialWasEmpty && accepted.length === 0) break;
    const missingCount = requestedCount - accepted.length;
    repaired = true;
    const repairMessages = normalizeStudyMessages([
      ...messages,
      {
        role: "user",
        content: repairMessage(
          requestedCount,
          missingCount,
          difficultyStrategy,
          sourceContexts,
          accepted,
          issues,
        ),
      },
    ]);
    let answer: ProviderAnswer;
    try {
      answer = await callProvider(repairMessages, systemPrompt);
    } catch {
      break;
    }
    let parsed: ReturnType<typeof parseGeneratedQuestionsPartial>;
    try {
      parsed = parseGeneratedQuestionsPartial(
        answer.content.map((value) => value.text || "").join(""),
        missingCount,
        sourceIds,
        {
          sourceQuestions: sourceContexts,
          existingQuestions: [...existingQuestions, ...accepted],
          enforceBatchVariation: false,
        },
      );
    } catch {
      break;
    }
    if (parsed.questions.length === 0) {
      issues = parsed.issues;
      break;
    }
    accepted = [...accepted, ...parsed.questions].slice(0, requestedCount);
    note = parsed.note || note;
    issues = parsed.issues;
  }

  return {
    questions: accepted,
    note: noteWithQualityStatus(note, accepted, requestedCount, repaired),
    failed: accepted.length === 0,
    usageMetadata,
    providerCalls,
  };
}

function normalizeSources(raw: unknown): PracticeSource[] {
  if (
    !Array.isArray(raw) ||
    raw.length < 1 ||
    raw.length > MAX_SOURCE_WRONG_BOOK_ENTRIES
  )
    reject(
      400,
      "invalid_source",
      jobsServerCopy.choosePracticeSources(MAX_SOURCE_WRONG_BOOK_ENTRIES),
    );
  const ids = new Set<string>();
  return (raw as unknown[]).map((item) => {
    const s = item as PracticeSource;
    if (
      !s ||
      typeof s.id !== "string" ||
      !s.id ||
      s.id.length > 200 ||
      typeof s.problem !== "string" ||
      s.problem.length > 12000 ||
      typeof s.chapter !== "string" ||
      s.chapter.length > 100 ||
      typeof s.category !== "string" ||
      s.category.length > 100
    )
      reject(400, "invalid_source", jobsServerCopy.selectionInvalid);
    if (ids.has(s.id.trim()))
      reject(400, "invalid_source", jobsServerCopy.selectionDuplicate);
    ids.add(s.id.trim());
    const images = Array.isArray(s.images) ? s.images : [];
    if (!s.problem.trim() && images.length === 0)
      reject(
        400,
        "invalid_source",
        jobsServerCopy.selectionEmptyEntry,
      );
    return {
      id: s.id,
      problem: s.problem,
      chapter: s.chapter,
      category: s.category,
      images,
    };
  });
}

export function createPracticeJobHandlers({
  getClient = getSupabaseAdminClient,
  requireUser = requireAuthenticatedUser,
  assertActive = assertAccountActive,
  getMode = readProductMode,
  generate = callDeepSeek,
  fetchImpl = fetch,
  env = process.env,
  now = Date.now,
} = {}) {
  const secret = () =>
    String(
      env.STUDY_WORKER_SECRET || env.BATCH_CHECK_WORKER_SECRET || "",
    ).trim();

  async function dispatch(event: FeatureEvent, job: any) {
    if (
      job.status !== "queued" ||
      now() - Date.parse(job.last_dispatched_at || "1970-01-01") < 10000
    )
      return;
    if (!secret()) reject(503, "worker_unconfigured", jobsServerCopy.practiceServiceUnconfigured);
    const origin = resolveBatchCheckWorkerOrigin(event, env),
      client = getClient();
    let q = client
      .from(TABLE)
      .update({ last_dispatched_at: new Date(now()).toISOString() })
      .eq("id", job.id)
      .eq("status", "queued");
    q = job.last_dispatched_at
      ? q.eq("last_dispatched_at", job.last_dispatched_at)
      : q.is("last_dispatched_at", null);
    if (!checked(await q.select("id").maybeSingle())) return;
    try {
      await fetchImpl(
        `${origin}/.netlify/functions/practice-generation-worker-background`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-practice-worker-secret": secret(),
          },
          body: JSON.stringify({ jobId: job.id }),
          signal: AbortSignal.timeout(4000),
        },
      );
    } catch {
      /* 派发结果不确定时不重试，交给下一次轮询同一个任务。 */
    }
  }

  async function dispatchReplacement(event: FeatureEvent, replacement: any) {
    if (
      replacement.status !== "queued" ||
      now() - Date.parse(replacement.last_dispatched_at || "1970-01-01") < 10000
    )
      return;
    if (!secret()) reject(503, "worker_unconfigured", jobsServerCopy.practiceServiceUnconfigured);
    const origin = resolveBatchCheckWorkerOrigin(event, env),
      client = getClient();
    let q = client
      .from(REPLACEMENT_TABLE)
      .update({ last_dispatched_at: new Date(now()).toISOString() })
      .eq("id", replacement.id)
      .eq("status", "queued");
    q = replacement.last_dispatched_at
      ? q.eq("last_dispatched_at", replacement.last_dispatched_at)
      : q.is("last_dispatched_at", null);
    if (!checked(await q.select("id").maybeSingle())) return;
    try {
      await fetchImpl(
        `${origin}/.netlify/functions/practice-generation-worker-background`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-practice-worker-secret": secret(),
          },
          body: JSON.stringify({ replacementId: replacement.id }),
          signal: AbortSignal.timeout(4000),
        },
      );
    } catch {
      /* response uncertainty is recovered by the next same-operation request or list poll */
    }
  }

  const api = guarded(async (event) => {
    const client = getClient(),
      user = await requireUser(event, client),
      b = parseBody(event);
    if (b.action === "list") {
      await expirePracticeJobs(client, now(), user.id);
      await expirePracticeReplacements(client, now(), user.id);
      const jobs = checked<any[]>(
        await client
          .from(TABLE)
          .select(publicColumns)
          .eq("user_id", user.id)
          .order("created_at", { ascending: false })
          // A job can contain six questions. Read a bounded number of recent
          // jobs, then the client keeps the recent-20 question window.
          .limit(50),
      );
      const replacements = checked<any[]>(
        await client
          .from(REPLACEMENT_TABLE)
          .select(replacementColumns)
          .eq("user_id", user.id)
          .order("created_at", { ascending: false })
          .limit(50),
      );
      for (const job of jobs || []) await dispatch(event, job);
      for (const replacement of replacements || []) await dispatchReplacement(event, replacement);
      return reply(200, {
        jobs: (jobs || []).map(decorateJob),
        replacements: replacements || [],
      });
    }

    if (b.action === "replace") {
      if (!validUuid(b.id) || !validUuid(b.jobId))
        reject(400, "invalid_request", jobsServerCopy.badReplace);
      if (!(PRACTICE_REPLACE_INTENTS as readonly string[]).includes(b.intent))
        reject(400, "invalid_request", jobsServerCopy.badReplaceIntent);
      const existing = checked<any>(
        await client
          .from(REPLACEMENT_TABLE)
          .select(replacementColumns)
          .eq("id", b.id)
          .eq("user_id", user.id)
          .maybeSingle(),
      );
      if (existing) {
        if (existing.job_id !== b.jobId || existing.intent !== b.intent)
          reject(409, "operation_id_reused", jobsServerCopy.replaceIdReused);
        await dispatchReplacement(event, existing);
        return reply(202, { replacement: existing });
      }

      const parent = checked<any>(
        await client
          .from(TABLE)
          .select("id,status,subject,source_ids,source_context,questions,created_at")
          .eq("id", b.jobId)
          .eq("user_id", user.id)
          .maybeSingle(),
      );
      if (!parent || parent.status !== "succeeded")
        reject(409, "job_not_ready", jobsServerCopy.practiceNotReady);
      const rawQuestions = Array.isArray(parent.questions) ? parent.questions : [];
      const targetIndex = rawQuestions.findIndex(
        (question: unknown, index: number) =>
          questionKeyForJob(parent.id, index, (question || {}) as GeneratedQuestion) === b.questionKey,
      );
      if (targetIndex < 0)
        reject(404, "question_not_found", jobsServerCopy.replaceNotFound);
      const target = (rawQuestions[targetIndex] || {}) as GeneratedQuestion;
      const sourceContexts = sourceContextsForJob(parent);
      const sourceIds = sourceContexts.map((source) => source.id);
      if (sourceIds.length === 0 && target.sourceId) sourceIds.push(target.sourceId);
      const siblingQuestions = rawQuestions.filter((_question: unknown, index: number) => index !== targetIndex);
      const messages = normalizeStudyMessages([
        {
          role: "user",
          content: JSON.stringify({
            学科: parent.subject,
            源错题: sourceContexts,
            当前要替换的题目: target,
            同批其他题: siblingQuestions,
            换题意图: b.intent,
            约束: "只生成 1 道，不能与源错题、当前题或同批其他题重复",
          }),
        },
      ]);
      const free = isAllFreeProductMode(await getMode(client));
      if (!free) {
        const resolved = await loadEffectiveEntitlement(client, user.id, {
          now: new Date(now()),
        });
        if (!resolved.row || !resolved.features.aiPracticeGeneration)
          reject(403, "feature_locked", jobsServerCopy.practicePlanRequired);
        if (!quotaAllowsWeight(resolved, PRACTICE_REPLACE_CREDIT_COST))
          reject(
            403,
            resolved.pendingAdvanceApplied ? "advance_pending_exhausted" : "quota_exhausted",
            resolved.pendingAdvanceApplied
              ? usageServerCopy.advanceInsufficient
              : usageServerCopy.periodInsufficient,
          );
      }
      if (!secret()) reject(503, "worker_unconfigured", jobsServerCopy.practiceServiceUnconfigured);
      resolveBatchCheckWorkerOrigin(event, env);
      const insert = await client
        .from(REPLACEMENT_TABLE)
        .insert({
          id: b.id,
          user_id: user.id,
          job_id: parent.id,
          question_key: b.questionKey,
          expected_stem: textOfQuestion(target),
          intent: b.intent,
          free_generation: free,
          request_payload: {
            messages,
            sourceContexts,
            sourceIds,
            target,
            siblingQuestions,
            subject: parent.subject,
            replyLocale: localeFromHeaders(event.headers),
          },
        })
        .select(replacementColumns)
        .maybeSingle();
      if (insert.error?.code === "23505") {
        const raced = checked(
          await client
            .from(REPLACEMENT_TABLE)
            .select(replacementColumns)
            .eq("id", b.id)
            .eq("user_id", user.id)
            .maybeSingle(),
        );
        if (raced) {
          await dispatchReplacement(event, raced);
          return reply(202, { replacement: raced });
        }
      }
      const replacement = checked(insert);
      await dispatchReplacement(event, replacement);
      return reply(202, { replacement });
    }

    if (b.action === "mark_added") {
      if (!validUuid(b.jobId) || typeof b.questionKey !== "string" || !b.questionKey.trim())
        reject(400, "invalid_request", jobsServerCopy.badWrongBookLink);
      const job = checked<any>(
        await client
          .from(TABLE)
          .select("id,status,questions")
          .eq("id", b.jobId)
          .eq("user_id", user.id)
          .maybeSingle(),
      );
      if (!job || job.status !== "succeeded") reject(404, "question_not_found", jobsServerCopy.questionNotFound);
      const nextQuestions = (Array.isArray(job.questions) ? job.questions : []).map(
        (question: unknown, index: number) => {
          const q = (question || {}) as GeneratedQuestion;
          return questionKeyForJob(job.id, index, q) === b.questionKey
            ? { ...q, generatedId: questionKeyForJob(job.id, index, q), wrongBookEntryId: String(b.wrongBookEntryId || "").trim() }
            : q;
        },
      );
      if (!nextQuestions.some((question: GeneratedQuestion, index: number) => questionKeyForJob(job.id, index, question) === b.questionKey))
        reject(404, "question_not_found", jobsServerCopy.questionNotFound);
      const updated = checked(
        await client
          .from(TABLE)
          .update({ questions: nextQuestions })
          .eq("id", job.id)
          .eq("user_id", user.id)
          .eq("status", "succeeded")
          .select(publicColumns)
          .maybeSingle(),
      );
      return reply(200, { job: decorateJob(updated || { ...job, questions: nextQuestions }) });
    }

    if (b.action === "delete_questions") {
      const refs = Array.isArray(b.refs)
        ? b.refs
        : validUuid(b.jobId) && Array.isArray(b.questionKeys)
          ? b.questionKeys.map((questionKey: unknown) => ({ jobId: b.jobId, questionKey }))
          : [];
      if (refs.length < 1 || refs.length > PRACTICE_GENERATED_QUESTION_LIMIT)
        reject(400, "invalid_request", jobsServerCopy.chooseQuestionsToDelete);
      const grouped = new Map<string, Set<string>>();
      refs.forEach((ref: any) => {
        if (!validUuid(ref?.jobId) || typeof ref?.questionKey !== "string" || !ref.questionKey.trim())
          reject(400, "invalid_request", jobsServerCopy.badQuestionId);
        if (!grouped.has(ref.jobId)) grouped.set(ref.jobId, new Set());
        grouped.get(ref.jobId)?.add(ref.questionKey.trim());
      });
      let removed = 0;
      for (const [jobId, keys] of grouped) {
        const job = checked<any>(
          await client
            .from(TABLE)
            .select("id,status,questions")
            .eq("id", jobId)
            .eq("user_id", user.id)
            .maybeSingle(),
        );
        if (!job || job.status !== "succeeded") continue;
        const questions = Array.isArray(job.questions) ? job.questions : [];
        const nextQuestions = questions.filter((question: unknown, index: number) => {
          const key = questionKeyForJob(job.id, index, (question || {}) as GeneratedQuestion);
          const keep = !keys.has(key);
          if (!keep) removed += 1;
          return keep;
        });
        if (nextQuestions.length !== questions.length) {
          await client
            .from(TABLE)
            .update({ questions: nextQuestions })
            .eq("id", job.id)
            .eq("user_id", user.id)
            .eq("status", "succeeded");
        }
      }
      return reply(200, { removed });
    }

    if (b.action === "clear_questions") {
      if (b.onlyUnlinked !== true && b.onlyUnlinked !== false)
        reject(400, "invalid_request", jobsServerCopy.badCleanup);
      if (b.onlyUnlinked === false) {
        // This is an explicit, confirmed user action. Terminal jobs are only
        // temporary shelf records; queued/running jobs remain for recovery.
        const deleted = await client
          .from(TABLE)
          .delete()
          .eq("user_id", user.id)
          .in("status", ["succeeded", "failed"]);
        checked(deleted);
        return reply(200, { removed: 0, cleared: true });
      }
      const rows = checked<any[]>(
        await client
          .from(TABLE)
          .select("id,status,questions")
          .eq("user_id", user.id)
          .eq("status", "succeeded")
          .limit(50),
      );
      let removed = 0;
      for (const row of rows || []) {
        const questions = Array.isArray(row.questions) ? row.questions : [];
        const nextQuestions = b.onlyUnlinked
          ? questions.filter((question: any) => Boolean(String(question?.wrongBookEntryId || "").trim()))
          : [];
        const rowRemoved = questions.length - nextQuestions.length;
        removed += rowRemoved;
        if (rowRemoved > 0) {
          await client
            .from(TABLE)
            .update({ questions: nextQuestions })
            .eq("id", row.id)
            .eq("user_id", user.id)
            .eq("status", "succeeded");
        }
      }
      return reply(200, { removed });
    }

    if (b.action !== "submit" || !validUuid(b.id))
      reject(400, "invalid_request", jobsServerCopy.badPractice);
    // 同一个请求 id 重复提交只返回已有任务，刷新或重复点击不会重复扣量。
    const existing = checked(
      await client
        .from(TABLE)
        .select(publicColumns)
        .eq("id", b.id)
        .eq("user_id", user.id)
        .maybeSingle(),
    );
    if (existing) {
      await dispatch(event, existing);
      return reply(200, { job: decorateJob(existing) });
    }
    if (
      !Number.isInteger(b.count) ||
      b.count < 1 ||
      b.count > MAX_PRACTICE_QUESTIONS ||
      !(PRACTICE_SUBJECTS as readonly string[]).includes(b.subject) ||
      !(PRACTICE_DIFFICULTY_STRATEGIES as readonly string[]).includes(b.difficultyStrategy || "similar")
    )
      reject(
        400,
        "invalid_request",
        jobsServerCopy.practiceCountRange(MAX_PRACTICE_QUESTIONS),
      );
    const sources = normalizeSources(b.sources);
    const totalImages = sources.reduce(
      (sum, source) => sum + source.images.length,
      0,
    );
    // 图片总数按“这次请求”计费，不看塞了几张；上限太高等于变相绕过计费。
    if (totalImages > MAX_PRACTICE_IMAGES)
      reject(
        400,
        "invalid_source",
        jobsServerCopy.practiceImagesOver(totalImages, MAX_PRACTICE_IMAGES),
      );
    const blocks = sources.flatMap((source) =>
      source.images.map((url: unknown) => {
        if (typeof url !== "string")
          return reject(400, "invalid_image", jobsServerCopy.imageFormat);
        const match = IMAGE_PATTERN.exec(url);
        if (!match) return reject(400, "invalid_image", jobsServerCopy.imageFormat);
        return {
          type: "image",
          source: { type: "base64", media_type: match[1], data: match[2] },
        };
      }),
    );
    const messages = normalizeStudyMessages([
      {
        role: "user",
        content: [
          {
            type: "text",
            text: JSON.stringify({
              学科: b.subject,
              本次总输出数量: b.count,
              难度策略: b.difficultyStrategy || "similar",
              错题: sources.map((source) => ({
                id: source.id,
                章节: source.chapter,
                我记录的错误原因: source.category,
                题目: source.problem,
                图片数量: source.images.length,
              })),
              说明: "一次 batch 综合分析全部源错题，只输出本次总数；图片按上面错题的先后顺序依次给出",
            }),
          },
          ...blocks,
        ],
      },
    ]);
    const free = isAllFreeProductMode(await getMode(client));
    if (!free) {
      const resolved = await loadEffectiveEntitlement(client, user.id, {
        now: new Date(now()),
      });
      if (!resolved.row || !resolved.features.aiPracticeGeneration)
        reject(403, "feature_locked", jobsServerCopy.practicePlanRequired);
      if (!quotaAllowsWeight(resolved, PRACTICE_CREDIT_COST))
        reject(
          403,
          resolved.pendingAdvanceApplied ? "advance_pending_exhausted" : "quota_exhausted",
          resolved.pendingAdvanceApplied
            ? usageServerCopy.advanceInsufficient
            : usageServerCopy.periodInsufficient,
        );
    }
    if (!secret()) reject(503, "worker_unconfigured", jobsServerCopy.practiceServiceUnconfigured);
    resolveBatchCheckWorkerOrigin(event, env);
    await expirePracticeJobs(client, now(), user.id);
    const insert = await client
      .from(TABLE)
      .insert({
        id: b.id,
        user_id: user.id,
        requested_count: b.count,
        free_generation: free,
        subject: b.subject,
        source_ids: sources.map((source) => source.id),
        source_context: sources.map(({ id, problem, chapter, category }) => ({
          id,
          problem,
          chapter,
          category,
        })),
        request_payload: {
          messages,
          difficultyStrategy: b.difficultyStrategy || "similar",
          replyLocale: localeFromHeaders(event.headers),
        },
      })
      .select(publicColumns)
      .maybeSingle();
    if (insert.error?.code === "23505")
      reject(409, "job_busy", jobsServerCopy.practiceJobBusy);
    const job = checked(insert);
    await dispatch(event, job);
    return reply(202, { job: decorateJob(job) });
  });

  const worker = guarded(async (event) => {
    const supplied =
        Object.entries(event.headers || {}).find(
          ([k]) => k.toLowerCase() === "x-practice-worker-secret",
        )?.[1] || "",
      expected = secret();
    if (
      !expected ||
      Buffer.byteLength(supplied) !== Buffer.byteLength(expected) ||
      !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))
    )
      reject(403, "forbidden", "Forbidden");
    const body = parseBody(event);
    const client = getClient();

    if (validUuid(body.replacementId)) {
      const replacement = checked<any>(
        await client
          .from(REPLACEMENT_TABLE)
          .update({ status: "running", started_at: new Date(now()).toISOString() })
          .eq("id", body.replacementId)
          .eq("status", "queued")
          .select("*")
          .maybeSingle(),
      );
      if (!replacement) return reply(202, { ok: true });
      let question: unknown = null;
      let note = "";
      let failed = false;
      let usageMetadata: Record<string, number> = {};
      try {
        await assertActive(client, replacement.user_id);
        const payload = replacement.request_payload || {};
        const target = (payload.target || {}) as GeneratedQuestion;
        const sourceContexts = Array.isArray(payload.sourceContexts)
          ? payload.sourceContexts
          : [];
        const sourceIds = Array.isArray(payload.sourceIds)
          ? payload.sourceIds
          : sourceContexts.map((source: PracticeSourceContext) => source.id);
        if (!sourceIds.includes(target.sourceId) && target.sourceId) sourceIds.push(target.sourceId);
        const generated = await generateWithQualityRepair({
          generate: generate as any,
          messages: payload.messages || [],
          systemPrompt: PRACTICE_REPLACE_SYSTEM_PROMPT + replyLanguageRule(payload.replyLocale),
          sourceIds,
          sourceContexts,
          requestedCount: 1,
          difficultyStrategy: replacement.intent,
          existingQuestions: [target, ...(payload.siblingQuestions || [])],
          now,
        });
        if (generated.questions.length === 1) {
          question = {
            ...generated.questions[0],
            generatedId: replacement.question_key,
          };
          note = generated.note;
          usageMetadata = generated.usageMetadata;
        } else {
          failed = true;
          note = jobsServerCopy.noReliableReplacement;
        }
      } catch (cause) {
        failed = true;
        note =
          (cause as { reason?: string }).reason === "account_banned"
            ? jobsServerCopy.bannedNoCharge
            : jobsServerCopy.replaceFailed;
      }
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const result = await client.rpc("finish_practice_replacement", {
          p_replacement: body.replacementId,
          p_question: question,
          p_note: note,
          p_failed: failed,
          p_metadata: usageMetadata,
        });
        if (!result.error) return reply(202, { ok: true });
      }
      return reply(503, { error: jobsServerCopy.replaceNotSaved });
    }

    const { jobId } = body;
    if (!validUuid(jobId)) reject(400, "invalid_request", jobsServerCopy.badJobId);
    const job = checked<any>(
      await client
        .from(TABLE)
        .update({ status: "running", started_at: new Date(now()).toISOString() })
        .eq("id", jobId)
        .eq("status", "queued")
        .select("*")
        .maybeSingle(),
    );
    if (!job) return reply(202, { ok: true });
    let questions: unknown[] = [],
      note = "",
      failed = false,
      usageMetadata: Record<string, number> = {};
    try {
      await assertActive(client, job.user_id);
      const sourceContexts = sourceContextsForJob(job);
      const generated = await generateWithQualityRepair({
        generate: generate as any,
        messages: job.request_payload?.messages || [],
        systemPrompt: PRACTICE_SYSTEM_PROMPT + replyLanguageRule(job.request_payload?.replyLocale),
        sourceIds: (job.source_ids || []) as string[],
        sourceContexts,
        requestedCount: job.requested_count,
        difficultyStrategy: job.request_payload?.difficultyStrategy || "similar",
        now,
      });
      questions = generated.questions.map((question, index) => ({
        ...question,
        generatedId: `${job.id}:${index}`,
      }));
      note = generated.note;
      failed = generated.failed;
      usageMetadata = generated.usageMetadata;
    } catch (cause) {
      failed = true;
      note =
        (cause as { reason?: string }).reason === "account_banned"
          ? jobsServerCopy.bannedNoCharge
          : jobsServerCopy.practiceUnreliable;
    }
    // 只重试这一个原子事务，既不会重跑供应商，也不会重复扣量。
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await client.rpc("finish_practice_generation", {
        p_job: jobId,
        p_questions: questions,
        p_note: note,
        p_failed: failed,
        p_metadata: usageMetadata,
      });
      if (!result.error) return reply(202, { ok: true });
    }
    return reply(503, { error: jobsServerCopy.resultNotSaved });
  });

  return { api, worker };
}

export async function expirePracticeJobs(
  client = getSupabaseAdminClient(),
  now = Date.now(),
  userId?: string,
) {
  let query = client
    .from(TABLE)
    .update({
      status: "failed",
      request_payload: null,
      note: jobsServerCopy.practiceJobTimeout,
      finished_at: new Date(now).toISOString(),
    })
    .in("status", ["queued", "running"])
    .lt("created_at", new Date(now - 15 * 60000).toISOString());
  if (userId) query = query.eq("user_id", userId);
  checked(await query);
}

export async function expirePracticeReplacements(
  client = getSupabaseAdminClient(),
  now = Date.now(),
  userId?: string,
) {
  let query = client
    .from(REPLACEMENT_TABLE)
    .update({
      status: "failed",
      request_payload: null,
      note: jobsServerCopy.replaceTimeout,
      finished_at: new Date(now).toISOString(),
    })
    .in("status", ["queued", "running"])
    .lt("created_at", new Date(now - 15 * 60000).toISOString());
  if (userId) query = query.eq("user_id", userId);
  checked(await query);
}
