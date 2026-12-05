import { projectDiagramMessage, restoreDiagramMarkers, restoreLiveDiagramMarkers, type LiveDiagram } from "./diagramMessage.ts";
import { extractDiagram, validateSpec } from "./diagramSpec.ts";
import { parseGeneratedSubject, type GeneratedSubject } from "./generatedSubject.ts";
import { parseGeneratedHistoryTitle } from "./historyTitle.ts";
import { stripNodeEvaluationText } from "./nodeEvaluationText.ts";
import { parseProblemTranscript } from "./problemTranscript.ts";
import { parseSolveReply, type ParsedSolveReply } from "./solveReply.ts";
import { visibleStudyAnswer } from "./studyAnswerText.ts";

export type TeachingReplySnapshot = {
  apiContent: string;
  displayText: string;
  diagrams?: LiveDiagram[];
  /** Only live/stop conversation snapshots: old inline diagrams made the
   * transcript's text-presence UI true even for a diagram-only reply. */
  hasInlineDiagram?: true;
};

export type TeachingReplyResult = TeachingReplySnapshot & {
  replyKind: ParsedSolveReply["replyKind"];
  evaluation?: ParsedSolveReply["evaluation"];
  title: string;
  /** 只在 detectSubject 的回复里可能有值：老师写的「科目：…」行（已从正文去掉）。 */
  subject: GeneratedSubject | null;
  transcript: string;
  hasFigure: boolean;
  /** The legacy empty-answer check runs before diagrams are taken out of text. */
  hasVisibleAnswer: boolean;
};

export type TeachingReplyOptions = {
  student: string;
  forbid?: string[];
  expectedTargetMessageId?: string;
  evaluation: boolean;
  /** 新会话第一轮带了科目指令：回复里的「科目：…」行不显示、从正文取出并作为 subject 返回。其他回复不传。 */
  detectSubject?: true;
  /** Approved 5c strategy: clean text metadata, preserve chat/follow-up cards.
   * Solve deliberately keeps its proven 5b projection. */
  conversationDiagramCompatibility?: true;
  /** A retry keeps its previous structured draft until the first new delta. */
  retained?: { displayText?: unknown; diagrams?: unknown; hasInlineDiagram?: unknown };
};

/**
 * 科目行只认在内部标记之外的：标记（node-evaluation）没收尾时它后面的"科目："行
 * 是标记里的内容，先去掉标记再解析，两边认出的科目一致才算数（和标题行的保护同一思路）。
 */
function takeGeneratedSubject(text: string): { subject: GeneratedSubject | null; text: string } {
  const parsed = parseGeneratedSubject(text);
  if (!parsed.subject) return { subject: null, text };
  if (parseGeneratedSubject(stripNodeEvaluationText(text)).subject !== parsed.subject) return { subject: null, text };
  return parsed;
}

/**
 * Project only deltas already delivered to the UI, preserving its old 40ms
 * boundary. Partial snapshots never acquire a node verdict or a final reply kind.
 */
export function createTeachingReplyProjector(options: TeachingReplyOptions) {
  const context = { student: options.student, forbid: options.forbid };
  const conversation = options.conversationDiagramCompatibility === true && options.evaluation === false;
  const retained = (conversation ? restoreLiveDiagramMarkers : restoreDiagramMarkers)(String(options.retained?.displayText || ""), options.retained?.diagrams);
  let delivered = "";

  const project = (text: string, streaming = false, partial = false): TeachingReplySnapshot => {
    const visible = visibleStudyAnswer(text, streaming, {
      ...(conversation && partial ? { preserveWhitespace: true } : {}),
      ...(options.detectSubject === true ? { hideSubject: true } : {}),
    });
    let projected: TeachingReplySnapshot = projectDiagramMessage(visible, context, streaming);
    if (conversation && partial) {
      let displayText = "";
      const diagrams: LiveDiagram[] = [];
      const retainedCards = !delivered && Array.isArray(options.retained?.diagrams)
        ? options.retained.diagrams.filter(card => card && !card.pending) : [];
      for (const fragment of extractDiagram(visible)) {
        if (fragment.kind === "text") { displayText += fragment.text; continue; }
        if (!fragment.closed) { if (streaming) diagrams.push({ at: displayText.length, pending: true }); continue; }
        const result = validateSpec(fragment.json, context);
        const previous = retainedCards[diagrams.length];
        // A retry restores only a safe failed placeholder, so retain its already
        // validated title separately until the first new provider delta.
        const failedTitle = result.spec?.title || (previous?.rejected === true && previous.at === displayText.length
          && typeof previous.failedTitle === "string" ? previous.failedTitle : undefined);
        if (result.ok && result.spec) diagrams.push({ at: displayText.length, spec: result.spec });
        else diagrams.push({ at: displayText.length, rejected: true, alt: result.alt || "",
          // T4 (2026-10-19): a closed failure is durable even without alt.
          // failedTitle remains live-only so invalid source JSON never persists.
          ...(failedTitle ? { failedTitle } : {}) });
      }
      projected = { apiContent: displayText, displayText, ...(diagrams.length ? { diagrams } : {}),
        ...(visible.includes("<diagram>") || /<d(?:i(?:a(?:g(?:r(?:a(?:m)?)?)?)?)?)?$/.test(visible)
          || (!delivered && options.retained?.hasInlineDiagram === true) ? { hasInlineDiagram: true as const } : {}) };
    }
    const pending = streaming && projected.diagrams?.find(diagram => diagram.pending);
    if (!pending) return projected;
    // Existing DiagramText uses this payload-free token for its drawing placeholder.
    const displayText = `${projected.displayText.slice(0, pending.at)}<diagram>${projected.displayText.slice(pending.at)}`;
    return { ...projected, apiContent: displayText, displayText };
  };

  return {
    push(delta: string): TeachingReplySnapshot {
      delivered += delta;
      return project(delivered || retained, true, true);
    },
    snapshotForStop(): TeachingReplySnapshot {
      return project(delivered || retained, false, true);
    },
    /** A durable image result replaces its visible stream, rather than appending. */
    finish(canonicalText: string = delivered): TeachingReplyResult {
      // 顺序：先取科目行（紧挨标题行之前或最后一行），再取标题，最后才是题目原文与节点标记。
      const taken = options.detectSubject === true ? takeGeneratedSubject(canonicalText) : { subject: null, text: canonicalText };
      const title = parseGeneratedHistoryTitle(taken.text);
      const problem = parseProblemTranscript(title.text);
      const parsed: ParsedSolveReply = options.evaluation
        ? parseSolveReply(problem.text, options.expectedTargetMessageId)
        : { text: problem.text, replyKind: "guidance" };
      return {
        ...project(parsed.text),
        replyKind: parsed.replyKind,
        ...(parsed.evaluation ? { evaluation: parsed.evaluation } : {}),
        title: title.title,
        subject: taken.subject,
        transcript: problem.transcript,
        hasFigure: problem.hasFigure,
        hasVisibleAnswer: Boolean(visibleStudyAnswer(parsed.text, false, options.detectSubject === true ? { hideSubject: true } : undefined).trim()),
      };
    },
  };
}
