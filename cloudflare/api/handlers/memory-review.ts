import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { CloudflareEnv } from "../types.ts";
import { createWorkerSupabaseClient, requireVerifiedUser } from "../supabase.ts";
import { featureErrorResponse, parseBody, reject, reply } from "../feature-http.ts";
import { memoryServerCopy as copy } from "../../../shared/copy/memory.ts";
import { createMemoryService, learningMemoryEnabled, loadMemoryAccess, type MemoryAccess, type MemoryService } from "../memory/service.ts";
import { selectMemoryStore } from "../memory/storeSelection.ts";
import { memoryReviewEnabled } from "../memory/reviewJob.ts";
import { answerLearningProposal, listLearningProposals } from "../memory/learningProposals.ts";
import { readFreeModelUsage } from "../memory/freeModelUsage.ts";
export function createMemoryReviewHandler(options: {
  getClient?: (env: CloudflareEnv) => SupabaseClient;
  requireUser?: (request: Request, client: SupabaseClient) => Promise<User>;
  access?: (client: SupabaseClient, id: string) => Promise<MemoryAccess>;
  service?: (db: NonNullable<CloudflareEnv["STUDY_DB"]>) => MemoryService;
} = {}) {
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    try {
      if (request.method !== "POST") reject(405, "method_not_allowed", copy.unknownAction);
      const client = (options.getClient || createWorkerSupabaseClient)(env);
      const user = await (options.requireUser || requireVerifiedUser)(request, client, env);
      if (!memoryReviewEnabled(env)) return reply(200, { ok: true, enabled: false, proposals: [] });
      const body = await parseBody(request), db = env.STUDY_DB!;
      if (body.action === "usage") {
        const admin = await client.from("admin_users").select("user_id").eq("user_id", user.id).maybeSingle();
        if (admin.error || !admin.data) reject(403, "admin_required", copy.disabled);
        return reply(200, { ok: true, enabled: true, ...await readFreeModelUsage(db) });
      }
      if (!learningMemoryEnabled(env, user.id)) reject(403, "memory_disabled", copy.disabled);
      if (body.action === "list") return reply(200, { ok: true, enabled: true, proposals: await listLearningProposals(db, user.id) });
      if (body.action !== "answer" || typeof body.id !== "string" || !/^[a-f0-9]{64}$/.test(body.id) || typeof body.accept !== "boolean") reject(400, "invalid", copy.invalid);
      const access = await (options.access || loadMemoryAccess)(client, user.id);
      const result = await answerLearningProposal(db, options.service || (database => createMemoryService(selectMemoryStore({ ...env, STUDY_DB: database }, client))), user.id, body.id, body.accept, access.limit);
      return result.ok ? reply(200, result) : reply(409, { ...result, error: copy.unavailable });
    } catch (error) { return featureErrorResponse(error); }
  };
}
export const handleMemoryReviewRequest = createMemoryReviewHandler();
