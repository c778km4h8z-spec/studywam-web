import type { CloudflareEnv } from "../types.ts";
import { createWorkerSupabaseClient } from "../supabase.ts";
import { featureErrorResponse } from "../feature-http.ts";
import {
  PAYMENT_PROOF_BUCKET,
  PAYMENT_PROOF_URL_TTL_SECONDS,
  requirePaymentTokenSecret,
  verifyPaymentProofUrl,
} from "../storage/payment-proof-storage.ts";
import { methodNotAllowed } from "../responses.ts";

import { paymentServerCopy } from "../../../shared/copy/serverPayment.ts";
function errorResponse(status: number, reason: string) {
  return new Response(JSON.stringify({ error: paymentServerCopy.proofUnavailable, reason }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export async function handlePaymentProofRequest(
  request: Request,
  env: CloudflareEnv,
): Promise<Response> {
  if (request.method !== "GET") return methodNotAllowed(["GET"]);
  try {
    const url = new URL(request.url);
    const path = String(url.searchParams.get("path") || "");
    const expiresAt = Number(url.searchParams.get("exp") || "");
    const signature = String(url.searchParams.get("sig") || "");
    const secret = requirePaymentTokenSecret(env, "payment-proof.handlePaymentProofRequest");
    if (!await verifyPaymentProofUrl({ path, expiresAt, signature, secret })) {
      return errorResponse(403, "invalid_proof_url");
    }

    const remainingSeconds = Math.max(1, Math.min(
      PAYMENT_PROOF_URL_TTL_SECONDS,
      expiresAt - Math.floor(Date.now() / 1000),
    ));
    if (env.R2_PAYMENT_PROOFS) {
      try {
        const object = await env.R2_PAYMENT_PROOFS.get(path);
        if (object) {
          return new Response(object.body, {
            status: 200,
            headers: {
              "Content-Type": object.httpMetadata?.contentType || "application/octet-stream",
              "Cache-Control": "private, no-store",
              ...(object.etag ? { ETag: object.etag } : {}),
            },
          });
        }
      } catch {
        // Historical Supabase objects remain readable during an R2 outage.
      }
    }

    const client = createWorkerSupabaseClient(env);
    const { data, error } = await client.storage
      .from(PAYMENT_PROOF_BUCKET)
      .createSignedUrl(path, remainingSeconds);
    if (error || !data?.signedUrl) return errorResponse(404, "proof_not_found");
    return Response.redirect(data.signedUrl, 302);
  } catch (error) {
    return featureErrorResponse(error);
  }
}

export const handlePaymentProofRequestDefault = handlePaymentProofRequest;
