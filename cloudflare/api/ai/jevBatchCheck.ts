import { parseBatchCheckResult } from "../../../shared/batchCheck.ts";
import {
  JEV_BATCH_CHECK_CORRECT_THRESHOLD,
  JEV_BATCH_CHECK_ENDPOINT,
  JEV_BATCH_CHECK_EXISTS_THRESHOLD,
  JEV_BATCH_CHECK_MAX_QUESTIONS,
  JEV_BATCH_CHECK_MODEL,
  JEV_BATCH_CHECK_TIMEOUT_MS,
  JEV_BATCH_CHECK_WRONG_BELOW,
} from "../../../shared/batchCheckConfig.ts";
import { batchCheckCopy } from "../../../shared/copy/batchCheck.ts";
import type { Locale } from "../../../shared/i18n.ts";

export type JevBatchCheckEnv = {
  TYPESAFE_API_KEY?: string;
  JEV_BATCH_CHECK_ENABLED?: string;
  JEV_BATCH_CHECK_THRESHOLD?: string;
};

export type BatchCheckPageImage = {
  mediaType: string;
  data: string;
};

type ProviderUsage = {
  prompt_tokens: number;
  completion_tokens: number;
};

export class JevBatchCheckError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "JevBatchCheckError";
    this.code = code;
  }
}

export function jevBatchCheckEnabled(env: JevBatchCheckEnv): boolean {
  const flag = String(env.JEV_BATCH_CHECK_ENABLED || "").trim().toLowerCase();
  const key = String(env.TYPESAFE_API_KEY || "").trim();
  return (flag === "true" || flag === "1") && key.length > 0;
}

