import { requestTooLargeMessage } from "../../shared/copy/serverRequest.ts";

export const ASK_REQUEST_MAX_BYTES = 16 * 1024 * 1024;
export const SMALL_REQUEST_MAX_BYTES = 64 * 1024;
// Payment proof accepts 2 MiB of binary data, which expands to 2.67 MiB in JSON base64.
export const PAYMENT_REQUEST_MAX_BYTES = 3 * 1024 * 1024;
export const REQUEST_BODY_TOO_LARGE = "request_body_too_large";

export class RequestBodyTooLargeError extends Error {
  readonly statusCode = 413;
  readonly reason = REQUEST_BODY_TOO_LARGE;
  constructor() { super(REQUEST_BODY_TOO_LARGE); }
}

/** Count wire bytes before decoding; a missing or false Content-Length still gets a stream limit. */
export async function readBoundedRequestBody(request: Request, maxBytes: number): Promise<string> {
  const declared = request.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) > maxBytes) {
    void request.body?.cancel().catch(() => {});
    throw new RequestBodyTooLargeError();
  }
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new RequestBodyTooLargeError();
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export function requestBodyTooLargeResponse(request: Request): Response {
  return Response.json({ error: requestTooLargeMessage(request.headers), reason: REQUEST_BODY_TOO_LARGE }, {
    status: 413,
    headers: { "Cache-Control": "no-store" },
  });
}
