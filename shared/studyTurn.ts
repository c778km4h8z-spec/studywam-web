import { validTeammateIdentity, teammateMessagesWithinBudget, type TeammateIdentity } from "./teammates.ts";
import { validTeacher, type TeacherBotProfile } from "./botProfiles.ts";
/**
 * 学习回合请求：字段只在这里定义、只在这里校验（docs/HARNESS_PLAN.md §3.1）。
 *
 * 纯函数，前后端共用，不依赖服务端模块：白名单由调用方传入（服务端的常量在提示词文件里），
 * 失败时只给状态码、reason 和文案键，文案由服务端按现有的服务端文案取。
 * 消息内容（含图片格式）仍由服务端的 normalizeStudyMessages 校验，这里原样带出。
 */
import { normalizeDiagramForbidList } from "./practiceForbid.ts";
import { parseNotebookStudyContext, type NotebookStudyContextRequest } from "./notebookStudyContext.ts";
import { TEACHER_CONSENT_TOKEN_MAX } from "./teacherTools.ts";
import { DUE_REVIEW_COUNT_MAX, reviewItemFrom, validDueReviewCount, type ReviewItem } from "./reviewChat.ts";

/**
 * 服务端从学习回合请求体里读取的全部字段。新增字段必须加在这里，
 * 并登记进 test/study-turn-matrix.test.ts 的字段清单，否则守卫测试失败。
 */
export const STUDY_TURN_BODY_FIELDS = Object.freeze([
  "subject",
  "mode",
  "modelKey",
  "messages",
  "phase",
  "stream",
  "thinking",
  "memoryTools",
  "webSearch",
  "diagramForbid",
  "requestKey",
  "durable",
  "notebookContext",
  "teammate",
  "teacherProfile",
  "toolConsent",
  "explainRequested",
  "dueReviewCount",
  "reviewItem",
  "socraticTutor",
  // Keep timeZone last (test/time-context.test.ts): image jobs hash the request body, so it is always the final key.
  "timeZone",
] as const);
export type StudyTurnBodyField = typeof STUDY_TURN_BODY_FIELDS[number];

export const STUDY_TURN_MODEL_KEYS = Object.freeze(["default"] as const);

export type StudyTurnRequest = {
  subject: string;
  mode: string;
  modelKey: "default";
  phase: string;
  /** 服务端再用 normalizeStudyMessages 校验。 */
  messages: unknown;
  /**
   * 客户端是否要求流式（附录 B-3）。两条路径都只把它当成「希望流式」：
   * 实际用 SSE、JSON、排队还是图片流，由服务端按有无图片、阶段和开关决定。
   */
  wantsStream: boolean;
  /** Opt-in to durable Queue execution; browser lifetime is never its executor. */
  wantsDurable: boolean;
  /** 旧客户端不传时为 undefined，保持原来的思考模式。 */
  thinking?: boolean;
  /** 只能关闭、不能强开。 */
  memoryTools?: boolean;
  /** Explicit opt-in; absent/false never advertises search tools. */
  webSearch?: boolean;
  /** 已规范化；没有或不合法时为空数组。 */
  diagramForbid: string[];
  /** 客户端传了不合法的列表：照常回答，由调用方记一条日志。 */
  diagramForbidInvalid: boolean;
  /** 纯文字回执键；只有确实领取回执时才由回执模块校验，这里不提前拒绝。 */
  requestKey: unknown;
  notebookContext?: NotebookStudyContextRequest;
  teammate?: TeammateIdentity;
  /** The learner's teacher persona, for turns that are not a teammate turn (2026-10-17: one global teacher). */
  teacherProfile?: TeacherBotProfile;
  /** IANA time zone of the learner's device; present only when it passed validTimeZone. */
  timeZone?: string;
  /**
   * The learner agreed to a costlier action the teacher offered (docs/TEACHER_TOOLS_PLAN.md D-3). Only the shape is checked here;
   * the server verifies the signature, owner and expiry, and only a solo teacher turn on the text stream acts on it.
   */
  toolConsent?: { token: string };
  /**
   * The learner chose "I'll explain it" (docs/TEACHER_UNIFY_PLAN.md U5): the teacher checks the learner's last message once before
   * answering. Only true is kept; anything else is read as absent. Like toolConsent, only a solo teacher turn on the text stream whose
   * account has the explanation check acts on it; every other turn ignores it.
   */
  explainRequested?: true;
  /**
   * How many saved review items are due on the learner's device (0-999), docs/REVIEW_IN_CONVERSATION_PLAN.md D-6. Data for the
   * solo teacher's solve and chat turns only; every other turn ignores it. Not part of the request identity.
   */
  dueReviewCount?: number;
  /** The review item the learner is working on now (D-7): data for the same turns, texts already cut to their limits. */
  reviewItem?: ReviewItem;
  /** Opt-in to the Socratic tutor; malformed/non-true values are ignored. */
  socraticTutor?: true;
};

