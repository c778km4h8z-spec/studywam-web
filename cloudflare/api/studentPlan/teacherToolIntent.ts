/** A conservative explicit-intent hint; registered tools still enforce authorization and confirmation. */
export type TeacherInsightIntent = {
  intent: "long_term_report" | "batch_wrong_book";
  expectedTool: "insight_long_term_report" | "insight_batch_wrong_book";
};

const LONG_TERM = /\binsight_long_term_report\b|\blong[\s-]?term\s+(?:learning\s+|study\s+|progress\s+)?(?:report|analysis)\b|\b(?:learning|study|progress)\s+(?:over\s+time|trend)\s+(?:report|analysis)\b|\u957f\u671f(?:\u5b66\u4e60|\u8fdb\u6b65|\u8d8b\u52bf)?(?:\u62a5\u544a|\u5206\u6790)/iu;
const BATCH = /\binsight_batch_wrong_book\b|\b(?:batch|bulk)\s+(?:analysis\s+(?:of\s+)?|analy[sz]e\s+)?(?:my\s+)?(?:wrong\s+(?:questions?|answers?|book)|mistakes?|errors?)\b|\b(?:analy[sz]e|analysis\s+of)\s+(?:my\s+)?(?:wrong\s+(?:questions?|answers?|book)|mistakes?|errors?)\s+(?:in\s+)?(?:batches|in\s+bulk)\b|\b(?:wrong\s+(?:question\s+)?book\s+analysis|(?:analy[sz]e|analysis\s+of)\s+(?:my\s+)?wrong\s+(?:question\s+)?book)\b|\u6279\u91cf.{0,8}(?:\u9519\u9898|\u9519\u9898\u672c)|(?:\u9519\u9898|\u9519\u9898\u672c).{0,8}\u6279\u91cf|\u9519\u9898\u672c(?:\u7684)?\u5206\u6790|\u5206\u6790.{0,8}\u9519\u9898\u672c/iu;

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((block): block is { type: "text"; text: string } =>
    !!block && typeof block === "object" && "type" in block && block.type === "text"
    && "text" in block && typeof block.text === "string")
    .map((block) => block.text).join(" ");
}

/** Only the last user message selects a preflight or explains a skipped call; prior turns and assistant text cannot. */
export function teacherInsightIntent(messages: readonly unknown[]): TeacherInsightIntent | null {
  const lastUser = [...messages].reverse().find((message) =>
    !!message && typeof message === "object" && "role" in message && message.role === "user") as { content?: unknown } | undefined;
  const text = textOf(lastUser?.content).replace(/wrong[-\u2010-\u2015]question/giu, "wrong question");
  if (LONG_TERM.test(text)) return { intent: "long_term_report", expectedTool: "insight_long_term_report" };
  if (BATCH.test(text)) return { intent: "batch_wrong_book", expectedTool: "insight_batch_wrong_book" };
  return null;
}
