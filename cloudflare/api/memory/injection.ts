import type { SupabaseClient } from "@supabase/supabase-js";
import { memoryVisibleToCompanion, renderMemoriesForPrompt, type MemoryCompanionId, type RenderedMemories } from "../../../shared/learningMemory.ts";
import {
  createMemoryService,
  learningMemoryEnabled,
  loadMemoryAccess,
  type MemoryAccess,
  type MemoryStore,
} from "./service.ts";
import type { CloudflareEnv } from "../types.ts";
import { learningMemoryStoreMode, selectMemoryStore } from "./storeSelection.ts";
import { createMemoryToolExecutor, memoryOverflowNote, MEMORY_TOOL_RULES, type MemoryToolSession } from "./tools.ts";

/** §5.1：只有这些模式的默认阶段带记忆；识题、查找错题等不带。 */
export const MEMORY_INJECTION_MODES = Object.freeze(["solve", "explain", "chat"]);

/** 读取记忆最多等这么久；超时这一轮就不带记忆，不拖慢回答。 */
export const MEMORY_INJECTION_TIMEOUT_MS = 1_500;

export function memoryInjectionApplies({ mode, phase }: { mode: string; phase: string }): boolean {
  return phase === "default" && MEMORY_INJECTION_MODES.includes(mode);
}

/** text：追加到系统提示词的记忆与工具说明；contextText：只有记忆、不含工具说明；tools：本轮可用的记忆工具。 */
export type PromptMemories = RenderedMemories & {
  contextText: string;
  /** Fixed instructions, kept separate from student records for prefix caching. text remains compatible. */
  toolRules?: string;
  tools: MemoryToolSession | null;
  /** Memories with the note that more can be found with memory_search, without the write rules (classmates). */
  searchText?: string;
  /** Classmates: search the teacher's records, never write them. */
  searchTools?: MemoryToolSession | null;
  /** 确认采用这次读取后再调用：批量更新被注入记忆的 last_used_at（不等待、失败只记日志）。 */
  markUsed: () => void;
};

export type PromptMemoryLoader = (input: {
  client: SupabaseClient; userId: string; mode: string; phase: string; subject: string;
  companionId?: MemoryCompanionId;
}) => Promise<PromptMemories | null>;

type Dependencies = {
  env: Pick<CloudflareEnv, "LEARNING_MEMORY_ENABLED" | "LEARNING_MEMORY_ALLOWLIST" | "LEARNING_MEMORY_STORE" | "STUDY_DB">;
  store?: (client: SupabaseClient) => MemoryStore;
  access?: (client: SupabaseClient, userId: string) => Promise<MemoryAccess>;
  now?: () => number;
  timeoutMs?: number;
  /** 记忆工具开关，默认开启；关闭时只注入、不带工具。 */
  tools?: boolean;
  log?: (message: string, detail: Record<string, unknown>) => void;
};

/**
 * 回答前读取这位学生的记忆并渲染成提示词片段（§5）。
 * 开关关闭、没有权益（免费或降级）、不适用的模式、没有记忆：返回 null，提示词与原来完全一致。
 * 读取失败或超时同样返回 null：记忆不能导致回答失败。
 */
export function createPromptMemoryLoader({
  env,
  store = (client: SupabaseClient) => selectMemoryStore(env, client),
  access = loadMemoryAccess,
  now = Date.now,
  timeoutMs = MEMORY_INJECTION_TIMEOUT_MS,
  log = (message, detail) => console.warn(message, detail),
  tools: toolsRequested = true,
}: Dependencies): PromptMemoryLoader {
  // While writes are frozen (readonly), the AI's memory tools are skipped for the turn (plan section 3).
  const tools = toolsRequested && learningMemoryStoreMode(env) !== "readonly";
  return async ({ client, userId, mode, phase, subject, companionId }) => {
    if (!memoryInjectionApplies({ mode, phase }) || !learningMemoryEnabled(env, userId)) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const load = (async () => {
        const memoryStore = store(client);
        const service = createMemoryService(memoryStore);
        const [{ limit }, memories] = await Promise.all([access(client, userId), service.list(userId)]);
        // 降级账号：已有内容仍可查看和删除，但 AI 暂时不参考、也不写（§8）。
        if (limit < 1) return null;
        const visibleMemories = memories.filter(memory => memoryVisibleToCompanion(memory, companionId));
        const rendered = renderMemoriesForPrompt(visibleMemories, { subject, overflowNote: memoryOverflowNote(tools) });
        const markUsed = () => {
          if (!rendered.used.length) return;
          void memoryStore.touch(userId, rendered.used, new Date(now()).toISOString())
            .catch(() => log("learning_memory_touch_failed", { userId }));
        };
        // 超出上限（从高套餐降级）时仍带工具：SQL 会拒绝新增，但 AI 可以修改、删除自己记的（§8）。
        const session = tools
          ? createMemoryToolExecutor({ service, userId, limit, ids: rendered.ids, memories: visibleMemories,
            contents: Object.fromEntries(visibleMemories.map((memory) => [memory.id, memory.content])), log })
          : null;
        const searchSession = tools
          ? createMemoryToolExecutor({ service, userId, limit, ids: rendered.ids, memories: visibleMemories, readOnly: true,
            contents: Object.fromEntries(visibleMemories.map((memory) => [memory.id, memory.content])), log })
          : null;
        const text = [rendered.text, session ? MEMORY_TOOL_RULES : ""].filter(Boolean).join("\n\n");
        if (!text && !visibleMemories.length) return null;
        // Without tools the "more records: use memory_search" note would point at a tool the turn does not have.
        const contextText = tools ? renderMemoriesForPrompt(visibleMemories, { subject, overflowNote: memoryOverflowNote(false) }).text : rendered.text;
        return { ...rendered, text, contextText, toolRules: session ? MEMORY_TOOL_RULES : "",
          searchText: rendered.text, tools: session, searchTools: searchSession, markUsed };
      })();
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          log("learning_memory_injection_timeout", { userId });
          resolve(null);
        }, timeoutMs);
      });
      return await Promise.race([load, timeout]);
    } catch (cause) {
      log("learning_memory_injection_failed", { userId, reason: (cause as Error)?.message || "unknown" });
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}