export type StudyTurnCopyKey = "badRequest" | "badMemoryParam" | "badThinkingParam" | "badStage" | "batchCheckMoved" | "notebookContextInvalid" | "notebookContextTooLarge";

export type StudyTurnFailure = {
  ok: false;
  status: number;
  reason: string;
  /** 白名单字段不合法：给出字段名、原值和白名单，调用方沿用现有的字段错误文案。 */
  field?: { name: string; value: unknown; allowed: readonly string[] };
  copyKey?: StudyTurnCopyKey;
};

export type StudyTurnParseResult = { ok: true; turn: StudyTurnRequest } | StudyTurnFailure;

/** 不同入口的白名单。 */
export type StudyTurnEntry = {
  subjects: readonly string[];
  modes: readonly string[];
  phases: readonly string[];
  /** 白名单内合法、但已迁到别的入口的模式：用指定状态码把客户端指过去（附录 B-1）。 */
  movedModes?: Readonly<Record<string, { status: number; reason: string; copyKey: StudyTurnCopyKey }>>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Returns the trimmed IANA time zone when the value is a 1-64 character string that Intl accepts, otherwise undefined.
 * Pure and dependency-free so the client, the parser and the prompt builder share one rule.
 */
export function validTimeZone(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const zone = value.trim();
  if (zone.length < 1 || zone.length > 64) return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return undefined;
  }
}

/** 与服务端 canonicalRequestValue 的规则一致：去空格、转小写后必须在白名单里。 */
function canonical(value: unknown, allowed: readonly string[]): string | null {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  return allowed.includes(normalized) ? normalized : null;
}

const fieldFailure = (name: string, value: unknown, allowed: readonly string[]): StudyTurnFailure => ({
  ok: false, status: 400, reason: `invalid_${name}`, field: { name, value, allowed },
});

/**
 * 校验顺序固定（附录 B-4）：记忆开关 → 思考开关 → 学科 → 模式 → 阶段 → 阶段与模式搭配
 * → 已迁走的模式 → 模型。同时有多个不合法字段时，按这个顺序报第一个。
 */
