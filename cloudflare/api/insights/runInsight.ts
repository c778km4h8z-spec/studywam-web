import type { SupabaseClient } from "@supabase/supabase-js";
import { isAllFreeProductMode } from "../../../shared/productMode.ts";
import {
  MAX_INSIGHT_RULES,
  maxInsightCost,
  type MaxInsightAction,
} from "../../../shared/maxLearningInsights.ts";
import { quotaAllowsWeight } from "../../../shared/effectiveEntitlement.ts";
import { callDeepSeek } from "../ai/deepseek-billing.js";
import { loadEffectiveEntitlement } from "../../../cloudflare/compat/_lib/effective-entitlement.ts";
import { checked, reject } from "../feature-http.ts";
import { readProductMode } from "../../../cloudflare/compat/_lib/product-mode.ts";
import { usageServerCopy } from "../../../shared/copy/serverUsage.ts";
import type { Locale } from "../../../shared/i18n.ts";
import { replyLanguageRule } from "../../../shared/replyLanguage.ts";
import { MAX_INSIGHT_SYSTEM } from "./insightPrompt.ts";

/**
 * One learning insight, from the check of the entitlement to the charge. The standalone report endpoint
 * (handlers/max-learning-insights.ts) and the teacher's insight tools (studentPlan/insightTools.ts) both run exactly this,
 * so access, the saved-result reuse, the quota check, the model call and the points charged cannot drift apart.
 * Failures are thrown with `reject` (statusCode + reason), as the endpoint always did.
 */

type LearningRecord = Record<string, unknown>;

function text(value: unknown, max = 600) {
  return String(value || "").trim().slice(0, max);
}

function sanitizeRecords(value: unknown, limit: number) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, limit).map((raw) => {
    const row = (raw && typeof raw === "object" ? raw : {}) as LearningRecord;
    return {
      id: text(row.id, 200),
      problem: text(row.problem || row.front, 800),
      answer: text(row.back, 500),
      subject: text(row.subject, 50),
      chapter: text(row.chapter, 100),
      errorType: text(row.category, 100),
      errorDetail: text(row.categoryDetail, 200),
      status: text(row.status, 30),
      reviewCount: Math.max(0, Math.min(10000, Number(row.reviewCount) || 0)),
      date: text(row.updatedAt || row.dateAdded || row.createdAt, 40),
    };
  }).filter((row) => row.id || row.problem);
}

function sourceSummary(body: Record<string, unknown>, action: MaxInsightAction) {
  const batchLimit = action === "batch_wrong_book" ? 30 : 120;
  const entries = sanitizeRecords(body.entries, batchLimit);
  const history = sanitizeRecords(body.history, 80);
  const cards = sanitizeRecords(body.cards, 80);
  const practice = sanitizeRecords(body.practice, 40);
  const dates = [...entries, ...history, ...cards, ...practice]
    .map((row) => Date.parse(row.date)).filter(Number.isFinite).sort((a, b) => a - b);
  return {
    records: { entries, history, cards, practice },
    sources: {
      wrongBook: entries.length,
      history: history.length,
      cards: cards.length,
      practice: practice.length,
    },
    range: {
      start: dates.length ? new Date(dates[0]).toISOString().slice(0, 10) : null,
      end: dates.length ? new Date(dates[dates.length - 1]).toISOString().slice(0, 10) : null,
    },
  };
}

function parseResult(raw: string, sources: Record<string, number>, range: { start: string | null; end: string | null }) {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const value = JSON.parse(cleaned);
  if (!value || typeof value.summary !== "string" || !Array.isArray(value.findings)
    || !Array.isArray(value.recommendations)) {
    reject(502, "ai_output_invalid", usageServerCopy.insightIncomplete);
  }
  const cleanList = (items: unknown[]) => items.slice(0, 12)
    .map((item) => text(item, 500)).filter(Boolean);
  const result: Record<string, unknown> = {
    summary: text(value.summary, 1200),
    findings: cleanList(value.findings),
    recommendations: cleanList(value.recommendations),
    range,
    sources,
  };
  if (Array.isArray(value.trainingGroup)) result.trainingGroup = cleanList(value.trainingGroup);
  if (Array.isArray(value.schedule)) result.schedule = cleanList(value.schedule);
  if (!result.summary || !(result.findings as string[]).length) {
    reject(502, "ai_output_invalid", usageServerCopy.insightIncomplete);
  }
  return result;
}

