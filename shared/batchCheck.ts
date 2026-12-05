import { batchCheckCopy, batchCheckText } from "./copy/batchCheck.ts";
import type { Locale } from "./i18n.ts";
export type BatchCheckIssueStatus = "problem";

// 这道题被标出来时，模型对"确实做错了"这件事有多大把握。
// image_affected 表示模型倾向于认为有问题，但字迹或图片质量让它无法完全确认——
// 这类题很可能其实是做对的，界面上必须和"确定做错"分开呈现，否则学生会白跑一趟。
export type BatchCheckIssueConfidence = "certain" | "image_affected";

// 错在哪一类。和 confidence 是两个独立维度：一道题可以是"确定做错·计算错误"，
// 也可以是"字迹影响判断·可能是计算错误"。
export type BatchCheckErrorType =
  | "calculation"
  | "concept"
  | "incomplete"
  | "unit_format"
  | "other";

export const BATCH_CHECK_ERROR_TYPE_LABELS: Record<BatchCheckErrorType, string> = batchCheckText.zh.errorTypes;

// 字迹或图片影响判断时，措辞一律留有余地——这类题很可能是对的，
// 不能用和"确定做错"一样肯定的说法，否则等于把误判包装成了结论。
export const BATCH_CHECK_UNCERTAIN_ERROR_TYPE_LABELS: Record<BatchCheckErrorType, string> = batchCheckText.zh.errorTypes;

/** 显示用标签；`locale` 缺省时用界面语言（服务端缺省中文）。 */
export function batchCheckIssueLabel(issue: BatchCheckIssue, locale?: Locale): string {
  // 字迹或图片影响判断的题目，措辞同样留有余地（两套标签目前一致，保留区分以便以后分开调整）。
  return batchCheckCopy(locale).errorTypes[issue.errorType];
}

export type BatchCheckUnreadableReason =
  | "handwriting_unclear"
  | "question_cropped"
  | "answer_cropped"
  | "text_too_small"
  | "image_blurry"
  | "figure_unclear"
  | "table_unclear"
  | "diagram_unclear"
  | "content_obscured"
  | "other_visibility_issue";

// 解析失败只记录协议层面的原因，不包含题目文本或模型原始输出。
// parseFailed 保留给现有调用方；它是下面 parseFailureCode !== null 的派生值。
export type BatchCheckParseFailureCode =
  | "status_invalid"
  | "issues_not_array"
  | "unreadable_not_array"
  | "item_not_object"
  | "item_status_invalid"
  | "issue_number_invalid"
  | "issue_image_index_invalid"
  | "issue_transcript_missing"
  | "unreadable_number_invalid"
  | "unreadable_image_index_invalid"
  | "all_clear_conflict"
  | "complete_all_clear_missing"
  | "partial_without_unreadable"
  | "legacy_unrecognized"
  | "legacy_incomplete"
  | "server_parse_failed"
  | "server_item_invalid";

const PARSE_FAILURE_CODES = new Set<BatchCheckParseFailureCode>([
  "status_invalid",
  "issues_not_array",
  "unreadable_not_array",
  "item_not_object",
  "item_status_invalid",
  "issue_number_invalid",
  "issue_image_index_invalid",
  "issue_transcript_missing",
  "unreadable_number_invalid",
  "unreadable_image_index_invalid",
  "all_clear_conflict",
  "complete_all_clear_missing",
  "partial_without_unreadable",
  "legacy_unrecognized",
  "legacy_incomplete",
  "server_parse_failed",
  "server_item_invalid",
]);

function isParseFailureCode(value: unknown): value is BatchCheckParseFailureCode {
  return typeof value === "string" && PARSE_FAILURE_CODES.has(value as BatchCheckParseFailureCode);
}

export type BatchCheckIssue = {
  imageIndex: number | null;
  number: number;
  status: BatchCheckIssueStatus;
  confidence: BatchCheckIssueConfidence;
  errorType: BatchCheckErrorType;
  transcript: string;
  hasFigure: boolean;
};

export type BatchCheckUnreadable = {
  imageIndex: number;
  number: number;
  status: "unreadable";
  reason: BatchCheckUnreadableReason;
  message: string;
};

