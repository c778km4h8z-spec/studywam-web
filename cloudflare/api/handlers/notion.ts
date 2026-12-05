import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudflareEnv } from "../types.ts";
import { createWorkerSupabaseClient, requireVerifiedUser } from "../supabase.ts";
import { featureErrorResponse, parseBody, reply } from "../feature-http.ts";
import { notionServerCopy as copy } from "../../../shared/copy/notion.ts";
import { NOTION_ERROR_CODES, notionPageUrl, notionResultUrl, safeReturnTo, type NotionStatus } from "../../../shared/notion.ts";
import { NotionError } from "../notion/errors.ts";
import { createNotionOAuth } from "../notion/oauth.ts";
import { openNotionMcp, type NotionToolCaller } from "../notion/client.ts";
import { collectNotionExportInput, runNotionExport, recoverNotionExport, validTimeZone } from "../notion/export.ts";
import type { NotionExportInput } from "../../../shared/notionExport.ts";
import { localeFromHeaders } from "../../../shared/i18n.ts";
import { createNotionStore, notionEnabled } from "../notion/store.ts";
import {
  NotionImportFormatError, NotionImportInputError, applyNotionImport, previewNotionImport, readImportPageIds, readImportQuery,
  searchNotionPages, verifyApplyItems, type ImportFeatures,
} from "../notion/import.ts";
import { createMemoryService, learningMemoryEnabled, loadMemoryAccess, type MemoryAccess, type MemoryService } from "../memory/service.ts";
import { selectMemoryStore } from "../memory/storeSelection.ts";
import type { MemoryImportOptions } from "../memory/import.ts";
import { createStudentPlanStore, studentPlanEnabled, type StudentPlanStore } from "../studentPlan/store.ts";
import { offerSecretFrom } from "../studentPlan/teacherOffer.ts";
import { exportNeedsRecovery, notionGeneration } from "../notion/operationStore.ts";

/**
 * /api/notion/*（docs/NOTION_MCP_PLAN.md N1、N2）：status（GET）、connect（POST，返回授权地址）、callback（GET，302 回站内）、disconnect（POST）、
 * export（POST，N2：生成「StudyWAM 学习进度」页；每用户每 10 分钟最多 3 次）、
 * import/search、import/preview、import/apply（POST，N4：搜索页面 -> 预览候选 -> 学生勾选后写入）。
 * 开关 NOTION_MCP_ENABLED 不是 "true" 时一律 404，并且在那之前不鉴权、不读请求体、不碰 D1。
 * 路由表只支持单段路由名，所以 worker.ts 按前缀分流到这里（同 listen-payment）。
 */

const PREFIX = "/api/notion/";

const STATUS_BY_CODE: Record<string, number> = {
  [NOTION_ERROR_CODES.notConfigured]: 503,
  [NOTION_ERROR_CODES.refreshBusy]: 503,
  [NOTION_ERROR_CODES.notConnected]: 409,
  [NOTION_ERROR_CODES.needsReconnect]: 409,
  [NOTION_ERROR_CODES.invalidState]: 400,
  [NOTION_ERROR_CODES.timeout]: 504,
  [NOTION_ERROR_CODES.exportRecovery]: 409,
};

function messageFor(code: string): string {
  switch (code) {
    case NOTION_ERROR_CODES.notConfigured: return copy.notConfigured;
    case NOTION_ERROR_CODES.notConnected: return copy.notConnected;
    case NOTION_ERROR_CODES.needsReconnect: return copy.needsReconnect;
    case NOTION_ERROR_CODES.invalidState: return copy.invalidState;
    case NOTION_ERROR_CODES.refreshBusy: return copy.refreshBusy;
    case NOTION_ERROR_CODES.exportRecovery: return copy.exportRecovery;
    case NOTION_ERROR_CODES.toolFailed:
    case NOTION_ERROR_CODES.timeout: return copy.toolFailed;
    default: return copy.connectFailed;
  }
}

function notionErrorResponse(error: NotionError): Response {
  console.error("[notion] request failed", { code: error.code });
  return reply(STATUS_BY_CODE[error.code] ?? 502, { ok: false, error: messageFor(error.code), reason: error.code });
}

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}

