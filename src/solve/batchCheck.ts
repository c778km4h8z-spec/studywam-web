import {
  batchCheckIssueLabel,
  formatBatchCheckResult,
  parseBatchCheckResult as parseSharedBatchCheckResult,
} from "../../shared/batchCheck.ts";
import type {
  BatchCheckIssue as SharedBatchCheckIssue,
  BatchCheckResult as SharedBatchCheckResult,
} from "../../shared/batchCheck.ts";

export { batchCheckIssueLabel, formatBatchCheckResult };

export type BatchCheckIssueStatus = SharedBatchCheckIssue["status"];

export type BatchCheckIssue = SharedBatchCheckIssue & {
  transcript: string;
  hasFigure: boolean;
};

export type BatchCheckResult = Omit<SharedBatchCheckResult, "issues"> & {
  issues: BatchCheckIssue[];
};

type ParseBatchCheckOptions = {
  imageCount?: number;
};

type IssueMetadata = Pick<BatchCheckIssue, "transcript" | "hasFigure">;

const DEFAULT_ISSUE_METADATA: IssueMetadata = {
  transcript: "",
  // 缺字段时保守保留原图，避免在图形信息未确认时误导后续讲解。
  hasFigure: true,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function positiveInteger(value: unknown): number | null {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function parseStructuredValue(value: unknown): Record<string, unknown> | null {
  if (isRecord(value)) return value;
  if (typeof value !== "string") return null;

  const unfenced = value
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  try {
    const parsed = JSON.parse(unfenced);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function normalizeTranscript(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function issueKey(imageIndex: number | null, number: number): string {
  return `${imageIndex ?? 0}:${number}`;
}

function collectIssueMetadata(
  value: Record<string, unknown>,
  imageCount: number
): Map<string, IssueMetadata> {
  const metadata = new Map<string, IssueMetadata>();
  const rawIssues = Array.isArray(value.issues) ? value.issues : [];

  for (const rawIssue of rawIssues) {
    if (!isRecord(rawIssue)) continue;
    const number = positiveInteger(rawIssue.number);
    const imageIndex = positiveInteger(rawIssue.imageIndex);
    if (!number || !imageIndex || imageIndex > imageCount) continue;

    const key = issueKey(imageIndex, number);
    const previous = metadata.get(key);
    const transcript = normalizeTranscript(rawIssue.transcript);
    const hasFigure = rawIssue.hasFigure === false ? false : true;
    metadata.set(key, {
      // 同一图片同一题重复出现时保留信息更完整的转录；不拼接不确定的文本。
      transcript: transcript || previous?.transcript || "",
      // 只要有一条记录缺失/无法确认，就继续保留原图。
      hasFigure: (previous?.hasFigure ?? false) || hasFigure,
    });
  }

  return metadata;
}

export function parseBatchCheckResult(
  value: unknown,
  options: ParseBatchCheckOptions = {}
): BatchCheckResult {
  const parsed = parseSharedBatchCheckResult(value, options);
  const structuredValue = parseStructuredValue(value);
  const metadata = structuredValue
    ? collectIssueMetadata(structuredValue, parsed.imageCount)
    : new Map<string, IssueMetadata>();

  return {
    ...parsed,
    issues: parsed.issues.map((issue) => ({
      ...issue,
      ...(metadata.get(issueKey(issue.imageIndex, issue.number)) || DEFAULT_ISSUE_METADATA),
    })),
  };
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;

export type BatchCheckFeedbackEvent = {
  subject: string;
  imageCount: number;
  issueCount: number;
  createdAt?: string;
};

export const BATCH_CHECK_FEEDBACK_STORAGE_KEY = "studywam:batch-check-feedback:v1";

export function recordBatchCheckFeedback(
  event: BatchCheckFeedbackEvent,
  storage: StorageLike | null = typeof window === "undefined" ? null : window.localStorage
): boolean {
  if (!storage) return false;

  try {
    const raw = storage.getItem(BATCH_CHECK_FEEDBACK_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    const previous = Array.isArray(parsed) ? parsed.filter((item) => item && typeof item === "object") : [];
    const nextEvent = {
      type: "all_clear_confirmed",
      subject: String(event.subject || ""),
      imageCount: Math.max(0, Number(event.imageCount) || 0),
      issueCount: Math.max(0, Number(event.issueCount) || 0),
      createdAt: event.createdAt || new Date().toISOString(),
    };
    storage.setItem(
      BATCH_CHECK_FEEDBACK_STORAGE_KEY,
      JSON.stringify([...previous, nextEvent].slice(-100))
    );
    return true;
  } catch {
    return false;
  }
}
