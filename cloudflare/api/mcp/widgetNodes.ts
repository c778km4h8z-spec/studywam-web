import type { ConversationDocument } from '../../../shared/conversationCloud.ts';
import { learningText } from '../../../shared/learningStateSummary.ts';
import type { NodeWidgetData } from '../../../shared/mcpWidgets.ts';
import { turnsFromMessages, type TranscriptMode } from '../../../src/ui/workingLineModel.ts';

const MAX_PAGE_SIZE = 50;
const MAX_LABEL_LENGTH = 240;
const MAX_NODE_ID_LENGTH = 300;

/** Read-only projection of a canonical P4 document, with website evidence rules. */
export function projectWidgetNodes(document: ConversationDocument, offset: number, limit = 20): Pick<NodeWidgetData, 'nodes' | 'nextOffset'> {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    throw new Error('invalid_node_pagination');
  }
  const messages = document.session.messages;
  // A model-submitted transcript is not verified student/teacher evidence. The
  // marker is a reason to distrust content, never an authorization credential.
  const unverified = new Set(messages.filter(message => message.submission !== undefined).map(message => message.id));
  const trustedMessages = messages.map(message => {
    if (message.submission !== undefined) {
      const { evaluation: _evaluation, nodeAnnotation: _annotation, generationStatus: _generation, ...rest } = message;
      return rest;
    }
    if (unverified.has(message.evaluation?.targetMessageId)) {
      const { evaluation: _evaluation, ...rest } = message;
      return rest;
    }
    return message;
  });
  const mode: TranscriptMode = document.session.historyType === 'chat' || document.session.historyType === 'explain'
    ? document.session.historyType : 'solve';
  const turns = turnsFromMessages(trustedMessages, mode).filter(turn => !turn.opener);
  const nodes = turns.slice(offset, offset + limit).map((turn, index) => ({
    id: turn.id.length <= MAX_NODE_ID_LENGTH ? turn.id : `bounded-node:${offset + index}`,
    label: learningText(turn.nodeAnnotation?.comment || turn.evaluation?.stuckPoint || turn.student?.text || turn.assistant?.text, MAX_LABEL_LENGTH),
    // lastStoppedAt and missing feedback can mean an ordinary student pause.
    // Only a stored, non-model-submitted incomplete assistant proves a break.
    state: turn.assistant?.generationStatus === 'incomplete' ? 'break' as const : turn.state,
  }));
  return { nodes, nextOffset: offset + limit < turns.length ? offset + limit : null };
}
