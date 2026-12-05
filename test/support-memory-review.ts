import { readFile } from "node:fs/promises";
import { createTestD1 } from "./support-d1.ts";
import { createMemoryService } from "../cloudflare/api/memory/service.ts";
import { createD1MemoryStore } from "../cloudflare/api/memory/d1Store.ts";
import type { CloudflareEnv, AsyncJobMessage, D1DatabaseLike } from "../cloudflare/api/types.ts";
import { indexConversation } from "../cloudflare/api/history/index.ts";
export const REVIEW_OWNER = "11111111-1111-4111-8111-111111111111";
export const REVIEW_NOW = new Date("2026-10-30T12:00:00.000Z");
export async function reviewSetup() {
  const db = createTestD1();
  for (const migration of ["0001_learning_memories", "0002_study_records", "0003_notebook_study_settings", "0004_study_conversations", "0005_study_mcp", "0006_notebook_materials", "0007_notebook_material_recognition", "0008_study_domain_lifecycle", "0010_conversation_text_index", "0011_conversation_text_index_folded", "0012_history_account_fence", "0013_learning_memory_account_fence", "0015_student_plan", "0016_memory_review"]) {
    db.sqlite.exec(await readFile(new URL(`../d1/${migration}.sql`, import.meta.url), "utf8"));
  }
  const jobs: AsyncJobMessage[] = [];
  const env = { ASSETS: { fetch: async () => new Response("asset") }, STUDY_DB: db, STUDY_JOBS: { send: async (message: AsyncJobMessage) => { jobs.push(message); } }, MEMORY_REVIEW_ENABLED: "true", MEMORY_REVIEW_MODEL: "test/model:free", LEARNING_MEMORY_ENABLED: "1", LEARNING_MEMORY_STORE: "d1" } as CloudflareEnv;
  const user = { id: REVIEW_OWNER, user_metadata: {} } as any;
  const store = createD1MemoryStore(db), service = createMemoryService(store);
  async function index(messages = [{ id: "u1", role: "user" as const, text: "My goal is to study geometry each week" }, { id: "a1", role: "assistant" as const, text: "We can draw triangles" }, { id: "u2", role: "user" as const, text: "I learn better by drawing a diagram" }], at = "2026-10-30T11:30:00.000Z", kind = "chat") {
    await indexConversation(db, REVIEW_OWNER, "conv", 1, { kind, title: "Geometry", at, messages });
  }
  const options = { client: {} as any, user: async () => user, assertActive: async () => {}, access: async () => ({ limit: 100, planKey: "free", developer: false }), service: (database: D1DatabaseLike) => createMemoryService(createD1MemoryStore(database)), now: () => REVIEW_NOW };
  return { db, env, jobs, user, store, service, index, options };
}
