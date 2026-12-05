import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudflareEnv } from "../types.ts";
import { assertAccountActive } from "../supabase.ts";
import { cloudServerCopy } from "../../../shared/copy/serverCloud.ts";
import { HttpError } from "./records.ts";
import { createD1BackupStore } from "./d1Store.ts";
import { createSupabaseBackupStore } from "./store.ts";
import type { BackupStore } from "./types.ts";

/**
 * Which store serves cloud backup rows (docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md section 4, third item):
 *  supabase (default, also when unset) - today's behaviour;
 *  readonly - reads from Supabase; a push fails with 503 (the client keeps its pending items and retries),
 *             and the writes a pull or status would make (sync time, history retention) are skipped;
 *  d1       - the D1 database bound as STUDY_DB.
 * Unlike LEARNING_MEMORY_STORE, an unknown value or d1 without the binding fails closed with 503: falling back to
 * Supabase after the cutover would write to the frozen copy and split the data.
 * STUDY_RECORDS_STORE never controls learning memories, and d1 is only usable once PRs 2b-2e have moved the
 * other study-domain readers (notebooks, MCP, account status) as well.
 */
export type StudyRecordsStoreMode = "supabase" | "readonly" | "d1";

type SelectionEnv = Pick<CloudflareEnv, "STUDY_RECORDS_STORE" | "STUDY_DB">;

export function studyRecordsStoreMode(env: Pick<CloudflareEnv, "STUDY_RECORDS_STORE">): StudyRecordsStoreMode | null {
  const value = String(env.STUDY_RECORDS_STORE ?? "").trim().toLowerCase();
  if (value === "") return "supabase";
  return value === "supabase" || value === "readonly" || value === "d1" ? value : null;
}

export type BackupStoreSelectionOptions = {
  /** D1 has no RLS, so a D1 push first re-checks that the account is not banned. Tests may replace it. */
  assertActive?: (client: SupabaseClient, userId: string) => Promise<void>;
  log?: (message: string, detail: Record<string, unknown>) => void;
};

function readonlyStore(base: BackupStore): BackupStore {
  return {
    ...base,
    assertWritable: async () => { throw new HttpError(503, cloudServerCopy.backupUnavailable, "cloud_backup_readonly"); },
    compareAndSet: async () => { throw new HttpError(503, cloudServerCopy.backupUnavailable, "cloud_backup_readonly"); },
    touchSync: async () => {},
    pruneHistory: async () => 0,
  };
}

export function selectBackupStore(env: SelectionEnv, client: SupabaseClient, options: BackupStoreSelectionOptions = {}): BackupStore {
  const mode = studyRecordsStoreMode(env);
  const log = options.log || ((message, detail) => console.warn(message, detail));
  if (mode === null) {
    log("study_records_store_invalid", { value: String(env.STUDY_RECORDS_STORE ?? "") });
    throw new HttpError(503, cloudServerCopy.backupUnavailable, "study_records_store_invalid");
  }
  if (mode === "readonly") return readonlyStore(createSupabaseBackupStore(client));
  if (mode === "d1") {
    if (!env.STUDY_DB) {
      log("study_records_d1_unbound", { mode });
      throw new HttpError(503, cloudServerCopy.backupUnavailable, "study_records_store_unbound");
    }
    const assertActive = options.assertActive || assertAccountActive;
    return createD1BackupStore(env.STUDY_DB, { assertActive: (userId) => assertActive(client, userId) });
  }
  return createSupabaseBackupStore(client);
}
