import { visibleStudyAnswer } from "../../shared/studyAnswerText.ts";
import { explainStreamCopy } from "../copy/explainStream.ts";
import { extractDiagram } from "../../shared/diagramSpec.ts";
import { explainFeedbackJsonStart } from "../explain/feedback.ts";

const previewText = (text: string, pendingDiagrams: boolean, streaming: boolean) => extractDiagram(visibleStudyAnswer(text, streaming))
  .map(fragment => fragment.kind === "text" ? fragment.text : !fragment.closed && pendingDiagrams ? "<diagram>" : "").join("");

/** Read only student-facing string values from an unfinished JSON document.
 * No repair of the canonical response: keys, scores, annotation offsets and
 * trailing metadata never become preview text. Escapes can cross any delta. */
export function projectExplainStream(raw: string, { pendingDiagrams = false, streaming = false }: { pendingDiagrams?: boolean; streaming?: boolean } = {}): string {
  const text = visibleStudyAnswer(raw, streaming).trimStart();
  if (!text || /^`{1,3}(?:j(?:s(?:o(?:n)?)?)?)?\s*$/i.test(text)) return "";
  const candidate = text.replace(/^```(?:json)?\s*/i, "");
  const start = explainFeedbackJsonStart(candidate);
  if (start < 0) return previewText(text, pendingDiagrams, streaming);
  const json = candidate.slice(start);
  let i = 0;
  const parts: Record<string, string[]> = { verdict: [], correct: [], missed: [], next: [] };
  const space = () => { while (/\s/.test(json[i] || "!") && i < json.length) i++; };
  const string = (): { value: string; closed: boolean } => {
    i++; let value = "";
    while (i < json.length) {
      const c = json[i++];
      if (c === '"') return { value, closed: true };
      if (c !== "\\") { value += c; continue; }
      if (i >= json.length) break;
      const escape = json[i++];
      if (escape === "u") {
        const digits = json.slice(i, i + 4);
        if (!/^[a-f\d]{4}$/i.test(digits)) break;
        value += String.fromCharCode(parseInt(digits, 16)); i += 4;
      } else {
        const escapes: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };
        if (!(escape in escapes)) break;
        value += escapes[escape];
      }
    }
    // A high surrogate split across deltas isn't a complete displayed character.
    return { value: value.replace(/[\uD800-\uDBFF]$/, ""), closed: false };
  };
  const value = (path: string[], depth = 0): boolean => {
    if (depth > 32) return false;
    space();
    if (json[i] === '"') {
      const result = string();
      const aliases: Record<string, string> = { conclusion: "verdict", result: "verdict", correctPoints: "correct", right: "correct", missing: "missed", missedPoints: "missed", nextStep: "next", action: "next" };
      const field = aliases[path[0]] || path[0];
      if ((path.length === 1 && ["verdict", "next"].includes(field))
        || (path.length === 2 && path[1] === "[]" && ["correct", "missed"].includes(field))) {
        const readable = previewText(result.value, pendingDiagrams, streaming);
        if (readable) parts[field].push(readable);
      }
      return result.closed;
    }
    if (json[i] === "{") {
      i++; space();
      while (i < json.length && json[i] !== "}") {
        if (json[i] !== '"') return false;
        const key = string(); if (!key.closed) return false;
        space(); if (json[i++] !== ":") return false;
        if (!value([...path, key.value], depth + 1)) return false;
        space(); if (json[i] === "}") break;
        if (json[i++] !== ",") return false; space();
      }
      return json[i++] === "}";
    }
    if (json[i] === "[") {
      i++; space();
      while (i < json.length && json[i] !== "]") {
        if (!value([...path, "[]"], depth + 1)) return false;
        space(); if (json[i] === "]") break;
        if (json[i++] !== ",") return false; space();
      }
      return json[i++] === "]";
    }
    const start = i;
    while (i < json.length && !/[\s,}\]]/.test(json[i])) i++;
    return i > start && i < json.length;
  };
  value([]);
  return [
    parts.verdict.join(""),
    parts.correct.length ? `${explainStreamCopy.correct}\n${parts.correct.map(s => `· ${s}`).join("\n")}` : "",
    parts.missed.length ? `${explainStreamCopy.missed}\n${parts.missed.map(s => `· ${s}`).join("\n")}` : "",
    parts.next.length ? `${explainStreamCopy.next}\n${parts.next.join("")}` : "",
  ].filter(Boolean).join("\n\n");
}
