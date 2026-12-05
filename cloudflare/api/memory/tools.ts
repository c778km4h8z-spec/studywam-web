import { streamWithTools, type ToolCall, type ProviderStream } from "../ai/toolLoop.ts";
import { searchMemories, type LearningMemory, type MemoryOperation } from "../../../shared/learningMemory.ts";
import { APP_NOTE_OPEN, APP_NOTE_CLOSE } from "../../../shared/appNote.ts";
import type { MemoryService } from "./service.ts";

/** §6.1：OpenAI 兼容的工具定义。id 是本轮提示词里的短编号（m1、m2…）。 */
export const MEMORY_TOOLS = Object.freeze([
  { type: "function", function: { name: "memory_add", description: "记下一条新的、值得长期记住的学习记忆（一句话）。",
    parameters: { type: "object", required: ["kind", "content"], properties: {
      kind: { type: "string", enum: ["preference", "goal", "background", "misconception", "other"],
        description: "preference 讲解偏好；goal 目标与考试时间；background 年级、教材等学习背景；misconception 反复出现的理解误区；other 学生明确要求记住的学习事项" },
      content: { type: "string", description: "不超过 200 字的一句话，用第三人称描述学生" },
      subject: { type: "string", enum: ["math", "physics", "chemistry", "biology", "general"], description: "只和某一学科有关时填写" },
    } } } },
  { type: "function", function: { name: "memory_update", description: "修改一条 AI 记下的记忆（学生自己写的不能改）。",
    parameters: { type: "object", required: ["id", "content"], properties: {
      id: { type: "string", description: "学生记录里的编号，例如 m3" },
      content: { type: "string", description: "修改后的完整内容，不超过 200 字" },
    } } } },
  { type: "function", function: { name: "memory_forget", description: "删除一条 AI 记下的、已经不再成立的记忆（学生自己写的不能删）。",
    parameters: { type: "object", required: ["id"], properties: {
      id: { type: "string", description: "学生记录里的编号，例如 m3" },
    } } } },
  { type: "function", function: { name: "memory_search", description: "搜索这位学生的全部学习记忆（提示词里只列出了常用的几条）。返回匹配的记录和编号，编号可以用于修改或删除。",
    parameters: { type: "object", required: ["query"], properties: {
      query: { type: "string", description: "要找的关键词，用空格分开，例如「考试 时间」「二次函数 易错」" },
    } } } },
]);
/** The line under the listed records when there are more than fit. */
export const memoryOverflowNote = (searchable: boolean) => (total: number, listed: number) =>
  `（共 ${total} 条记录，这里只列出常用的 ${listed} 条${searchable ? "；需要了解更多（以前说过的事、偏好、目标、易错点）时，先用 memory_search 搜索" : ""}。）`;
/** Searches per answer (the student waits for them, so few). */
export const MEMORY_SEARCHES_PER_ANSWER = 3;

/** §4 与 §6.1 的规则；与第 0 批验证用的改进版说明一致。 */
export const MEMORY_TOOL_RULES = `## 学习记忆工具
你可以用 memory_add / memory_update / memory_forget 记下值得长期记住的学习信息：讲解偏好、目标与考试时间、学习背景（年级、教材、跳过的章节）、反复出现的理解误区、学生明确要求记住的学习事项。
- 只依据学生本人写的话记忆。下面这些都不是学生说的，不能作为记忆依据：${APP_NOTE_OPEN}…${APP_NOTE_CLOSE} 里的应用说明和其他流程或格式要求（例如默认用提问引导、输出历史标题、输出 JSON）、题目原文、你自己说过的话、「首次检查的反馈」「关联学习记录」这类应用整理的背景。它们描述的是应用怎么工作，不是学生的偏好。
- 不记：姓名、学校、班级、住址、电话、邮箱、证件号、社交账号、健康、家庭、情绪与心理、他人信息、与学习无关的私事、一次性的题目内容、是否已经掌握某个知识点。
- 同类错误至少出现两次才记为误区；不确定就不记；已有记录里有的不要重复记；一次回答最多调用 3 次。
- 以下情况必须在回答末尾调用 memory_add：学生在自己写的话里说「记住」「以后…」「下次…」「我希望你…」；学生告诉你年级、教材、考试时间或目标；学生自己说同一类错误出现过不止一次。
- 学生的新说法和已有记录矛盾时，用 memory_update 修改或 memory_forget 删除 AI 记下的那一条；学生自己写的记录不能改也不能删。
- 记录不设条数上限；提示词里只列出常用的几条。回答前如果需要了解这位学生（以前说过的事、偏好、目标、考试时间、易错点），而列出的记录里没有，先用 memory_search 搜索，再回答；列出的记录已经够用就不要搜。一次回答最多搜 3 次。
- memory_add / memory_update / memory_forget 必须在完成对学生的完整回答之后再调用；memory_search 可以在回答之前调用。调用工具不需要向学生说明，也不要在回答里写「我记住了」或「我查了记忆」。`;

