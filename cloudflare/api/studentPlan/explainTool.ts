import type { ToolCall, ToolDefinition, ToolExecutionContext, ToolOutcome, ToolSession } from "../ai/toolLoop.ts";
import type { callDeepSeek } from "../ai/deepseek-billing.js";
import { getStudySystemPrompt } from "../../compat/_lib/study-prompts.js";
import { APP_NOTE_CLOSE, APP_NOTE_OPEN, appNote } from "../../../shared/appNote.ts";
import { explainFeedbackInstructionFor } from "../../../shared/explainFeedbackFormat.ts";
import { parseExplainFeedback } from "../../../shared/explainFeedbackParse.ts";
import { quotedReplyStudentText } from "../../../shared/quotedReply.ts";
import { replyLanguageRule } from "../../../shared/replyLanguage.ts";
import type { FeatureKey } from "../../../shared/billing.ts";
import type { Locale } from "../../../shared/i18n.ts";
import { CHECK_EXPLANATION_TOOL, EXPLAIN_CHECK_TEXT_MAX_CHARS, explainCheckFrom, type ExplainCheckEvent } from "../../../shared/teacherTools.ts";
import type { ChargeBudget } from "./insightTools.ts";

/**
 * The teacher's explanation check (docs/TEACHER_UNIFY_PLAN.md U5, D-2, D-10, D-11). When the learner explains their own solution,
 * the teacher can have it checked the way the "I'll explain it" page checks it: one model call with the same explain prompt and the
 * same JSON feedback format, giving the earliest wrong step, what was right, what was missed, a score and notes on the learner's own
 * words. The model never passes the learner's words: the server takes them from the request (the last learner message), and the
 * problem from the conversation (the first learner message when solving, the teacher's previous reply when chatting).
 *
 * Money: the call's provider usage is handed back in the outcome (`providerUsage`) and joins the answer's own usage, so the answer
 * is settled once, for both. It is never charged on its own. A call that fails, times out or cannot be read returns no usage and
 * `rejected: "unavailable"`; the answer goes on and nothing extra is charged. The answer's token reservation leaves room for one
 * check (explainCheckReserveChars below), so a check can never push a settlement over what was reserved.
 *
 * The model gets a short version (verdict, first missed points, next, score). The learner's browser gets the whole result in the
 * `explainCheck` event, with the text that was checked so the notes can be drawn on the message.
 */

export type ExplainRejection = "unknown_tool" | "invalid_arguments" | "limit_reached" | "not_found" | "unavailable";

/** The longest one check may take inside an answer. Past it the tool reports `unavailable` and the answer goes on. */
export const EXPLAIN_TOOL_TIMEOUT_MS = 45_000;
/**
 * The most the check may write. The JSON feedback with a dozen notes is well under 2,000 tokens; thinking is off for the check, so
 * nothing else counts against this limit. It bounds the cost the reservation has to cover.
 */
export const EXPLAIN_CHECK_MAX_OUTPUT_TOKENS = 3_000;
/** The longest problem text sent with the learner's explanation. */
export const EXPLAIN_CHECK_PROBLEM_MAX_CHARS = 2_000;
/** The longest `focus` the teacher may pass. */
export const EXPLAIN_CHECK_FOCUS_MAX_CHARS = 200;
/**
 * Characters allowed for everything the check sends that is not the learner's text or the problem: the explain system prompt
 * (about 2,200 characters for a subject, 3,000 with the feedback format, measured over every subject and learning stage), the
 * reply-language rule, the labels and the focus line. test/teacher-explain-skill.test.ts builds the longest prompt and holds it to this.
 */
export const EXPLAIN_CHECK_PROMPT_RESERVE_CHARS = 4_000;

/** The most input the check can send, counted like the reservation counts input: one character, one token. */
export const EXPLAIN_CHECK_INPUT_RESERVE_CHARS = EXPLAIN_CHECK_PROMPT_RESERVE_CHARS + EXPLAIN_CHECK_PROBLEM_MAX_CHARS
  + EXPLAIN_CHECK_TEXT_MAX_CHARS + EXPLAIN_CHECK_FOCUS_MAX_CHARS;

type Rates = { inputPerToken: number; outputPerToken: number; reasoningPerToken: number };

/**
 * How many extra characters of input the answer's reservation must count so that it also covers one check. The reservation prices
 * input by the character at the input rate, and output by the token at the dearer of the output and reasoning rates. Output costs
 * at least as much as input per token, so the output of the check is turned into input characters at the price ratio (never below
 * one to one): a check that writes EXPLAIN_CHECK_MAX_OUTPUT_TOKENS tokens is covered even when output is priced well above input.
 * Padding the system text with this many characters is neutral for the answer's own output budget (the estimate and the fixed input
 * cost grow by the same amount), so the answer keeps its full length; only the amount held for settlement grows.
 */
export function explainCheckReserveChars(rates?: Partial<Rates> | null): number {
  const input = Number(rates?.inputPerToken);
  const output = Math.max(Number(rates?.outputPerToken) || 0, Number(rates?.reasoningPerToken) || 0);
  const ratio = input > 0 && output > 0 ? Math.max(1, output / input) : 1;
  return Math.ceil(EXPLAIN_CHECK_INPUT_RESERVE_CHARS + EXPLAIN_CHECK_MAX_OUTPUT_TOKENS * ratio);
}