export function parseStudyTurnRequest(raw: unknown, entry: StudyTurnEntry): StudyTurnParseResult {
  if (!isRecord(raw)) return { ok: false, status: 400, reason: "invalid_request", copyKey: "badRequest" };

  const diagramForbid = raw.diagramForbid === undefined ? [] : normalizeDiagramForbidList(raw.diagramForbid);

  if (raw.memoryTools !== undefined && typeof raw.memoryTools !== "boolean") {
    return { ok: false, status: 400, reason: "invalid_memory_tools", copyKey: "badMemoryParam" };
  }
  if (raw.webSearch !== undefined && typeof raw.webSearch !== "boolean") {
    return { ok: false, status: 400, reason: "invalid_web_search", copyKey: "badRequest" };
  }
  if (raw.thinking !== undefined && typeof raw.thinking !== "boolean") {
    return { ok: false, status: 400, reason: "invalid_thinking", copyKey: "badThinkingParam" };
  }
  if (raw.durable !== undefined && typeof raw.durable !== "boolean") {
    return { ok: false, status: 400, reason: "invalid_durable", copyKey: "badRequest" };
  }

  const subject = canonical(raw.subject, entry.subjects);
  if (subject === null) return fieldFailure("subject", raw.subject, entry.subjects);
  const mode = canonical(raw.mode, entry.modes);
  if (mode === null) return fieldFailure("mode", raw.mode, entry.modes);
  const phase = raw.phase === undefined ? "default" : canonical(raw.phase, entry.phases);
  if (phase === null) return fieldFailure("phase", raw.phase, entry.phases);
  if (phase !== "default" && mode !== "solve") {
    return { ok: false, status: 400, reason: "invalid_phase", copyKey: "badStage" };
  }
  const moved = entry.movedModes?.[mode];
  if (moved) return { ok: false, ...moved };

  const modelValue = raw.modelKey === undefined ? "default" : raw.modelKey;
  if (canonical(modelValue, STUDY_TURN_MODEL_KEYS) === null) return fieldFailure("model_key", modelValue, STUDY_TURN_MODEL_KEYS);

  if (raw.teammate !== undefined && (!validTeammateIdentity(raw.teammate) || mode !== "chat" || phase !== "default")) {
    return { ok: false, status: 400, reason: "invalid_teammate", copyKey: "badRequest" };
  }

  if (raw.teacherProfile !== undefined && (!validTeacher(raw.teacherProfile) || raw.teammate !== undefined)) {
    return { ok: false, status: 400, reason: "invalid_teacher_profile", copyKey: "badRequest" };
  }

  if (raw.teammate !== undefined && !teammateMessagesWithinBudget(raw.messages)) {
    return { ok: false, status: 400, reason: "teammate_context_too_large", copyKey: "badRequest" };
  }
  let notebookContext: NotebookStudyContextRequest | undefined;
  if (raw.notebookContext !== undefined) {
    const notebook = parseNotebookStudyContext(raw.notebookContext);
    if (!notebook.ok) return { ok: false, status: 400, reason: notebook.reason,
      copyKey: notebook.reason === "notebook_context_too_large" ? "notebookContextTooLarge" : "notebookContextInvalid" };
    if (phase !== "default") return { ok: false, status: 400, reason: "invalid_notebook_context_phase", copyKey: "badStage" };
    notebookContext = notebook.context;
  }

  // The two review fields are strict like the switches above: a wrong type is rejected, long text is cut (shared/reviewChat.ts).
  if (raw.dueReviewCount !== undefined && !validDueReviewCount(raw.dueReviewCount)) {
    return { ok: false, status: 400, reason: "invalid_due_review_count", copyKey: "badRequest" };
  }
  const reviewItem = raw.reviewItem === undefined ? undefined : reviewItemFrom(raw.reviewItem);
  if (reviewItem === null) return { ok: false, status: 400, reason: "invalid_review_item", copyKey: "badRequest" };

  // Unlike the other fields, an invalid timeZone is treated as absent instead of rejecting the turn:
  // it only adds a clock line to the prompt, so a bad value must never cost the student an answer.
  const timeZone = validTimeZone(raw.timeZone);
  // The same for toolConsent: a malformed value is read as absent, so a bad token can never cost the learner an answer.
  const consent = raw.toolConsent as { token?: unknown } | null | undefined;
  const toolConsent = isRecord(consent) && typeof consent.token === "string"
    && consent.token.length > 0 && consent.token.length <= TEACHER_CONSENT_TOKEN_MAX
    ? { token: consent.token } : undefined;
  // And explainRequested: only a plain true counts, anything else is read as absent.
  const explainRequested = raw.explainRequested === true ? true as const : undefined;
  const socraticTutor = raw.socraticTutor === true ? true as const : undefined;

  return {
    ok: true,
    turn: {
      subject,
      mode,
      modelKey: "default",
      phase,
      messages: raw.messages,
      wantsStream: raw.stream === true || raw.deliveryMode === "durable_stream" || raw.deliveryMode === "stream",
      wantsDurable: raw.durable === true,
      ...(raw.thinking === undefined ? {} : { thinking: raw.thinking as boolean }),
      ...(raw.memoryTools === undefined ? {} : { memoryTools: raw.memoryTools as boolean }),
      ...(raw.webSearch === undefined ? {} : { webSearch: raw.webSearch as boolean }),
      diagramForbid: diagramForbid ?? [],
      diagramForbidInvalid: diagramForbid === null,
      requestKey: raw.requestKey,
      ...(notebookContext ? { notebookContext } : {}),
      ...(raw.teammate === undefined ? {} : { teammate: raw.teammate as TeammateIdentity, thinking: false }),
      ...(raw.teacherProfile === undefined ? {} : { teacherProfile: raw.teacherProfile as TeacherBotProfile }),
      ...(timeZone === undefined ? {} : { timeZone }),
      ...(toolConsent === undefined ? {} : { toolConsent }),
      ...(explainRequested === undefined ? {} : { explainRequested }),
      ...(raw.dueReviewCount === undefined ? {} : { dueReviewCount: raw.dueReviewCount as number }),
      ...(reviewItem === undefined ? {} : { reviewItem }),
      ...(socraticTutor === undefined ? {} : { socraticTutor }),
    },
  };
}

