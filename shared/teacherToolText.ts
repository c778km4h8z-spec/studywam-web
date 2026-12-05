import {
  CHECK_EXPLANATION_TOOL, CHECK_HOMEWORK_TOOL, PRESENT_CHOICES_TOOL, TEACHER_TOOL_KIND_BY_NAME,
  CHOICE_OPTIONS_MAX, CHOICE_OPTIONS_MIN, teacherChoicesFrom, type TeacherChoices,
} from "./teacherTools.ts";

const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * Strict read of the model's arguments. Any extra key, a bad option, or the wrong count rejects the whole call
 * (the lenient event parser would drop a bad option; here the teacher can correct it). Returns the same shape the
 * browser will decode, so a card that leaves the server is one the client can show.
 */
export function parseChoiceArguments(raw: string, { startReview = true }: { startReview?: boolean } = {}): TeacherChoices | null {
  let value: unknown;
  try { value = JSON.parse(raw.trim().replace(/^```(?:json)?\s*\n?([\s\S]*?)\s*```$/i, "$1")); } catch { return null; }
  if (!isObject(value)) return null;
  if (!Object.keys(value).every((key) => key === "question" || key === "options")) return null;
  if (!Array.isArray(value.options) || value.options.length < CHOICE_OPTIONS_MIN || value.options.length > CHOICE_OPTIONS_MAX) return null;
  for (const item of value.options) {
    if (!isObject(item)) return null;
    if (!Object.keys(item).every((key) => key === "id" || key === "label" || key === "action")) return null;
    if (typeof item.label !== "string") return null;
  }
  const choices = teacherChoicesFrom(value);
  if (!choices || choices.options.length !== value.options.length) return null;
  // start_review only makes sense while something is due and no review is running; otherwise the whole call is invalid.
  if (!startReview && choices.options.some((option) => option.action === "start_review")) return null;
  return choices;
}

/** Known protocol names are data: textual invocations never execute arbitrary tools. */
const toolNames = new Set([
  ...Object.keys(TEACHER_TOOL_KIND_BY_NAME), CHECK_EXPLANATION_TOOL, CHECK_HOMEWORK_TOOL, PRESENT_CHOICES_TOOL,
  "invoke", "function_calls", "memory_add", "memory_update", "memory_forget", "memory_search", "web_search", "web_fetch",
  "history_search", "profile_update", "exam_add", "exam_update", "task_add", "task_update", "plan_read",
]);
const normalized = (text: string) => text.normalize("NFKC").toLowerCase();
type TextToolCall = { name: string; arguments: string };
export type TeacherToolTextOptions = {
  /** Return true to discard the rest of this answer (a valid choices card waits for the learner). */
  onCall?: (call: TextToolCall) => boolean | void;
  onRejected?: () => void;
};
const MAX_TOOL_TEXT = 32_768;

/** Hold possible tag prefixes across arbitrary provider chunks; unclosed tool bodies never leave this filter. */
export function createTeacherToolText({ onCall, onRejected }: TeacherToolTextOptions = {}) {
  let pending = "", hidden = "", depth = 0, body = "", overflow = false, stopped = false;
  const appendBody = (text: string) => {
    if (overflow) return;
    body += text;
    if (body.length > MAX_TOOL_TEXT) { body = ""; overflow = true; }
  };
  const consume = (final: boolean) => {
    let output = "";
    while (pending && !stopped) {
      const at = pending.search(/[<＜]/u);
      if (at < 0) {
        if (hidden) appendBody(pending); else output += pending;
        pending = ""; break;
      }
      const prefix = pending.slice(0, at);
      if (hidden) appendBody(prefix); else output += prefix;
      pending = pending.slice(at);
      const end = pending.search(/[>＞]/u);
      const header = normalized(end < 0 ? pending : pending.slice(0, end + 1));
      const head = header.replace(/^<\s*\/?\s*/, "");
      const dsml = head.startsWith("|dsml|");
      const bare = dsml ? head.slice(6).replace(/^\s*/, "") : head;
      const match = /^([a-z_][\w.-]*)/.exec(bare);
      const name = match?.[1] || "";
      const boundary = bare[name.length];
      const known = (dsml && Boolean(name)) || (toolNames.has(name) && (!boundary || !/[\w.-]/.test(boundary)));
      const partial = [...toolNames, "|dsml|"].some(candidate => candidate.startsWith(head));
      if (end < 0 && (hidden || known || partial)) {
        if (final) {
          if (!hidden && name === PRESENT_CHOICES_TOOL) onRejected?.();
          if (!hidden && !known && head.length < 4) output += pending;
          pending = "";
        }
        else if (pending.length > MAX_TOOL_TEXT) { stopped = true; pending = ""; }
        break;
      }
      if (end < 0 || !known) {
        // An ordinary comparison or HTML tag is not an invocation.
        if (hidden) appendBody(pending[0]); else output += pending[0];
        pending = pending.slice(1); continue;
      }
      const raw = pending.slice(0, end + 1);
      pending = pending.slice(end + 1);
      const closing = /^<\s*\//.test(header);
      const selfClosing = /\/\s*>$/.test(header);
      // Preserve the historical fail-closed handling of malformed DSML/invoke tails.
      if (/\/\s+>$/.test(header)) { if (name === PRESENT_CHOICES_TOOL) onRejected?.(); stopped = true; pending = ""; break; }
      if (hidden) {
        if (name === hidden) {
          if (closing) {
            if (--depth === 0) {
              const previous = hidden; hidden = "";
              if (previous === PRESENT_CHOICES_TOOL) {
                if (overflow) onRejected?.();
                else if (onCall?.({ name: previous, arguments: body }) === true) stopped = true;
              }
              body = ""; overflow = false;
            } else appendBody(raw);
          } else { if (!selfClosing) depth++; appendBody(raw); }
        } else appendBody(raw);
      } else if (!closing && !selfClosing) { hidden = name; depth = 1; body = ""; overflow = false; }
      else if (selfClosing && name === PRESENT_CHOICES_TOOL) onRejected?.();
    }
    if (stopped) pending = "";
    return output;
  };
  return {
    push(text: string) { if (!stopped) pending += text; return consume(false); },
    finish() { const result = consume(true); if (hidden === PRESENT_CHOICES_TOOL) onRejected?.(); hidden = ""; pending = ""; body = ""; return result; },
  };
}

export function sanitizeTeacherToolText(text: string, options?: TeacherToolTextOptions): string {
  const filter = createTeacherToolText(options);
  return filter.push(text) + filter.finish();
}
