import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify } from "jose";
import { invalidSessionError } from "../supabase.ts";

export type VerifiedUser = {
  id: string;
  email?: string;
  user_metadata: Record<string, unknown>;
  app_metadata: Record<string, unknown>;
};
export type LocalVerifyResult =
  | { kind: "verified"; user: VerifiedUser }
  | { kind: "fallback"; why: "symmetric" | "unknown_kid" | "jwks_unavailable" | "disabled" };
type Verifier = { verify(token: string): Promise<LocalVerifyResult> };
const verifiers = new Map<string, Verifier>();
const invalidCodes = new Set([
  "ERR_JWT_EXPIRED", "ERR_JWS_SIGNATURE_VERIFICATION_FAILED",
  "ERR_JWT_CLAIM_VALIDATION_FAILED", "ERR_JWS_INVALID", "ERR_JWT_INVALID",
]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const metadata = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function toVerifiedUser(user: {
  id: string; email?: string; user_metadata?: unknown; app_metadata?: unknown;
}): VerifiedUser {
  return { id: user.id, ...(typeof user.email === "string" ? { email: user.email } : {}),
    user_metadata: metadata(user.user_metadata), app_metadata: metadata(user.app_metadata) };
}

export function localJwtVerifierFor(supabaseUrl: string): Verifier {
  const base = supabaseUrl.trim().replace(/\/+$/, "");
  const cached = verifiers.get(base);
  if (cached) return cached;
  const jwks = createRemoteJWKSet(new URL(`${base}/auth/v1/.well-known/jwks.json`), {
    cacheMaxAge: 600_000, cooldownDuration: 30_000, timeoutDuration: 3_000,
  });
  const verifier: Verifier = { async verify(token) {
    let algorithm: string | undefined;
    try { const alg = decodeProtectedHeader(token).alg; algorithm = typeof alg === "string" ? alg : undefined; } catch { /* Defer malformed headers to Auth. */ }
    if (!algorithm || algorithm.startsWith("HS")) return { kind: "fallback", why: "symmetric" };
    let payload;
    try {
      ({ payload } = await jwtVerify(token, jwks, {
        algorithms: ["ES256", "RS256"], issuer: `${base}/auth/v1`,
        audience: "authenticated", clockTolerance: 10,
      }));
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      if (typeof code === "string" && invalidCodes.has(code)) throw invalidSessionError();
      return { kind: "fallback", why: code === "ERR_JWKS_NO_MATCHING_KEY" ? "unknown_kid" : "jwks_unavailable" };
    }
    if (payload.role !== "authenticated" || !payload.sub || !uuid.test(payload.sub) || typeof payload.exp !== "number") {
      throw invalidSessionError();
    }
    return { kind: "verified", user: toVerifiedUser({ id: payload.sub,
      email: typeof payload.email === "string" ? payload.email : undefined,
      user_metadata: payload.user_metadata, app_metadata: payload.app_metadata }) };
  } };
  verifiers.set(base, verifier);
  return verifier;
}
