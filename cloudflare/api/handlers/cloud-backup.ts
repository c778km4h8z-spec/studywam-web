import type { SupabaseClient, User } from "@supabase/supabase-js";
import { PRODUCT_MODES, isAllFreeProductMode, type ProductMode } from "../../../shared/productMode.ts";
import { loadEffectiveEntitlement } from "../../../cloudflare/compat/_lib/effective-entitlement.ts";
import { readProductMode } from "../../../cloudflare/compat/_lib/product-mode.ts";
import { createWorkerSupabaseClient, requireVerifiedUser, CloudflareApiError } from "../supabase.ts";
import { HttpError, MAX_PUSH_RECORDS } from "../backup/records.ts";
import { pushRecords, pullRecords, backupStatus } from "../backup/store.ts";
import { selectBackupStore } from "../backup/storeSelection.ts";
import { jsonResponse, methodNotAllowed } from "../responses.ts";
import type { CloudflareEnv } from "../types.ts";
import { accountServerCopy } from "../../../shared/copy/serverAccount.ts";
import { cloudServerCopy } from "../../../shared/copy/serverCloud.ts";
import { usageServerCopy } from "../../../shared/copy/serverUsage.ts";
import { notebookStudyEnabled } from "../../../shared/runtimeFlags.ts";
import { deleteNotebookStudySettings } from "../notebookStudy/settings.ts";
import { selectNotebookStudyStore } from "../studyDomain/notebooks.ts";
import { selectMaterialStore } from "../studyDomain/materials.ts";
import { deleteNotebookMaterials } from "../notebookStudy/lifecycle.ts";
import { notebookMaterialsServerCopy } from "../../../shared/copy/notebookMaterials.ts";
export interface CloudBackupOptions {
  getClient?: (env: CloudflareEnv) => SupabaseClient;
  requireUser?: (request: Request, client: SupabaseClient) => Promise<User>;
  getProductMode?: (client: SupabaseClient) => Promise<ProductMode>;
  now?: () => Date;
}
export async function requireCloudBackupAccess(client: SupabaseClient, userId: string, now: () => Date, action: string, productMode: ProductMode) {
  if (isAllFreeProductMode(productMode)) {
    return {
      planKey: "max",
      basePlanKey: "max",
      effectivePlanKey: "max",
      pendingAdvanceApplied: false,
      planLabel: usageServerCopy.allFree,
      readOnly: false,
      productMode: PRODUCT_MODES.allFree,
    };
  }

  const resolved = await loadEffectiveEntitlement(client, userId, { now: now() });
  if (!resolved.row) throw new Error(usageServerCopy.noEntitlement);

  const planKey = resolved.effectivePlanKey;
  if (resolved.features.cloudBackup) {
    return {
      planKey,
      basePlanKey: resolved.basePlanKey,
      effectivePlanKey: resolved.effectivePlanKey,
      pendingAdvanceApplied: resolved.pendingAdvanceApplied,
      planLabel: resolved.planLabel,
      readOnly: false,
      productMode: PRODUCT_MODES.subscriptions,
    };
  }

  // 订阅到期后允许只读拉取，让用户在换设备或清空缓存后仍能恢复并导出
  // 已经备份的内容；新内容不能继续写入云端。免费账号没有历史付费权益时，
  // 仍然完全不能访问云备份。
  const expiredPaidPlan = resolved.periodExpired;
  if (expiredPaidPlan && (action === "status" || action === "pull")) {
    return {
      planKey: "free",
      basePlanKey: resolved.basePlanKey,
      effectivePlanKey: resolved.effectivePlanKey,
      pendingAdvanceApplied: false,
      planLabel: cloudServerCopy.expired,
      readOnly: true,
      productMode: PRODUCT_MODES.subscriptions,
    };
  }

  throw new HttpError(403, cloudServerCopy.backupPlanRequired, "cloud_backup_plan_required");
}

// 一次推送最多 200 条，每条最大 100 KiB；留出余量后取 24 MiB。
const CLOUD_BACKUP_MAX_BODY_BYTES = 24 * 1024 * 1024;