export type StudyTurnBodyInput = {
  subject: string;
  mode: string;
  messages: unknown;
  modelKey: string;
  phase?: string;
  thinking?: boolean;
  memoryTools?: boolean;
  /** Explicit opt-in; absent/false never advertises search tools. */
  webSearch?: boolean;
  diagramForbid?: string[];
  notebookContext?: NotebookStudyContextRequest;
  teammate?: TeammateIdentity;
  teacherProfile?: TeacherBotProfile;
  /** The learner pressed "OK" on a teacher offer: the signed token from that offer (docs/TEACHER_TOOLS_PLAN.md §3.3). */
  toolConsent?: { token: string };
  /** "I'll explain it": ask the teacher to check this message (U5). Rides the text stream like toolConsent. */
  explainRequested?: boolean;
  /** Review items due on this device (F19 R1). Clamped to 0-999; the caller sends it on solve and chat turns only. */
  dueReviewCount?: number;
  /** The item under review (F19 R1). Cut to the request limits; a value the parser would reject is left out. */
  reviewItem?: ReviewItem;
  socraticTutor?: boolean;
  /** IANA time zone of the device; sent on answer turns only. */
  timeZone?: string;
};

/**
 * 前端的学习回合请求体。键的顺序保持与原来逐处手写时一致：
 * 图片任务在没有 generationKey 时会对请求体做哈希来复用任务编号，顺序变了编号也会变。
 */
export function buildStudyTurnBody(
  input: StudyTurnBodyInput,
  transport: { requestKey?: string; stream?: boolean; durable?: boolean } = {},
): Record<string, unknown> {
  const reviewItem = input.reviewItem === undefined ? null : reviewItemFrom(input.reviewItem);
  return {
    subject: input.subject,
    mode: input.mode,
    messages: input.messages,
    modelKey: input.modelKey,
    // 识题阶段不领取纯文字回执。
    ...(transport.requestKey && !input.phase ? { requestKey: transport.requestKey } : {}),
    // Consent must ride the text stream (soloTeacher); never drop it on a non-stream body.
    ...(transport.stream || Boolean(input.toolConsent?.token) || input.explainRequested === true ? { stream: true } : {}),
    ...(transport.durable ? { durable: true } : {}),
    ...(input.phase ? { phase: input.phase } : {}),
    ...(typeof input.thinking === "boolean" ? { thinking: input.thinking } : {}),
    ...(input.memoryTools === false ? { memoryTools: false } : {}),
    ...(input.webSearch === true ? { webSearch: true } : {}),
    ...(input.diagramForbid === undefined ? {} : { diagramForbid: input.diagramForbid }),
    ...(input.notebookContext === undefined ? {} : { notebookContext: input.notebookContext }),
    ...(input.teammate === undefined ? {} : { teammate: input.teammate }),
    ...(input.teacherProfile === undefined ? {} : { teacherProfile: input.teacherProfile }),
    ...(input.toolConsent?.token ? { toolConsent: { token: input.toolConsent.token } } : {}),
    ...(input.explainRequested === true ? { explainRequested: true } : {}),
    ...(typeof input.dueReviewCount === "number" && Number.isFinite(input.dueReviewCount)
      ? { dueReviewCount: Math.min(DUE_REVIEW_COUNT_MAX, Math.max(0, Math.floor(input.dueReviewCount))) } : {}),
    ...(reviewItem ? { reviewItem } : {}),
    ...(input.socraticTutor === true ? { socraticTutor: true } : {}),
    // Keep timeZone the last key: image jobs hash the body, so earlier keys must not move.
    ...(input.timeZone ? { timeZone: input.timeZone } : {}),
  };
}
