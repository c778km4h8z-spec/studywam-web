import { isAllFreeProductMode } from "../../../shared/productMode.ts";
import { readProductMode } from "../../compat/_lib/product-mode.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  scopedMemoryFingerprint,
  memoryLimitForPlan,
  validateMemoryInput,
  cleanMemoryContent,
  containsSensitivePersonalInfo,
  normalizeMemoryContent,
  MEMORY_CONTENT_MAX_CHARS,
  type LearningMemory,
  type MemoryEvidence,
  type MemoryKind,
  type MemorySource,
  type MemorySubject,
} from "../../../shared/learningMemory.ts";
import { loadEffectiveEntitlement } from "../../../cloudflare/compat/_lib/effective-entitlement.ts";
import type { CloudflareEnv } from "../types.ts";

/** 数据库返回的行（snake_case），只在服务端内部使用。 */
export type MemoryRow = {
  id: string; source: MemorySource; kind: MemoryKind; subject: MemorySubject | null; content: string | null;
  evidence: MemoryEvidence[]; status: "active" | "deleted"; created_at: string; updated_at: string; last_used_at: string | null;
};

/** One page of the MCP list_memories tool (ordered by id; callers ask for limit + 1 rows to learn whether more remain). */
export type MemoryListPageRow = { id: string; source: MemorySource; kind: MemoryKind; subject: MemorySubject | null; content: string | null; status: "active" | "deleted"; updated_at: string };
/** One row of the banned-account memory export (active rows only, no tombstones). */
export type MemoryExportRow = { source: MemorySource; kind: MemoryKind; subject: MemorySubject | null; content: string | null; evidence: MemoryEvidence[]; created_at: string; updated_at: string };

export type StoreResult = { ok: true; memory: MemoryRow; unchanged?: boolean } | { ok: false; reason: string };
export type Actor = "ai" | "user";
export type UndoOperation = "add" | "update" | "forget";

/** 数据库操作的最小接口；生产用 Supabase 实现，测试可替换。所有检查在 SQL 函数里原子完成。 */
export interface MemoryStore {
  listActive(userId: string): Promise<MemoryRow[]>;
  /** Evidence of one active memory (null when absent); evidence never changes after add. */
  activeEvidence(userId: string, id: string): Promise<MemoryEvidence[] | null>;
  add(userId: string, input: { source: MemorySource; kind: MemoryKind; subject: MemorySubject | null; content: string; fingerprint: string; evidence: MemoryEvidence[] }, limit: number): Promise<StoreResult>;
  update(userId: string, id: string, actor: Actor, content: string, fingerprint: string): Promise<StoreResult>;
  remove(userId: string, id: string, actor: Actor): Promise<StoreResult>;
  undo(userId: string, id: string, operation: UndoOperation): Promise<StoreResult>;
  clearAll(userId: string): Promise<number>;
  /** MCP list_memories: active rows ordered by id; `limit` rows are wanted, so implementations return up to limit + 1. */
  listPage(userId: string, options: { subject?: string; offset: number; limit: number }): Promise<MemoryListPageRow[]>;
  /** Banned-account export: 50 active rows per page ordered by created_at (oldest first). */
  exportPage(userId: string, offset: number, limit: number): Promise<MemoryExportRow[]>;
  /** 注入后批量更新 last_used_at（§5.2）；失败不影响回答。 */
  touch(userId: string, ids: string[], at: string): Promise<void>;
}

export class MemoryStoreError extends Error {}

function rpcResult(response: { data: unknown; error: unknown }): StoreResult {
  if (response.error || !response.data || typeof response.data !== "object") throw new MemoryStoreError("learning_memory_rpc_failed");
  return response.data as StoreResult;
}

export function createSupabaseMemoryStore(client: SupabaseClient): MemoryStore {
  return {
    async listActive(userId) {
      const { data, error } = await client.from("learning_memories")
        .select("id,source,kind,subject,content,evidence,status,created_at,updated_at,last_used_at")
        .eq("user_id", userId).eq("status", "active")
        .order("created_at", { ascending: true });
      if (error || !Array.isArray(data)) throw new MemoryStoreError("learning_memory_list_failed");
      return data as MemoryRow[];
    },
    async activeEvidence(userId, id) {
      const { data, error } = await client.from("learning_memories").select("evidence")
        .eq("user_id", userId).eq("id", id).eq("status", "active").maybeSingle();
      if (error) throw new MemoryStoreError("learning_memory_list_failed");
      return data ? (data as { evidence: MemoryEvidence[] }).evidence : null;
    },
    async listPage(userId, { subject, offset, limit }) {
      let query = client.from("learning_memories").select("id,source,kind,subject,content,status,updated_at")
        .eq("user_id", userId).eq("status", "active");
      if (subject) query = query.eq("subject", subject);
      const { data, error } = await query.order("id", { ascending: true }).range(offset, offset + limit).abortSignal(AbortSignal.timeout(8000));
      if (error || !Array.isArray(data)) throw new MemoryStoreError("learning_memory_list_failed");
      return data as MemoryListPageRow[];
    },
    async exportPage(userId, offset, limit) {
      const { data, error } = await client.from("learning_memories")
        .select("source,kind,subject,content,evidence,created_at,updated_at")
        .eq("user_id", userId).eq("status", "active")
        .order("created_at").range(offset, offset + limit - 1);
      if (error) throw new MemoryStoreError("learning_memory_export_failed");
      return (data || []) as MemoryExportRow[];
    },
    async add(userId, input, limit) {
      return rpcResult(await client.rpc("learning_memory_add", {
        p_user: userId, p_source: input.source, p_kind: input.kind, p_subject: input.subject,
        p_content: input.content, p_fingerprint: input.fingerprint, p_evidence: input.evidence, p_limit: limit,
      }));
    },
    async update(userId, id, actor, content, fingerprint) {
      return rpcResult(await client.rpc("learning_memory_update", { p_user: userId, p_id: id, p_actor: actor, p_content: content, p_fingerprint: fingerprint }));
    },
    async remove(userId, id, actor) {
      return rpcResult(await client.rpc("learning_memory_delete", { p_user: userId, p_id: id, p_actor: actor }));
    },
    async undo(userId, id, operation) {
      return rpcResult(await client.rpc("learning_memory_undo", { p_user: userId, p_id: id, p_op: operation }));
    },
    async clearAll(userId) {
      const { data, error } = await client.rpc("learning_memory_clear_all", { p_user: userId });
      if (error || typeof data !== "number") throw new MemoryStoreError("learning_memory_clear_failed");
      return data;
    },
    async touch(userId, ids, at) {
      if (!ids.length) return;
      const { error } = await client.from("learning_memories").update({ last_used_at: at })
        .eq("user_id", userId).eq("status", "active").in("id", ids);
      if (error) throw new MemoryStoreError("learning_memory_touch_failed");
    },
  };
}

