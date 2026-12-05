import { fetchWithAuthRetry, type FetchWithAuthRetryOptions } from "../auth/sessionRequest.ts";
import type { MaterialPagesDocument, NotebookMaterial, MaterialUpload, MaterialQuota } from "../../shared/notebookMaterials.ts";
import { notebookMaterialsCopy as copy } from "../copy/notebookMaterials.ts";

export type NotebookMaterialsAuth = Pick<FetchWithAuthRetryOptions, "accessToken" | "getSession" | "onAuthFailure" | "signal"> & {
  ownerId?: string; currentOwnerId?: () => string;
};
export function createNotebookMaterialsApi(auth: NotebookMaterialsAuth) {
  const fetchResponse = async (suffix: string, init: RequestInit) => {
    const stop = new AbortController();
    const abortParent = () => stop.abort(auth.signal?.reason);
    if (auth.signal?.aborted) abortParent(); else auth.signal?.addEventListener("abort", abortParent, { once: true });
    let refreshedOwner = auth.ownerId || "";
    const assertOwner = () => {
      if (auth.ownerId && (auth.currentOwnerId && auth.currentOwnerId() !== auth.ownerId || refreshedOwner !== auth.ownerId)) {
        const cause = Object.assign(new Error(copy.actorChanged), { name: "AbortError", reason: "material_actor_changed" });
        stop.abort(cause); throw cause;
      }
      stop.signal.throwIfAborted();
    };
    try {
    assertOwner();
    const response = await fetchWithAuthRetry(`/api/notebook-materials${suffix}`, { ...auth, ...init, signal: stop.signal,
      getSession: auth.getSession ? async options => {
        assertOwner();
        // A failed refresh supplies no evidence that clearing the session still
        // targets this actor; the SDK may have switched before React commits.
        if (auth.ownerId) refreshedOwner = "";
        const session = await auth.getSession!(options);
        if (auth.ownerId && session?.access_token) refreshedOwner = String((session as { user?: { id?: unknown } }).user?.id || "");
        assertOwner(); return session;
      } : undefined,
      // This request cannot atomically identify the SDK's current session after
      // another awaited response. Scoped failures must never sign out that actor.
      onAuthFailure: auth.ownerId ? undefined : auth.onAuthFailure,
      headers: Object.fromEntries(new Headers(init.headers).entries()) });
    assertOwner();
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw Object.assign(new Error(body.error || copy.requestFailed), { status: response.status, reason: body.reason });
    }
    return response;
    } finally { auth.signal?.removeEventListener("abort", abortParent); }
  };
  const post = async <T>(body: unknown): Promise<T> => (await fetchResponse("", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
  return {
    list: (notebookId: string) => post<{ materials: NotebookMaterial[]; writable: boolean; quota: MaterialQuota }>({ action: "list", notebookId }),
    prepare: (material: MaterialUpload) => post<{ material: NotebookMaterial; duplicate: boolean }>({ action: "prepare", ...material }),
    uploadOriginal: async (material: NotebookMaterial, blob: Blob) => {
      const suffix = `?${new URLSearchParams({ materialId: material.id, part: "original" })}`;
      return (await fetchResponse(suffix, { method: "PUT", headers: { "Content-Type": material.contentType, "X-Content-Sha256": material.sha256 }, body: blob })).json() as Promise<{ material: NotebookMaterial }>;
    },
    uploadPages: async (material: NotebookMaterial, document: MaterialPagesDocument) => {
      const suffix = `?${new URLSearchParams({ materialId: material.id, part: "pages" })}`;
      return (await fetchResponse(suffix, { method: "PUT", headers: { "Content-Type": "application/json", "X-Material-Pages-Revision": document.revision || material.pagesHash || "" }, body: JSON.stringify(document) })).json() as Promise<{ material: NotebookMaterial }>;
    },
    original: async (materialId: string) => (await fetchResponse(`?${new URLSearchParams({ materialId, part: "original" })}`, { method: "GET" })).blob(),
    pages: async (materialId: string): Promise<MaterialPagesDocument> => {
      const response = await fetchResponse(`?${new URLSearchParams({ materialId, part: "pages" })}`, { method: "GET" });
      return { ...await response.json(), revision: response.headers.get("x-material-pages-hash") || "" };
    },
    delete: (materialId: string) => post<{ deleted: boolean }>({ action: "delete", materialId }),
    deleteNotebook: (notebookId: string) => post<{ deleted: boolean }>({ action: "deleteNotebookMaterials", notebookId }),
    moveNotebook: (notebookId: string, destinationId: string) => post<{ ok: boolean }>({ action: "moveNotebookMaterials", notebookId, destinationId }),
  };
}
export type NotebookMaterialsApi = ReturnType<typeof createNotebookMaterialsApi>;
