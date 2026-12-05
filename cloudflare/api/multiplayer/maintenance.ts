import type { SupabaseClient } from "@supabase/supabase-js";

/** Deletes multiplayer rooms past their retention (supabase_multiplayer_rooms.sql). Before that migration has run there is
 * nothing to expire, so a missing function is not a failure. Each expired room's live content (its Durable Object) is
 * deleted through `purge`. */
export async function expireMultiplayerRooms(client: Pick<SupabaseClient, "rpc">, purge?: (roomId: string) => Promise<unknown>): Promise<{ expired: number; roomIds: string[] }> {
  const { data, error } = await client.rpc("expire_multiplayer_rooms", { p_limit: 200 });
  if (error) {
    if (["42883", "PGRST202"].includes(String(error.code)) || /Could not find the function|does not exist/i.test(error.message || "")) return { expired: 0, roomIds: [] };
    throw error;
  }
  const roomIds = Array.isArray((data as { roomIds?: unknown })?.roomIds) ? (data as { roomIds: string[] }).roomIds : [];
  // The rows are gone already; content that could not be deleted now is unreachable without its row and deletes itself
  // later (the room object's own alarm, ROOM_SELF_EXPIRY_MS).
  if (purge) for (const roomId of roomIds) await purge(roomId).catch(() => console.error("[multiplayer] purge_failed", { roomId }));
  return { expired: roomIds.length, roomIds };
}
