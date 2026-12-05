import { copyFor, type Locale } from "./i18n.ts";
import { botProfilesCopy } from "./copy/botProfiles.ts";
import type { TeammateId } from "./teammateIds.ts";

/** The single teacher and the learner's own teammates. There are no built-in presets. */
export type BotId = "teacher" | TeammateId;
export type ClassmateBotId = TeammateId;
export type BotProfileRole = "teacher" | "classmate";

export const BOT_PROFILE_LIMITS = Object.freeze({
  name: 40,
  personality: 600,
  speakingStyle: 300,
  teachingStyle: 600,
  baseline: 200,
  strengths: 300,
  weaknesses: 300,
  learningPace: 120,
});

type BotProfileCommon<Id extends BotId, Role extends BotProfileRole> = {
  id: Id;
  role: Role;
  name: string;
  personality: string;
  speakingStyle: string;
};
export type TeacherBotProfile = BotProfileCommon<"teacher", "teacher"> & { teachingStyle: string };
export type ClassmateBotProfile = BotProfileCommon<ClassmateBotId, "classmate"> & {
  baseline: string;
  strengths: string;
  weaknesses: string;
  learningPace: string;
};
export type BotProfile = TeacherBotProfile | ClassmateBotProfile;

const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));
const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));
const textWithin = (value: unknown, max: number) => typeof value === "string" && value.length <= max;
const requiredName = (value: unknown) => typeof value === "string" && Boolean(value.trim()) && value.length <= BOT_PROFILE_LIMITS.name;
const commonFields = ["id", "role", "name", "personality", "speakingStyle"] as const;
const teacherFields = [...commonFields, "teachingStyle"] as const;
const classmateFields = [...commonFields, "baseline", "strengths", "weaknesses", "learningPace"] as const;

export function validTeacher(value: unknown): value is TeacherBotProfile {
  return object(value) && hasExactKeys(value, teacherFields) && value.id === "teacher" && value.role === "teacher"
    && requiredName(value.name) && textWithin(value.personality, BOT_PROFILE_LIMITS.personality)
    && textWithin(value.speakingStyle, BOT_PROFILE_LIMITS.speakingStyle)
    && textWithin(value.teachingStyle, BOT_PROFILE_LIMITS.teachingStyle);
}

export function validClassmate(value: unknown, id: ClassmateBotId): value is ClassmateBotProfile {
  return object(value) && hasExactKeys(value, classmateFields) && value.id === id && value.role === "classmate"
    && requiredName(value.name) && textWithin(value.personality, BOT_PROFILE_LIMITS.personality)
    && textWithin(value.speakingStyle, BOT_PROFILE_LIMITS.speakingStyle)
    && textWithin(value.baseline, BOT_PROFILE_LIMITS.baseline)
    && textWithin(value.strengths, BOT_PROFILE_LIMITS.strengths)
    && textWithin(value.weaknesses, BOT_PROFILE_LIMITS.weaknesses)
    && textWithin(value.learningPace, BOT_PROFILE_LIMITS.learningPace);
}

/** The teacher as it starts: only its default name; the learner writes personality, speaking and teaching style. */
export function defaultTeacherProfile(locale: Locale): TeacherBotProfile {
  return { id: "teacher", role: "teacher", name: copyFor(botProfilesCopy, locale).teacherName, personality: "", speakingStyle: "", teachingStyle: "" };
}