export type BatchCheckResult = {
  rawText: string;
  issues: BatchCheckIssue[];
  unreadable: BatchCheckUnreadable[];
  allClear: boolean;
  hasRemainder: boolean;
  parseFailureCode: BatchCheckParseFailureCode | null;
  parseFailed: boolean;
  complete: boolean;
  imageCount: number;
};

type ParseBatchCheckOptions = {
  imageCount?: number;
};

const ISSUE_PATTERN =
  /(?:第\s*(\d{1,2})\s*张(?:图片)?\s*[·・,:：\-—]?\s*)?第\s*(\d{1,4})\s*题\s*[:：\-—]?\s*(可能有问题|不太确定)/g;
const EXACT_ALL_CLEAR_PATTERN = /^这一页看起来都做对了[。！!]?$/;
const defaultUnreadableMessage = () => batchCheckCopy().unreadableDefault;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function positiveInteger(value: unknown): number | null {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function normalizeImageCount(value: unknown): number {
  const count = positiveInteger(value);
  return count ?? 1;
}

function normalizeItemStatus(value: unknown): "problem" | "unreadable" | null {
  if (value === "problem" || value === "可能有问题") return "problem";
  // `uncertain` is accepted only as a backward-compatible input. It is never
  // exposed as a result status and is always downgraded to unreadable.
  if (
    value === "unreadable"
    || value === "uncertain"
    || value === "无法判断"
    || value === "不太确定"
  ) return "unreadable";
  return null;
}

function normalizeIssueConfidence(value: unknown): BatchCheckIssueConfidence {
  // 只有协议中明确的 `certain` 才能作为高置信结果。缺失、拼错或未来新增
  // 的取值一律保守降级，避免 schema 漂移把可疑项升级成确定错误。
  return value === "certain" ? "certain" : "image_affected";
}

function normalizeErrorType(value: unknown): BatchCheckErrorType {
  const allowed: BatchCheckErrorType[] = [
    "calculation",
    "concept",
    "incomplete",
    "unit_format",
    "other",
  ];
  return typeof value === "string" && allowed.includes(value as BatchCheckErrorType)
    ? (value as BatchCheckErrorType)
    : "other";
}

function normalizeUnreadableReason(value: unknown): BatchCheckUnreadableReason {
  const allowed: BatchCheckUnreadableReason[] = [
    "handwriting_unclear",
    "question_cropped",
    "answer_cropped",
    "text_too_small",
    "image_blurry",
    "figure_unclear",
    "table_unclear",
    "diagram_unclear",
    "content_obscured",
    "other_visibility_issue",
  ];
  return typeof value === "string" && allowed.includes(value as BatchCheckUnreadableReason)
    ? value as BatchCheckUnreadableReason
    : "other_visibility_issue";
}

function normalizeTranscript(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeIssue(
  rawIssue: Record<string, unknown>,
  imageCount: number,
  requireTranscript = false
): BatchCheckIssue | null {
  const number = positiveInteger(rawIssue.number);
  const status = normalizeItemStatus(rawIssue.status);
  const imageIndex = positiveInteger(rawIssue.imageIndex);
  const transcript = normalizeTranscript(rawIssue.transcript);
  if (
    !number
    || status !== "problem"
    || !imageIndex
    || imageIndex > imageCount
    || (requireTranscript && !transcript)
  ) return null;

  return {
    imageIndex,
    number,
    status,
    confidence: normalizeIssueConfidence(rawIssue.confidence),
    errorType: normalizeErrorType(rawIssue.errorType),
    transcript,
    // 旧响应没有该字段时继续携带原图，避免丢掉几何图、表格等必要信息。
    hasFigure: rawIssue.hasFigure === false ? false : true,
  };
}

function structuredItemFailureCode(
  rawItem: unknown,
  imageCount: number,
  { requireTranscript = false }: { requireTranscript?: boolean } = {}
): BatchCheckParseFailureCode | null {
  if (!isRecord(rawItem)) return "item_not_object";

  const status = normalizeItemStatus(rawItem.status);
  if (!status) return "item_status_invalid";

  const number = positiveInteger(rawItem.number);
  if (!number) {
    return status === "problem" ? "issue_number_invalid" : "unreadable_number_invalid";
  }

  const imageIndex = positiveInteger(rawItem.imageIndex);
  if (!imageIndex || imageIndex > imageCount) {
    return status === "problem"
      ? "issue_image_index_invalid"
      : "unreadable_image_index_invalid";
  }

  if (status === "problem" && requireTranscript && !normalizeTranscript(rawItem.transcript)) {
    return "issue_transcript_missing";
  }

  // confidence/errorType/reason/message currently have conservative defaults in
  // the normalizer, so unknown values are not parse failures and are not exposed
  // verbatim to the UI. T6 can tighten these fields after the observed failure
  // distribution is known.
  return null;
}

function normalizeUnreadable(
  rawIssue: Record<string, unknown>,
  imageCount: number
): BatchCheckUnreadable | null {
  const number = positiveInteger(rawIssue.number);
  const status = normalizeItemStatus(rawIssue.status);
  const imageIndex = positiveInteger(rawIssue.imageIndex);
  if (!number || status !== "unreadable" || !imageIndex || imageIndex > imageCount) return null;

  const message = typeof rawIssue.message === "string" && rawIssue.message.trim()
    ? rawIssue.message.trim()
    : defaultUnreadableMessage();
  return {
    imageIndex,
    number,
    status: "unreadable",
    reason: normalizeUnreadableReason(rawIssue.reason),
    message,
  };
}

function mergeIssues(issues: BatchCheckIssue[]): BatchCheckIssue[] {
  const byQuestion = new Map<string, BatchCheckIssue>();

  for (const issue of issues) {
    const key = `${issue.imageIndex ?? 0}:${issue.number}`;
    const previous = byQuestion.get(key);
    byQuestion.set(key, {
      ...(previous || issue),
      ...issue,
      transcript:
        issue.transcript.length >= (previous?.transcript.length || 0)
          ? issue.transcript
          : previous?.transcript || "",
      hasFigure: (previous?.hasFigure ?? false) || issue.hasFigure,
      // 同一道题被重复标注且两次说法不一致时，取更保守的一档：只要有一次说
      // "图片影响了判断"，就不能再当成确定做错，否则又会把可能做对的题说死。
      confidence:
        previous?.confidence === "image_affected" || issue.confidence === "image_affected"
          ? "image_affected"
          : "certain",
      // other 是兜底值，信息量最低；有具体分类时优先保留具体的那个。
      errorType:
        issue.errorType !== "other" ? issue.errorType : previous?.errorType ?? issue.errorType,
      status: "problem",
    });
  }

  return [...byQuestion.values()].sort(
    (left, right) =>
      (left.imageIndex ?? 0) - (right.imageIndex ?? 0) || left.number - right.number
  );
}

function mergeUnreadable(items: BatchCheckUnreadable[]): BatchCheckUnreadable[] {
  const byQuestion = new Map<string, BatchCheckUnreadable>();

  for (const item of items) {
    const key = `${item.imageIndex}:${item.number}`;
    const previous = byQuestion.get(key);
    byQuestion.set(key, {
      ...(previous || item),
      ...item,
      message: item.message.length >= (previous?.message.length || 0)
        ? item.message
        : previous?.message || defaultUnreadableMessage(),
    });
  }

  return [...byQuestion.values()].sort(
    (left, right) => left.imageIndex - right.imageIndex || left.number - right.number
  );
}

function normalizeStructuredItems(
  rawItems: unknown[],
  imageCount: number,
  { requireTranscript = false }: { requireTranscript?: boolean } = {}
): {
  issues: BatchCheckIssue[];
  unreadable: BatchCheckUnreadable[];
  validCount: number;
  firstInvalidCode: BatchCheckParseFailureCode | null;
} {
  const issues: BatchCheckIssue[] = [];
  const unreadable: BatchCheckUnreadable[] = [];
  let firstInvalidCode: BatchCheckParseFailureCode | null = null;

  for (const rawItem of rawItems) {
    const itemFailureCode = structuredItemFailureCode(rawItem, imageCount, { requireTranscript });
    if (!firstInvalidCode && itemFailureCode) firstInvalidCode = itemFailureCode;
    if (!isRecord(rawItem)) continue;
    const issue = normalizeIssue(rawItem, imageCount, requireTranscript);
    if (issue) {
      issues.push(issue);
      continue;
    }
    const unreadableItem = normalizeUnreadable(rawItem, imageCount);
    if (unreadableItem) unreadable.push(unreadableItem);
  }

  const mergedUnreadable = mergeUnreadable(unreadable);
  const unreadableKeys = new Set(mergedUnreadable.map((item) => `${item.imageIndex}:${item.number}`));
  // If a malformed or contradictory response lists the same question as both
  // problem and unreadable, prefer unreadable to avoid a false positive.
  const mergedIssues = mergeIssues(issues).filter(
    (issue) => !unreadableKeys.has(`${issue.imageIndex ?? 0}:${issue.number}`)
  );

  return {
    issues: mergedIssues,
    unreadable: mergedUnreadable,
    validCount: issues.length + unreadable.length,
    firstInvalidCode,
  };
}

function parseJsonText(value: string): unknown {
  const unfenced = value
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  try {
    return JSON.parse(unfenced);
  } catch {
    return null;
  }
}

function parseStructuredResult(
  value: Record<string, unknown>,
  rawText: string,
  imageCount: number
): BatchCheckResult {
  const status = value.status;
  const complete = status === "complete";
  const partial = status === "partial";
  const rawIssues = Array.isArray(value.issues) ? value.issues : [];
  const rawUnreadable = Array.isArray(value.unreadable) ? value.unreadable : [];
  const normalized = normalizeStructuredItems(
    [...rawIssues, ...rawUnreadable],
    imageCount,
    { requireTranscript: true }
  );
  const { issues, unreadable } = normalized;
  // Older workers could return status=complete with an `uncertain` item.
  // Normalize that response to the new partial/unreadable meaning instead of
  // turning an otherwise recoverable result into a parse failure.
  const effectiveComplete = complete && unreadable.length === 0;
  const allClear = effectiveComplete && value.allClear === true && issues.length === 0;
  const parseFailureCode = !complete && !partial
    ? "status_invalid"
    : !Array.isArray(value.issues)
      ? "issues_not_array"
      : value.unreadable !== undefined && !Array.isArray(value.unreadable)
        ? "unreadable_not_array"
        : normalized.firstInvalidCode
          || (rawIssues.length + rawUnreadable.length !== normalized.validCount
            ? "item_status_invalid"
            : null)
          || (value.allClear === true && (issues.length > 0 || unreadable.length > 0)
            ? "all_clear_conflict"
            : null)
          || (effectiveComplete && issues.length === 0 && value.allClear !== true
            ? "complete_all_clear_missing"
            : null)
          // "partial" means something could not be read, and the prompt requires it to be listed in `unreadable`. A partial list that
          // names nothing it skipped is a cut-off list (AGENTS.md: an incomplete list fails the whole check, it is never shown in part).
          || (!effectiveComplete && unreadable.length === 0
            ? "partial_without_unreadable"
            : null);

  return {
    rawText,
    issues,
    unreadable,
    allClear,
    hasRemainder: effectiveComplete && issues.length > 0,
    parseFailureCode,
    parseFailed: parseFailureCode !== null,
    complete: effectiveComplete,
    imageCount,
  };
}

function parseLegacyText(rawText: string, imageCount: number): BatchCheckResult {
  const issues: BatchCheckIssue[] = [];
  const unreadable: BatchCheckUnreadable[] = [];

  ISSUE_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ISSUE_PATTERN.exec(rawText))) {
    const imageIndex = match[1] ? positiveInteger(match[1]) : imageCount === 1 ? 1 : null;
    const number = positiveInteger(match[2]);
    const status = normalizeItemStatus(match[3]);
    if (!number || !status || (imageIndex !== null && imageIndex > imageCount)) continue;
    if (status === "problem") {
      issues.push({
        imageIndex,
        number,
        status,
        confidence: "image_affected",
        errorType: "other",
        transcript: "",
        hasFigure: true,
      });
    } else if (imageIndex !== null) {
      unreadable.push({
        imageIndex,
        number,
        status: "unreadable",
        reason: "other_visibility_issue",
        message: defaultUnreadableMessage(),
      });
    }
  }

  const mergedUnreadable = mergeUnreadable(unreadable);
  const unreadableKeys = new Set(mergedUnreadable.map((item) => `${item.imageIndex}:${item.number}`));
  const mergedIssues = mergeIssues(issues).filter(
    (issue) => !unreadableKeys.has(`${issue.imageIndex ?? 0}:${issue.number}`)
  );
  // 旧格式只接受完全匹配的“全对”句，避免“不能说都做对了”被误判为全对。
  const allClear =
    mergedIssues.length === 0
    && mergedUnreadable.length === 0
    && EXACT_ALL_CLEAR_PATTERN.test(rawText);
  const hasRemainder =
    mergedUnreadable.length === 0
    && /其余(?:题目)?看起来没问题/.test(rawText);

  return {
    rawText,
    issues: mergedIssues,
    unreadable: mergedUnreadable,
    allClear,
    hasRemainder,
    // 旧格式没有「其余看起来没问题」收尾、也没有看不清的题，就是被截断的半截清单：整次失败，不显示半截。
    parseFailureCode: !allClear && mergedIssues.length === 0
      ? "legacy_unrecognized"
      : !allClear && !hasRemainder && mergedUnreadable.length === 0 ? "legacy_incomplete" : null,
    parseFailed: !allClear && (mergedIssues.length === 0 || (!hasRemainder && mergedUnreadable.length === 0)),
    complete: allClear || (hasRemainder && mergedUnreadable.length === 0),
    imageCount,
  };
}

