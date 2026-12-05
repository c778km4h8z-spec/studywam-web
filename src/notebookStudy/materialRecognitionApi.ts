import { fetchWithAuthRetry, type FetchWithAuthRetryOptions } from "../auth/sessionRequest.ts";
import { createNotebookBoundAuth, type NotebookAuthScope } from "./notebookBoundAuth.ts";
import { notebookRecognitionCopy as copy } from "../copy/notebookMaterialRecognition.ts";
import type { RecognitionEstimate, RecognitionJob } from "../../shared/notebookMaterialRecognition.ts";
import { materialHashPattern, NOTEBOOK_MATERIAL_LIMITS } from "../../shared/notebookMaterials.ts";

export type RecognitionAuth = Pick<FetchWithAuthRetryOptions, "accessToken" | "getSession" | "onAuthFailure" | "signal" | "fetchImpl"> & NotebookAuthScope;
export class RecognitionRequestError extends Error {
  readonly status: number;
  readonly reason: string;
  constructor(message: string, status: number, reason: string) { super(message); this.name = "RecognitionRequestError"; this.status = status; this.reason = reason; }
}

/** Read credentials for each request so a same-account token refresh does not restart the UI session. */
export function createMaterialRecognitionApi(auth: RecognitionAuth | (() => RecognitionAuth)) {
  const request = async <T>(suffix: string, init: RequestInit): Promise<T> => {
    const credentials = typeof auth === "function" ? auth() : auth;
    const stop = new AbortController();
    const abort = () => stop.abort(credentials.signal?.reason);
    if (credentials.signal?.aborted) abort(); else credentials.signal?.addEventListener("abort", abort, { once: true });
    const bound = createNotebookBoundAuth(credentials, stop);
    try {
      bound.assertCurrent();
      const response = await fetchWithAuthRetry(`/api/notebook-material-recognition${suffix}`, {
        ...credentials, ...init, signal: stop.signal, getSession: bound.getSession, onAuthFailure: bound.onAuthFailure,
        headers: Object.fromEntries(new Headers(init.headers).entries()),
      });
      bound.assertCurrent();
      const body = await response.json().catch(() => null);
      bound.assertCurrent();
      if (!response.ok) throw new RecognitionRequestError(typeof body?.error === "string" ? body.error : copy.unavailable, response.status, String(body?.reason || "recognition_unavailable"));
      if (!body || body.ok !== true) throw new RecognitionRequestError(copy.unavailable, 503, "recognition_unconfirmed");
      return body as T;
    } finally { credentials.signal?.removeEventListener("abort", abort); }
  };
  const post = <T>(body: unknown) => request<T>("", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return {
    estimate: async (materialId: string, pages: number[]): Promise<RecognitionEstimate> => {
      const receipt = await post<RecognitionEstimate & { ok: true }>({ action: "estimate", materialId, pages });
      if (typeof receipt.approvalToken !== "string" || !receipt.approvalToken || !Number.isFinite(Date.parse(receipt.expiresAt))) {
        throw new RecognitionRequestError(copy.unavailable, 503, "recognition_approval_unconfirmed");
      }
      return receipt;
    },
    start: (jobId: string, approvalToken: string) => post<{ job: RecognitionJob }>({ action: "start", jobId, approvalToken, consent: true }),
    status: (materialId: string) => post<{ jobs: RecognitionJob[] }>({ action: "status", materialId }),
    resume: (jobId: string) => post<{ job: RecognitionJob }>({ action: "resume", jobId }),
    upload: async (jobId: string, page: number, image: Blob, sha256: string) => {
      if (image.type !== "image/jpeg" || image.size < 1 || image.size > NOTEBOOK_MATERIAL_LIMITS.maxScanImageBytes || !materialHashPattern.test(sha256)) {
        throw new RecognitionRequestError(copy.invalidImage, 400, "invalid_recognition_image");
      }
      return request<{ job: RecognitionJob }>(`?${new URLSearchParams({ jobId, page: String(page) })}`,
        { method: "PUT", headers: { "Content-Type": "image/jpeg", "X-Content-Sha256": sha256 }, body: image });
    },
  };
}
export type MaterialRecognitionApi = ReturnType<typeof createMaterialRecognitionApi>;
