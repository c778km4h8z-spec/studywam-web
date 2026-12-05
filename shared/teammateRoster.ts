import { BOT_PROFILE_LIMITS, validClassmate, type ClassmateBotProfile } from "./botProfiles.ts";
import { MATE_ID_PATTERN, TEAMMATE_APTITUDES, TEAMMATE_GENDERS, TEAMMATE_ROSTER_MAX, isTeammateAptitude, isTeammateGender, type TeammateAptitude, type TeammateGender, type TeammateId } from "./teammateIds.ts";
import { resolveMateLook, type MateLook, type MateLooks } from "./mateLook.ts";
import { MATE_STATE_LIMITS, applyMateState, validMateState, type MateState, type MateStateUpdate } from "./mateState.ts";

/** The learner's own AI teammates: 0–5, each with a free name and persona, an aptitude (top / middle / struggling,
 * random at creation), plus the state the model keeps about itself (its simulated level, its reading of the learner,
 * long-term memories). Starts empty. A member without an aptitude counts as "middle". */
export type TeammateMember = ClassmateBotProfile & { id: `mate-${string}`; aptitude?: TeammateAptitude; gender?: TeammateGender; state?: MateState };
/** A group chat the learner put together: any of the teammates, with or without the teacher. */
export type TeammateGroup = { id: `grp-${string}`; name: string; members: `mate-${string}`[]; teacher: boolean; notes?: string };
/** The single teacher always exists; only its memories live here (its persona is in settings). */
/** updatedAt: when this device last changed the roster; across devices the newer roster wins (cloud sync). */
export type TeammateRoster = { version: 1; members: TeammateMember[]; groups?: TeammateGroup[]; teacherMemory?: string[]; updatedAt?: string };

export const TEAMMATE_GROUP_LIMITS = Object.freeze({ groups: 10, name: 40 });
export const GROUP_ID_PATTERN = /^grp-[0-9a-f]{8}$/;
export const emptyRoster = (): TeammateRoster => ({ version: 1, members: [] });

/** A member's persona without the aptitude and the model-kept state, the shape request profiles use. */
export function memberProfile(member: TeammateMember): ClassmateBotProfile {
  const { state: _state, aptitude: _aptitude, gender: _gender, ...profile } = member;
  return profile;
}

/** Older members without a stored gender get a stable one from their id, so they never change between renders. */
export function memberGender(member: { gender?: TeammateGender; id: string } | undefined): TeammateGender {
  if (member?.gender) return member.gender;
  let sum = 0;
  for (const char of member?.id || "") sum = (sum * 31 + char.charCodeAt(0)) >>> 0;
  return TEAMMATE_GENDERS[sum % TEAMMATE_GENDERS.length];
}
export function randomGender(random: () => number = () => crypto.getRandomValues(new Uint8Array(1))[0]): TeammateGender {
  return TEAMMATE_GENDERS[random() % TEAMMATE_GENDERS.length];
}
/** What to draw for a teammate: the look the learner picked (kept outside the roster, see shared/mateLook.ts; a hair that does
 * not fit the gender is swapped for the generated one), else the one generated from its id. */
export const memberLook = (member: { id: string; gender?: TeammateGender }, looks?: MateLooks): MateLook => resolveMateLook(member.id, memberGender(member), looks?.[member.id]);
export const memberAptitude = (member: Pick<TeammateMember, "aptitude"> | undefined): TeammateAptitude => member?.aptitude || "middle";

/** Each aptitude equally likely; bytes ≥ 255 are drawn again so there is no bias. */
export function randomAptitude(random: () => number = () => crypto.getRandomValues(new Uint8Array(1))[0]): TeammateAptitude {
  for (;;) {
    const byte = random();
    if (byte < 255) return TEAMMATE_APTITUDES[byte % TEAMMATE_APTITUDES.length];
  }
}

const validGroup = (value: unknown, memberIds: readonly string[]): value is TeammateGroup => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const group = value as Record<string, unknown>;
  const members = group.members;
  return Object.keys(group).every(key => ["id", "name", "members", "teacher", "notes"].includes(key))
    && typeof group.id === "string" && GROUP_ID_PATTERN.test(group.id)
    && typeof group.name === "string" && Boolean(group.name.trim()) && group.name.length <= TEAMMATE_GROUP_LIMITS.name
    && typeof group.teacher === "boolean" && Array.isArray(members) && members.length >= 1 && members.length <= TEAMMATE_ROSTER_MAX
    && new Set(members).size === members.length && members.every(id => memberIds.includes(id as string))
    && members.length + (group.teacher ? 1 : 0) >= 2
    && (group.notes === undefined || typeof group.notes === "string" && group.notes.length <= MATE_STATE_LIMITS.notes);
};

