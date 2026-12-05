import useAppNavigation from "../useAppNavigation.ts";

import type { StudyDataRuntime } from "../../../study/runtimeTypes.ts";

import UsageBlockedNotice, { type UsageBlockedNoticeProps } from "../../../account/UsageBlockedNotice.tsx";

import VoiceInputButton from "../../../VoiceInputButton.tsx";

import { useEntitlement } from "../../../account/EntitlementProvider.tsx";

import { useTimeTheme } from "../../../theme.ts";

import useChatThread from "../../../chat/useChatThread.ts";
import useChatImagePicker from "../../../chat/useChatImagePicker.ts";

import MathText from "../../../ui/MathText.tsx";

import type { RouteRuntime } from "../../RouteContent.tsx";
import type { NotebookChatView } from "../../../notebookStudy/types.ts";

export type ChatRouteContext = {
  replyQuoteOwnerId?: string;
  theme: ReturnType<typeof useTimeTheme>;
  chatGreeting: string;
  chatThread: ReturnType<typeof useChatThread>;
  activeSessionMenu: (id: string) => React.ReactNode;
  localStorageError: StudyDataRuntime["localStorageError"];
  allFreeMode: ReturnType<typeof useEntitlement>["allFreeMode"];
  usageCheckError: ReturnType<typeof useEntitlement>["usageCheckError"];
  usageBlocked: ReturnType<typeof useEntitlement>["usageBlocked"];
  canUploadImages: ReturnType<typeof useEntitlement>["canUploadImages"];
  maxImagesThisTurn: number;
  chatImagePicker: ReturnType<typeof useChatImagePicker>;
  entitlement: ReturnType<typeof useEntitlement>["entitlement"];
  CurrentUsageBlockedNotice: React.ComponentType<UsageBlockedNoticeProps>;
  handleTabChange: ReturnType<typeof useAppNavigation>["handleTabChange"];
  hasFeature: ReturnType<typeof useEntitlement>["hasFeature"];
  onStartReview?: () => void;
  notebookStudy?: NotebookChatView;
};

export function buildChatRouteProps({
  replyQuoteOwnerId = "",
  theme, chatGreeting, chatThread, activeSessionMenu, localStorageError, allFreeMode, usageCheckError, usageBlocked, canUploadImages, maxImagesThisTurn, chatImagePicker, entitlement, CurrentUsageBlockedNotice, handleTabChange, hasFeature, onStartReview, notebookStudy
}: ChatRouteContext): RouteRuntime["chat"] {
  return {
    replyQuoteOwnerId,
    theme,
    greeting: chatGreeting,
    thread: chatThread,
    ...(notebookStudy ? { notebookStudy } : {}),
    sessionActions: activeSessionMenu(chatThread.sessionId),
    localStorageError,
    usageCheckError: allFreeMode ? "" : usageCheckError,
    usageBlocked,
    canUploadImages,
    maxImagesThisTurn,
    imageBusy: chatImagePicker.busy,
    imageError: chatImagePicker.error,
    MathText,
    VoiceInputButton,
    entitlement,
    UsageBlockedNotice: CurrentUsageBlockedNotice,
    handleTabChange,
    hasFeature,
    onStartReview,
    actions: {
      openSubscription: () => handleTabChange("subscription"),
      selectImages: chatImagePicker.selectImages,
      removeImage: chatImagePicker.removeImage,
    },
  };
}
