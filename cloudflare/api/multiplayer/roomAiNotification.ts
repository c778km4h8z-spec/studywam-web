import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudflareEnv } from "../types.ts";
import { workerClient } from "../jobs/legacy-runtime.ts";
import { roomTaskFinished } from "./roomClient.ts";

/** Internal capability minted by the room before submission; never accepted from a study request. */
export type RoomAiNotificationTarget = { roomId: string; ownerId: string; capability: string };
export type RoomAiNotificationSource = RoomAiNotificationTarget | ((taskId: string) => RoomAiNotificationTarget | undefined);
export type RoomAiNotification = RoomAiNotificationTarget & { taskId: string; status: "succeeded" | "failed"; version: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function validRoomAiTarget(value: unknown): value is RoomAiNotificationTarget {
  const target = value as RoomAiNotificationTarget;
  return Boolean(target && typeof target.roomId === "string" && UUID.test(target.roomId)
    && typeof target.ownerId === "string" && UUID.test(target.ownerId)
    && typeof target.capability === "string" && UUID.test(target.capability)
    && Object.keys(target).every(key => ["roomId", "ownerId", "capability"].includes(key)));
}
export function validRoomAiNotification(value: unknown): value is RoomAiNotification {
  if (!value || typeof value !== "object") return false;
  const { taskId, status, version, ...target } = value as RoomAiNotification;
  return validRoomAiTarget(target) && typeof taskId === "string" && UUID.test(taskId)
    && ["succeeded", "failed"].includes(status) && typeof version === "string" && version.length > 0 && version.length <= 256;
}

/** A worker's return code is not the persisted outcome (an ignored claim may already be cancelled).
 * Read only the terminal projection, once, then send a wake-up without private answer content. */
export async function notifyRoomAiFinished(env: CloudflareEnv, taskId: string, target: RoomAiNotificationTarget,
  options: { client?: SupabaseClient; send?: (notification: RoomAiNotification) => Promise<unknown> } = {}): Promise<void> {
  const { data, error } = await (options.client || workerClient(env)).from("study_reply_jobs")
    .select("status,updated_at,cancel_requested_at,result_expired_at").eq("id", taskId).eq("user_id", target.ownerId).maybeSingle();
  if (error) throw error;
  if (!data || !data.cancel_requested_at && !data.result_expired_at && !["succeeded", "failed"].includes(data.status)) return;
  const status = data.cancel_requested_at || data.result_expired_at ? "failed" : data.status as "succeeded" | "failed";
  const version = `${status}:${data.cancel_requested_at || data.result_expired_at || data.updated_at || "terminal"}`;
  await (options.send || (notification => roomTaskFinished(env, notification)))({ ...target, taskId, status, version });
}
