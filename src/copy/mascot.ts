import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

const zh = { label: "StudyWAM 的小便条伙伴" } as const;
const en: CopyShape<typeof zh> = { label: "StudyWAM's little note companion" };

export const mascotCopy = pickCopy("mascot", { zh, en });
