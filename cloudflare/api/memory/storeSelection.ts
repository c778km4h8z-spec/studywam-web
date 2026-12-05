import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudflareEnv } from "../types.ts";
import { assertAccountActive } from "../supabase.ts";
import { createD1MemoryStore } from "./d1Store.ts";
import { createSupabaseMemoryStore, MemoryStoreError, type MemoryStore } from "./service.ts";

/**
 * Which store serves learning memories (docs/D1_MIGRATION_PLAN.md section 3):
 *  supabase (default) - today's behaviour;
 *  readonly           - reads from Supabase, every write fails as MemoryStoreError (the handler maps it to 503);
 *  d1                 - the D1 database bound as STUDY_DB.
 */
export type LearningMemoryStoreMode = "supabase" | "readonly" | "d1";

type SelectionEnv = Pick<CloudflareEnv, "LEARNING_MEMORY_STORE" | "STUDY_DB">;

export function learningMemoryStoreMode(env: Pick<CloudflareEnv, "LEARNING_MEMORY_STORE">): LearningMemoryStoreMode {
  const value = String(env.LEARNING_MEMORY_STORE ?? "").trim().toLowerCase();
  return value === "readonly" || value === "d1" ? value : "supabase";
}

export type StoreSelectionOptions = {
  /**
   * D1 has no RLS, so on the D1 path writes first re-check that the account is not banned, with the same
   * check the request handlers use (assertAccountActive). Tests may replace it.
   */
  assertActive?: (client: SupabaseClient, userId: string) => Promise<void>;
  log?: (message: string, detail: Record<string, unknown>) => void;
};

function readonlyStore(base: MemoryStore): MemoryStore {
  const refuse = async (): Promise<never> => { throw new MemoryStoreError("learning_memory_readonly"); };
  return {
    listActive: (userId) => base.listActive(userId),
    listPage: (userId, options) => base.listPage(userId, options),
    exportPage: (userId, offset, limit) => base.exportPage(userId, offset, limit),
    activeEvidence: (userId, id) => base.activeEvidence(userId, id),
    add: refuse, update: refuse, remove: refuse, undo: refuse, clearAll: refuse,
    touch: async () => {}, // last_used_at is a write; skipping it is harmless while frozen
  };
}

function guardedStore(base: MemoryStore, client: SupabaseClient, assertActive: NonNullable<StoreSelectionOptions["assertActive"]>): MemoryStore {
  return {
    ...base,
    add: async (userId, ...rest) => { await assertActive(client, userId); return base.add(userId, ...rest); },
    update: async (userId, ...rest) => { await assertActive(client, userId); return base.update(userId, ...rest); },
    remove: async (userId, ...rest) => { await assertActive(client, userId); return base.remove(userId, ...rest); },
    undo: async (userId, ...rest) => { await assertActive(client, userId); return base.undo(userId, ...rest); },
    // clearAll stays allowed for a banned account: deleting one's own data is never blocked.
  };
}

export function selectMemoryStore(env: SelectionEnv, client: SupabaseClient, options: StoreSelectionOptions = {}): MemoryStore {
  const mode = learningMemoryStoreMode(env);
  const log = options.log || ((message, detail) => console.warn(message, detail));
  if (mode === "readonly") return readonlyStore(createSupabaseMemoryStore(client));
  if (mode === "d1") {
    if (!env.STUDY_DB) {
      // Misconfiguration. Falling back to Supabase could write to the pre-cutover copy and diverge from D1,
      // so fall back to the read-only store instead: reads keep working, writes surface as 503.
      log("learning_memory_d1_unbound", { mode });
      return readonlyStore(createSupabaseMemoryStore(client));
    }
    return guardedStore(createD1MemoryStore(env.STUDY_DB), client, options.assertActive || assertAccountActive);
  }
  return createSupabaseMemoryStore(client);
}
