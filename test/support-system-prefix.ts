import assert from "node:assert/strict";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";
import { createPromptMemoryLoader, type PromptMemories } from "../cloudflare/api/memory/injection.ts";
import type { MemoryStore } from "../cloudflare/api/memory/service.ts";
import { createNotebookStudyContextLoader } from "../cloudflare/api/notebookStudy/context.ts";
import { LOCALE_HEADER } from "../shared/i18n.ts";

/** Answer turns end their system prompt with a clock line (F16 S1). The fixture pins the clock: 13:10 UTC is 21:10 in Asia/Shanghai. */
export const PREFIX_FIXTURE_NOW = Date.parse("2026-10-23T13:10:00Z");
export const PREFIX_CLOCK_LINE = "Now: Friday 2026-10-23, around 21:00 (Asia/Shanghai).";

export const PREFIX_SCENARIOS = ["solve", "explain", "chat", "classmate", "teacher"] as const;
export type PrefixScenario = typeof PREFIX_SCENARIOS[number];
export type PrefixFixtureOptions = {
  scenario: PrefixScenario;
  memory?: string | null;
  notebook?: string;
  diagrams?: boolean;
  search?: boolean;
  memoryTools?: boolean;
  locale?: "zh" | "en";
  phase?: "default" | "question_extraction";
  variant?: 0 | 1;
};
export type PrefixProviderRequest = {
  model: string;
  messages: Array<{ role: string; content: string }>;
  tools?: Array<{ function: { name: string } }>;
  max_tokens: number;
  stream?: boolean;
};

/** Exercises the real answer boundary and memory/notebook rendering; every I/O is synthetic. */
export async function capturePrefixFixture(options: PrefixFixtureOptions) {
  const { scenario, memory = "MEMORY-A: use a concrete example first", diagrams = true,
    search = true, memoryTools = true, locale = "en", variant = 0 } = options;
  const requests: PrefixProviderRequest[] = [];
  let loadedMemory: PromptMemories | null = null;
  const store = {
    listActive: async () => memory === null ? [] : [{ id: "memory-fixture", source: "user", kind: "preference",
      subject: null, content: memory, evidence: [], status: "active", created_at: "2026-10-18T00:00:00Z",
      updated_at: "2026-10-18T00:00:00Z", last_used_at: null }],
    touch: async () => {},
  } as unknown as MemoryStore;
  const memoryLoader = createPromptMemoryLoader({ env: { LEARNING_MEMORY_ENABLED: "1" }, store: () => store,
    access: async () => ({ limit: Infinity, planKey: "max", developer: false }), log() {} });
  const notebookLoader = createNotebookStudyContextLoader({ env: { NOTEBOOK_STUDY_ENABLED: "true" },
    access: async () => ({ writable: true }), owned: async () => {},
    settings: async () => ({ notebookId: "prefix-book", brief: options.notebook ?? "", updatedAt: "2026-10-18" }), log() {} });
  const teammate = scenario === "classmate" || scenario === "teacher";
  const mode = teammate ? "chat" : scenario;
  const handler = createAskClaudeHandler({
    env: { DEEPSEEK_API_KEY: "offline-fixture", DIAGRAM_ENABLED: diagrams ? "true" : "false" },
    getClient: () => ({}), requireUser: async () => ({ id: "22222222-2222-4222-8222-222222222222", user_metadata: {} }),
    unlimitedMode: true, now: () => PREFIX_FIXTURE_NOW, getProductMode: async () => "subscriptions", assertModeFeature: async () => {},
    loadPromptMemories: async (input: Parameters<typeof memoryLoader>[0]) => {
      loadedMemory = await memoryLoader(input); return loadedMemory;
    },
    loadNotebookStudyContext: notebookLoader,
    loadSearchTools: async (input: { enabled: boolean; phase: string }) => search && input.enabled && input.phase === "default"
      ? { definitions: [{ type: "function", function: { name: "web_search", parameters: {} } }],
        execute: async () => ({ forModel: {} }), billableCalls: () => 0 }
      : null,
    fetchImpl: async (_url: unknown, init: RequestInit) => {
      const request = JSON.parse(String(init.body)) as PrefixProviderRequest;
      requests.push(request);
      const choice = { content: "Compare one step with the original condition." };
      const usage = { prompt_tokens: 100, completion_tokens: 10 };
      return request.stream
        ? new Response(`data: ${JSON.stringify({ choices: [{ delta: choice, finish_reason: "stop" }], usage })}\n\ndata: [DONE]\n\n`,
          { headers: { "Content-Type": "text/event-stream" } })
        : Response.json({ choices: [{ message: choice, finish_reason: "stop" }], usage });
    },
  } as any);
  const body = {
    subject: scenario === "chat" ? "general" : "math", mode, phase: options.phase ?? "default", memoryTools,
    webSearch: search,
    messages: [{ role: "user", content: variant === 0 ? "Check x + 2 = 5." : "Why can I subtract two from both sides?" }],
    ...(teammate ? { teammate: { version: 1, id: scenario === "teacher" ? "teacher" : "mate-0000a001" } }
      : { teacherProfile: { id: "teacher", role: "teacher", name: "Ms Lin", personality: "Patient",
        speakingStyle: "Short sentences", teachingStyle: "Socratic" } }),
    ...(options.notebook !== undefined ? { notebookContext: { notebookId: "prefix-book", studyMode: "learn", l1: "Due reviews: 2", l2: "x + 2 = 5" } } : {}),
  };
  const response = await handler({ httpMethod: "POST", headers: { [LOCALE_HEADER]: locale }, body: JSON.stringify(body) });
  assert.equal(response.statusCode, 200, String(response.body));
  assert.equal(requests.length, 1, "No network or model tool execution is expected in a fixture");
  const request = requests[0];
  const memoryResult = loadedMemory as PromptMemories | null;
  return { request, system: request.messages[0].content,
    memoryContext: memoryResult?.contextText ?? "", memoryText: memoryResult?.text ?? "" };
}
