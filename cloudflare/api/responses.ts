import type { HttpMethod } from "./types.ts";

const JSON_HEADERS = Object.freeze({
  "Cache-Control": "no-store",
  "Content-Type": "application/json; charset=UTF-8",
});

export function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders: Record<string, string> = {},
): Response {
  const headers = new Headers(JSON_HEADERS);
  for (const [name, value] of Object.entries(extraHeaders)) {
    headers.set(name, value);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

export function endpointNotMigrated(): Response {
  return jsonResponse(
    {
      ok: false,
      error: "candidate_api_unavailable",
      reason: "endpoint_not_migrated",
    },
    503,
  );
}

export function apiNotFound(): Response {
  return jsonResponse(
    {
      ok: false,
      error: "api_not_found",
    },
    404,
  );
}

export function methodNotAllowed(methods: readonly HttpMethod[]): Response {
  return jsonResponse(
    {
      ok: false,
      error: "method_not_allowed",
      reason: "method_not_allowed",
    },
    405,
    { Allow: methods.join(", ") },
  );
}

