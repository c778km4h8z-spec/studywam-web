import { readMaxGiftVisibility } from "../../compat/_lib/max-gift-visibility.ts";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createWorkerSupabaseClient, requireAuthenticatedUser } from "../supabase.ts";
import { checked, featureErrorResponse, parseBody, reject, reply } from "../feature-http.ts";
import { methodNotAllowed } from "../responses.ts";
import type { CloudflareEnv } from "../types.ts";
import { accountServerCopy } from "../../../shared/copy/serverAccount.ts";
import { clearExpiredGiftBlockers, loadGiftBlockers } from "../max-gift-blockers.ts";

export function createMaxGiftHandler(options: {
  getVisibility?: typeof readMaxGiftVisibility;
  getClient?: (env: CloudflareEnv) => SupabaseClient;
  requireUser?: (request: Request, client: SupabaseClient) => Promise<User>;
} = {}) {
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    if (request.method !== "POST") return methodNotAllowed(["POST"]);
    try {
      const client = (options.getClient || createWorkerSupabaseClient)(env);
      const user = await (options.requireUser || requireAuthenticatedUser)(request, client);
      const body = await parseBody(request);
      if (body.action !== "status" && body.action !== "claim") {
        reject(400, "invalid_action", accountServerCopy.badOperation);
      }
      let result = checked(await client.rpc(
        body.action === "claim" ? "claim_max_gift" : "max_gift_status",
        { p_user: user.id },
      ));
      if (body.action === "status" && result?.status !== "active" && result?.status !== "claimed"
          && !await (options.getVisibility || readMaxGiftVisibility)(client)) {
        return reply(200, { status: "unavailable", queued: [] });
      }
      if (result?.status === "busy") {
        await clearExpiredGiftBlockers(client, user.id);
        // Recheck eligibility after expiry refunds. A claim remains subject to
        // the original account lock, eligibility check and one-claim record.
        result = checked(await client.rpc(body.action === "claim" ? "claim_max_gift" : "max_gift_status", { p_user: user.id }));
        if (result?.status === "busy") result = { ...result, blockers: await loadGiftBlockers(client, user.id) };
      }
      return reply(200, result);
    } catch (error) { return featureErrorResponse(error); }
  };
}
export const handleMaxGiftRequest = createMaxGiftHandler();
