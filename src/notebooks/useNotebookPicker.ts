import { useCallback, useEffect, useRef, useState } from "react";
import type { Notebook } from "./notebookModel.ts";

export type NotebookPickerRequest = {
  subjectKey: string;
  subjectName: string;
  preferredNotebookId?: string;
  initialReason?: string;
  reuseKey?: string;
  includeReason?: boolean;
};

export type NotebookPickerChoice = {
  notebookId: string;
  notebookName: string;
  sectionId: string | null;
  reason: string;
};

export function defaultNotebookForPicker(
  notebooks: readonly Notebook[],
  request: NotebookPickerRequest,
  lastNotebookId: string | null,
): Notebook | null {
  const preferred = notebooks.find((book) => book.id === request.preferredNotebookId);
  if (preferred) return preferred;
  const last = notebooks.find((book) => book.id === lastNotebookId);
  if (last) return last;
  return notebooks.find((book) => book.name === request.subjectName)
    || notebooks.slice().sort((a, b) => a.sortOrder - b.sortOrder)[0]
    || null;
}

export default function useNotebookPicker({
  notebooks,
  lastNotebookId,
  persistLastNotebook,
}: {
  notebooks: Notebook[];
  lastNotebookId: string | null;
  persistLastNotebook: (notebookId: string | null) => boolean;
}) {
  const [requestState, setRequestState] = useState<NotebookPickerRequest | null>(null);
  const [notice, setNotice] = useState<NotebookPickerChoice | null>(null);
  const resolverRef = useRef<((choice: NotebookPickerChoice | null) => void) | null>(null);
  const promiseRef = useRef<Promise<NotebookPickerChoice | null> | null>(null);
  const reusedChoicesRef = useRef(new Map<string, NotebookPickerChoice>());

  const request = useCallback((nextRequest: NotebookPickerRequest) => {
    if (nextRequest.reuseKey) {
      const reused = reusedChoicesRef.current.get(nextRequest.reuseKey);
      if (reused && notebooks.some((book) => book.id === reused.notebookId)) {
        return Promise.resolve(reused);
      }
    }
    if (promiseRef.current) return promiseRef.current;
    setRequestState(nextRequest);
    const pending = new Promise<NotebookPickerChoice | null>((resolve) => {
      resolverRef.current = resolve;
    });
    promiseRef.current = pending;
    return pending;
  }, [notebooks]);

  const settle = useCallback((choice: NotebookPickerChoice | null) => {
    const activeRequest = requestState;
    if (choice && activeRequest?.reuseKey) {
      reusedChoicesRef.current.set(activeRequest.reuseKey, choice);
    }
    resolverRef.current?.(choice);
    resolverRef.current = null;
    promiseRef.current = null;
    setRequestState(null);
  }, [requestState]);

  const markSaved = useCallback((choice: NotebookPickerChoice) => {
    persistLastNotebook(choice.notebookId);
    setNotice(choice);
  }, [persistLastNotebook]);

  const clearReuse = useCallback((reuseKey: string) => {
    reusedChoicesRef.current.delete(reuseKey);
  }, []);

  useEffect(() => () => {
    resolverRef.current?.(null);
    resolverRef.current = null;
    promiseRef.current = null;
  }, []);

  return {
    requestState,
    request,
    confirm: (choice: NotebookPickerChoice) => settle(choice),
    cancel: () => settle(null),
    markSaved,
    clearReuse,
    notice,
    dismissNotice: () => setNotice(null),
    lastNotebook: notebooks.find((book) => book.id === lastNotebookId) || null,
  };
}
