type SourceImage = {
  dataUrl?: string;
  mediaType?: string;
  base64?: string;
};

export type QueuedQuestion = {
  id: string;
  label: string;
  stem: string;
  imageIndexes: number[];
  hasFigure: boolean;
  /** Missing in legacy full-transcription results. False means source images are required. */
  transcriptComplete?: boolean;
};

export type QuestionExtractionResult = {
  found: boolean;
  parseFailed: boolean;
  text: string;
  questions: QueuedQuestion[];
};

const QUESTION_LIST_PATTERN = /<题目列表>([\s\S]*?)<\/题目列表>\s*/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function positiveInteger(value: unknown): number | null {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function normalizeImageIndexes(value: unknown, imageCount: number): number[] {
  if (!Array.isArray(value)) return [];
  // Reject partial cross-page mappings instead of silently losing conditions.
  if (value.some((item) => {
    const index = positiveInteger(item);
    return index === null || index > imageCount;
  })) return [];
  return [...new Set(
    value
      .map(positiveInteger)
      .filter((index): index is number => index !== null && index <= imageCount)
  )].sort((left, right) => left - right);
}

function extractedQuestionId(imageIndexes: number[], label: string, index: number): string {
  return `image:${imageIndexes.join(",") || "none"}:${label}:${index}`;
}

export function parseQuestionExtraction(text: unknown, imageCount = 1): QuestionExtractionResult {
  const raw = String(text || "");
  const match = raw.match(QUESTION_LIST_PATTERN);
  if (!match) return { found: false, parseFailed: false, text: raw, questions: [] };

  const remainingText = raw.replace(QUESTION_LIST_PATTERN, "").trimStart();
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[1].trim());
  } catch {
    return { found: true, parseFailed: true, text: remainingText, questions: [] };
  }

  const rawQuestions = isRecord(parsed) && Array.isArray(parsed.questions) ? parsed.questions : [];
  const questions = rawQuestions.flatMap((rawQuestion, index): QueuedQuestion[] => {
    if (!isRecord(rawQuestion)) return [];
    const number = positiveInteger(rawQuestion.number);
    const label = String(rawQuestion.label || number || index + 1).trim();
    const stem = String(rawQuestion.transcript || "").trim();
    const imageIndexes = normalizeImageIndexes(rawQuestion.imageIndexes, Math.max(1, imageCount));
    if (!label || !stem || imageIndexes.length === 0 || typeof rawQuestion.hasFigure !== "boolean"
      || (rawQuestion.transcriptComplete !== undefined && typeof rawQuestion.transcriptComplete !== "boolean")) {
      return [];
    }
    return [{
      id: extractedQuestionId(imageIndexes, label, index),
      label,
      stem,
      imageIndexes,
      hasFigure: rawQuestion.hasFigure,
      ...(typeof rawQuestion.transcriptComplete === "boolean"
        ? { transcriptComplete: rawQuestion.transcriptComplete } : {}),
    }];
  });

  const parseFailed = questions.length === 0 || questions.length !== rawQuestions.length;
  return { found: true, parseFailed, text: remainingText, questions: parseFailed ? [] : questions };
}

export function createTextQuestionQueue(
  questions: Array<{ label?: string; stem?: string }>
): QueuedQuestion[] {
  return questions.map((question, index) => {
    const label = String(question.label || index + 1).trim();
    return {
      id: `text:${label}:${index}`,
      label,
      stem: String(question.stem || "").trim(),
      imageIndexes: [],
      hasFigure: false,
    };
  });
}

export function batchIssueId(issue: { imageIndex?: number | null; number?: number }): string {
  return `batch:${issue.imageIndex || 0}:${issue.number || 0}`;
}

export function sourceImagesForQuestion<T extends SourceImage>(
  question: Pick<QueuedQuestion, "imageIndexes">,
  sourceImages: T[]
): T[] {
  return question.imageIndexes
    .map((imageIndex) => sourceImages[imageIndex - 1])
    .filter((image): image is T => Boolean(image));
}

/** Legacy batch-check handoffs only; guided solve always uses sourceImagesForQuestion. */
export function modelImagesForQuestion<T extends SourceImage>(
  question: Pick<QueuedQuestion, "imageIndexes" | "hasFigure" | "transcriptComplete">,
  sourceImages: T[]
): T[] {
  return question.hasFigure || question.transcriptComplete === false
    ? sourceImagesForQuestion(question, sourceImages) : [];
}
