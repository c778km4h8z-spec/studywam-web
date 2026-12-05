import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { CloudflareEnv } from "../types.ts";
import { createWorkerSupabaseClient, requireVerifiedUser } from "../supabase.ts";
import { featureErrorResponse, parseBody, reject, reply, validUuid } from "../feature-http.ts";
import {
  createMemoryService,
  learningMemoryEnabled,
  loadMemoryAccess,
  MemoryStoreError,
  type MemoryAccess,
  type MemoryService,
  type ServiceResult,
} from "../memory/service.ts";
import { selectMemoryStore } from "../memory/storeSelection.ts";
import { memoryServerCopy as copy } from "../../../shared/copy/memory.ts";
import {
  importMemories,
  MemoryImportFormatError,
  MemoryImportInputError,
  readImportText,
  type MemoryImportOptions,
} from "../memory/import.ts";

const REJECTIONS: Record<string, [number, (access: MemoryAccess) => string]> = {
  empty: [400, () => copy.empty],
  too_long: [400, () => copy.tooLong],
  sensitive: [400, () => copy.sensitive],
  invalid_kind: [400, () => copy.invalid],
  invalid_subject: [400, () => copy.invalid],
  invalid_evidence: [400, () => copy.invalid],
  duplicate: [409, () => copy.duplicate],
  forgotten: [409, () => copy.forgotten],
  limit_reached: [409, (access) => copy.limitReached(access.limit)],
  not_found: [404, () => copy.notFound],
  forbidden: [403, () => copy.forbidden],
  nothing_to_undo: [409, () => copy.nothingToUndo],
  invalid_operation: [400, () => copy.unknownAction],
};

function answer(result: ServiceResult, access: MemoryAccess): Response {
  if (result.ok) return reply(200, { ok: true, memory: result.memory, ...(result.unchanged ? { unchanged: true } : {}) });
  const [status, message] = REJECTIONS[result.reason] || [400, () => copy.invalid];
  return reply(status, { error: message(access), reason: result.reason });
}

function memoryId(value: unknown): string {
  if (!validUuid(value)) reject(400, "invalid_memory_id", copy.notFound);
  return value;
}

export function createLearningMemoryHandler(options: {
  getClient?: (env: CloudflareEnv) => SupabaseClient;
  requireUser?: (request: Request, client: SupabaseClient) => Promise<User>;
  access?: (client: SupabaseClient, userId: string) => Promise<MemoryAccess>;
  service?: (client: SupabaseClient) => MemoryService;
  /** Model call and billing used by the import action; tests replace them. */
  importOptions?: MemoryImportOptions;
} = {}) {
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    try {
      if (request.method !== "POST") reject(405, "method_not_allowed", copy.unknownAction);
      const client = (options.getClient || createWorkerSupabaseClient)(env);
      const user = await (options.requireUser || requireVerifiedUser)(request, client, env);
      // 开关关闭时，接口对这个账号完全不可用（§10）。
      if (!learningMemoryEnabled(env, user.id)) reject(403, "memory_disabled", copy.disabled);
      const body = await parseBody(request);
      const access = await (options.access || loadMemoryAccess)(client, user.id);
      const service = (options.service || ((c) => createMemoryService(selectMemoryStore(env, c))))(client);
      const writable = access.limit > 0;

      switch (body.action) {
        case "list": {
          // 降级到免费后仍能查看与删除（§8），只是不能新增或修改。
          const memories = await service.list(user.id);
          return reply(200, { ok: true, memories, count: memories.length, limit: access.limit, writable });
        }
        case "add":
          if (!writable) reject(403, "memory_plan_required", copy.planRequired);
          return answer(await service.add(user.id, "user", body, access.limit), access);
        case "update":
          if (!writable) reject(403, "memory_plan_required", copy.planRequired);
          return answer(await service.update(user.id, memoryId(body.id), "user", body.content), access);
        case "delete":
          return answer(await service.remove(user.id, memoryId(body.id), "user"), access);
        case "undo": {
          if (!["add", "update", "forget"].includes(body.operation)) reject(400, "invalid_operation", copy.unknownAction);
          return answer(await service.undo(user.id, memoryId(body.id), body.operation), access);
        }
        case "import": {
          if (!writable) reject(403, "memory_plan_required", copy.planRequired);
          try {
            const text = readImportText(body.text);
            return reply(200, { ok: true, ...(await importMemories({ client, env, userId: user.id, service, limit: access.limit, text, options: options.importOptions })) });
          } catch (error) {
            if (error instanceof MemoryImportInputError) reject(400, error.reason, error.reason === "import_empty" ? copy.importEmpty : copy.importTooLong);
            if (error instanceof MemoryImportFormatError) reject(502, error.reason, copy.importFailed);
            // Billing and request errors already carry a status; anything else is a failed model call.
            if (error instanceof MemoryStoreError || typeof (error as { statusCode?: unknown })?.statusCode === "number") throw error;
            reject(502, "import_failed", copy.importFailed);
          }
        }
        case "clearAll":
          return reply(200, { ok: true, cleared: await service.clearAll(user.id) });
        default:
          return reject(400, "unknown_action", copy.unknownAction);
      }
    } catch (error) {
      if (error instanceof MemoryStoreError) {
        return reply(503, { error: copy.unavailable, reason: "memory_unavailable" });
      }
      return featureErrorResponse(error);
    }
  };
}

export const handleLearningMemoryRequest = createLearningMemoryHandler();
