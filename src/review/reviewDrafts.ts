import type { CompressedStudyImage } from "../images/imageCompression.ts";
import type { SolveHistorySession } from "../solve/useSolveSession.ts";
import type { ExplainHistorySession, ExplainMessage } from "../explain/useExplainSession.ts";
import type { PreparedExplainContext } from "../explain/explainContext.ts";
import type { ExplainAnnotation, ExplainRevisionRecord } from "../explain/annotationModel.ts";

export type SolveReviewDraft = {
  ownerId: string; entryId: string; subject: string; problem: string; recall: string; input: string;
  images: CompressedStudyImage[]; attachments: CompressedStudyImage[];
  conversation: Record<string, unknown>[]; session: SolveHistorySession | null;
  completed: boolean; wasBusy: boolean;
};
export type ExplainReviewDraft = {
  ownerId: string; context: PreparedExplainContext; problem: string; text: string;
  images: CompressedStudyImage[]; feedback: string; messages: ExplainMessage[];
  session: ExplainHistorySession | null; completed: boolean; wasBusy: boolean;
  annotations: ExplainAnnotation[]; annotationNotice: string; revisionId: string;
  revisions: ExplainRevisionRecord[]; supplement: string; supplementing: boolean; followUp: string;
};
