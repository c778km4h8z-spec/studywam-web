import { TEACHER_CONSENT_TOKEN_MAX, TEACHER_OFFER_ACTIONS, type TeacherOfferAction } from "../../../shared/teacherTools.ts";

/**
 * Signed offers (docs/TEACHER_TOOLS_PLAN.md D-3, D-4). When the teacher wants to run a costlier action (5 points or more), the
 * server does not trust the model's word that the learner agreed: it signs an offer, the browser shows "Start / Not now",
 * and the learner's "Start" sends the token back as toolConsent. Only a token that verifies here lets the server run the action.
 *
 * The key is derived from a secret the server already holds (SUPABASE_SECRET_KEY, else SUPABASE_SERVICE_ROLE_KEY) as
 * HMAC(secret, "teacher-offer:v1"). STUDY_WORKER_SECRET is not used: in the Worker it is a fixed constant, not a secret.
 * Web Crypto only (crypto.subtle), so the same code runs in the Worker and under node.
 *
 * A token is `base64url(payload).base64url(HMAC-SHA256(payload segment))`. The payload names the learner, the action and its
 * arguments, an expiry and a random nonce. The operation id of the work the token authorizes comes from the nonce
 * (offerOperationId), so presenting the same token twice finds the same saved result and is never charged twice.
 */

export const OFFER_TTL_MS = 30 * 60_000;
const KEY_PURPOSE = "teacher-offer:v1";

export type OfferParams = Record<string, unknown>;
export type OfferPayload = {
  v: 1;
  /** The learner the offer was made to. */
  u: string;
  a: TeacherOfferAction;
  /** The arguments the learner agreed to, e.g. { subject: "math" } or { count: 20 }. */
  p: OfferParams;
  /** Expiry, epoch milliseconds. */
  e: number;
  /** Random per offer. */
  n: string;
};
export type OfferRejection = "malformed" | "bad_signature" | "wrong_user" | "expired";
export type OfferVerification = { ok: true; payload: OfferPayload } | { ok: false; reason: OfferRejection };

/** The secret offers are signed with; "" when the server has none (then confirm-first tools are not offered). */
export function offerSecretFrom(env: { SUPABASE_SECRET_KEY?: string; SUPABASE_SERVICE_ROLE_KEY?: string } | undefined): string {
  return String(env?.SUPABASE_SECRET_KEY || env?.SUPABASE_SERVICE_ROLE_KEY || "").trim();
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
    const binary = atob(padded);
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

const hex = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

async function offerKey(secret: string): Promise<CryptoKey> {
  const subtle = globalThis.crypto.subtle;
  const base = await subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const derived = await subtle.sign("HMAC", base, encoder.encode(KEY_PURPOSE));
  return subtle.importKey("raw", derived, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function signOffer(secret: string, input: {
  userId: string; action: TeacherOfferAction; params: OfferParams; now: Date; nonce?: string; ttlMs?: number;
}): Promise<{ token: string; payload: OfferPayload }> {
  if (!secret) throw new Error("offer_secret_missing");
  const payload: OfferPayload = {
    v: 1, u: input.userId, a: input.action, p: input.params,
    e: input.now.getTime() + (input.ttlMs ?? OFFER_TTL_MS),
    n: input.nonce ?? hex(globalThis.crypto.getRandomValues(new Uint8Array(12))),
  };
  const segment = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const signature = await globalThis.crypto.subtle.sign("HMAC", await offerKey(secret), encoder.encode(segment));
  const token = `${segment}.${toBase64Url(new Uint8Array(signature))}`;
  if (token.length > TEACHER_CONSENT_TOKEN_MAX) throw new Error("offer_token_too_long");
  return { token, payload };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** Checks the signature first, then the shape, the owner and the expiry. Never throws for bad input. */
export async function verifyOffer(secret: string, token: unknown, expected: { userId: string; now: Date }): Promise<OfferVerification> {
  if (!secret || typeof token !== "string" || !token || token.length > TEACHER_CONSENT_TOKEN_MAX) return { ok: false, reason: "malformed" };
  const parts = token.split(".");
  if (parts.length !== 2) return { ok: false, reason: "malformed" };
  const [segment, signatureText] = parts;
  const signature = fromBase64Url(signatureText);
  if (!segment || !signature) return { ok: false, reason: "malformed" };
  let valid = false;
  try {
    valid = await globalThis.crypto.subtle.verify("HMAC", await offerKey(secret), signature, encoder.encode(segment));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (!valid) return { ok: false, reason: "bad_signature" };
  const bytes = fromBase64Url(segment);
  let payload: unknown;
  try { payload = bytes ? JSON.parse(decoder.decode(bytes)) : null; } catch { payload = null; }
  if (!isObject(payload) || payload.v !== 1 || typeof payload.u !== "string"
    || !(TEACHER_OFFER_ACTIONS as readonly unknown[]).includes(payload.a) || !isObject(payload.p)
    || typeof payload.e !== "number" || !Number.isFinite(payload.e) || typeof payload.n !== "string" || !/^[a-f0-9]{8,64}$/.test(payload.n)) {
    return { ok: false, reason: "malformed" };
  }
  if (payload.u !== expected.userId) return { ok: false, reason: "wrong_user" };
  if (expected.now.getTime() >= payload.e) return { ok: false, reason: "expired" };
  return { ok: true, payload: payload as OfferPayload };
}

/**
 * A UUID (version 5 layout, SHA-256 truncated) from the given parts. The same parts always give the same id, so work keyed by
 * it (a saved insight, a generation job) is found again instead of being done and charged twice.
 */
export async function deterministicUuid(parts: readonly unknown[]): Promise<string> {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(parts))));
  const bytes = digest.slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const text = hex(bytes);
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}`;
}

/** The operation id (or job id) of the work a verified offer authorizes. */
export function offerOperationId(payload: Pick<OfferPayload, "u" | "a" | "n">): Promise<string> {
  return deterministicUuid([KEY_PURPOSE, payload.u, payload.a, payload.n]);
}
