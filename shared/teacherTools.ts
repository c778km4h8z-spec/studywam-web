import { isNotebookStudyMode, validNotebookStudyId, type NotebookStudyMode } from "./notebookStudy.ts";
import { locateQuote } from "./explainFeedbackParse.ts";
import { parseBatchCheckResult, type BatchCheckResult } from "./batchCheck.ts";

/**
 * The protocol of the teacher's tools (docs/TEACHER_TOOLS_PLAN.md section 3): the streaming events the learner's browser
 * may receive while the teacher uses a tool, and the names the server maps to them. Pure types and parsers, shared by the
 * server (which sends the events) and the client (which reads them). Nothing here is stored.
 */

export const TEACHER_TOOL_KINDS = Object.freeze(["records", "insight", "cards", "practice", "shelf", "explain"] as const);
export type TeacherToolKind = typeof TEACHER_TOOL_KINDS[number];

export const TEACHER_TOOL_STATUSES = Object.freeze(["running", "done", "failed"] as const);
export type TeacherToolStatus = typeof TEACHER_TOOL_STATUSES[number];

/** The three actions that ask the learner first (cost 5 points or more, docs/TEACHER_TOOLS_PLAN.md D-1). */
export const TEACHER_OFFER_ACTIONS = Object.freeze(["insight_long_term_report", "insight_batch_wrong_book", "generate_practice"] as const);
export type TeacherOfferAction = typeof TEACHER_OFFER_ACTIONS[number];

export const TEACHER_FOLLOW_UP_KINDS = Object.freeze(["open_report", "open_cards", "open_practice", "open_shelf", "open_review"] as const);
export type TeacherFollowUpKind = typeof TEACHER_FOLLOW_UP_KINDS[number];

/** A button under the answer. open_shelf names the notebook to open. open_review starts today's review. */
export type TeacherFollowUp = { kind: TeacherFollowUpKind; notebookId?: string };
export type TeacherToolUpdate = { status: TeacherToolStatus; kind: TeacherToolKind };
/** A signed offer: the browser sends the token back on the next turn when the learner agrees. */
export type TeacherOffer = { token: string; action: TeacherOfferAction; costPoints: number };
export type TeacherPlacement = { notebookId: string; studyMode: NotebookStudyMode };

/** The teacher's explanation check (docs/TEACHER_UNIFY_PLAN.md U5): the one tool that reads the learner's own reasoning. */
export const CHECK_EXPLANATION_TOOL = "check_explanation";

/** The teacher's homework check (docs/HOME_TEACHER_PLAN.md H4): the batch check ("find my wrong questions") run on the photos of this message. */
export const CHECK_HOMEWORK_TOOL = "check_homework";

/** Tappable choices under a solo teacher reply. Not a status-line kind: the learner sees buttons, never this name. */
export const PRESENT_CHOICES_TOOL = "present_choices";
export const CHOICE_QUESTION_MAX = 80;
export const CHOICE_LABEL_MAX = 30;
export const CHOICE_OPTIONS_MIN = 2;
export const CHOICE_OPTIONS_MAX = 4;
export const CHOICE_ID_MAX = 32;
/**
 * The page-side action a choice may carry (docs/REVIEW_IN_CONVERSATION_PLAN.md D-5). The page, not the teacher, does the work:
 * tapping a start_review option opens today's review in the conversation. Only these values are understood.
 */
export const TEACHER_CHOICE_ACTIONS = Object.freeze(["start_review"] as const);
export type TeacherChoiceAction = typeof TEACHER_CHOICE_ACTIONS[number];

/**
 * The study modes whose teacher turns get the new tools, the locked rule and the consent token: guided solving and chat.
 * Explain turns never do: the explain page has no free send box, so "Start" would have nowhere to go and the upgrade hint no place to land
 * (owner decision 2026-10-24; open again when explain moves into the conversation, F18 U6). The older read-only tools are not affected.
 */
export const TEACHER_TOOL_MODES: readonly string[] = Object.freeze(["solve", "chat"]);
export const teacherToolsApplyToMode = (mode: unknown): boolean => typeof mode === "string" && TEACHER_TOOL_MODES.includes(mode);