export function toLearningMemory(row: MemoryRow): LearningMemory {
  return {
    id: row.id, source: row.source, kind: row.kind, subject: row.subject, content: row.content || "",
    evidence: Array.isArray(row.evidence) ? row.evidence : [],
    createdAt: row.created_at, updatedAt: row.updated_at, lastUsedAt: row.last_used_at,
  };
}

/** 开关（§10）：总开关打开，或账号在名单里（名单用逗号或空白分隔的用户 ID）。 */
export function learningMemoryEnabled(env: Pick<CloudflareEnv, "LEARNING_MEMORY_ENABLED" | "LEARNING_MEMORY_ALLOWLIST">, userId: string): boolean {
  if (env.LEARNING_MEMORY_ENABLED === "1") return true;
  return String(env.LEARNING_MEMORY_ALLOWLIST || "").split(/[\s,]+/).filter(Boolean).includes(userId);
}

export type MemoryAccess = { limit: number; planKey: string; developer: boolean };

/** 套餐决定上限（M-2）；管理员与永久权益按最高档。 */
export async function loadMemoryAccess(client: SupabaseClient, userId: string): Promise<MemoryAccess> {
  if (isAllFreeProductMode(await readProductMode(client))) return { limit: memoryLimitForPlan("max"), planKey: "max", developer: false };
  const [admin, entitlement] = await Promise.all([
    client.from("admin_users").select("user_id").eq("user_id", userId).maybeSingle(),
    loadEffectiveEntitlement(client, userId),
  ]);
  if (admin.error) throw new MemoryStoreError("learning_memory_access_failed");
  const developer = Boolean(admin.data || entitlement.row?.unlocked === true);
  const planKey = String(entitlement.effectivePlanKey || "free");
  return { limit: memoryLimitForPlan(planKey, { developer }), planKey, developer };
}

export type ServiceResult =
  | { ok: true; memory: LearningMemory; unchanged?: boolean }
  | { ok: false; reason: string };

function fromStore(result: StoreResult): ServiceResult {
  return result.ok ? { ok: true, memory: toLearningMemory(result.memory), ...(result.unchanged ? { unchanged: true } : {}) } : result;
}

/** 学生（接口）与 AI（第 4 批的工具）共用同一套规则；区别只在 actor。 */
export function createMemoryService(store: MemoryStore) {
  return {
    async list(userId: string): Promise<LearningMemory[]> {
      return (await store.listActive(userId)).map(toLearningMemory);
    },
    async add(userId: string, source: MemorySource, input: { content: unknown; kind?: unknown; subject?: unknown; evidence?: unknown }, limit: number): Promise<ServiceResult> {
      const checked = validateMemoryInput(input);
      if (!checked.ok) return checked;
      return fromStore(await store.add(userId, {
        source, kind: checked.kind, subject: checked.subject, content: checked.content,
        fingerprint: await scopedMemoryFingerprint(checked.content, checked.evidence), evidence: checked.evidence,
      }, limit));
    },
    async update(userId: string, id: string, actor: Actor, rawContent: unknown): Promise<ServiceResult> {
      const content = cleanMemoryContent(rawContent);
      if (!normalizeMemoryContent(content)) return { ok: false, reason: "empty" };
      if (Array.from(content).length > MEMORY_CONTENT_MAX_CHARS) return { ok: false, reason: "too_long" };
      if (containsSensitivePersonalInfo(content)) return { ok: false, reason: "sensitive" };
      // The update RPC intentionally changes only content/fingerprint. Read the existing
      // owner's evidence first so edits stay in the same peer namespace without changing
      // the user's original source evidence. Evidence is immutable after add, so reading
      // it before the RPC's lock cannot go stale. Missing IDs still reach the RPC for its
      // established not_found result.
      const fingerprint = await scopedMemoryFingerprint(content, await store.activeEvidence(userId, id) || []);
      return fromStore(await store.update(userId, id, actor, content, fingerprint));
    },
    async remove(userId: string, id: string, actor: Actor): Promise<ServiceResult> {
      return fromStore(await store.remove(userId, id, actor));
    },
    async undo(userId: string, id: string, operation: UndoOperation): Promise<ServiceResult> {
      return fromStore(await store.undo(userId, id, operation));
    },
    clearAll(userId: string): Promise<number> {
      return store.clearAll(userId);
    },
  };
}
export type MemoryService = ReturnType<typeof createMemoryService>;