export function jevCorrectThreshold(env: JevBatchCheckEnv): number {
  const raw = env.JEV_BATCH_CHECK_THRESHOLD;
  if (typeof raw !== "string" || raw.trim() === "") return JEV_BATCH_CHECK_CORRECT_THRESHOLD;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= JEV_BATCH_CHECK_WRONG_BELOW || value > 1) {
    return JEV_BATCH_CHECK_CORRECT_THRESHOLD;
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function batchCheckPageImages(messages: unknown[]): BatchCheckPageImage[] {
  const images: BatchCheckPageImage[] = [];
  if (!Array.isArray(messages)) return images;
  for (const message of messages) {
    if (!isRecord(message) || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (!isRecord(block) || block.type !== "image" || !isRecord(block.source)) continue;
      const source = block.source;
      if (source.type !== "base64" || typeof source.media_type !== "string" || typeof source.data !== "string") continue;
      const data = rawBase64(source.data);
      if (!data) continue;
      images.push({ mediaType: source.media_type, data });
    }
  }
  return images;
}

function rawBase64(data: string): string {
  const trimmed = data.trim();
  if (trimmed.startsWith("data:")) {
    const comma = trimmed.indexOf(",");
    return comma === -1 ? "" : trimmed.slice(comma + 1);
  }
  return trimmed;
}

export function jevImageFormat(mediaType: string): string {
  const type = mediaType.toLowerCase();
  if (type === "image/jpeg" || type === "image/jpg") return "jpg";
  if (type === "image/png") return "png";
  if (type === "image/webp") return "webp";
  if (type === "image/gif") return "gif";
  throw new JevBatchCheckError("jev_image_format");
}

// No reference answers. The judge solves the numbered question on the page itself.
export function buildJevDirectQuestions(pageRef: string, maxQuestions = JEV_BATCH_CHECK_MAX_QUESTIONS): Record<string, unknown> {
  const questions: Record<string, unknown> = {};
  for (let number = 1; number <= maxQuestions; number += 1) {
    questions[`exists_${number}`] = {
      type: "noul",
      instructions: `Is there a question numbered ${number} on the homework page \`${pageRef}\`?`,
    };
    questions[`correct_${number}`] = {
      type: "noul",
      instructions:
        `On the homework page \`${pageRef}\`, solve question ${number} yourself, then judge the student's handwritten FINAL answer. `
        + `Is the student's final answer to question ${number} fully correct? Mathematically equivalent forms count as correct; `
        + "missing solutions, a missing constant of integration, a wrong inequality or interval, or an unsimplified-but-wrong value count as incorrect.",
      criteria: {
        true: "The student's final answer is correct and complete.",
        false: "The final answer is wrong, incomplete, or missing.",
      },
    };
    questions[`box_${number}`] = {
      type: "box",
      instructions: `question ${number} in \`${pageRef}\`: the printed question ${number} together with the student's handwritten working and answer below it`,
    };
  }
  return questions;
}

export function noulProbability(value: unknown): number | null {
  const candidate = isRecord(value)
    ? value.noul ?? value.probability ?? value.p_true
    : value;
  const number = typeof candidate === "number"
    ? candidate
    : typeof candidate === "string" && candidate.trim()
      ? Number(candidate)
      : NaN;
  if (!Number.isFinite(number) || number < 0 || number > 1) return null;
  return number;
}

export type JevVerdict = "absent" | "correct" | "wrong" | "uncertain";

export function classifyJevCorrectness(
  existsProbability: number | null,
  correctProbability: number | null,
  correctThreshold: number,
): JevVerdict {
  if (existsProbability === null || existsProbability < JEV_BATCH_CHECK_EXISTS_THRESHOLD) return "absent";
  if (correctProbability === null || correctProbability >= correctThreshold) {
    return correctProbability === null ? "uncertain" : "correct";
  }
  if (correctProbability < JEV_BATCH_CHECK_WRONG_BELOW) return "wrong";
  return "uncertain";
}

export function mapJevAnswersToBatchCheck(input: {
  pages: Array<{ imageIndex: number; answers: Record<string, unknown> }>;
  correctThreshold: number;
  locale: Locale;
}): { document: Record<string, unknown>; uncertainCount: number; wrongCount: number } {
  const copy = batchCheckCopy(input.locale);
  const issues: Array<Record<string, unknown>> = [];
  let uncertainCount = 0;
  for (const page of input.pages) {
    for (let number = 1; number <= JEV_BATCH_CHECK_MAX_QUESTIONS; number += 1) {
      const verdict = classifyJevCorrectness(
        noulProbability(page.answers[`exists_${number}`]),
        noulProbability(page.answers[`correct_${number}`]),
        input.correctThreshold,
      );
      if (verdict === "absent" || verdict === "correct") continue;
      if (verdict === "uncertain") uncertainCount += 1;
      issues.push({
        imageIndex: page.imageIndex,
        number,
        status: "problem",
        confidence: verdict === "wrong" ? "certain" : "image_affected",
        errorType: "other",
        transcript: copy.jevIssueTranscript(number),
        hasFigure: true,
      });
    }
  }
  issues.sort((left, right) => Number(left.imageIndex) - Number(right.imageIndex) || Number(left.number) - Number(right.number));
  return {
    document: {
      status: "complete",
      issues,
      unreadable: [],
      allClear: issues.length === 0,
    },
    uncertainCount,
    wrongCount: issues.length - uncertainCount,
  };
}

function readAnswers(payload: unknown): Record<string, unknown> {
  if (!isRecord(payload) || payload.error) throw new JevBatchCheckError("jev_error");
  const answers = isRecord(payload.answers)
    ? payload.answers
    : isRecord(payload.result) && isRecord(payload.result.answers)
      ? payload.result.answers
      : null;
  if (!answers) throw new JevBatchCheckError("jev_answers_missing");
  const sawQuestion = Object.keys(answers).some((key) => /^exists_\d+$/.test(key) && noulProbability(answers[key]) !== null);
  if (!sawQuestion) throw new JevBatchCheckError("jev_answers_missing");
  return answers;
}

export function jevUsageToProviderUsage(usage: unknown): ProviderUsage {
  const record = isRecord(usage) ? usage : {};
  const prompt = firstTokenCount(record.prompt_tokens, record.input_tokens, record.inputTokens);
  const completion = firstTokenCount(record.completion_tokens, record.output_tokens, record.outputTokens);
  if (prompt === null && completion === null) return { prompt_tokens: 1, completion_tokens: 1 };
  return { prompt_tokens: prompt ?? 0, completion_tokens: completion ?? 0 };
}

function firstTokenCount(...values: unknown[]): number | null {
  for (const value of values) {
    const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
    if (Number.isInteger(number) && number >= 0) return number;
  }
  return null;
}

export function buildJevRequest(image: BatchCheckPageImage): { body: Record<string, unknown> } {
  const ref = globalThis.crypto.randomUUID();
  return {
    body: {
      model: JEV_BATCH_CHECK_MODEL,
      state: { page: ref },
      assets: {
        [ref]: {
          type: "image",
          format: jevImageFormat(image.mediaType),
          data_base64: image.data,
        },
      },
      questions: buildJevDirectQuestions("page"),
    },
  };
}

export async function runJevBatchCheck(input: {
  images: BatchCheckPageImage[];
  apiKey: string;
  fetchImpl?: typeof fetch;
  correctThreshold: number;
  timeoutMs?: number;
  locale: Locale;
}): Promise<{
  content: Array<{ type: "text"; text: string }>;
  providerUsage: ProviderUsage;
  providerRequestId: string | null;
  upstreamStatus: number;
}> {
  const fetchImpl = input.fetchImpl || fetch;
  const timeoutMs = Math.max(1, Math.min(
    JEV_BATCH_CHECK_TIMEOUT_MS,
    typeof input.timeoutMs === "number" && input.timeoutMs > 0 ? input.timeoutMs : JEV_BATCH_CHECK_TIMEOUT_MS,
  ));
  const pages = await Promise.all(input.images.map(async (image, index) => {
    const { body } = buildJevRequest(image);
    let response: Response;
    try {
      response = await fetchImpl(JEV_BATCH_CHECK_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${input.apiKey}`,
          "TypeSafe-Danger-Zone-Images": "true",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new JevBatchCheckError("jev_network");
    }
    if (!response.ok) throw new JevBatchCheckError("jev_http");
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new JevBatchCheckError("jev_invalid_json");
    }
    const answers = readAnswers(payload);
    const usage = jevUsageToProviderUsage(isRecord(payload) ? payload.usage : null);
    const requestId = isRecord(payload) && typeof payload.id === "string" ? payload.id : null;
    return { imageIndex: index + 1, answers, usage, requestId };
  }));
  const mapped = mapJevAnswersToBatchCheck({
    pages,
    correctThreshold: input.correctThreshold,
    locale: input.locale,
  });
  const text = JSON.stringify(mapped.document);
  const parsed = parseBatchCheckResult(text, { imageCount: input.images.length });
  if (parsed.parseFailed) throw new JevBatchCheckError("jev_result_invalid");
  const providerUsage = pages.reduce<ProviderUsage>(
    (total, page) => ({
      prompt_tokens: total.prompt_tokens + page.usage.prompt_tokens,
      completion_tokens: total.completion_tokens + page.usage.completion_tokens,
    }),
    { prompt_tokens: 0, completion_tokens: 0 },
  );
  console.info(JSON.stringify({
    event: "jev_batch_check_pass",
    images: input.images.length,
    wrong: mapped.wrongCount,
    uncertain: mapped.uncertainCount,
  }));
  return {
    content: [{ type: "text", text }],
    providerUsage,
    providerRequestId: pages.find((page) => page.requestId)?.requestId ?? null,
    upstreamStatus: 200,
  };
}
