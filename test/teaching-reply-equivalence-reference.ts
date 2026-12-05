import { projectDiagramMessage, restoreDiagramMarkers } from "../shared/diagramMessage.ts";
import type { DiagramContext } from "../shared/diagramSpec.ts";
import { visibleStudyAnswer } from "../shared/studyAnswerText.ts";
import { parseSolveReply } from "../shared/solveReply.ts";
import { parseGeneratedHistoryTitle } from "../src/history.ts";
import { parseProblemTranscript } from "../src/solve/prompts.ts";

/** Frozen before 5b production edits, from useSolveSession at cf022519894d4cee190446960b6bc7996ee1f6d2.
 * Keep the old composition as the oracle; never import teachingReply here.
 * Raw-text primitives are intentionally the existing, unchanged implementations.
 */
export function oldSolveProjection(text: string, context: DiagramContext = {}, streaming = false) {
  const projected = projectDiagramMessage(visibleStudyAnswer(text, streaming), context, streaming);
  const pendingDiagram = streaming && projected.diagrams?.find(diagram => diagram.pending);
  if (!pendingDiagram) return projected;
  const displayText = `${projected.displayText.slice(0, pendingDiagram.at)}<diagram>${projected.displayText.slice(pendingDiagram.at)}`;
  return { ...projected, apiContent: displayText, displayText };
}

export function oldSolveFinal(raw: string, context: DiagramContext = {}, target?: string) {
  const parsedReply = parseGeneratedHistoryTitle(raw);
  const { text: rawReply, transcript, hasFigure } = parseProblemTranscript(parsedReply.text);
  const { text: reply, replyKind, evaluation } = parseSolveReply(rawReply, target);
  return {
    ...oldSolveProjection(reply, context),
    replyKind,
    ...(evaluation ? { evaluation } : {}),
    title: parsedReply.title,
    transcript,
    hasFigure,
  };
}

export function oldSolveStop(streamedText: string, context: DiagramContext = {}, retained?: { displayText: string; diagrams?: unknown }) {
  const retainedText = restoreDiagramMarkers(retained?.displayText || "", retained?.diagrams);
  return oldSolveProjection(streamedText || retainedText, context);
}

export const target = "current-student";
export const student = "x+1; (1,2); 0<x<2";
export const validMarker = '<node-evaluation>{"schemaVersion":1,"source":"ai","verdict":"got_it"}</node-evaluation>';
export const badMarker = '<node-evaluation">{"schemaVersion":1,"source":"ai","verdict":"stuck"}</node-evaluation>';
export const plot = {
  schemaVersion: 1, type: "plot", title: "Compare", alt: "A given line and the student's line.", x: [0, 2], y: [0, 4],
  fns: [{ expr: "x+1", label: "Student line", role: "student" }],
  points: [{ x: 1, y: 2, label: "Point (1, 2)", role: "highlight" }],
};
export const diagram = `<diagram>${JSON.stringify(plot)}</diagram>`;

