import { defineCopy, type CopyShape } from "../i18n.ts";
const zh = { all: "所有人", everyone: "全体", teacher: "老师" } as const;
const en: CopyShape<typeof zh> = { all: "all", everyone: "everyone", teacher: "teacher" };
/** Words that address everyone or the teacher with @; both locale spellings work in either locale. */
export const teammateNames = defineCopy("teammateNames", { zh, en });
