import { readMaxGiftVisibility, writeMaxGiftVisibility } from "./_lib/max-gift-visibility.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../shared/database.generated.ts";
import {
  isProductMode,
  publicProductModeState,
} from "../../shared/productMode.ts";
import {
  readProductMode,
  writeProductMode,
} from "./_lib/product-mode.ts";
import {
  getSupabaseAdminClient,
  requireAdminUser,
} from "./_lib/supabase.js";

import { accountServerCopy } from "../../shared/copy/serverAccount.ts";
interface AppSettingsEvent {
  httpMethod: string;
  headers?: Record<string, string | undefined>;
  body?: string | null;
}

interface AppSettingsResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

interface RequestError extends Error {
  statusCode?: number;
  reason?: string;
}

interface AdminUser {
  id: string;
}

interface AppSettingsHandlerOptions {
  getClient?: () => SupabaseClient<Database>;
  requireAdmin?: (
    event: AppSettingsEvent,
    client: SupabaseClient<Database>
  ) => Promise<AdminUser>;
  getGiftVisibility?: typeof readMaxGiftVisibility;
  setGiftVisibility?: typeof writeMaxGiftVisibility;
  getMode?: typeof readProductMode;
  setMode?: typeof writeProductMode;
}

class AppSettingsHttpError extends Error implements RequestError {
  statusCode: number;
  reason: string;

  constructor(statusCode: number, message: string, reason: string) {
    super(message);
    this.name = "AppSettingsHttpError";
    this.statusCode = statusCode;
    this.reason = reason;
  }
}

function json(statusCode: number, data: unknown): AppSettingsResponse {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
    body: JSON.stringify(data),
  };
}

function parseBody(event: AppSettingsEvent): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(event.body || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch {
    throw new AppSettingsHttpError(400, accountServerCopy.requestFormatInvalid, "invalid_json");
  }
}

export function createAppSettingsHandler({
  getClient = getSupabaseAdminClient,
  requireAdmin = requireAdminUser,
  getGiftVisibility = readMaxGiftVisibility,
  setGiftVisibility = writeMaxGiftVisibility,
  getMode = readProductMode,
  setMode = writeProductMode,
}: AppSettingsHandlerOptions = {}) {
  return async (event: AppSettingsEvent): Promise<AppSettingsResponse> => {
    if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });

    try {
      const body = parseBody(event);
      const action = typeof body.action === "string" ? body.action : "";
      if (!["getAdminState", "setProductMode", "getMaxGiftVisibility", "setMaxGiftVisibility"].includes(action)) {
        throw new AppSettingsHttpError(400, accountServerCopy.settingActionInvalid, "unknown_action");
      }

      const client = getClient();
      const user = await requireAdmin(event, client);

      if (action === "getMaxGiftVisibility") {
        return json(200, { ok: true, visible: await getGiftVisibility(client) });
      }
      if (action === "setMaxGiftVisibility") {
        if (typeof body.visible !== "boolean") {
          throw new AppSettingsHttpError(400, accountServerCopy.settingActionInvalid, "invalid_visibility");
        }
        return json(200, { ok: true, visible: await setGiftVisibility(client, body.visible, user.id) });
      }

      if (action === "getAdminState") {
        const mode = await getMode(client);
        return json(200, { ok: true, isAdmin: true, ...publicProductModeState(mode) });
      }

      if (!isProductMode(body.mode)) {
        throw new AppSettingsHttpError(400, accountServerCopy.modeInvalid, "invalid_product_mode");
      }
      const mode = await setMode(client, body.mode, user.id);
      return json(200, { ok: true, isAdmin: true, ...publicProductModeState(mode) });
    } catch (cause: unknown) {
      const error = cause as RequestError;
      if (!error.statusCode) console.error("[app-settings]", error);
      return json(error.statusCode || 500, {
        error: error.statusCode ? error.message : accountServerCopy.modeSaveFailed,
        reason: error.reason || "internal_error",
      });
    }
  };
}

export const handler = createAppSettingsHandler();
