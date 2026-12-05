import {
  apiNotFound,
  endpointNotMigrated,
  methodNotAllowed,
} from "./responses.ts";
import { matchApiRoute } from "./routes.ts";
import type { CloudflareEnv, HttpMethod } from "./types.ts";
import { localizeResponse } from "./localize.ts";

/**
 * Route-only dispatch. Authentication, entitlement checks, body parsing and
 * business handlers stay with the endpoint until that endpoint is migrated.
 */
export async function handleApiRequest(
  request: Request,
  env: CloudflareEnv,
  context?: { waitUntil(promise: Promise<unknown>): void },
): Promise<Response> {
  const match = matchApiRoute(new URL(request.url).pathname);
  if (!match) return apiNotFound();

  const method = request.method as HttpMethod;
  if (!match.route.methods.includes(method)) {
    return methodNotAllowed(match.route.methods);
  }

  if (match.route.migration === "migrated" && match.route.handler) {
    return localizeResponse(request, await match.route.handler(request, env, context));
  }
  return endpointNotMigrated();
}
