import type { SupabaseClient } from "@supabase/supabase-js";
import { localUnlimitedModeEnabled } from "../../../shared/runtimeFlags.ts";
import { CloudflareApiError, requireVerifiedIdentity } from "../supabase.ts";
import type { CloudflareEnv } from "../types.ts";
import { workerUser } from "./legacy-runtime.ts";

/** Submit checks access in SQL; stream execution checks it when reserving usage. */
export function studyAdmissionUser(request: Request, env: CloudflareEnv) {
  if (env.STUDY_ADMISSION_RPC !== "1" || localUnlimitedModeEnabled(env as unknown as Record<string, unknown>)) {
    return workerUser(request, env);
  }
  return async (_event: unknown, client: SupabaseClient) => {
    try {
      return await requireVerifiedIdentity(request, client, env);
    } catch (error) {
      if (error instanceof CloudflareApiError) Object.assign(error, { statusCode: error.status });
      throw error;
    }
  };
}
