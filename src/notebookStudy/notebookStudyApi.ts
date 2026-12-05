import { fetchWithAuthRetry } from "../auth/sessionRequest.ts";
import { notebookStudyCopy as copy } from "../copy/notebookStudy.ts";
import type { NotebookStudyRequestOptions } from "./types.ts";
import { createNotebookBoundAuth } from "./notebookBoundAuth.ts";

export type NotebookStudySettings = { notebookId: string; brief: string; updatedAt: string };
export type NotebookStudySettingsResult = { settings: NotebookStudySettings | null; writable: boolean };

export async function notebookSettingsRequest(
  payload: { action: "get"; notebookId: string } | { action: "put"; notebookId: string; brief: string; updatedAt: string },
  options: NotebookStudyRequestOptions,
): Promise<NotebookStudySettingsResult> {
  const actorController = new AbortController();
  const auth = createNotebookBoundAuth(options, actorController);
  const signal = AbortSignal.any([actorController.signal, AbortSignal.timeout(25_000), ...(options.signal ? [options.signal] : [])]);
  let response: Response;
  try {
    auth.assertCurrent();
    response = await fetchWithAuthRetry("/api/notebook-study", {
      accessToken: options.accessToken,
      getSession: auth.getSession,
      onAuthFailure: auth.onAuthFailure,
      signal,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    auth.assertCurrent();
  } catch (error) {
    if (signal.aborted || (error as { reason?: string })?.reason === "auth_session_expired") throw error;
    throw new Error(copy.networkFailed);
  }
  const raw: unknown = await response.json().catch(() => { throw new Error(copy.badResponse); });
  auth.assertCurrent();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(copy.badResponse);
  const data = raw as Record<string, unknown>;
  if (!response.ok) throw Object.assign(new Error(typeof data.error === "string" ? data.error : copy.requestFailed), {
    reason: data.reason,
    status: response.status,
  });
  const settings = data.settings as Record<string, unknown> | null;
  if (typeof data.writable !== "boolean" || settings !== null && (!settings
    || settings.notebookId !== payload.notebookId || typeof settings.brief !== "string"
    || typeof settings.updatedAt !== "string")) throw new Error(copy.badResponse);
  return { settings: settings as NotebookStudySettings | null, writable: data.writable };
}
