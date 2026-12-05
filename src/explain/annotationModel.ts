import { isStableMessageId } from "../messageId.ts";
import { paperExplainCopy } from "../copy/paperExplain.ts";
import { locateQuote } from "../../shared/explainFeedbackParse.ts";

/** locateQuote 已搬到 shared/explainFeedbackParse.ts（服务端的老师技能也用它）；这里保留原来的导出名。 */
export { locateQuote };

/**
 * W08b annotation protocol.
 *
 * Ranges are JavaScript UTF-16 offsets into the unmodified student source.
 * The displayed MathText DOM is deliberately not the source of truth: a
 * renderer may turn `$...$` into a different DOM text tree, while the source
 * string remains stable for validation and history recovery.
 */
export const ANNOTATION_SCHEMA_VERSION = 1 as const;

export type AnnotationKind = "correction" | "strength" | "question" | "suggestion";

export type ExplainAnnotationCandidate = {
  quote: string;
  start: number;
  end: number;
  comment: string;
  kind?: AnnotationKind;
};

export type ExplainAnnotation = ExplainAnnotationCandidate & {
  schemaVersion: typeof ANNOTATION_SCHEMA_VERSION;
  annotationId: string;
  sessionId: string;
  explanationMessageId: string;
  revisionId: string;
  source: "ai";
};

export type ExplainRevisionRecord = {
  schemaVersion: typeof ANNOTATION_SCHEMA_VERSION;
  id: string;
  explanationMessageId: string;
  text: string;
  feedback: string;
  annotations: ExplainAnnotation[];
  createdAt: string;
  supplement?: string;
  status?: "incomplete";
  /** A finished invalid supplement needs a replacement job, unlike a stop. */
  retryCause?: "invalid_supplement";
};

export type AnnotationValidationResult = {
  annotations: ExplainAnnotation[];
  candidateCount: number;
  rejectedCount: number;
  rejectionReasons: string[];
};

type RecordLike = Record<string, unknown>;

function record(value: unknown): RecordLike {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as RecordLike
    : {};
}