const missingTable = (error: unknown) => /no such table: (?:main\.)?notion_/.test(String(error));

export function createNotionHandler(options: {
  getClient?: (env: CloudflareEnv) => SupabaseClient;
  requireUser?: (request: Request, client: SupabaseClient, env: CloudflareEnv) => Promise<{ id: string }>;
  fetch?: typeof fetch;
  now?: () => number;
  /** 测试用：换掉真正的 Notion MCP 传输。 */
  callTool?: NotionToolCaller;
  /** 测试用：换掉导出数据的读取。 */
  /** 测试用：记忆导入同款的模型调用与计费。 */
  importOptions?: MemoryImportOptions;
  memoryAccess?: (client: SupabaseClient, userId: string) => Promise<MemoryAccess>;
  memoryService?: (client: SupabaseClient) => MemoryService;
  /** 测试用：只在 STUDENT_PLAN_ENABLED 打开时才会用到。 */
  planStore?: (env: CloudflareEnv) => Pick<StudentPlanStore, "getPlan" | "addExam" | "addTasks">;
  loadExportInput?: (context: { env: CloudflareEnv; client: SupabaseClient; userId: string; timeZone: string }) => Promise<NotionExportInput>;
} = {}) {
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    if (!notionEnabled(env)) return reply(404, { ok: false, error: copy.notFound, reason: "not_found" });
    try {
      const url = new URL(request.url);
      const action = url.pathname.startsWith(PREFIX) ? url.pathname.slice(PREFIX.length) : "";
      const expected = ({ status: "GET", connect: "POST", callback: "GET", disconnect: "POST", export: "POST", "export/recover": "POST", "import/search": "POST", "import/preview": "POST", "import/apply": "POST" } as Record<string, string>)[action];
      if (!expected) return reply(404, { ok: false, error: copy.notFound, reason: "not_found" });
      if (request.method !== expected) {
        return new Response(JSON.stringify({ ok: false, error: copy.methodNotAllowed, reason: "method_not_allowed" }), {
          status: 405, headers: { Allow: expected, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        });
      }
      const db = env.STUDY_DB;
      const store = db ? createNotionStore(db, { tokenKey: env.NOTION_TOKEN_KEY, now: options.now }) : null;
      const oauth = store ? createNotionOAuth({ store, fetch: options.fetch, now: options.now }) : null;

      if (action === "callback") {
        if (!store || !oauth) return redirect(notionResultUrl("/me", "error"));
        const state = url.searchParams.get("state") ?? "";
        const code = url.searchParams.get("code") ?? "";
        try {
          if (!state) return redirect(notionResultUrl("/me", "error"));
          if (url.searchParams.has("error") || !code) {
            // 学生在 Notion 页面点了拒绝：照样烧掉 state，再带着错误回到原页面。
            const record = await store.consumeState(state);
            return redirect(notionResultUrl(record?.returnTo ?? "/me", "error"));
          }
          const result = await oauth.completeAuthorization({ state, code });
          if (!result.ok) console.error("[notion] callback failed", { code: result.code });
          return redirect(notionResultUrl(result.returnTo ?? "/me", result.ok ? "connected" : "error"));
        } catch (error) {
          console.error("[notion] callback error", { code: error instanceof NotionError ? error.code : "unexpected" });
          return redirect(notionResultUrl("/me", "error"));
        }
      }

      const client = (options.getClient || createWorkerSupabaseClient)(env);
      const user = await (options.requireUser || requireVerifiedUser)(request, client, env);
      if (!store || !oauth) throw new NotionError(NOTION_ERROR_CODES.notConfigured, "STUDY_DB is not bound");

      if (action === "status") {
        if (!env.NOTION_TOKEN_KEY) return reply(200, { ok: true, enabled: false, connected: false } satisfies NotionStatus & { ok: true });
        try {
          const summary = await store.getSummary(user.id);
          const status: NotionStatus = {
            enabled: true,
            connected: Boolean(summary) && !summary!.needsReconnect,
            ...(summary?.workspaceName ? { workspaceName: summary.workspaceName } : {}),
            ...(summary?.needsReconnect ? { needsReconnect: true } : {}),
            ...(summary?.exportPageId ? { exportPageUrl: notionPageUrl(summary.exportPageId) } : {}),
            ...(await exportNeedsRecovery(env.STUDY_DB!, user.id, (options.now ?? Date.now)()) ? { exportNeedsRecovery: true } : {}),
          };
          return reply(200, { ok: true, ...status });
        } catch (error) {
          if (missingTable(error)) return reply(200, { ok: true, enabled: false, connected: false });
          throw error;
        }
      }

      if (action === "connect") {
        if (!env.NOTION_TOKEN_KEY) throw new NotionError(NOTION_ERROR_CODES.notConfigured, "NOTION_TOKEN_KEY is not set");
        const body = await parseBody(request);
        const returnTo = body.returnTo ?? body.return_to ?? url.searchParams.get("return_to");
        // 只许站内相对路径；带了外链或奇怪写法就明确拒绝，而不是悄悄改写。
        if (returnTo !== undefined && returnTo !== null && returnTo !== "" && safeReturnTo(returnTo, "") === "") {
          return reply(400, { ok: false, error: copy.invalidReturnTo, reason: "invalid_return_to" });
        }
        const authorizeUrl = await oauth.beginAuthorization(user.id, { origin: url.origin, returnTo });
        return reply(200, { ok: true, url: authorizeUrl });
      }

      if (action === "export/recover") {
        const body = await parseBody(request);
        const mcp = openNotionMcp({ oauth, fetch: options.fetch, callTool: options.callTool }, user.id);
        return reply(200, { ok: true, ...await recoverNotionExport({ db: db!, userId: user.id, mcp, pageId: body.pageId, confirmMissing: body.confirmMissing, now: (options.now ?? Date.now)() }) });
      }
      if (action === "export") {
        if (!env.NOTION_TOKEN_KEY) throw new NotionError(NOTION_ERROR_CODES.notConfigured, "NOTION_TOKEN_KEY is not set");
        const summary = await store.getSummary(user.id);
        if (!summary) throw new NotionError(NOTION_ERROR_CODES.notConnected, "no notion connection");
        if (summary.needsReconnect) throw new NotionError(NOTION_ERROR_CODES.needsReconnect, "notion connection needs reconnecting");
        const body = await parseBody(request);
        const timeZone = validTimeZone(body.timeZone);
        let allowed: boolean;
        try { allowed = await store.takeExportSlot(user.id); } catch (error) {
          if (/no such table: (?:main\.)?notion_export_(?:throttle|window)/.test(String(error))) throw new NotionError(NOTION_ERROR_CODES.notConfigured, "d1/0019 is not applied");
          throw error;
        }
        if (!allowed) return reply(429, { ok: false, error: copy.exportRateLimited, reason: "rate_limited" });
        const input = await (options.loadExportInput || ((context) => collectNotionExportInput({ ...context, now: options.now ? () => new Date(options.now!()) : undefined })))({ env, client, userId: user.id, timeZone });
        const mcp = openNotionMcp({ oauth, fetch: options.fetch, callTool: options.callTool }, user.id);
        const result = await runNotionExport({ db: db!, now: (options.now ?? Date.now)(), mcp, store, userId: user.id, input, locale: localeFromHeaders(request.headers) });
        return reply(200, { ok: true, pageUrl: result.pageUrl });
      }

      if (action.startsWith("import/")) {
        if (!env.NOTION_TOKEN_KEY) throw new NotionError(NOTION_ERROR_CODES.notConfigured, "NOTION_TOKEN_KEY is not set");
        const summary = await store.getSummary(user.id);
        if (!summary) throw new NotionError(NOTION_ERROR_CODES.notConnected, "no notion connection");
        if (summary.needsReconnect) throw new NotionError(NOTION_ERROR_CODES.needsReconnect, "notion connection needs reconnecting");
        const body = await parseBody(request);
        const nowMs = (options.now ?? Date.now)();
        await notionGeneration(db!, user.id);
        try {
          if (action === "import/search") {
            const mcp = openNotionMcp({ oauth, fetch: options.fetch, callTool: options.callTool }, user.id);
            return reply(200, { ok: true, results: await searchNotionPages(mcp, readImportQuery(body.query)) });
          }
          // 记忆与学习计划各有自己的开关和上限；关着的那一类不会出现在候选里，也不会被写入。
          const memoryOn = learningMemoryEnabled(env, user.id);
          const access = memoryOn ? await (options.memoryAccess || loadMemoryAccess)(client, user.id) : null;
          const memoryWriter = access && access.limit > 0
            ? { service: (database: NonNullable<CloudflareEnv["STUDY_DB"]>) => (options.memoryService || ((c: SupabaseClient) => createMemoryService(selectMemoryStore({ ...env, STUDY_DB: database }, c))))(client), limit: access.limit } : null;
          const planWriter = studentPlanEnabled(env) ? (database: NonNullable<CloudflareEnv["STUDY_DB"]>) => options.planStore ? options.planStore({ ...env, STUDY_DB: database }) : createStudentPlanStore(database, { now: () => new Date(nowMs) }) : null;
          if (action === "import/preview") {
            const pageIds = readImportPageIds(body.pageIds);
            const features: ImportFeatures = { memories: Boolean(memoryWriter), plan: Boolean(planWriter) };
            const mcp = openNotionMcp({ oauth, fetch: options.fetch, callTool: options.callTool }, user.id);
            const result = await previewNotionImport({ client, env, userId: user.id, mcp, pageIds, features, now: nowMs, options: options.importOptions });
            if (result.pagesRead === 0) return reply(400, { ok: false, error: copy.importEmpty, reason: "import_empty" });
            return reply(200, { ok: true, ...result, features });
          }
          const items = await verifyApplyItems(offerSecretFrom(env), { userId: user.id, now: nowMs, token: body.previewToken, items: body.items });
          return reply(200, { ok: true, ...(await applyNotionImport({ db: db!, userId: user.id, items, memory: memoryWriter, plan: planWriter, now: new Date(nowMs) })) });
        } catch (error) {
          if (error instanceof NotionImportInputError) {
            const message = error.reason === "invalid_query" ? copy.importInvalidQuery : error.reason === "invalid_pages" ? copy.importInvalidPages
              : error.reason === "invalid_items" ? copy.importInvalidItems : copy.importPreviewInvalid;
            return reply(400, { ok: false, error: message, reason: error.reason });
          }
          if (missingTable(error)) throw new NotionError(NOTION_ERROR_CODES.notConfigured);
          if (error instanceof NotionImportFormatError) return reply(502, { ok: false, error: copy.importFailed, reason: error.reason });
          if (!(error instanceof NotionError) && typeof (error as { statusCode?: unknown })?.statusCode !== "number" && !(error as { reason?: unknown })?.reason) {
            console.error("[notion] import failed", { name: (error as Error)?.name });
            return reply(502, { ok: false, error: copy.importFailed, reason: "import_failed" });
          }
          throw error;
        }
      }

      // disconnect：先尽力撤销，再删除连接（撤销失败不阻塞）。
      const expectedEpoch = await db!.prepare("SELECT generation FROM notion_connection_epochs WHERE user_id=?1").bind(user.id).first<{ generation: string }>();
      const tokens = await store.getTokens(user.id);
      const stillExpected = await db!.prepare("SELECT generation FROM notion_connection_epochs WHERE user_id=?1").bind(user.id).first<{ generation: string }>();
      if ((expectedEpoch?.generation ?? null) !== (stillExpected?.generation ?? null)) throw new NotionError(NOTION_ERROR_CODES.invalidState);
      await oauth.revoke(user.id, tokens);
      await store.deleteConnection(user.id, expectedEpoch?.generation ?? null);
      return reply(200, { ok: true, enabled: true, connected: false });
    } catch (error) {
      if (error instanceof NotionError) return notionErrorResponse(error);
      if (missingTable(error)) return notionErrorResponse(new NotionError(NOTION_ERROR_CODES.notConfigured));
      return featureErrorResponse(error);
    }
  };
}

export const handleNotionRequest = createNotionHandler();

/** worker.ts 用：/api/notion 与 /api/notion/* 都交给本 handler。 */
export function isNotionApiPath(pathname: string): boolean {
  return pathname === "/api/notion" || pathname.startsWith(PREFIX);
}
