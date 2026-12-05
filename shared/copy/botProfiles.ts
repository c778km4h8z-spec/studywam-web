import { defineCopy, type CopyShape } from "../i18n.ts";

const zh = { teacherName: "老师" } as const;
const en: CopyShape<typeof zh> = { teacherName: "Teacher" };

/** The teacher's default display name; there are no other built-in presets. */
export const botProfilesCopy = defineCopy("botProfiles", { zh, en });