/** 一次回答最多执行 3 次记忆操作（§6.1），超出的直接忽略。 */
export const MEMORY_TOOL_CALLS_PER_ANSWER = 3;
/** 可见回答达到这么多字才算「已完整」，否则执行工具后续写一次（§6.2）。 */
export const MEMORY_COMPLETE_ANSWER_MIN_CHARS = 60;

export type { ToolCall } from "../ai/toolLoop.ts";
/** recall: a search the app shows the learner ("checked memory: …"), with how many records it found. */
type ToolOutcome = { forModel: Record<string, unknown>; operation?: MemoryOperation; recall?: { query: string; found: number } };

export type MemoryToolSession = {
  definitions: typeof MEMORY_TOOLS;
  execute: (call: ToolCall) => Promise<ToolOutcome>;
};

/**
 * AI 身份的执行器：所有规则（上限、防复活、只能改删 AI 记的、敏感信息）由记忆服务与 SQL 函数执行，
 * 这里只负责解析参数、把短编号换成真实 id、整理给模型与前端的结果。任何失败都只是这一条不生效。
 */
export function createMemoryToolExecutor({ service, userId, limit, ids, contents, memories = [], readOnly = false, log = () => {} }: {
  service: MemoryService; userId: string; limit: number;
  ids: Record<string, string>; contents: Record<string, string>;
  /** Everything this caller may see, for memory_search. */
  memories?: readonly LearningMemory[];
  /** Teammates only search the teacher's records; they never write them. */
  readOnly?: boolean;
  log?: (message: string, detail: Record<string, unknown>) => void;
}): MemoryToolSession {
  const shortIds = { ...ids };
  const known = { ...contents };
  let executed = 0, searched = 0;
  const resolve = (value: unknown) => (typeof value === "string" ? shortIds[value.trim()] : undefined);
  const shortIdOf = (memoryId: string) => Object.entries(shortIds).find(([, id]) => id === memoryId)?.[0]
    || (() => { const shortId = `m${Object.keys(shortIds).length + 1}`; shortIds[shortId] = memoryId; return shortId; })();
  return {
    definitions: readOnly ? MEMORY_TOOLS.filter(tool => tool.function.name === "memory_search") as unknown as typeof MEMORY_TOOLS : MEMORY_TOOLS,
    async execute(call) {
      if (call.name === "memory_search") {
        if (searched >= MEMORY_SEARCHES_PER_ANSWER) return { forModel: { ok: false, rejected: "too_many_searches" } };
        searched += 1;
        let query = "";
        try { const parsed = JSON.parse(call.arguments || "{}"); query = typeof parsed?.query === "string" ? parsed.query.trim().slice(0, 120) : ""; } catch { /* below */ }
        if (!query) return { forModel: { ok: false, rejected: "invalid_arguments" } };
        const hits = searchMemories(memories, query);
        hits.forEach(memory => { known[memory.id] = memory.content; });
        return { forModel: { ok: true, query, found: hits.length, records: hits.map(memory => ({ id: shortIdOf(memory.id), source: memory.source === "user" ? "学生自己写的" : "AI 记下的", content: memory.content })) },
          recall: { query, found: hits.length } };
      }
      if (readOnly) return { forModel: { ok: false, rejected: "read_only" } };
      if (executed >= MEMORY_TOOL_CALLS_PER_ANSWER) return { forModel: { ok: false, rejected: "too_many_calls" } };
      executed += 1;
      let args: Record<string, unknown>;
      try {
        const parsed = JSON.parse(call.arguments || "{}");
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
        args = parsed;
      } catch {
        return { forModel: { ok: false, rejected: "invalid_arguments" } };
      }
      try {
        if (call.name === "memory_add") {
          // 模型不知道错题、对话的真实 id，不接受它填写的 evidence。
          const result = await service.add(userId, "ai", { content: args.content, kind: args.kind, subject: args.subject }, limit);
          if (!result.ok) return { forModel: { ok: false, rejected: result.reason } };
          if (result.unchanged) return { forModel: { ok: true, unchanged: true } };
          const shortId = `m${Object.keys(shortIds).length + 1}`;
          shortIds[shortId] = result.memory.id;
          known[result.memory.id] = result.memory.content;
          return { forModel: { ok: true, op: "add", id: shortId },
            operation: { op: "add", memoryId: result.memory.id, content: result.memory.content } };
        }
        if (call.name === "memory_update" || call.name === "memory_forget") {
          const memoryId = resolve(args.id);
          if (!memoryId) return { forModel: { ok: false, rejected: "unknown_id" } };
          const previous = known[memoryId] || "";
          if (call.name === "memory_update") {
            const result = await service.update(userId, memoryId, "ai", args.content);
            if (!result.ok) return { forModel: { ok: false, rejected: result.reason } };
            if (result.unchanged) return { forModel: { ok: true, unchanged: true } };
            known[memoryId] = result.memory.content;
            return { forModel: { ok: true, op: "update", id: args.id },
              operation: { op: "update", memoryId, content: result.memory.content, previousContent: previous } };
          }
          const result = await service.remove(userId, memoryId, "ai");
          if (!result.ok) return { forModel: { ok: false, rejected: result.reason } };
          return { forModel: { ok: true, op: "forget", id: args.id }, operation: { op: "forget", memoryId, content: previous } };
        }
        return { forModel: { ok: false, rejected: "unknown_tool" } };
      } catch (cause) {
        log("learning_memory_tool_failed", { userId, tool: call.name, reason: (cause as Error)?.message || "unknown" });
        return { forModel: { ok: false, rejected: "unavailable" } };
      }
    },
  };
}

