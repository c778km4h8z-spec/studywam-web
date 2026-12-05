import type { ReviewStorageStatus } from "../../../review/useReviewCheckpoint.ts";
import type { ReviewExplainControlProps } from "../../../review/ReviewExplainControls.tsx";
import useWrongBookActions from "../../../wrongBook/useWrongBookActions.ts";

import useAppNavigation from "../useAppNavigation.ts";
import { SUBJECTS } from "../../../study/subjects.ts";

import UsageBlockedNotice, { type UsageBlockedNoticeProps } from "../../../account/UsageBlockedNotice.tsx";

import VoiceInputButton from "../../../VoiceInputButton.tsx";

import { useEntitlement } from "../../../account/EntitlementProvider.tsx";

import useExplainSession from "../../../explain/useExplainSession.ts";

import MathText from "../../../ui/MathText.tsx";

import type { RouteRuntime } from "../../RouteContent.tsx";

export type ExplainRouteContext = {
  replyQuoteOwnerId?: string;
  reviewStorage?: ReviewStorageStatus;
  reviewControls?: ReviewExplainControlProps;
  subject: string;
  activeSessionMenu: (id: string) => React.ReactNode;
  explain: ReturnType<typeof useExplainSession>;
  allFreeMode: ReturnType<typeof useEntitlement>["allFreeMode"];
  usageCheckError: ReturnType<typeof useEntitlement>["usageCheckError"];
  usageBlocked: ReturnType<typeof useEntitlement>["usageBlocked"];
  entitlement: ReturnType<typeof useEntitlement>["entitlement"];
  handleTabChange: ReturnType<typeof useAppNavigation>["handleTabChange"];
  canUploadImages: ReturnType<typeof useEntitlement>["canUploadImages"];
  maxImagesThisTurn: number;
  CurrentUsageBlockedNotice: React.ComponentType<UsageBlockedNoticeProps>;
  saveExplainToBook?: ReturnType<typeof useWrongBookActions>["saveExplainToBook"];
  saveExplainMissedPoint: ReturnType<typeof useWrongBookActions>["saveExplainMissedPoint"];
};

export function buildExplainRouteProps({
  replyQuoteOwnerId = "",
  reviewStorage,
  reviewControls, subject, activeSessionMenu, explain, allFreeMode, usageCheckError, usageBlocked, entitlement, handleTabChange, canUploadImages, maxImagesThisTurn, CurrentUsageBlockedNotice, saveExplainMissedPoint, saveExplainToBook
}: ExplainRouteContext): RouteRuntime["explain"] {
  return {
    replyQuoteOwnerId,
    reviewStorage,
    reviewControls,
    saveExplainToBook,
    SUBJECTS,
    subject,
    sessionActions: activeSessionMenu(explain.sessionId),
    usageCheckError: allFreeMode ? "" : usageCheckError,
    usageBlocked,
    entitlement,
    handleTabChange,
    explainProblem: explain.problem,
    setExplainProblem: explain.setProblem,
    explainBusy: explain.busy,
    explainThinkingPhase: explain.thinkingPhase,
    explainChunkProgress: explain.chunkProgress,
    canUploadImages,
    explainImages: explain.images,
    maxImagesThisTurn,
    setExplainImages: explain.setImages,
    explainImgError: explain.imgError,
    explainText: explain.text,
    setExplainText: explain.setText,
    explainError: explain.error,
    explainErrorRefunded: explain.errorRefunded,
    explainRetryable: explain.retryable,
    explainFeedback: explain.feedback,
    explainCheckPreview: explain.checkPreview,
    explainMessages: explain.messages,
    sessionId: explain.quoteSessionId,
    feedbackMessageId: explain.feedbackMessageId,
    explainAnnotations: explain.annotations,
    explainAnnotationNotice: explain.annotationNotice,
    explainRevisionHistory: explain.revisionHistory,
    onBeginExplainRevision: explain.beginRevision,
    explainSupplement: explain.supplement,
    setExplainSupplement: explain.setSupplement,
    explainSupplementing: explain.supplementing,
    explainProblemChanged: explain.problemChanged,
    explainBookEntryId: explain.bookEntryId,
    onNewExplainQuestion: async () => { if (await explain.startNewQuestion()) handleTabChange("explain"); },
    explainSessionCompleted: explain.sessionCompleted,
    explainContext: explain.context,
    explainFollowUpInput: explain.followUpInput,
    setExplainFollowUpInput: explain.setFollowUpInput,
    UsageBlockedNotice: CurrentUsageBlockedNotice,
    VoiceInputButton,
    MathText,
    actions: {
      check: explain.checkExplain,
      stop: explain.stop,
      followUp: explain.followUp,
      toggleSessionCompleted: explain.toggleSessionCompleted,
      selectImages: explain.selectImages,
      saveMissedPoint: saveExplainMissedPoint,
    },
  };
}
