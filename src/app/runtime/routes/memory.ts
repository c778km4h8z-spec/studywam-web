import type { StudyDataRuntime } from "../../../study/runtimeTypes.ts";

import { useNotebookNavigator, useTabNavigator } from "../../routeGuards.tsx";

import type { RouteRuntime } from "../../RouteContent.tsx";

export type MemoryRouteContext = {
  navigateToTab: ReturnType<typeof useTabNavigator>;
  entries: StudyDataRuntime["entries"];
  setSubjectViewAll: React.Dispatch<React.SetStateAction<boolean>>;
  setWrongBookFocusEntryId: React.Dispatch<React.SetStateAction<string>>;
  navigateToNotebook: ReturnType<typeof useNotebookNavigator>;
  setHistoryFocusSessionId: React.Dispatch<React.SetStateAction<string>>;
};

export function buildMemoryRouteProps({
  navigateToTab, entries, setSubjectViewAll, setWrongBookFocusEntryId, navigateToNotebook, setHistoryFocusSessionId
}: MemoryRouteContext): RouteRuntime["memory"] {
  return {
    onBack: () => navigateToTab("mine"),
    onOpenSubscription: () => navigateToTab("subscription"),
    onOpenEntry: (entryId: string) => {
      const entry = entries.find((item) => item.id === entryId);
      setSubjectViewAll(true);
      setWrongBookFocusEntryId(entryId);
      navigateToNotebook({ notebookId: String(entry?.notebookId || "pending"), focus: entryId });
    },
    onOpenConversation: (sessionId: string) => {
      setHistoryFocusSessionId(sessionId);
      navigateToTab("history");
    },
  };
}