export const CHECK_EXPLANATION_DEFINITION: ToolDefinition = {
  type: "function",
  function: {
    name: CHECK_EXPLANATION_TOOL,
    description: "Check the learner's explanation of their own solution (their last message): finds the earliest wrong step and shows notes on their words. Runs at once, no need to ask. The server reads the learner's words and the problem itself; pass nothing but an optional focus.",
    parameters: {
      type: "object", additionalProperties: false,
      properties: { focus: { type: "string", description: "Optional: one short sentence on the step to look at most closely." } },
    },
  },
};

// ---------- what is checked ----------

type Message = { role?: unknown; content?: unknown };
/** Notes the app adds to a learner message (history title, format rules) are not the learner's words. */
const APP_NOTES = new RegExp(`${APP_NOTE_OPEN}[\\s\\S]*?${APP_NOTE_CLOSE.replace("/", "\\/")}`, "g");

function contentText(content: unknown): string {
  const raw = typeof content === "string" ? content
    : Array.isArray(content)
      ? content.map((part) => (part && typeof part === "object" && (part as { type?: unknown }).type === "text" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : "")).filter(Boolean).join("\n")
      : "";
  return quotedReplyStudentText(raw.replace(APP_NOTES, "")).trim();
}

export type ExplainSubject = { explanation: string; problem: string; problemLabel: "problem" | "discussion" };

/**
 * What to check, from the conversation. The explanation is the learner's last message. The problem is the first learner message
 * when solving (when it is not the same message), and the teacher's previous reply when chatting ("what are we talking about").
 * Everything is cut to a fixed length; the explanation is cut from the end, so the offsets of the notes stay valid on the full message.
 */
export function explainSubjectFrom(messages: readonly unknown[], mode: string): ExplainSubject | null {
  const list = messages.filter((item): item is Message => Boolean(item) && typeof item === "object");
  let lastUser = -1;
  for (let i = list.length - 1; i >= 0; i--) if (list[i].role === "user") { lastUser = i; break; }
  if (lastUser < 0) return null;
  const explanation = contentText(list[lastUser].content).slice(0, EXPLAIN_CHECK_TEXT_MAX_CHARS);
  if (!explanation) return null;
  if (mode === "chat") {
    for (let i = lastUser - 1; i >= 0; i--) {
      if (list[i].role !== "assistant") continue;
      const reply = contentText(list[i].content).slice(0, EXPLAIN_CHECK_PROBLEM_MAX_CHARS);
      if (reply) return { explanation, problem: reply, problemLabel: "discussion" };
    }
    return { explanation, problem: "", problemLabel: "discussion" };
  }
  const firstUser = list.findIndex((item) => item.role === "user");
  const problem = firstUser >= 0 && firstUser !== lastUser ? contentText(list[firstUser].content).slice(0, EXPLAIN_CHECK_PROBLEM_MAX_CHARS) : "";
  return { explanation, problem, problemLabel: "problem" };
}

/** The message sent for one check: laid out the way the "I'll explain it" page lays it out, plus an optional focus. */
export function explainCheckMessage(subject: ExplainSubject, feedbackInstruction: string, focus?: string): string {
  const head = subject.problemLabel === "discussion"
    ? `老师上一条回复（正在讨论的内容）：${subject.problem || "（没有）"}`
    : `题目或主题：${subject.problem || "（对话里没有单独给出题目，请根据学生的讲解判断）"}`;
  const sections = [head, `我的思路讲解：${subject.explanation}`];
  if (focus) sections.push(`老师想重点看：${focus}`);
  sections.push(appNote([feedbackInstruction, "这一次不需要输出历史标题，只输出 JSON 对象。"].join("\n\n")));
  return sections.join("\n\n");
}

// ---------- the session ----------

export type ExplainRunResult = {
  ok: boolean;
  rejected?: ExplainRejection;
  /** What the model gets back. */
  forModel: Record<string, unknown>;
  /** Everything the learner's browser gets; present only when ok. */
  check?: ExplainCheckEvent;
  /** The call's provider usage; present only when ok, and only here. */
  providerUsage?: Record<string, unknown> | null;
};

export type ExplainToolInput = {
  features: Partial<Record<FeatureKey, boolean>>;
  /** All-free product mode: nothing is gated and nothing is charged. */
  allFree: boolean;
  /** Shared with the other teacher tools: one call per answer that may charge. */
  budget: ChargeBudget;
  /** Study mode of the turn: "solve" or "chat". */
  mode: string;
  subject: string;
  learningStage?: unknown;
  locale: Locale;
  messages: readonly unknown[];
  generate: typeof callDeepSeek;
  timeoutMs?: number;
  log?: (event: string, detail: Record<string, unknown>) => void;
};

export type ExplainToolSession = ToolSession & {
  /** Runs the check for a learner who chose "I'll explain it". Never throws. */
  runRequested(context?: { signal?: AbortSignal }): Promise<ExplainRunResult>;
};