export function validTeammateRoster(value: unknown): value is TeammateRoster {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const roster = value as Record<string, unknown>;
  if (Object.keys(roster).some(key => !["version", "members", "groups", "teacherMemory", "updatedAt"].includes(key)) || roster.version !== 1 || !Array.isArray(roster.members)
    || roster.updatedAt !== undefined && (typeof roster.updatedAt !== "string" || !Number.isFinite(Date.parse(roster.updatedAt)))
    || roster.members.length > TEAMMATE_ROSTER_MAX) return false;
  const ids = roster.members.map(member => (member as { id?: unknown } | null)?.id);
  if (new Set(ids).size !== ids.length || !roster.members.every(member => {
    if (!member || typeof member !== "object" || typeof (member as { id?: unknown }).id !== "string" || !MATE_ID_PATTERN.test((member as { id: string }).id)) return false;
    const { state, aptitude, gender, ...profile } = member as TeammateMember;
    return (state === undefined || validMateState(state)) && (aptitude === undefined || isTeammateAptitude(aptitude))
      && (gender === undefined || isTeammateGender(gender))
      && validClassmate(profile, profile.id as TeammateId);
  })) return false;
  const groups = roster.groups;
  if (groups !== undefined && (!Array.isArray(groups) || groups.length > TEAMMATE_GROUP_LIMITS.groups
    || new Set(groups.map(group => (group as { id?: unknown } | null)?.id)).size !== groups.length
    || !groups.every(group => validGroup(group, ids as string[])))) return false;
  const memory = roster.teacherMemory;
  return memory === undefined || Array.isArray(memory) && memory.length <= MATE_STATE_LIMITS.memory
    && memory.every(item => typeof item === "string" && item.length > 0 && item.length <= MATE_STATE_LIMITS.item);
}

/** What is still usable in a stored roster that fails validation as a whole (a field from a newer app version, a limit
 * that shrank): each valid member, each group whose members survive, a valid teacher memory. Never the whole roster
 * thrown away, which used to show an empty roster and then save and sync that over the real one. */
export function salvageTeammateRoster(value: unknown): TeammateRoster {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const members = (Array.isArray(raw.members) ? raw.members : [])
    .filter(member => validTeammateRoster({ version: 1, members: [member] }))
    .filter((member, index, all) => all.findIndex(other => (other as TeammateMember).id === (member as TeammateMember).id) === index)
    .slice(0, TEAMMATE_ROSTER_MAX) as TeammateMember[];
  const ids = members.map(member => member.id);
  const groups = (Array.isArray(raw.groups) ? raw.groups : []).filter(group => validGroup(group, ids))
    .filter((group, index, all) => all.findIndex(other => (other as TeammateGroup).id === (group as TeammateGroup).id) === index)
    .slice(0, TEAMMATE_GROUP_LIMITS.groups) as TeammateGroup[];
  const teacherMemory = validTeammateRoster({ version: 1, members: [], teacherMemory: raw.teacherMemory }) ? raw.teacherMemory as string[] | undefined : undefined;
  const updatedAt = typeof raw.updatedAt === "string" && Number.isFinite(Date.parse(raw.updatedAt)) ? raw.updatedAt : undefined;
  return { version: 1, members, ...(groups.length ? { groups } : {}), ...(teacherMemory ? { teacherMemory } : {}), ...(updatedAt ? { updatedAt } : {}) } as TeammateRoster;
}

/** A fresh id that no current member uses; removed members' ids are never reused because they are random. */
export function newMateId(existing: readonly string[], random: () => Uint8Array = () => crypto.getRandomValues(new Uint8Array(4))): `mate-${string}` {
  for (;;) {
    const id = `mate-${Array.from(random(), byte => byte.toString(16).padStart(2, "0")).join("")}` as `mate-${string}`;
    if (MATE_ID_PATTERN.test(id) && !existing.includes(id)) return id;
  }
}

/** Adds a member with only a name and a random aptitude; the persona fields start empty and are optional. */
export function addRosterMember(roster: TeammateRoster, name: string, aptitude: TeammateAptitude = randomAptitude(), gender: TeammateGender = randomGender()): TeammateRoster {
  const trimmed = name.trim();
  if (roster.members.length >= TEAMMATE_ROSTER_MAX || !trimmed || trimmed.length > BOT_PROFILE_LIMITS.name) throw new Error("invalid_teammate_roster");
  const member: TeammateMember = { id: newMateId(roster.members.map(m => m.id)), role: "classmate", name: trimmed,
    personality: "", speakingStyle: "", baseline: "", strengths: "", weaknesses: "", learningPace: "", aptitude, gender };
  return { ...roster, members: [...roster.members, member] };
}

/** Gender is chosen once, when the teammate is created: an update keeps the stored (or, for older data, derived) one. */
export function updateRosterMember(roster: TeammateRoster, member: TeammateMember): TeammateRoster {
  const next = { ...roster, members: roster.members.map(m => m.id === member.id ? { ...member, name: member.name.trim(), gender: memberGender(m) } : m) };
  if (!validTeammateRoster(next) || !roster.members.some(m => m.id === member.id)) throw new Error("invalid_teammate_roster");
  return next;
}

