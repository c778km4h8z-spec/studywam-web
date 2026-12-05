import { projectDiagramMessage, restoreDiagramMarkers } from "../shared/diagramMessage.ts";
import type { DiagramContext } from "../shared/diagramSpec.ts";
import { stripNodeEvaluationContent, stripNodeEvaluationText } from "../shared/nodeEvaluationText.ts";
import { visibleStudyAnswer } from "../shared/studyAnswerText.ts";
import { parseGeneratedHistoryTitle } from "../src/history.ts";

/** Frozen before 5c edits at 592afc67b9b38aef440b77922037b6ef9b1e098f.
 * This is the old chat / explain-follow-up composition, including raw diagrams
 * during delivery. Never import teachingReply here or change this oracle to
 * accommodate a new implementation. DiagramText determines actual visibility.
 */
export function oldConversationLive(raw: string) {
  const displayText = stripNodeEvaluationText(raw, true);
  return { apiContent: displayText, displayText };
}

export function oldConversationStop(raw: string, retainedText = "") {
  const displayText = stripNodeEvaluationText(raw || retainedText);
  return { apiContent: displayText, displayText };
}

export function oldChatFinal(raw: string, context: DiagramContext) {
  const parsed = parseGeneratedHistoryTitle(raw);
  return { ...oldProjectDiagramMessage(visibleStudyAnswer(parsed.text), context), title: parsed.title };
}

export function oldExplainFollowUpFinal(raw: string, context: DiagramContext) {
  return oldProjectDiagramMessage(visibleStudyAnswer(raw), context);
}

// Frozen pre-T4 behavior: closed rejected diagrams without alt disappeared.
// Keep that old projection explicit while the shared projector preserves them.
function oldProjectDiagramMessage(text: string, context: DiagramContext) {
  const projected = projectDiagramMessage(text, context);
  const diagrams = projected.diagrams?.filter(card => !(card.rejected === true && card.alt === ""));
  return { apiContent: projected.apiContent, displayText: projected.displayText,
    ...(diagrams?.length ? { diagrams } : {}) };
}

export function oldChatRequestContent(message: { role: string; apiContent: unknown; diagrams?: unknown }) {
  if (message.role !== "assistant") return message.apiContent;
  return stripNodeEvaluationContent(typeof message.apiContent === "string"
    ? restoreDiagramMarkers(message.apiContent, message.diagrams)
    : message.apiContent);
}

export const legacyStudent = "Compare x+1; (1,2); 0<x<2";
export const legacyValidNode = '<node-evaluation>{"schemaVersion":1,"source":"ai","verdict":"got_it"}</node-evaluation>';
export const legacyBadNode = '<node-evaluation">{"schemaVersion":1,"source":"ai","verdict":"stuck"}</node-evaluation>';
export const legacyPlot = {
  schemaVersion: 1, type: "plot", title: "Compare", alt: "The student's line and point.", x: [0, 2], y: [0, 4],
  fns: [{ expr: "x+1", label: "Student line", role: "student" }],
  points: [{ x: 1, y: 2, label: "Point (1, 2)", role: "highlight" }],
};
export const legacyDiagram = `<diagram>${JSON.stringify(legacyPlot)}</diagram>`;

export type ConversationFixture = {
  name: string;
  raw: string;
  finalText: string;
  diagrams?: number;
  title?: string;
  /** A demonstrated difference, requiring a user decision before 5c wiring. */
  decision?: "title" | "transcript" | "correct-marker" | "bad-diagram" | "whitespace";
};

export const conversationFixtures: ConversationFixture[] = [
  { name: "ordinary comparison formula and table", raw: "Compare $0<x<2$ and $y>0$.\n\n| x | y |\n| --- | --- |\n| 1 | 2 |", finalText: "Compare $0<x<2$ and $y>0$.\n\n| x | y |\n| --- | --- |\n| 1 | 2 |" },
  { name: "ordinary trailing less-than", raw: "Compare x <", finalText: "Compare x <" },
  { name: "ordinary trailing whitespace", raw: "a ", finalText: "a", decision: "whitespace" },
  { name: "valid node is hidden without judgment", raw: `${legacyValidNode}Compare.`, finalText: "Compare." },
  { name: "screenshot extra quote", raw: `${legacyBadNode}\nCompare.`, finalText: "Compare." },
  { name: "node tag extra whitespace", raw: '< node-evaluation " >{"schemaVersion":1,"source":"ai","verdict":"stuck"}< / node-evaluation >Compare.', finalText: "Compare." },
  { name: "node bad JSON", raw: '<node-evaluation>{"schemaVersion":1,"verdict":}</node-evaluation>Compare.', finalText: "Compare." },
  { name: "node duplicate", raw: `${legacyValidNode}${legacyValidNode}Compare.`, finalText: "Compare." },
  { name: "node nested", raw: `<node-evaluation>${legacyValidNode}</node-evaluation>Compare.`, finalText: "Compare." },
  { name: "node truncated", raw: 'Compare.<node-evaluation">{"schemaVersion":1,"source":"ai","verdict":"stu', finalText: "Compare." },
  { name: "node short prefix", raw: "Compare.<node-", finalText: "Compare." },
  { name: "complete diagram with hidden malformed node", raw: `${legacyBadNode}Before ${legacyDiagram} after.`, finalText: "Before  after.", diagrams: 1 },
  { name: "diagram open pending", raw: 'Before <diagram>{"schemaVersion":1,"type":"plot",', finalText: "Before " },
  { name: "diagram short prefix", raw: "Before <diagr", finalText: "Before " },
  { name: "invalid diagram with description", raw: 'Before <diagram>{"schemaVersion":9,"alt":"Use the explanation."}</diagram> after.', finalText: "Before  after.", diagrams: 1 },
  { name: "closed invalid diagram without description", raw: "<diagram>{}</diagram>", finalText: "", decision: "bad-diagram" },
  { name: "generated title", raw: "Title:x", finalText: "", title: "x", decision: "title" },
  { name: "legacy transcript", raw: "<题目原文>x</题目原文>y", finalText: "y", decision: "transcript" },
  { name: "correct-answer marker", raw: "<已正确待确认/>", finalText: "这道题你看起来做对了，是还有哪里想知道/不确定的吗？", decision: "correct-marker" },
];