/** Longest consent token the request accepts (shared/studyTurn.ts) and the server ever signs. */
export const TEACHER_CONSENT_TOKEN_MAX = 2048;
/** Most buttons one answer shows; more are dropped. */
export const TEACHER_FOLLOW_UP_MAX = 4;

/** Which status line a tool belongs to. The learner sees the kind, never the tool name. */
export const TEACHER_TOOL_KIND_BY_NAME: Readonly<Record<string, TeacherToolKind>> = Object.freeze({
  learning_overview: "records",
  wrong_questions: "records",
  due_reviews: "records",
  insight_weak_knowledge: "insight",
  insight_review_plan: "insight",
  insight_long_term_report: "insight",
  insight_batch_wrong_book: "insight",
  generate_cards: "cards",
  generate_practice: "practice",
  shelf_list: "shelf",
  shelf_open: "shelf",
  shelf_excerpt: "shelf",
  notebook_set_mode: "shelf",
  check_explanation: "explain",
});

export function teacherToolKindOf(toolName: string): TeacherToolKind | null {
  return Object.hasOwn(TEACHER_TOOL_KIND_BY_NAME, toolName) ? TEACHER_TOOL_KIND_BY_NAME[toolName] : null;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === "string" && (list as readonly string[]).includes(value);

export function teacherToolUpdateFrom(value: unknown): TeacherToolUpdate | null {
  if (!isObject(value) || !oneOf(TEACHER_TOOL_STATUSES, value.status) || !oneOf(TEACHER_TOOL_KINDS, value.kind)) return null;
  return { status: value.status, kind: value.kind };
}

export function teacherOfferFrom(value: unknown): TeacherOffer | null {
  if (!isObject(value) || typeof value.token !== "string" || !value.token || value.token.length > TEACHER_CONSENT_TOKEN_MAX) return null;
  if (!oneOf(TEACHER_OFFER_ACTIONS, value.action)) return null;
  const cost = value.costPoints;
  if (typeof cost !== "number" || !Number.isSafeInteger(cost) || cost < 0) return null;
  return { token: value.token, action: value.action, costPoints: cost };
}

export function teacherFollowUpFrom(value: unknown): TeacherFollowUp | null {
  if (!isObject(value) || !oneOf(TEACHER_FOLLOW_UP_KINDS, value.kind)) return null;
  if (value.kind === "open_shelf") {
    return validNotebookStudyId(value.notebookId) ? { kind: "open_shelf", notebookId: value.notebookId } : { kind: "open_shelf" };
  }
  return { kind: value.kind };
}

/** Merges button lists in order and drops repeats (the same kind and notebook), at most TEACHER_FOLLOW_UP_MAX. */
export function mergeTeacherFollowUps(...lists: ReadonlyArray<ReadonlyArray<TeacherFollowUp>>): TeacherFollowUp[] {
  const seen = new Set<string>();
  const merged: TeacherFollowUp[] = [];
  for (const item of lists.flat()) {
    const key = `${item.kind}:${item.notebookId ?? ""}`;
    if (seen.has(key) || merged.length >= TEACHER_FOLLOW_UP_MAX) continue;
    seen.add(key);
    merged.push(item);
  }
  return merged;
}

/** A list of buttons from untrusted data (an event body or tool metadata): bad items are skipped. */
export function teacherFollowUpsFrom(value: unknown): TeacherFollowUp[] {
  const items = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
  return mergeTeacherFollowUps(items.map(teacherFollowUpFrom).filter((item): item is TeacherFollowUp => item !== null));
}

export function teacherPlacementFrom(value: unknown): TeacherPlacement | null {
  if (!isObject(value) || !validNotebookStudyId(value.notebookId) || !isNotebookStudyMode(value.studyMode)) return null;
  return { notebookId: value.notebookId, studyMode: value.studyMode };
}

// ---------- the explanation check (docs/TEACHER_UNIFY_PLAN.md U5) ----------

/** Longest piece of the learner's text one check reads; also the longest `sourceText` an event carries. */
export const EXPLAIN_CHECK_TEXT_MAX_CHARS = 4_000;
/** Most notes one check shows. */
export const EXPLAIN_CHECK_ANNOTATIONS_MAX = 12;
const EXPLAIN_ANNOTATION_KINDS = Object.freeze(["correction", "strength", "question", "suggestion"] as const);
export type ExplainCheckAnnotationKind = typeof EXPLAIN_ANNOTATION_KINDS[number];

/** One note on the learner's text. start/end are UTF-16 offsets into `sourceText`, and `quote` is exactly `sourceText.slice(start, end)`. */
export type ExplainCheckAnnotation = { quote: string; start: number; end: number; comment: string; kind?: ExplainCheckAnnotationKind };

/**
 * The full result of a check, sent to the browser as the `explainCheck` event (not stored by the server). The model only ever
 * gets a short version (verdict, first missed points, next, score). `sourceText` is the learner's text that was checked, so the
 * browser can draw the notes on the message it belongs to.
 */
export type ExplainCheckEvent = {
  verdict: string;
  correct: string[];
  missed: string[];
  next: string;
  score?: { earned: number; total: number };
  annotations: ExplainCheckAnnotation[];
  takeaway?: string;
  sourceText: string;
};

const clipChars = (value: string, max: number) => (value.length > max ? value.slice(0, max) : value);
const textOf = (value: unknown, max: number) => (typeof value === "string" ? clipChars(value.trim(), max) : "");
const textList = (value: unknown, maxItems: number, maxChars: number) =>
  (Array.isArray(value) ? value : []).map((item) => textOf(item, maxChars)).filter(Boolean).slice(0, maxItems);

/**
 * Reads an explanation check from untrusted data (model output parsed by the server, or an event body in the browser).
 * Text is trimmed and shortened, bad list items are dropped, and a note is kept only when its quote really is in `sourceText`
 * (its range is corrected by the quote when it is off). Null when there is no source text or nothing to show.
 */
export function explainCheckFrom(value: unknown): ExplainCheckEvent | null {
  if (!isObject(value)) return null;
  const sourceText = typeof value.sourceText === "string" ? clipChars(value.sourceText, EXPLAIN_CHECK_TEXT_MAX_CHARS) : "";
  if (!sourceText.trim()) return null;
  const verdict = textOf(value.verdict, 600);
  const correct = textList(value.correct, 8, 300);
  const missed = textList(value.missed, 8, 300);
  const next = textOf(value.next, 600);
  let score: ExplainCheckEvent["score"];
  if (isObject(value.score)) {
    const earned = Number(value.score.earned);
    const total = Number(value.score.total);
    if (Number.isFinite(earned) && Number.isFinite(total) && total > 0 && total <= 100 && earned >= 0 && earned <= total) score = { earned, total };
  }
  if (!verdict && !correct.length && !missed.length && !next && !score) return null;
  const annotations: ExplainCheckAnnotation[] = [];
  const seen = new Set<string>();
  for (const candidate of Array.isArray(value.annotations) ? value.annotations : []) {
    if (annotations.length >= EXPLAIN_CHECK_ANNOTATIONS_MAX) break;
    if (!isObject(candidate) || typeof candidate.quote !== "string" || !candidate.quote) continue;
    const comment = textOf(candidate.comment, 400);
    if (!comment) continue;
    const start = Number(candidate.start);
    const end = Number(candidate.end);
    const located = locateQuote(sourceText, candidate.quote, Number.isSafeInteger(start) ? start : -1, Number.isSafeInteger(end) ? end : -1);
    if (!located) continue;
    const identity = `${located.start}:${located.end}:${comment}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    annotations.push({
      quote: sourceText.slice(located.start, located.end), start: located.start, end: located.end, comment,
      ...(oneOf(EXPLAIN_ANNOTATION_KINDS, candidate.kind) ? { kind: candidate.kind } : {}),
    });
  }
  const takeaway = typeof value.takeaway === "string" && value.takeaway.trim() && Array.from(value.takeaway.trim()).length <= 30 ? value.takeaway.trim() : "";
  return { verdict, correct, missed, next, ...(score ? { score } : {}), annotations, ...(takeaway ? { takeaway } : {}), sourceText };
}

// ---------- the homework check (docs/HOME_TEACHER_PLAN.md H4) ----------

export const HOMEWORK_CHECK_STATUSES = Object.freeze(["running", "pending", "done", "failed"] as const);
export type HomeworkCheckStatus = typeof HOMEWORK_CHECK_STATUSES[number];
/** Most pages one check takes (the batch check's own limit, BATCH_CHECK_REQUEST_LIMITS.maxImages). */
export const HOMEWORK_CHECK_MAX_IMAGES = 4;
/** Most flagged questions and unreadable questions one event carries. A list longer than this is not sent at all (never a part of it). */
export const HOMEWORK_CHECK_ITEMS_MAX = 200;
/** Longest transcript of one flagged question in the event. */
export const HOMEWORK_CHECK_TRANSCRIPT_MAX_CHARS = 2_000;
const HOMEWORK_CHECK_UNREADABLE_MESSAGE_MAX_CHARS = 300;
const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * The homework check as the browser gets it, in the `homeworkCheck` stream event. Not stored by the server.
 *  - running: the teacher started the check (a status line);
 *  - pending: it did not finish inside the answer; `jobId` is the batch check job, which `/batch-check-status?jobId=` reports;
 *  - done: the whole list. `result` has the shape of a parsed batch check (shared/batchCheck.ts BatchCheckResult, `rawText` empty,
 *    `parseFailed` false), so the batch check panel can draw it as it is;
 *  - failed: no list; the teacher says so in words.
 */
export type HomeworkCheckEvent =
  | { status: "running" }
  | { status: "failed" }
  | { status: "pending"; jobId: string }
  | { status: "done"; jobId: string; result: BatchCheckResult };

/**
 * A list may be shown only when it is whole: the batch check's own parse (shared/batchCheck.ts) did not fail, and it is either
 * complete or says which questions could not be read. A list that stops short ("partial" with nothing unreadable) is a half list
 * and never leaves the server (AGENTS.md: a truncated or incomplete list fails the whole check).
 */
export function homeworkResultAccepted(result: BatchCheckResult): boolean {
  return !result.parseFailed && (result.complete || result.unreadable.length > 0);
}

/**
 * Reads a parsed batch check from untrusted data (the stored job result, or an event body) in its one canonical event form,
 * or null when it is not a whole list or is too long to send whole. `imageCount` defaults to the value's own, then 1.
 */
export function homeworkResultFrom(value: unknown, imageCount?: number): BatchCheckResult | null {
  if (!isObject(value)) return null;
  const own = Number(value.imageCount);
  const count = Number.isInteger(imageCount) && (imageCount as number) > 0 ? (imageCount as number) : Number.isInteger(own) && own > 0 ? own : 1;
  if (count > HOMEWORK_CHECK_MAX_IMAGES) return null;
  const parsed = parseBatchCheckResult(value, { imageCount: count });
  if (!homeworkResultAccepted(parsed)) return null;
  if (parsed.issues.length > HOMEWORK_CHECK_ITEMS_MAX || parsed.unreadable.length > HOMEWORK_CHECK_ITEMS_MAX) return null;
  return {
    rawText: "",
    issues: parsed.issues.map((issue) => ({ ...issue, transcript: clipChars(issue.transcript, HOMEWORK_CHECK_TRANSCRIPT_MAX_CHARS) })),
    unreadable: parsed.unreadable.map((item) => ({ ...item, message: clipChars(item.message, HOMEWORK_CHECK_UNREADABLE_MESSAGE_MAX_CHARS) })),
    allClear: parsed.allClear,
    hasRemainder: parsed.hasRemainder,
    parseFailureCode: null,
    parseFailed: false,
    complete: parsed.complete,
    imageCount: count,
  };
}

/** Reads a homeworkCheck event from untrusted data. Null when it is not one of the four forms; a bad `done` result is null too. */
export function homeworkCheckFrom(value: unknown): HomeworkCheckEvent | null {
  if (!isObject(value) || !oneOf(HOMEWORK_CHECK_STATUSES, value.status)) return null;
  if (value.status === "running" || value.status === "failed") return { status: value.status };
  const jobId = typeof value.jobId === "string" && JOB_ID.test(value.jobId) ? value.jobId : "";
  if (!jobId) return null;
  if (value.status === "pending") return { status: "pending", jobId };
  const result = homeworkResultFrom(value.result);
  return result ? { status: "done", jobId, result } : null;
}

// ---------- tappable choices (present_choices) ----------

/** One button. `label` is the exact text sent if the learner taps it. `id` is never shown. `action` is something the page does on tap. */
export type TeacherChoiceOption = { id?: string; label: string; action?: TeacherChoiceAction };
/** The `choices` stream event. Not stored. */
export type TeacherChoices = { question?: string; options: TeacherChoiceOption[] };

const CHOICE_LEAK = /present_choices|DSML|function_calls|<\s*\/?\s*invoke|invalid_arguments|already_presented|unknown_tool/i;
const choiceChars = (value: string) => Array.from(value).length;

/** A single visible line: trimmed, within the character cap, no control characters and no tool markup. */
function choiceLine(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || choiceChars(text) > max || /[\u0000-\u001f]/.test(text) || CHOICE_LEAK.test(text)
    || text.toLowerCase().includes(CHECK_HOMEWORK_TOOL)
    || Object.keys(TEACHER_TOOL_KIND_BY_NAME).some(name => text.toLowerCase().includes(name))) return null;
  return text;
}

/**
 * Reads a choices card from untrusted data (an event body or tool metadata). A bad option is skipped.
 * An option with an unknown `action` is skipped like a bad one.
 * Null when fewer than two options remain, or when a question was sent but is not a short plain line.
 * The tool name is never part of the result.
 */
export function teacherChoicesFrom(value: unknown): TeacherChoices | null {
  if (!isObject(value) || !Array.isArray(value.options)) return null;
  let question: string | undefined;
  if (value.question !== undefined && value.question !== null && value.question !== "") {
    const line = choiceLine(value.question, CHOICE_QUESTION_MAX);
    if (!line) return null;
    question = line;
  }
  const options: TeacherChoiceOption[] = [];
  const seenIds = new Set<string>();
  for (const item of value.options) {
    if (options.length >= CHOICE_OPTIONS_MAX) break;
    if (!isObject(item)) continue;
    const label = choiceLine(item.label, CHOICE_LABEL_MAX);
    if (!label) continue;
    let id: string | undefined;
    if (item.id !== undefined && item.id !== null && item.id !== "") {
      if (typeof item.id !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(item.id) || seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      id = item.id;
    }
    // An action this build does not know drops the whole option (an old page must not show a button whose job it cannot do).
    let action: TeacherChoiceAction | undefined;
    if (item.action !== undefined && item.action !== null && item.action !== "") {
      if (!oneOf(TEACHER_CHOICE_ACTIONS, item.action)) continue;
      action = item.action;
    }
    options.push({ ...(id ? { id } : {}), label, ...(action ? { action } : {}) });
  }
  if (options.length < CHOICE_OPTIONS_MIN) return null;
  return question ? { question, options } : { options };
}

/**
 * The choices card as stored on the teacher message it came with (F19 R3, plan D-5), so it is still there after a reload or when
 * the conversation is opened from history. `chosen` is the index of the option the learner tapped; without it nothing was chosen.
 */
export type StoredTeacherChoices = TeacherChoices & { chosen?: number };

/**
 * Reads stored choices in their one canonical form, or null. The card is read like the stream event (teacherChoicesFrom); `chosen`
 * must be the index of one of the options that remain. Callers that must refuse a non-canonical value (the cloud whitelist) compare
 * the result with the input.
 */
export function storedTeacherChoicesFrom(value: unknown): StoredTeacherChoices | null {
  const choices = teacherChoicesFrom(value);
  if (!choices || !isObject(value)) return null;
  const chosen = value.chosen;
  if (chosen === undefined) return choices;
  if (typeof chosen !== "number" || !Number.isInteger(chosen) || chosen < 0 || chosen >= choices.options.length) return null;
  return { ...choices, chosen };
}
