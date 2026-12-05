import type { ReactNode } from "react";
import type { NotebookStudyMode } from "../../shared/notebookStudy.ts";
import type { HistorySession } from "../history.ts";
import type { AuthFailureCallback, AuthSessionGetter } from "../auth/sessionRequest.ts";
import type { NotebookStudyContextRequest } from "../../shared/notebookStudyContext.ts";
import type { NotebookAuthScope } from "./notebookBoundAuth.ts";

export type NotebookStudySelection = {
  notebookId: string;
  studyMode: NotebookStudyMode;
  sectionId?: string;
  entryIds?: readonly string[];
  cardIds?: readonly string[];
};

export type NotebookStudyRequestContext = NotebookStudyContextRequest;

export type NotebookStudyRequestOptions = NotebookAuthScope & {
  accessToken: string;
  getSession?: AuthSessionGetter;
  onAuthFailure?: AuthFailureCallback;
  signal?: AbortSignal;
};

export type NotebookStudyRouteData = {
  ownerId: string;
  canStudy: boolean;
  requestOptions: NotebookStudyRequestOptions;
  historySessions: HistorySession[];
  onContinue: (session: HistorySession) => void;
  onStart: (selection: NotebookStudySelection, signal?: AbortSignal) => Promise<boolean>;
  onOpenSubscription: () => void;
  onOpenBackup: () => void;
  continuingHistoryId?: string;
  materials?: (notebookId: string) => ReactNode;
};

export type NotebookPageTab = "wrong" | "cards" | "conversations" | "materials";
export type NotebookContentOption = { kind: "wrong" | "card"; id: string; label: string; sectionId?: string | null };

export type NotebookChatView = {
  name: string;
  selection: NotebookStudySelection;
  writable: boolean;
  missing: boolean;
  defaultSubjectKey: string;
  onOpenNotebook: () => void;
  onSelectMode: (mode: NotebookStudyMode) => void;
  onOpenReview: (tab: "wrong" | "cards") => void;
  onSavePractice: (input: NotebookPracticeSaveInput) => Promise<{ entryId: string; notebookName: string } | null>;
};

export type NotebookPracticeSaveInput = { notebookId: string; sessionId: string; messageId: string; problem: string; subjectKey: string };