export type ReplyFixture = {
  name: string;
  raw: string;
  context?: DiagramContext;
  target?: string;
  expected: { text: string; verdict?: string; diagrams?: number; pending?: boolean; title?: string; transcript?: string; hasFigure?: boolean; replyKind?: string };
};
export const fixtures: ReplyFixture[] = [
  { name: "plain formula table and comparisons", raw: "Compare $0<x<2$ and $y>0$.\n\n| x | y |\n| --- | --- |\n| 1 | 2 |", expected: { text: "Compare $0<x<2$ and $y>0$.\n\n| x | y |\n| --- | --- |\n| 1 | 2 |" } },
  { name: "ordinary trailing less-than", raw: "Compare x <", expected: { text: "Compare x <" } },
  { name: "standard request-bound evaluation", raw: `${validMarker}\nCompare $x<2$.`, target, expected: { text: "Compare $x<2$.", verdict: "got_it" } },
  { name: "standard explicitly matching target", raw: validMarker.replace('"source":"ai"', `"source":"ai","targetMessageId":"${target}"`) + "Compare.", target, expected: { text: "Compare.", verdict: "got_it" } },
  { name: "wrong explicit target", raw: validMarker.replace('"source":"ai"', '"source":"ai","targetMessageId":"older-student"') + "Compare.", target, expected: { text: "Compare." } },
  { name: "unbound standard marker", raw: validMarker + "Compare.", expected: { text: "Compare." } },
  { name: "wrong node schema", raw: validMarker.replace('"schemaVersion":1', '"schemaVersion":2') + "Compare.", target, expected: { text: "Compare." } },
  { name: "screenshot extra quote", raw: `${badMarker}\nCompare.`, target, expected: { text: "Compare." } },
  { name: "node whitespace malformed", raw: '< node-evaluation " >{"schemaVersion":1,"source":"ai","verdict":"stuck"}< / node-evaluation >Compare.', target, expected: { text: "Compare." } },
  { name: "bad node JSON", raw: '<node-evaluation>{"schemaVersion":1,"verdict":}</node-evaluation>Compare.', target, expected: { text: "Compare." } },
  { name: "duplicate node blocks", raw: `${validMarker}${validMarker}Compare.`, target, expected: { text: "Compare." } },
  { name: "node missing close", raw: 'Compare.<node-evaluation">{"schemaVersion":1,"source":"ai","verdict":"stu', target, expected: { text: "Compare." } },
  { name: "short node prefix", raw: "Compare.<node-", target, expected: { text: "Compare." } },
  { name: "complete diagram and node", raw: `${validMarker}Before ${diagram} after.`, context: { student }, target, expected: { text: "Before  after.", diagrams: 1, verdict: "got_it" } },
  { name: "diagram forbidden answer label", raw: `Before ${diagram} after.`, context: { student, forbid: ["(1, 2)"] }, expected: { text: "Before  after.", diagrams: 1 } },
  { name: "unsupported student role", raw: `Before ${diagram} after.`, context: { student: "x+2" }, expected: { text: "Before  after.", diagrams: 1 } },
  { name: "diagram open placeholder", raw: 'Before <diagram>{"schemaVersion":1,"type":"plot",', expected: { text: "Before ", pending: true } },
  { name: "diagram short prefix", raw: "Before <diagr", expected: { text: "Before " } },
  { name: "invalid diagram alt", raw: 'Before <diagram>{"schemaVersion":9,"alt":"Use the words instead."}</diagram> after.', expected: { text: "Before  after.", diagrams: 1 } },
  { name: "correct-answer clarification", raw: `${validMarker}Preamble <已正确待确认/> and more.`, target, expected: { text: "", verdict: "got_it", replyKind: "correct_answer_clarification" } },
  { name: "correct-answer discards diagram at final", raw: `${diagram}<已正确待确认/>`, context: { student }, expected: { text: "", replyKind: "correct_answer_clarification" } },
  { name: "trailing generated title", raw: "Compare.\n**Title: Compare the signs**", expected: { text: "Compare.", title: "Compare the signs" } },
  { name: "internal unfinished title", raw: 'Compare.<node-evaluation">{"source":"ai"\nTitle: Never publish', expected: { text: "Compare.", title: "" } },
  { name: "legacy transcript no figure", raw: '<题目原文 图形="无">Solve $x<2$.</题目原文>\nCompare.', expected: { text: "Compare.", transcript: "Solve $x<2$.", hasFigure: false } },
  { name: "legacy transcript with figure", raw: '<题目原文 图形="有">Read the plotted line.</题目原文>\nCompare.', expected: { text: "Compare.", transcript: "Read the plotted line.", hasFigure: true } },
  { name: "legacy transcript conservative figure", raw: "<题目原文>Solve $x<2$.</题目原文>Compare.", expected: { text: "Compare.", transcript: "Solve $x<2$.", hasFigure: true } },
  { name: "legacy transcript truncated", raw: '<题目原文 图形="无">Unfinished question', expected: { text: "", transcript: "", hasFigure: true } },
];
