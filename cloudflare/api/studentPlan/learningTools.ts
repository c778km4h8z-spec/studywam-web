import type { ToolCall, ToolDefinition, ToolOutcome, ToolSession } from "../ai/toolLoop.ts";
import type { LearningStateTool } from "../mcp/learningState.ts";

/**
 * Read-only questions the teacher can put to the learner's cloud study records: the overview, wrong questions (a list or
 * one in full) and reviews that are due. A thin wrapper over LearningStateService, the same service behind the MCP tools,
 * so nothing here can write. Only paid accounts with cloud records get it (the loader decides, docs/STUDENT_ECOSYSTEM_PLAN.md S4).
 * Every call is a scan of the learner's records, so an answer may make only a few.
 */

export const LEARNING_TOOL_CALLS_PER_ANSWER = 3;
/** Lists stay short in the prompt: 10 rows unless the model asks for more, never more than 20. */
export const LEARNING_LIST_DEFAULT = 10;
export const LEARNING_LIST_MAX = 20;
/** Long free text in a record (a takeaway can be very long) is cut to this many characters. */
export const LEARNING_TEXT_LIMIT = 2000;

export type LearningStateCaller = { call(name: LearningStateTool, raw: unknown): Promise<Record<string, unknown>> };

const tool = (name: string, description: string, properties: Record<string, unknown>): ToolDefinition =>
  ({ type: "function", function: { name, description, parameters: { type: "object", additionalProperties: false, properties } } });
const filters = {
  subject: { type: "string", description: "Only this subject, as the learner's records name it." },
  notebookId: { type: "string", description: "Only this notebook." },
};
const paging = {
  offset: { type: "integer", minimum: 0 },
  limit: { type: "integer", minimum: 1, maximum: LEARNING_LIST_MAX },
};

export const LEARNING_TOOL_DEFINITIONS: readonly ToolDefinition[] = Object.freeze([
  tool("learning_overview", "Counts from the learner's cloud study records: wrong questions, flashcards, reviews due and unresolved sticking points, by subject and notebook.", {}),
  tool("wrong_questions", "The learner's wrong questions: a page of the list (newest first, optionally one subject or notebook), or one question in full when questionId is given.", {
    questionId: { type: "string", description: "A question id from an earlier list. Returns that question only." }, ...filters, ...paging,
  }),
  tool("due_reviews", "Wrong questions and flashcards whose review is due today or earlier, oldest first.", { ...filters, ...paging }),
]);

const NAMES = new Set(LEARNING_TOOL_DEFINITIONS.map((definition) => definition.function.name));
const FILTER_KEYS = ["subject", "notebookId", "offset", "limit"] as const;

type Args = Record<string, unknown>;
const isObject = (value: unknown): value is Args => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function clipStrings(value: unknown): unknown {
  if (typeof value === "string") return value.length > LEARNING_TEXT_LIMIT ? `${value.slice(0, LEARNING_TEXT_LIMIT - 1)}…` : value;
  if (Array.isArray(value)) return value.map(clipStrings);
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clipStrings(item)]));
  return value;
}

const rejected = (reason: string): ToolOutcome => ({ forModel: { ok: false, rejected: reason }, requiresContinuation: true });

/** The arguments LearningStateService takes for one tool, or null when the model sent something else. */
function serviceCall(name: string, args: Args, timeZone: string): { name: LearningStateTool; raw: Args } | null {
  const unknown = (allowed: readonly string[]) => Object.keys(args).some((key) => !allowed.includes(key));
  if (name === "learning_overview") return unknown([]) ? null : { name: "get_learning_overview", raw: { timeZone } };
  if (unknown(name === "wrong_questions" ? ["questionId", ...FILTER_KEYS] : FILTER_KEYS)) return null;
  if (name === "wrong_questions" && args.questionId !== undefined) {
    return typeof args.questionId === "string" && Object.keys(args).length === 1
      ? { name: "get_wrong_question", raw: { questionId: args.questionId } } : null;
  }
  const { questionId: _unused, ...rest } = args;
  const limit = typeof rest.limit === "number" ? Math.min(rest.limit, LEARNING_LIST_MAX) : LEARNING_LIST_DEFAULT;
  const raw = { ...rest, limit };
  return name === "wrong_questions" ? { name: "list_wrong_questions", raw } : { name: "list_due_reviews", raw: { ...raw, timeZone } };
}

/** One answer's learning-state tools: at most 3 calls, each read-only. A failure is reported to the model, never thrown. */
export function createLearningStateToolSession(service: LearningStateCaller, timeZone: string): ToolSession {
  let used = 0;
  return {
    definitions: LEARNING_TOOL_DEFINITIONS,
    async execute(call: ToolCall): Promise<ToolOutcome> {
      if (!NAMES.has(call.name)) return rejected("unknown_tool");
      if (used >= LEARNING_TOOL_CALLS_PER_ANSWER) return rejected("limit_reached");
      used += 1;
      let args: unknown;
      try { args = JSON.parse(call.arguments || "{}"); } catch { return rejected("invalid_arguments"); }
      if (!isObject(args)) return rejected("invalid_arguments");
      const request = serviceCall(call.name, args, timeZone);
      if (!request) return rejected("invalid_arguments");
      try {
        const result = await service.call(request.name, request.raw);
        // The records are read for the answer itself, so the model always gets another pass to use them.
        return { forModel: { ok: true, ...(clipStrings(result) as Args) }, requiresContinuation: true };
      } catch (error) {
        const failure = error as { name?: string; reason?: string };
        if (failure?.name === "ZodError") return rejected("invalid_arguments");
        if (failure?.reason === "learning_record_not_found") return rejected("not_found");
        return rejected("learning_state_unavailable");
      }
    },
  };
}
