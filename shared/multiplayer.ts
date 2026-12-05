import { BOT_PROFILE_LIMITS, validClassmate, validTeacher, type ClassmateBotProfile, type TeacherBotProfile } from "./botProfiles.ts";
import { isTeammateAptitude, isTeammateGender, isTeammateId, type TeammateAptitude, type TeammateGender, type TeammateId } from "./teammateIds.ts";

/** Multiplayer rooms (docs/MULTIPLAYER_PLAN.md): learners on different accounts, each with up to two of their own
 * teammates, discuss together with the host's teacher. Invite-only; what the others see of a member is a nickname and
 * the teammates' name, look and personality, never an email address or anyone's memories. */

export const MULTIPLAYER_LIMITS = Object.freeze({
  people: 4, teammatesPerPerson: 2, title: 40, nickname: 20, hostedOpenRooms: 5, reportDetail: 500,
});
/** Room content is kept this long after the room's last activity (2026-10-18 decision): Max 90 days, everyone else 7. */
export const MULTIPLAYER_RETENTION_DAYS = Object.freeze({ max: 90, other: 7 });
export const MULTIPLAYER_REPORT_REASONS = ["harassment", "inappropriate", "spam", "personal_info", "other"] as const;
export type MultiplayerReportReason = typeof MULTIPLAYER_REPORT_REASONS[number];

/** Six characters without look-alikes (no I, O, 0, 1). */
export const INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const INVITE_CODE_PATTERN = /^[A-HJ-NP-Z2-9]{6}$/;
export function newInviteCode(random: (length: number) => Uint8Array = length => crypto.getRandomValues(new Uint8Array(length))): string {
  // 256 is a multiple of 32: every character is equally likely.
  return Array.from(random(6), byte => INVITE_ALPHABET[byte % INVITE_ALPHABET.length]).join("");
}
export const normalizeInviteCode = (value: unknown) => typeof value === "string" ? value.replace(/[\s-]/g, "").toUpperCase() : "";

/** A teammate as it goes into a room: its persona, aptitude and gender; never its memories or state. */
export type RoomTeammate = ClassmateBotProfile & { aptitude: TeammateAptitude; gender: TeammateGender };
/** What the other members see of a teammate. */
export type RoomTeammateCard = { id: TeammateId; name: string; gender: TeammateGender; personality: string };

const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));
const line = (value: unknown, max: number) => typeof value === "string" && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);

export function validRoomTeammate(value: unknown): value is RoomTeammate {
  if (!object(value) || !isTeammateId(value.id)) return false;
  const { aptitude, gender, ...profile } = value;
  return isTeammateAptitude(aptitude) && isTeammateGender(gender) && validClassmate(profile, value.id);
}
export function validRoomTeammates(value: unknown): value is RoomTeammate[] {
  return Array.isArray(value) && value.length <= MULTIPLAYER_LIMITS.teammatesPerPerson && value.every(validRoomTeammate)
    && new Set(value.map(item => item.id)).size === value.length;
}
export const validRoomTeacher = (value: unknown): value is TeacherBotProfile => validTeacher(value);
export const validRoomTitle = (value: unknown): value is string => line(value, MULTIPLAYER_LIMITS.title);
/** A nickname is what others see instead of the account: it may not be an email address or a phone number. */
export function validNickname(value: unknown): value is string {
  return line(value, MULTIPLAYER_LIMITS.nickname) && !/\S+@\S+\.\S+/.test(value as string) && !/\d{7,}/.test((value as string).replace(/[\s-]/g, ""));
}
export function retentionDaysFor(plan: { max: boolean }): 7 | 90 {
  return plan.max ? MULTIPLAYER_RETENTION_DAYS.max : MULTIPLAYER_RETENTION_DAYS.other;
}

export type RoomMember = { userId: string; nickname: string; role: "host" | "member"; teammates: RoomTeammateCard[] };
export type RoomView = { id: string; title: string; status: "open" | "closed"; teacher: TeacherBotProfile; hostId: string;
  createdAt: string; lastActivityAt: string; inviteCode: string | null; members: RoomMember[] };
export type RoomSummary = { id: string; title: string; status: "open" | "closed"; role: "host" | "member"; lastActivityAt: string; people: number };