/** Removing a teammate also takes them out of every group; a group left with fewer than two participants goes too. */
export function removeRosterMember(roster: TeammateRoster, id: string): TeammateRoster {
  const groups = (roster.groups || []).map(group => ({ ...group, members: group.members.filter(member => member !== id) }))
    .filter(group => group.members.length >= 1 && group.members.length + (group.teacher ? 1 : 0) >= 2);
  return { ...roster, members: roster.members.filter(member => member.id !== id), ...(roster.groups ? { groups } : {}) };
}

const randomHex = (random: () => Uint8Array) => Array.from(random(), byte => byte.toString(16).padStart(2, "0")).join("");
export function newGroupId(existing: readonly string[], random: () => Uint8Array = () => crypto.getRandomValues(new Uint8Array(4))): `grp-${string}` {
  for (;;) {
    const id = `grp-${randomHex(random)}` as `grp-${string}`;
    if (!existing.includes(id)) return id;
  }
}

/** Groups: any teammates, with or without the teacher, at least two participants in all. */
export function addRosterGroup(roster: TeammateRoster, name: string, members: readonly string[], teacher: boolean): TeammateRoster {
  const groups = roster.groups || [];
  const group = { id: newGroupId(groups.map(item => item.id)), name: name.trim(), members: [...members] as `mate-${string}`[], teacher };
  const next = { ...roster, groups: [...groups, group] };
  if (!validTeammateRoster(next)) throw new Error("invalid_teammate_group");
  return next;
}

export function updateRosterGroup(roster: TeammateRoster, id: string, change: { name: string; members: readonly string[]; teacher: boolean }): TeammateRoster {
  const groups = roster.groups || [];
  if (!groups.some(group => group.id === id)) throw new Error("invalid_teammate_group");
  const next = { ...roster, groups: groups.map(group => group.id === id
    ? { ...group, name: change.name.trim(), members: [...change.members] as `mate-${string}`[], teacher: change.teacher } : group) };
  if (!validTeammateRoster(next)) throw new Error("invalid_teammate_group");
  return next;
}

export function removeRosterGroup(roster: TeammateRoster, id: string): TeammateRoster {
  return { ...roster, groups: (roster.groups || []).filter(group => group.id !== id) };
}

/** Writes a reply's state block back: a teammate updates its own state, the teacher the group's notes. The teacher's
 * memories are the learning memory (one global teacher, 2026-10-17), so a "remember" from it is not kept here.
 * `options.remember === false` (the learner turned off "remember from conversations") drops the update's remember items; the other fields still apply. */
export function applyRosterState(roster: TeammateRoster, speaker: string, update: MateStateUpdate | null, groupId?: string, options: { remember?: boolean } = {}): TeammateRoster {
  if (!update) return roster;
  if (options.remember === false && update.remember.length) update = { ...update, remember: [] };
  if (speaker === "teacher") {
    const groups = update.notes && groupId ? (roster.groups || []).map(group => group.id === groupId ? { ...group, notes: update.notes } : group) : roster.groups;
    return groups === roster.groups ? roster : { ...roster, ...(groups ? { groups } : {}) };
  }
  return { ...roster, members: roster.members.map(member => member.id === speaker ? { ...member, state: applyMateState(member.state, update) } : member) };
}

/** The learner can delete any single memory. */
export function forgetRosterMemory(roster: TeammateRoster, speaker: string, index: number): TeammateRoster {
  if (speaker === "teacher") return { ...roster, teacherMemory: (roster.teacherMemory || []).filter((_, at) => at !== index) };
  return { ...roster, members: roster.members.map(member => member.id === speaker && member.state
    ? { ...member, state: { ...member.state, memory: member.state.memory.filter((_, at) => at !== index) } } : member) };
}

/** Teammates-page conversations (the teacher, each teammate, each group) live as local history records with this id.
 * They stay out of history lists and backups; they sync through the teammates cloud (shared/teammatesCloud.ts), not schema 1. */
export type TeammateConversationTarget = "teacher" | `mate-${string}` | `grp-${string}` | `dm:${string}`;
/** The private conversation between two participants (the teacher or teammates), the same whichever side asks.
 * The learner reads it but does not write in it. */
export function pairTarget(a: string, b: string): `dm:${string}` {
  const [x, y] = [a, b].sort();
  return `dm:${x}~${y}`;
}
export function pairOf(target: string): [string, string] | null {
  const match = /^dm:(teacher|mate-[0-9a-f]{8})~(teacher|mate-[0-9a-f]{8})$/.exec(target);
  return match && match[1] !== match[2] ? [match[1], match[2]] : null;
}
export const TEAMMATE_CONVERSATION_ID_PATTERN = /^mates-[a-f0-9]{32}$/;
export function isTeammateConversationSession(session: { id?: unknown } | null | undefined): boolean {
  return typeof session?.id === "string" && TEAMMATE_CONVERSATION_ID_PATTERN.test(session.id);
}
