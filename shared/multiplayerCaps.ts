/** Per-room limits shared by the owner controls and room scheduler. null lifts only the owner limit. */
/** Whole-room safety limit, also applied when an owner chooses unlimited. */
export const ROOM_AI_TURNS_PER_HOUR = 60;
/** Each owner's AIs share this default; their own questions bypass only the owner limit. */
export const ROOM_AI_TURNS_FOR_OTHERS_PER_HOUR = 15;
export const ROOM_AI_CAP_MIN = 1;
export const ROOM_AI_CAP_MAX = 200;
export type RoomOwnerCap = number | null;
export const validRoomOwnerCap = (value: unknown): value is RoomOwnerCap => value === null
  || typeof value === "number" && Number.isInteger(value) && value >= ROOM_AI_CAP_MIN && value <= ROOM_AI_CAP_MAX;
export const roomOwnerCap = (caps: Readonly<Record<string, RoomOwnerCap>>, userId: string): RoomOwnerCap =>
  caps[userId] === undefined ? ROOM_AI_TURNS_FOR_OTHERS_PER_HOUR : caps[userId];
