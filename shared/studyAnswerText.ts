import { createTeacherToolText } from "./teacherToolText.ts";
import { CORRECT_ANSWER_CLARIFICATION_MARKER, correctAnswerClarificationText } from "./solveReply.ts";
import { createNodeEvaluationText } from "./nodeEvaluationText.ts";
import { parseGeneratedSubject } from "./generatedSubject.ts";

/** Incremental display projection only. The unmodified provider result remains
 * available to the final metadata parser and the existing receipt lifecycle. */
export type StudyAnswerTextOptions = {
  preserveWhitespace?: boolean;
  /** 第一轮带了科目指令：「科目：数学」这样的整行和标题行一样不显示给学生。 */
  hideSubject?: boolean;
};

export function createStudyAnswerText({ preserveWhitespace = false, hideSubject = false }: StudyAnswerTextOptions = {}) {
  const evaluations = createNodeEvaluationText();
  const tools = createTeacherToolText();
  const legacyOpen = "<题目原文";
  const tags = [CORRECT_ANSWER_CLARIFICATION_MARKER, legacyOpen];
  const toolPrefixes = ["<|DSML|", "</|DSML|", "<｜DSML｜", "</｜DSML｜", "<invoke", "</invoke", "<function_calls", "</function_calls"];
  let pending = "";
  let hidden = "";
  let hiddenOpen = "";
  let hiddenDepth = 0;
  let invalidToolTail = false;
  let title = false;
  let lineStart = true;
  let emitted = false;
  let whitespace = "";

  const consume = (final: boolean) => {
    let output = "";
    const display = (text: string) => {
      if (preserveWhitespace) { output += text; return; }
      for (const c of text) {
        if (/\s/u.test(c)) whitespace += c;
        else { output += (emitted ? whitespace : "") + c; whitespace = ""; emitted = true; }
      }
    };
    while (pending) {
      if (invalidToolTail) { pending = ""; break; }
      if (hidden) {
        const lower = pending.toLowerCase();
        let opening = hiddenOpen ? lower.indexOf(hiddenOpen) : -1;
        while (opening >= 0 && !/[\s/>]/.test(lower[opening + hiddenOpen.length] || "")) {
          opening = lower.indexOf(hiddenOpen, opening + hiddenOpen.length);
        }
        const closing = lower.indexOf(hidden);
        if (opening >= 0 && (closing < 0 || opening < closing)) {
          const end = pending.indexOf(">", opening);
          if (end < 0) { pending = final ? "" : pending.slice(opening); break; }
          if (!/\/\s*>$/.test(pending.slice(opening, end + 1))) hiddenDepth++;
          pending = pending.slice(end + 1);
          continue;
        }
        if (closing < 0) {
          pending = final ? "" : pending.slice(-Math.max(hidden.length, hiddenOpen.length));
          break;
        }
        pending = pending.slice(closing + hidden.length);
        if (--hiddenDepth === 0) { hidden = ""; hiddenOpen = ""; }
        continue;
      }
      if (title) {
        const end = pending.indexOf("\n");
        if (end < 0) { pending = ""; break; }
        pending = pending.slice(end + 1); title = false; lineStart = true; continue;
      }
      if (lineStart) {
        // Conversation delivery keeps ordinary leading/trailing whitespace.
        // Leave lineStart set so a later title prefix is still recognized.
        if (preserveWhitespace && /^[ \t\r]+$/.test(pending)) { display(pending); pending = ""; break; }
        const trimmed = pending.replace(/^[ \t\r]*/, "");
        // 英文界面下模型偶尔把前缀也写成英文（Title:），同样当作标题行。
        if (/^(?:\*\*)?(?:标题|[Tt]itle)\s*[：:]/.test(trimmed)) { title = true; continue; }
        const prefix = trimmed.replace(/[ \t\r]*$/, "");
        if (["标题", "**标题", "Title", "**Title", "title", "**title"].some(s => s.startsWith(prefix) || prefix === s)) {
          if (!final) break;
          // An unfinished metadata prefix is not user-facing answer text.
          pending = ""; break;
        }
        if (hideSubject) {
          if (/^(?:\*\*)?科目\s*[：:]/.test(trimmed)) {
            // 要看到整行才知道值是不是五个科目之一；不是就当普通正文显示。
            const end = trimmed.indexOf("\n");
            if (end < 0 && !final) break;
            if (parseGeneratedSubject(end < 0 ? trimmed : trimmed.slice(0, end)).subject) {
              if (end < 0) { pending = ""; break; }
              pending = trimmed.slice(end + 1); lineStart = true; continue;
            }
          } else if (/^(?:\*{1,2})?(?:科目?)?$/.test(prefix) || /^(?:\*\*)?科目\s+$/.test(prefix)) {
            if (!final) break;
            pending = ""; break;
          }
        }
        lineStart = false;
      }
      if (pending.startsWith("<")) {
        const lower = pending.toLowerCase();
        // Providers sometimes emit tool calls as content instead of tool_calls.
        // Buffer partial markers, then hide the whole invocation (including args).
        const toolPrefix = toolPrefixes.find(prefix => lower.startsWith(prefix.toLowerCase()));
        if (toolPrefix) {
          const end = pending.indexOf(">");
          if (end < 0) { if (final) pending = ""; break; }
          const opening = pending.slice(0, end + 1);
          const match = /^<(\/?)(\|dsml\||｜dsml｜)?([a-z_][\w.-]*)(?:\s[^>]*)?\/?>$/i.exec(opening);
          const definiteTool = toolPrefix.toLowerCase().includes("dsml") || /^<\/?(?:invoke|function_calls)(?=[\s/>])/i.test(opening);
          if (definiteTool && /\/\s+>$/.test(opening)) {
            invalidToolTail = true; pending = ""; break;
          }
          // Bare HTML-like invocation names need a boundary: <invokeX> is text.
          if (match && (match[2] || ["invoke", "function_calls"].includes(match[3].toLowerCase()))) {
            pending = pending.slice(end + 1);
            if (!match[1] && !/\/\s*>$/.test(opening)) {
              hidden = `</${match[2] || ""}${match[3]}>`.toLowerCase();
              hiddenOpen = `<${match[2] || ""}${match[3]}`.toLowerCase();
              hiddenDepth = 1;
            }
            continue;
          }
          if (definiteTool) {
            // A definite tool marker with no safe closing grammar is not text.
            // Discard its tail rather than expose a tool name or arguments.
            invalidToolTail = true; pending = ""; break;
          }
        }
        if (toolPrefixes.some(prefix => prefix.toLowerCase().startsWith(lower))) {
          if (!final) break;
          if (lower.length > 1) { pending = ""; break; }
        }
        const tag = tags.find(s => lower.startsWith(s.toLowerCase()));
        if (tag) {
          if (tag === legacyOpen) {
            const end = pending.indexOf(">");
            if (end < 0) { if (final) pending = ""; break; }
            pending = pending.slice(end + 1); hidden = "</题目原文>"; hiddenOpen = ""; hiddenDepth = 1; continue;
          }
          pending = pending.slice(tag.length);
          if (tag === CORRECT_ANSWER_CLARIFICATION_MARKER) display(correctAnswerClarificationText());
          continue;
        }
        if (tags.some(s => s.toLowerCase().startsWith(lower))) {
          if (!final) break;
          if (lower.length > 1) { pending = ""; break; }
        }
      }
      const c = pending[0]; pending = pending.slice(1);
      display(c);
      if (c === "\n") lineStart = true;
    }
    return output;
  };
  return {
    push(text: string) { pending += evaluations.push(tools.push(text)); return consume(false); },
    finish() { pending += evaluations.push(tools.finish()) + evaluations.finish(); const output = consume(true); whitespace = ""; return output; },
  };
}

export function visibleStudyAnswer(text: string, streaming = false, options?: StudyAnswerTextOptions) {
  const filter = createStudyAnswerText(options);
  return filter.push(text) + (streaming ? "" : filter.finish());
}