export const explainToolEnabled = (features: Partial<Record<FeatureKey, boolean>> | null, allFree: boolean) => allFree || features?.explain === true;

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** The short version the model gets: the verdict, the first three missed points, what to do next, and the score. */
export function explainResultForModel(check: ExplainCheckEvent): Record<string, unknown> {
  return {
    ok: true, verdict: check.verdict, missed: check.missed.slice(0, 3), next: check.next,
    ...(check.score ? { score: check.score } : {}),
  };
}

async function withDeadline<T>(work: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  const stop = new Promise<never>((_resolve, fail) => {
    timer = setTimeout(() => fail(Object.assign(new Error("explain_tool_timeout"), { reason: "explain_tool_timeout" })), ms);
    abort = () => fail(Object.assign(new Error("explain_tool_aborted"), { reason: "explain_tool_aborted" }));
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
  });
  try { return await Promise.race([work, stop]); } finally {
    clearTimeout(timer);
    if (abort) signal?.removeEventListener("abort", abort);
  }
}

export function createExplainToolSession(input: ExplainToolInput): ExplainToolSession {
  const { allFree, budget, mode, subject, locale, messages, generate } = input;
  const log = input.log ?? (() => {});
  const timeoutMs = input.timeoutMs ?? EXPLAIN_TOOL_TIMEOUT_MS;
  const enabled = explainToolEnabled(input.features, allFree);
  const definitions = enabled ? [CHECK_EXPLANATION_DEFINITION] : [];

  const failure = (reason: ExplainRejection): ExplainRunResult => ({ ok: false, rejected: reason, forModel: { ok: false, rejected: reason } });

  /** One whole check; every failure becomes a result, and a failed check carries no usage. */
  async function run(focus: string | undefined, context?: { signal?: AbortSignal; timeoutMs?: number }): Promise<ExplainRunResult> {
    const target = explainSubjectFrom(messages, mode);
    if (!target) return failure("not_found");
    const system = getStudySystemPrompt(subject, "explain", (input.learningStage ?? null) as never, { diagramsEnabled: false, locale });
    if (!system) return failure("unavailable");
    if (!budget.tryTake()) return failure("limit_reached");
    const limit = context?.timeoutMs && context.timeoutMs > 0 ? Math.min(timeoutMs, context.timeoutMs) : timeoutMs;
    try {
      const content = explainCheckMessage(target, explainFeedbackInstructionFor(subject), focus);
      const result = await withDeadline(generate([{ role: "user", content }] as never, system + replyLanguageRule(locale), {
        thinkingEnabled: false, retryOnEmpty: false, maxTokens: EXPLAIN_CHECK_MAX_OUTPUT_TOKENS, timeoutMs: limit,
      } as never), limit, context?.signal);
      const text = (result?.content ?? []).map((part: { text?: string }) => part?.text ?? "").join("");
      const feedback = parseExplainFeedback(text);
      const check = feedback.structured ? explainCheckFrom({
        verdict: feedback.verdict, correct: feedback.correct, missed: feedback.missed, next: feedback.next,
        score: feedback.score, annotations: feedback.annotationCandidates, takeaway: feedback.takeaway, sourceText: target.explanation,
      }) : null;
      if (!check) {
        log("teacher_explain_unreadable", { length: text.length });
        return failure("unavailable");
      }
      return { ok: true, forModel: explainResultForModel(check), check, providerUsage: (result.providerUsage as Record<string, unknown> | null | undefined) ?? null };
    } catch (error) {
      log("teacher_explain_failed", { reason: String((error as { reason?: unknown } | null)?.reason ?? (error as Error)?.message ?? "unknown") });
      return failure("unavailable");
    }
  }

  return {
    definitions,
    runRequested: (context) => (enabled ? run(undefined, context) : Promise.resolve(failure("unknown_tool"))),
    async execute(call: ToolCall, context?: ToolExecutionContext): Promise<ToolOutcome> {
      const refuse = (reason: ExplainRejection): ToolOutcome => ({ forModel: { ok: false, rejected: reason }, requiresContinuation: true });
      if (call.name !== CHECK_EXPLANATION_TOOL) return refuse("unknown_tool");
      if (!enabled) return refuse("unknown_tool");
      let raw: unknown;
      try { raw = JSON.parse(call.arguments || "{}"); } catch { return refuse("invalid_arguments"); }
      if (!isObject(raw) || Object.keys(raw).some((key) => key !== "focus")) return refuse("invalid_arguments");
      let focus: string | undefined;
      if (raw.focus !== undefined) {
        if (typeof raw.focus !== "string") return refuse("invalid_arguments");
        focus = raw.focus.trim().slice(0, EXPLAIN_CHECK_FOCUS_MAX_CHARS) || undefined;
      }
      const result = await run(focus, context ? { signal: context.signal, timeoutMs: context.timeoutMs } : undefined);
      return {
        forModel: result.forModel, requiresContinuation: true,
        ...(result.check ? { metadata: { explainCheck: result.check } } : {}),
        ...(result.providerUsage ? { providerUsage: result.providerUsage } : {}),
      };
    },
  };
}