export type RunMaxInsightInput = {
  client: SupabaseClient;
  userId: string;
  action: MaxInsightAction;
  /** The learner's records: entries (wrong questions), history, cards and practice, each a list. */
  body: Record<string, unknown>;
  /** The saved-result key: a repeat of the same id returns the saved result and charges nothing. */
  operationId: string;
  locale: Locale;
  generate: typeof callDeepSeek;
  getMode?: typeof readProductMode;
  now?: () => Date;
};

export type RunMaxInsightOutput = {
  result: Record<string, unknown>;
  /** True when a saved result for this operation was returned: nothing was generated and nothing was charged. */
  reused: boolean;
  /** Points this call cost; 0 for a reused result and in the all-free mode. */
  charged: number;
};

export async function runMaxInsight({
  client, userId, action, body, operationId, locale, generate, getMode = readProductMode, now = () => new Date(),
}: RunMaxInsightInput): Promise<RunMaxInsightOutput> {
  const mode = await getMode(client);
  const allFree = isAllFreeProductMode(mode);
  let entitlement: Awaited<ReturnType<typeof loadEffectiveEntitlement>> | null = null;
  if (!allFree) {
    entitlement = await loadEffectiveEntitlement(client, userId, { now: now() });
    const feature = MAX_INSIGHT_RULES[action].feature;
    if (!entitlement.row || entitlement.features[feature] !== true) {
      reject(403, "feature_locked", usageServerCopy.insightMaxOnly);
    }
  }

  if (!allFree) {
    const existing = checked<any>(await client.from("max_learning_insight_results")
      .select("result").eq("operation_key", operationId).eq("user_id", userId).maybeSingle());
    if (existing?.result) return { result: existing.result, reused: true, charged: 0 };
  }

  const summary = sourceSummary(body, action);
  const itemCount = action === "batch_wrong_book" ? summary.records.entries.length : 0;
  if (action === "batch_wrong_book" && ![10, 20, 30].includes(itemCount)) {
    reject(400, "invalid_batch_size", usageServerCopy.insightBatchSize);
  }
  if (Object.values(summary.sources).every((count) => count === 0)) {
    reject(400, "learning_data_required", usageServerCopy.insightNotEnough);
  }
  const cost = maxInsightCost(action, itemCount);
  if (!allFree && entitlement && !quotaAllowsWeight(entitlement, cost)) {
    reject(
      403,
      entitlement.pendingAdvanceApplied ? "advance_pending_exhausted" : "quota_exhausted",
      entitlement.pendingAdvanceApplied
        ? usageServerCopy.advanceInsufficient
        : usageServerCopy.periodInsufficient,
    );
  }
  const response = await generate([{
    role: "user",
    content: JSON.stringify({ action, range: summary.range, sources: summary.sources, data: summary.records }),
  }], MAX_INSIGHT_SYSTEM + replyLanguageRule(locale), {
    reasoningEffort: "high",
    maxTokens: 12000,
    retryOnEmpty: false,
    timeoutMs: 60_000,
  });
  const raw = response.content.map((block: { text?: string }) => block.text || "").join("");
  const result = parseResult(raw, summary.sources, summary.range);
  if (allFree) return { result, reused: false, charged: 0 };

  const providerUsage = (response.providerUsage || {}) as {
    prompt_tokens?: number;
    completion_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
  };
  const finished = checked<any>(await client.rpc("finish_max_learning_insight", {
    p_user_id: userId,
    p_operation_key: operationId,
    p_action: action === "batch_wrong_book" ? `${action}_${itemCount}` : action,
    p_cost: cost,
    p_result: result,
    p_metadata: {
      feature: action,
      requested_count: itemCount || 1,
      input_tokens: providerUsage.prompt_tokens || 0,
      output_tokens: providerUsage.completion_tokens || 0,
      reasoning_tokens: providerUsage.completion_tokens_details?.reasoning_tokens || 0,
      charged_points: cost,
    },
  }));
  if (!finished?.ok) {
    reject(409, finished?.reason || "quota_exhausted", usageServerCopy.insightNotDelivered);
  }
  return { result: finished.result || result, reused: false, charged: cost };
}
