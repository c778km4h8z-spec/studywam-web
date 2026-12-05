import { useCallback, useEffect, useRef, useState } from "react";
import { featureRequest, type RequestOptions } from "../community/request.ts";
import type { LearningMemory, MemoryCompanionId, MemorySubject } from "../../shared/learningMemory.ts";
import { communityCopy } from "../copy/community.ts";

export type MemoryState =
  | { status: "loading" }
  | { status: "disabled" }
  | { status: "error"; message: string }
  | { status: "ready"; memories: LearningMemory[]; limit: number; writable: boolean };

/** The server's tidy call may run up to 60 s; waiting less would report a failure while the import still completes and is billed. */
const MEMORY_IMPORT_CLIENT_TIMEOUT_MS = 90_000;

export type MemoryImportCounts = { imported: number; skipped: { duplicate: number; notLearning: number; overLimit: number; personal: number } };

type RequestError = Error & { reason?: string; status?: number };

/** 读写 /api/memory。开关关闭（memory_disabled）时进入 disabled，页面与入口都不显示功能。 */
export default function useLearningMemories(options: RequestOptions | null) {
  const [state, setState] = useState<MemoryState>({ status: "loading" });
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const generation = useRef(0);

  const request = useCallback(async (payload: Record<string, unknown>, timeoutMs?: number) => {
    const current = optionsRef.current;
    if (!current?.accessToken) throw new Error(communityCopy.signInFirst);
    return featureRequest("memory", payload, timeoutMs ? { ...current, timeoutMs } : current);
  }, []);

  const reload = useCallback(async () => {
    const run = ++generation.current;
    if (!optionsRef.current?.accessToken) return;
    setState((previous) => previous.status === "ready" ? previous : { status: "loading" });
    try {
      const data = await request({ action: "list" });
      if (run !== generation.current) return;
      setState({ status: "ready", memories: data.memories || [], limit: Number(data.limit) || 0, writable: data.writable === true });
    } catch (cause) {
      if (run !== generation.current) return;
      const error = cause as RequestError;
      setState(error.reason === "memory_disabled" ? { status: "disabled" } : { status: "error", message: error.message });
    }
  }, [request]);

  useEffect(() => { void reload(); }, [reload, options?.accessToken]);

  /** 每个修改操作成功后重新读取列表，保证与服务端一致；失败时把错误原样交给调用方显示。 */
  const mutate = useCallback(async (payload: Record<string, unknown>, timeoutMs?: number) => {
    const data = await request(payload, timeoutMs);
    await reload();
    return data;
  }, [reload, request]);

  return {
    state,
    reload,
    add: (content: string, subject: MemorySubject | null) => mutate({ action: "add", content, subject, kind: "other" }),
    /** Remember the learner's exact words, quoted from one conversation message. */
    addQuoted: (words: string, source: { sessionId: string; messageId: string; companionId?: MemoryCompanionId }) => mutate({
      action: "add", kind: "other", content: words,
      evidence: [{ type: "conversation", id: source.sessionId, messageId: source.messageId, quote: words,
        ...(source.companionId ? { companionId: source.companionId } : {}) }],
    }),
    update: (id: string, content: string) => mutate({ action: "update", id, content }),
    remove: (id: string) => mutate({ action: "delete", id }),
    clearAll: () => mutate({ action: "clearAll" }),
    /** Tidy text pasted from another AI into memories; the server answers with counts only. */
    importFromAi: async (text: string): Promise<MemoryImportCounts> => {
      const data = await mutate({ action: "import", text }, MEMORY_IMPORT_CLIENT_TIMEOUT_MS);
      const skipped = (data.skipped || {}) as Partial<MemoryImportCounts["skipped"]>;
      return { imported: Number(data.imported) || 0, skipped: { duplicate: Number(skipped.duplicate) || 0, notLearning: Number(skipped.notLearning) || 0,
        overLimit: Number(skipped.overLimit) || 0, personal: Number(skipped.personal) || 0 } };
    },
  };
}
