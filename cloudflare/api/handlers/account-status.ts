import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createWorkerSupabaseClient, requireUserIdentity } from "../supabase.ts";
import { accountRestriction, deleteOwnedAccount } from "../account-lifecycle.ts";
import { checked, parseBody, reject, reply, featureErrorResponse } from "../feature-http.ts";
import { methodNotAllowed } from "../responses.ts";
import type { CloudflareEnv } from "../types.ts";
import { learningMemoryStoreMode, selectMemoryStore } from "../memory/storeSelection.ts";
import { ACCOUNT_DELETE_CONFIRMATION } from "../../../shared/accountDeletion.ts";
import { selectBackupStore } from "../backup/storeSelection.ts";

import { accountServerCopy } from "../../../shared/copy/serverAccount.ts";
export interface AccountStatusOptions {
  getClient?: (env: CloudflareEnv) => SupabaseClient;
  requireIdentity?: (request: Request, client: SupabaseClient) => Promise<User>;
  readRestriction?: typeof accountRestriction;
  deleteAccount?: typeof deleteOwnedAccount;
}
export function createAccountStatusHandler(options: AccountStatusOptions = {}) {
  const getClient = options.getClient || createWorkerSupabaseClient;
  const requireIdentity = options.requireIdentity || requireUserIdentity;
  const readRestriction = options.readRestriction || accountRestriction;
  const deleteAccount = options.deleteAccount || deleteOwnedAccount;
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    if (request.method !== "POST") return methodNotAllowed(["POST"]);
    try {
      const client = getClient(env);
      const user = await requireIdentity(request, client);
      const body = await parseBody(request);
    // The optional arguments keep their historical arity unless a binding needs them.
    const row = env.STUDY_DB
      ? await readRestriction(client, user.id, env.R2_WRONG_BOOK_IMAGES, env.R2_NOTEBOOK_MATERIALS, env.STUDY_DB, env)
      : env.R2_NOTEBOOK_MATERIALS
        ? await readRestriction(client, user.id, env.R2_WRONG_BOOK_IMAGES, env.R2_NOTEBOOK_MATERIALS)
        : await readRestriction(client, user.id, env.R2_WRONG_BOOK_IMAGES);
    if (body.action === "export" || body.action === "exportCards" || body.action === "exportMemories") {
      if (!row?.banned)
        reject(403, "not_banned", accountServerCopy.useRegularExport);
      if (row.purged_at && row.purged_at >= row.banned_at)
        reject(410, "data_deleted", accountServerCopy.retentionEnded);
      const offset =
        Number.isInteger(body.offset) && body.offset >= 0 ? body.offset : 0;
      if (body.action === "exportMemories") {
        // 学习记忆只在服务端（docs/LEARNING_MEMORY_PLAN.md §8）：导出有效记录，不含墓碑。
        // 存储按 LEARNING_MEMORY_STORE 选择（supabase 默认 / readonly / d1）。
        try {
          return reply(200, { records: await selectMemoryStore(env, client).exportPage(user.id, offset, 50) });
        } catch (error) {
          // 迁移尚未执行时表不存在：视为没有记忆，不阻断其余资料的导出。
          // 只对 Supabase 默认模式这样处理；D1 失败要报错，不能把读不到当成「没有记忆」。
          if (learningMemoryStoreMode(env) === "supabase") return reply(200, { records: [] });
          throw error;
        }
      }
      if (body.action === "exportCards")
        return reply(200, {
          records: checked(
            await client
              .from("card_generation_jobs")
              .select("id,cards,subject,chapter,created_at")
              .eq("user_id", user.id)
              .eq("status", "succeeded")
              .order("id")
              .range(offset, offset + 49),
          ),
        });
      const records = (await selectBackupStore(env, client).pullPage(user.id, { afterId: null, offset, limit: 50 }))
        .slice(0, 50).map(({ record_type, local_id, subject, payload, deleted_at, updated_at }) =>
          ({ record_type, local_id, subject, payload, deleted_at, updated_at }));
      return reply(200, { records });
    }
    if (body.action === "delete" || body.action === "deleteSelf") {
      if (body.action === "delete" && !row?.banned)
        reject(403, "not_banned", accountServerCopy.bannedOnly);
      if (body.confirmation !== ACCOUNT_DELETE_CONFIRMATION)
        reject(
          400,
          "confirmation_required",
          accountServerCopy.confirmPhrase,
        );
      await deleteAccount(client, user.id, env);
      return reply(200, { deleted: true });
    }
    if (body.action && body.action !== "status")
      reject(400, "invalid_action", accountServerCopy.badOperation);
    const email = String(env.SUPPORT_EMAIL || "aiyanwang11@gmail.com").trim();
    return reply(200, {
      banned: row?.banned === true,
      deleting: row?.deleting === true,
      reason: row?.banned ? row.reason : "",
      bannedAt: row?.banned_at || null,
      deleteAfter: row?.delete_after || null,
      purgedAt: row?.purged_at || null,
      appealEmail: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "",
    });
    } catch (error) { return featureErrorResponse(error); }
  };
}
export const handleAccountStatusRequest = createAccountStatusHandler();