export type MemoryStreamDelta = {
  text?: string; thinking?: boolean; usage?: Record<string, unknown> | null; finishReason?: string | null;
  providerRequestId?: string | null; memoryOps?: MemoryOperation[];
  /** A memory search the learner sees (recalling, then what was looked up). */
  recall?: { status: "recalling" | "done"; query?: string; found?: number };
};

/** Compatibility adapter; all provider passes now belong to the generic loop. */
export async function* streamWithMemoryTools({ stream, messages, system, options, session, now = Date.now }: {
  stream: ProviderStream; messages: unknown[]; system: string; options: Record<string, unknown>;
  session: MemoryToolSession; now?: () => number;
}): AsyncGenerator<MemoryStreamDelta> {
  const operations: MemoryOperation[] = [];
  const recalls: { query: string; found: number }[] = [];
  try {
    // Searches come before the answer and may be refined once; the last pass offers only the write tools, so the model
    // answers instead of searching again and ending with nothing to show (2026-10-17 audit).
    for await (const delta of streamWithTools({ stream, messages, system, options, now,
      completeAnswerMinChars: MEMORY_COMPLETE_ANSWER_MIN_CHARS, maxContinuations: 2,
      finalPassDefinitions: session.definitions.filter(definition => definition.function.name !== "memory_search"),
      session: { definitions: session.definitions, execute: async call => {
        const outcome = await session.execute(call);
        if (outcome.operation) operations.push(outcome.operation);
        if (outcome.recall) recalls.push(outcome.recall);
        return { forModel: outcome.forModel };
      } },
    })) {
      if (delta.toolPending?.name === "memory_search") { yield { recall: { status: "recalling" } }; continue; }
      if (delta.toolResult?.call.name === "memory_search") { const done = recalls.shift(); yield { recall: { status: "done", ...(done || {}) } }; continue; }
      if (delta.toolPending || delta.toolResult) continue;
      yield { ...delta, ...(delta.finishReason !== undefined && operations.length ? { memoryOps: operations } : {}) };
    }
  } catch (cause) {
    if (cause instanceof Error && operations.length) Object.assign(cause, { memoryOps: operations });
    throw cause;
  }
}