export function parseBatchCheckResult(
  value: unknown,
  { imageCount: requestedImageCount = 1 }: ParseBatchCheckOptions = {}
): BatchCheckResult {
  const returnedImageCount = isRecord(value) ? positiveInteger(value.imageCount) : null;
  const imageCount = normalizeImageCount(returnedImageCount ?? requestedImageCount);
  const rawText = typeof value === "string" ? value.trim() : JSON.stringify(value ?? "");
  const structured = isRecord(value) ? value : parseJsonText(rawText);

  if (isRecord(structured)) {
    // Netlify 函数已经解析过的响应会再次经过浏览器端校验；识别这个形状，避免把
    // `complete: true` 误当成缺失 `status: "complete"` 的非法原始 JSON。
    // Only an object handed over by our own server takes this path; model text that imitates the shape is parsed
    // as model output, so it still needs a real status.
    if (isRecord(value) && typeof structured.complete === "boolean" && typeof structured.parseFailed === "boolean") {
      const rawIssues = Array.isArray(structured.issues) ? structured.issues : [];
      const rawUnreadable = Array.isArray(structured.unreadable) ? structured.unreadable : [];
      const normalized = normalizeStructuredItems([...rawIssues, ...rawUnreadable], imageCount);
      const { issues, unreadable } = normalized;
      const persistedParseFailureCode = isParseFailureCode(structured.parseFailureCode)
        ? structured.parseFailureCode
        : null;
      const parseFailureCode = persistedParseFailureCode
        || (structured.parseFailed === true
          ? "server_parse_failed"
          : normalized.firstInvalidCode || (
            rawIssues.length + rawUnreadable.length !== normalized.validCount
              ? "server_item_invalid"
              : null
          ));
      const complete = structured.complete === true && unreadable.length === 0;
      return {
        rawText: typeof structured.rawText === "string" ? structured.rawText : rawText,
        issues,
        unreadable,
        allClear: structured.allClear === true && issues.length === 0 && unreadable.length === 0,
        hasRemainder: structured.hasRemainder === true && unreadable.length === 0,
        parseFailureCode,
        parseFailed: parseFailureCode !== null,
        complete,
        imageCount,
      };
    }
    return parseStructuredResult(structured, rawText, imageCount);
  }
  return parseLegacyText(rawText, imageCount);
}

export function formatBatchCheckResult(result: BatchCheckResult, locale?: Locale): string {
  const copy = batchCheckCopy(locale);
  if (result.allClear) return copy.allClear;

  const showImageIndex = result.imageCount > 1;
  const lines = result.issues.map((issue) => {
    const imageLabel = showImageIndex && issue.imageIndex ? copy.imagePrefix(issue.imageIndex) : "";
    return copy.issueLine(imageLabel, String(issue.number), batchCheckIssueLabel(issue, locale));
  });
  const unreadableLines = result.unreadable.map((item) => {
    const imageLabel = showImageIndex ? copy.imagePrefix(item.imageIndex) : "";
    return copy.unreadableLine(imageLabel, String(item.number), item.message);
  });
  lines.push(...unreadableLines);
  if (result.complete && lines.length > 0) lines.push(copy.restLooksFine);
  if (!result.complete && !unreadableLines.length) {
    lines.push(copy.incomplete);
  }
  return lines.join("\n");
}