function nonEmptyText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function finiteOffset(value: unknown): number | null {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

function annotationKind(value: unknown): AnnotationKind | undefined {
  if (value === "correction" || value === "strength" || value === "question" || value === "suggestion") {
    return value;
  }
  return undefined;
}

function stableHash(value: string): string {
  // A small deterministic hash is enough for a local UI identity. It is not
  // used as an authorization token or a cryptographic checksum.
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function annotationIdFor({ revisionId, start, end, comment }: Pick<ExplainAnnotationCandidate, "start" | "end" | "comment"> & { revisionId: string }): string {
  return `annotation-${stableHash(`${revisionId}|${start}|${end}|${comment}`)}`;
}

function validIdentity(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Validate and bind untrusted model candidates to the real request.
 *
 * The model is not allowed to choose a message, revision or session id. Those
 * identities come from the request that produced the response. A candidate is
 * accepted when quote === source.slice(start, end), or when the quote occurs
 * exactly once (see locateQuote); repeated phrases remain distinguishable only
 * by their explicit range.
 */
export function validateAnnotationCandidates(
  candidates: unknown,
  {
    sourceText,
    sessionId,
    explanationMessageId,
    revisionId,
    maxAnnotations = 12,
  }: {
    sourceText: string;
    sessionId: string;
    explanationMessageId: string;
    revisionId: string;
    maxAnnotations?: number;
  },
): AnnotationValidationResult {
  const source = String(sourceText || "");
  const values = Array.isArray(candidates) ? candidates : [];
  const annotations: ExplainAnnotation[] = [];
  const seen = new Set<string>();
  const rejectionReasons: string[] = [];
  const limit = Math.max(0, Math.min(32, Math.floor(Number(maxAnnotations) || 0)));

  for (const candidateValue of values) {
    if (annotations.length >= limit) {
      rejectionReasons.push("over annotation limit");
      continue;
    }
    const candidate = record(candidateValue);
    const quote = nonEmptyText(candidate.quote);
    const comment = nonEmptyText(candidate.comment).trim();
    let start = finiteOffset(candidate.start);
    let end = finiteOffset(candidate.end);
    if (!quote || !comment || start === null || end === null) {
      rejectionReasons.push("missing quote, range or comment");
      continue;
    }
    if (!validIdentity(sessionId) || !isStableMessageId(explanationMessageId) || !validIdentity(revisionId)) {
      rejectionReasons.push("invalid annotation identity");
      continue;
    }
    const located = locateQuote(source, quote, start, end);
    if (!located) {
      rejectionReasons.push("quote or range not locatable");
      continue;
    }
    ({ start, end } = located);
    const kind = annotationKind(candidate.kind);
    const identity = `${start}:${end}:${comment}`;
    if (seen.has(identity)) {
      rejectionReasons.push("duplicate merged");
      continue;
    }
    seen.add(identity);
    annotations.push({
      schemaVersion: ANNOTATION_SCHEMA_VERSION,
      annotationId: annotationIdFor({ revisionId, start, end, comment }),
      sessionId: sessionId.trim(),
      explanationMessageId: explanationMessageId.trim(),
      revisionId: revisionId.trim(),
      quote,
      start,
      end,
      comment,
      ...(kind ? { kind } : {}),
      source: "ai",
    });
  }

  return {
    annotations,
    candidateCount: values.length,
    rejectedCount: Math.max(0, values.length - annotations.length),
    rejectionReasons: [...new Set(rejectionReasons)],
  };
}

function normalizedAnnotation(value: unknown): ExplainAnnotation | null {
  const candidate = record(value);
  const quote = nonEmptyText(candidate.quote);
  const comment = nonEmptyText(candidate.comment).trim();
  const start = finiteOffset(candidate.start);
  const end = finiteOffset(candidate.end);
  const annotationId = nonEmptyText(candidate.annotationId).trim();
  const sessionId = nonEmptyText(candidate.sessionId).trim();
  const explanationMessageId = nonEmptyText(candidate.explanationMessageId).trim();
  const revisionId = nonEmptyText(candidate.revisionId).trim();
  if (
    candidate.schemaVersion !== ANNOTATION_SCHEMA_VERSION
    || candidate.source !== "ai"
    || !annotationId
    || !sessionId
    || !isStableMessageId(explanationMessageId)
    || !revisionId
    || !quote
    || !comment
    || start === null
    || end === null
    || end <= start
  ) return null;
  const kind = annotationKind(candidate.kind);
  return {
    schemaVersion: ANNOTATION_SCHEMA_VERSION,
    annotationId,
    sessionId,
    explanationMessageId,
    revisionId,
    quote,
    start,
    end,
    comment,
    ...(kind ? { kind } : {}),
    source: "ai",
  };
}

export function normalizeExplainAnnotations(value: unknown): ExplainAnnotation[] {
  if (!Array.isArray(value)) return [];
  const result: ExplainAnnotation[] = [];
  const seen = new Set<string>();
  for (const candidate of value) {
    const annotation = normalizedAnnotation(candidate);
    if (!annotation || seen.has(annotation.annotationId)) continue;
    seen.add(annotation.annotationId);
    result.push(annotation);
  }
  return result;
}

export function normalizeExplainRevisions(value: unknown): ExplainRevisionRecord[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    const candidate = record(item);
    const id = nonEmptyText(candidate.id).trim();
    const explanationMessageId = nonEmptyText(candidate.explanationMessageId).trim();
    const text = nonEmptyText(candidate.text);
    const feedback = nonEmptyText(candidate.feedback);
    const createdAt = nonEmptyText(candidate.createdAt).trim();
    const annotations = normalizeExplainAnnotations(candidate.annotations);
    if (
      candidate.schemaVersion !== ANNOTATION_SCHEMA_VERSION
      || !id
      || !isStableMessageId(explanationMessageId)
      || !text
      || !createdAt
    ) return null;
    return {
      schemaVersion: ANNOTATION_SCHEMA_VERSION,
      id,
      explanationMessageId,
      text,
      feedback,
      annotations,
      createdAt,
      ...(candidate.status === "incomplete" ? { status: "incomplete" as const } : {}),
      ...(typeof candidate.supplement === "string" && candidate.supplement.trim() ? { supplement: candidate.supplement } : {}),
      ...(candidate.status === "incomplete" && typeof candidate.supplement === "string" && candidate.supplement.trim()
        && candidate.retryCause === "invalid_supplement" ? { retryCause: "invalid_supplement" as const } : {}),
    };
  }).filter((item): item is ExplainRevisionRecord => Boolean(item));
}

export function annotationNoticeFor(result: AnnotationValidationResult): string {
  if (result.candidateCount === 0) return "";
  if (result.annotations.length === 0) return paperExplainCopy.annotationsUnlocated;
  if (result.rejectedCount > 0) return paperExplainCopy.annotationsPartial(result.rejectedCount);
  return "";
}

