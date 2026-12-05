import { readCloudBackupPreference, subscribeCloudBackupPreference } from "../account/runtimeStorage.ts";
import { ANNOTATION_MARKS_ENABLED } from "../annotation/annotationFeature.ts";
import type { AnnotationLearningRow } from "../../shared/annotationLearning.ts";
import { projectAnnotationLearning, learningMessage, learningText } from "../../shared/annotationLearningProjection.ts";
import { fetchWithAuthRetry } from "../auth/sessionRequest.ts";
import { actorBoundSession } from "../auth/actorBoundSession.ts";
import { supabase } from "../auth/supabase.ts";
import { annotationLearningCopy as copy } from "../copy/annotationLearning.ts";

export type AnnotationLearningResponse = { disabled?: boolean; rows?: AnnotationLearningRow[]; row?: AnnotationLearningRow; nextOffset?: number | null };
/** No persistent cache: the token and every response remain bound to the caller's account. */
export async function annotationLearningRequest(ownerId: string, payload: unknown, isCurrent: () => boolean, signal?: AbortSignal): Promise<AnnotationLearningResponse> {
  if (!ANNOTATION_MARKS_ENABLED || !supabase || !ownerId || !isCurrent() || !readCloudBackupPreference(ownerId)) return { disabled: true };
  const sdk = supabase;
  const consent = new AbortController();
  const requestSignal = AbortSignal.any([consent.signal, AbortSignal.timeout(25_000), ...(signal ? [signal] : [])]);
  const unsubscribe = subscribeCloudBackupPreference(ownerId, enabled => { if (!enabled) consent.abort(); });
  const current = () => !requestSignal.aborted && isCurrent() && readCloudBackupPreference(ownerId);
  try {
    const getSession = actorBoundSession(ownerId, async options => {
      const { data, error } = options?.force ? await sdk.auth.refreshSession() : await sdk.auth.getSession();
      if (error) throw error;
      return data.session;
    }, current, requestSignal);
    const session = await getSession?.();
    if (!session?.access_token || !current()) return { disabled: true };
    const response = await fetchWithAuthRetry("/api/annotation-learning", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      accessToken: session.access_token, getSession, signal: requestSignal,
    });
    const data = await response.json();
    requestSignal.throwIfAborted();
    if (!current()) throw new DOMException("Account or backup preference changed", "AbortError");
    if (!response.ok) throw Object.assign(new Error(copy.requestFailed), { status: response.status, reason: data.reason });
    return data;
  } finally { unsubscribe(); }
}

/** Called only with durable snapshots, never the transient streaming preview. */
export async function syncAnnotationLearning(ownerId: string, sessionId: string, subject: string, messages: unknown, isCurrent: () => boolean) {
  if (!ANNOTATION_MARKS_ENABLED || !isCurrent() || !readCloudBackupPreference(ownerId)) return;
  const { rows } = projectAnnotationLearning(messages, sessionId, subject);
  if (!rows.length || !Array.isArray(messages)) return;
  // Send text/evidence only, never images, API payloads, or the entire history record.
  const source = messages.map(learningMessage).map(message => ({
    id: message.id, role: message.role, displayText: learningText(message),
    ...(message.revision !== undefined ? { revision: message.revision } : {}),
    ...(message.evaluation !== undefined ? { evaluation: message.evaluation } : {}),
    ...((message.streaming === true || message.interrupted === true || message.generationStatus !== undefined)
      ? { generationStatus: "incomplete" } : {}),
    ...(message.speaker !== undefined ? { speaker: message.speaker } : {}),
    ...(message.authored !== undefined ? { authored: message.authored } : {}),
  }));
  await annotationLearningRequest(ownerId, { action: "upsert", sessionId, subject, messages: source }, isCurrent);
}
