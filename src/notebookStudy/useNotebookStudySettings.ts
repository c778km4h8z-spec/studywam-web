import { useCallback, useEffect, useRef, useState } from "react";
import { notebookSettingsRequest, type NotebookStudySettingsResult } from "./notebookStudyApi.ts";
import type { NotebookStudyRequestOptions } from "./types.ts";

type SettingsState =
  | { status: "loading" }
  | { status: "error"; message: string; needsSync: boolean }
  | { status: "ready"; result: NotebookStudySettingsResult };

/** No local copy of the brief: settings live outside old notebook payloads. */
export default function useNotebookStudySettings(ownerId: string, notebookId: string, options: NotebookStudyRequestOptions) {
  const [state, setState] = useState<SettingsState>({ status: "loading" });
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const lifecycle = useRef<{ key: string; controller: AbortController } | null>(null);
  const key = `${ownerId}:${notebookId}`;

  const reload = useCallback(async () => {
    lifecycle.current?.controller.abort();
    const run = { key, controller: new AbortController() };
    lifecycle.current = run;
    setState({ status: "loading" });
    try {
      const result = await notebookSettingsRequest({ action: "get", notebookId }, { ...optionsRef.current, signal: run.controller.signal });
      if (lifecycle.current === run) setState({ status: "ready", result });
    } catch (error) {
      if (lifecycle.current === run && !run.controller.signal.aborted) setState({ status: "error", message: (error as Error).message, needsSync: (error as { reason?: string }).reason === "notebook_not_found" });
    }
  }, [key, notebookId]);

  useEffect(() => {
    void reload();
    return () => { lifecycle.current?.controller.abort(); lifecycle.current = null; };
  }, [reload]);

  const save = async (brief: string): Promise<boolean> => {
    const run = lifecycle.current;
    if (!run || run.key !== key || run.controller.signal.aborted) return false;
    const result = await notebookSettingsRequest({ action: "put", notebookId, brief, updatedAt: new Date().toISOString() }, {
      ...optionsRef.current, signal: run.controller.signal,
    });
    if (lifecycle.current !== run || run.controller.signal.aborted) return false;
    setState({ status: "ready", result });
    return true;
  };

  return { state, reload, save };
}