// 鉴权之前读取请求体，必须有上限：先看 content-length，再流式计数，超过即取消读取。
async function readBoundedBackupBody(request: Request): Promise<string> {
  const tooLarge = () => new HttpError(413, cloudServerCopy.maxPushRecords(MAX_PUSH_RECORDS), "batch_too_large");
  if (Number(request.headers.get("content-length")) > CLOUD_BACKUP_MAX_BODY_BYTES) throw tooLarge();
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > CLOUD_BACKUP_MAX_BODY_BYTES) {
        await reader.cancel();
        throw tooLarge();
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function isCloudMigrationError(error: any) {
  const message = String(error?.message || "");
  return /schema cache|relation .*study_(records|backup_sync_state).*does not exist|table .*study_(records|backup_sync_state).*does not exist/i.test(
    message
  );
}


export function createCloudBackupHandler(options: CloudBackupOptions = {}) {
  const getClient = options.getClient || createWorkerSupabaseClient;
  const requireUser = options.requireUser || requireVerifiedUser;
  const getProductMode = options.getProductMode || readProductMode;
  const now = options.now || (() => new Date());
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    if (request.method !== "POST") return methodNotAllowed(["POST"]);
    try {
      const bodyText = await readBoundedBackupBody(request);
      let body: Record<string, any>;
      try { body = JSON.parse(bodyText || "{}"); }
      catch { throw new HttpError(400, accountServerCopy.requestFormatInvalid, "invalid_json"); }
      if (!body || typeof body !== "object" || Array.isArray(body))
        throw new HttpError(400, accountServerCopy.requestFormatInvalid, "invalid_json");
      const action = typeof body.action === "string" ? body.action : "unknown";
      if (!["push", "pull", "status"].includes(action))
        throw new HttpError(400, cloudServerCopy.backupActionInvalid, "unknown_action");
      const client = getClient(env);
      const user = await requireUser(request, client, env);
      if (!user?.id) throw new HttpError(401, accountServerCopy.signInFirst, "auth_required");
      const productMode = await getProductMode(client);
      const access = await requireCloudBackupAccess(client, user.id, now, action, productMode);
      const store = selectBackupStore(env, client);
      const cleanup = notebookStudyEnabled(env) || env.R2_NOTEBOOK_MATERIALS ? {
        onNotebookDeleted: async (ids: string[]) => {
          if (notebookStudyEnabled(env)) await deleteNotebookStudySettings(selectNotebookStudyStore(env, client), user.id, ids);
          if (env.R2_NOTEBOOK_MATERIALS) {
            for (const notebookId of new Set(ids)) {
              if (!await deleteNotebookMaterials(selectMaterialStore(env, client), user.id, env.R2_NOTEBOOK_MATERIALS, [notebookId], { tombstoneNotebookId: notebookId })) {
                throw new HttpError(503, notebookMaterialsServerCopy.deletionFailed, "material_deletion_incomplete");
              }
            }
          }
        },
      } : {};
      const data = action === "push" ? await pushRecords(store, user.id, body, now,
        cleanup)
        : action === "pull" ? await pullRecords(store, user.id, body, now)
        : await backupStatus(store, user.id, access);
      return jsonResponse(data, 200, { "Content-Type": "application/json; charset=utf-8" });
    } catch (cause) {
      const error = cause as { statusCode?: number; message?: string; reason?: string };
      const status = cause instanceof CloudflareApiError ? cause.status : error.statusCode || 500;
      const migrationError = isCloudMigrationError(error);
      return jsonResponse({
        error: migrationError ? cloudServerCopy.backupUnconfigured : status !== 500 ? error.message : cloudServerCopy.backupUnavailable,
        reason: migrationError ? "database_migration_required" : error.reason || "internal_error",
      }, status, { "Content-Type": "application/json; charset=utf-8" });
    }
  };
}
export const handleCloudBackupRequest = createCloudBackupHandler();
